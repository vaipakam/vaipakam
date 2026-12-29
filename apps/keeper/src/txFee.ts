/**
 * The whole fee of a keeper transaction, and what it is worth (#2760 item 3,
 * #2697).
 *
 * Two passes decide on gas: the auto-roll pass declines a roll worth less than
 * its fee (rollGasFloor.ts), and the flash-loan discount path requires a trade
 * to net at least its fee (keeper.ts). Both measure the fee and value it here,
 * by one rule, so the two can never price the same transaction differently.
 *
 * The cost measured is the transaction's WHOLE fee, as each chain charges it
 * (see {@link txFeeModel}): on an OP-stack chain that is the execution gas plus
 * the separately charged L1 data fee and operator fee, each read, and none
 * assumed zero because its read failed. A chain whose fee model this keeper
 * does not know gets no figure, rather than the execution gas alone, which
 * would understate it.
 *
 * The fee is paid in the chain's native coin, which the Diamond does not price
 * directly, so it is valued through the chain's WRAPPED native token: one wei
 * of fee is one base unit of the wrapped token (both 18 decimals), valued by
 * the Diamond's own pricing rule (`NumeraireValueFacet.getNumeraireValue`).
 * Where a chain's deployment record names no wrapped native token or fee model
 * (#4855: `contracts/deployments/network-gas.json`), or the Diamond cannot
 * price the token, the fee has no value as far as the
 * keeper can tell, and the caller says so instead of acting unpriced.
 */
import { NumeraireValueFacetABI } from '@vaipakam/contracts/abis';
import { getDeployment, type TxFeeModel } from '@vaipakam/contracts/deployments';
import { isRevert } from '@vaipakam/lib/contractRevert';
import { summarizeFailure } from '@vaipakam/lib/errorDescription';
import { encodeFunctionData, type Abi, type Account, type Address, type Hex, type PublicClient } from 'viem';
import { estimateL1Fee } from 'viem/op-stack';

/** The token the keeper values a chain's gas in, or null when it has none.
 *  Read from the deployment record's `gas` (#4855: the reviewed
 *  `contracts/deployments/network-gas.json`), never from the deployment's
 *  `weth`, which on a non-ETH network may be a test mock. */
export function wrappedNativeToken(chainId: number): Address | null {
  return (getDeployment(chainId)?.gas?.wrappedNativeToken as Address | undefined) ?? null;
}

/** How a chain charges for a transaction, as its deployment record states.
 *
 *  - `gasOnly`: the fee is the gas used times the gas price. Ethereum,
 *    Polygon PoS and BNB Chain charge nothing else; Arbitrum charges for its
 *    L1 data in L2 gas, which its gas estimate already includes.
 *  - `opStack`: the execution gas, plus an L1 data fee and (from Isthmus) an
 *    operator fee that the gas estimate leaves out.
 *  - null: unknown, so no transaction here can be valued. */
export type { TxFeeModel };
export function txFeeModel(chainId: number): TxFeeModel | null {
  const model = getDeployment(chainId)?.gas?.feeModel;
  return model === 'gasOnly' || model === 'opStack' ? model : null;
}

/** The named reasons a step that weighs its own fee declines (#4855). They
 *  are public (the keeper steps rows carry them), so they name no host,
 *  endpoint or figure.
 *
 *  - GAS_TOKEN_UNCONFIGURED: the network's record names no wrapped gas token.
 *  - FEE_MODEL_UNSUPPORTED: the record names no fee model this keeper knows.
 *  - GAS_PRICE_UNAVAILABLE: the gas price or the gas token's value could not
 *    be read now (an RPC failure, or the Diamond's price guard refusing). */
export type GasPricingCode = 'GAS_TOKEN_UNCONFIGURED' | 'FEE_MODEL_UNSUPPORTED' | 'GAS_PRICE_UNAVAILABLE';
export interface GasPricingRefusal {
  code: GasPricingCode;
  /** Plain words for the keeper's own log, never published. */
  detail: string;
}

/** Why no transaction fee on `chainId` can be valued from its record, or null
 *  when the record is complete. Reads nothing on chain; see
 *  {@link gasPricingReadiness} for the full check. */
export function txFeeConfigRefusal(chainId: number): GasPricingRefusal | null {
  if (!wrappedNativeToken(chainId)) {
    return { code: 'GAS_TOKEN_UNCONFIGURED', detail: 'no wrapped native token is configured for this chain' };
  }
  if (!txFeeModel(chainId)) {
    return { code: 'FEE_MODEL_UNSUPPORTED', detail: "this chain's transaction fee model is not configured" };
  }
  return null;
}

/** {@link txFeeConfigRefusal} as one line, or null. */
export function txFeeUnpricedReason(chainId: number): string | null {
  const refusal = txFeeConfigRefusal(chainId);
  return refusal ? `${refusal.code}: ${refusal.detail}` : null;
}

/** One wrapped-gas-token unit (1e18 wei), the amount the readiness check values. */
const ONE_GAS_COIN = 10n ** 18n;

/** Whether a fee on `chainId` can be valued now (#4855): the record is
 *  complete, the node answers a gas price, and the Diamond values one whole
 *  gas coin above zero. The one rule every fee-weighing step asks before it
 *  scans, and the readiness command runs per network before arming. Never
 *  throws: a failed read is GAS_PRICE_UNAVAILABLE. */
export async function gasPricingReadiness(
  client: Pick<PublicClient, 'readContract' | 'getGasPrice'>,
  diamond: Address,
  chainId: number,
  timeoutMs = GAS_READINESS_TIMEOUT_MS,
): Promise<GasPricingRefusal | null> {
  const config = txFeeConfigRefusal(chainId);
  if (config) return config;
  // Bounded, so a slow node costs the pass at most this long (a hung read
  // would otherwise spend the step's own window before it starts).
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<GasPricingRefusal>((resolve) => {
    timer = setTimeout(
      () => resolve({ code: 'GAS_PRICE_UNAVAILABLE', detail: `the gas price reads did not answer within ${timeoutMs} ms` }),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([readGasPricing(client, diamond, chainId), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** How long {@link gasPricingReadiness} waits for its two reads. */
export const GAS_READINESS_TIMEOUT_MS = 5_000;

async function readGasPricing(
  client: Pick<PublicClient, 'readContract' | 'getGasPrice'>,
  diamond: Address,
  chainId: number,
): Promise<GasPricingRefusal | null> {
  // Both reads at once; neither rejects (feeNumeraireValue catches its own).
  const [price, value] = await Promise.all([
    Promise.resolve().then(() => client.getGasPrice()).then(
      (p) => ({ p }),
      (err: unknown) => ({ failed: summarizeFailure(err, 120) }),
    ),
    feeNumeraireValue(client, diamond, chainId, ONE_GAS_COIN),
  ]);
  if ('failed' in price) return { code: 'GAS_PRICE_UNAVAILABLE', detail: `the gas price could not be read: ${price.failed}` };
  if (price.p <= 0n) return { code: 'GAS_PRICE_UNAVAILABLE', detail: 'the node reported a zero gas price' };
  if (value.kind === 'unpriced') return { code: 'GAS_PRICE_UNAVAILABLE', detail: value.reason };
  if (value.value <= 0n) return { code: 'GAS_PRICE_UNAVAILABLE', detail: 'the Diamond values the gas token at zero' };
  return null;
}

/** OP-stack `L1Block` predeploy: carries the operator-fee parameters. */
const OP_L1_BLOCK = '0x4200000000000000000000000000000000000015' as const;
const OP_L1_BLOCK_ABI = [
  { type: 'function', name: 'operatorFeeScalar', inputs: [], outputs: [{ type: 'uint32' }], stateMutability: 'view' },
  { type: 'function', name: 'operatorFeeConstant', inputs: [], outputs: [{ type: 'uint64' }], stateMutability: 'view' },
] as const;

/** One contract call whose fee is estimated. */
export interface TxFeeRequest {
  address: Address;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
  account: Account;
}

/** The call's whole fee in wei under the chain's fee model. Throws what the
 *  estimate throws (the call's own revert among them, which callers read: an
 *  undelegated owner, an unprofitable trade), and throws on a chain whose fee
 *  model is unknown rather than returning the gas alone.
 *
 *  On an OP-stack chain every part is read, and a part that cannot be read
 *  fails the estimate (Codex #2807 r3). viem's own `estimateTotalFee` treats a
 *  failed operator-fee read as "no operator fee" whatever the reason, which on
 *  an RPC outage understates the fee; every chain this keeper lists as
 *  OP-stack has the operator fee (Isthmus), so its parameters must answer. */
export async function estimateTxFeeWei(
  client: PublicClient,
  chainId: number,
  request: TxFeeRequest,
): Promise<bigint> {
  const model = txFeeModel(chainId);
  if (model === null) throw new Error(`no transaction fee model is known for chain ${chainId}`);
  const [gas, price] = await Promise.all([client.estimateContractGas(request as never), client.getGasPrice()]);
  const execution = gas * price;
  if (model === 'gasOnly') return execution;
  const data = encodeFunctionData({ abi: request.abi, functionName: request.functionName, args: request.args } as never);
  return execution + (await estimateNonGasFeeWei(client, chainId, { account: request.account.address, to: request.address, data, gas }));
}

/** The parts of a transaction's fee that its gas times its gas price leave
 *  out, as the chain will charge them for a transaction of `gas` gas: 0 on a
 *  `gasOnly` chain; the L1 data fee plus the operator fee on an OP-stack chain
 *  (#4201, Codex #4260 r2). Every part is read, and a part that cannot be read
 *  throws, as in {@link estimateTxFeeWei}; an unknown fee model throws too, so
 *  a caller never prices a send by its gas alone. The one OP-stack rule here
 *  is shared by the keeper's estimates and the safety relayer's quote. */
export async function estimateNonGasFeeWei(
  client: PublicClient,
  chainId: number,
  tx: { account: Address; to: Address; data: Hex; gas: bigint },
): Promise<bigint> {
  const model = txFeeModel(chainId);
  if (model === null) throw new Error(`no transaction fee model is known for chain ${chainId}`);
  if (model === 'gasOnly') return 0n;
  const [l1Fee, scalar, constant] = await Promise.all([
    estimateL1Fee(client as never, { account: tx.account, to: tx.to, data: tx.data, chain: client.chain } as never),
    client.readContract({ address: OP_L1_BLOCK, abi: OP_L1_BLOCK_ABI, functionName: 'operatorFeeScalar' }),
    client.readContract({ address: OP_L1_BLOCK, abi: OP_L1_BLOCK_ABI, functionName: 'operatorFeeConstant' }),
  ]);
  return (l1Fee as bigint) + operatorFeeWei(tx.gas, BigInt(scalar), BigInt(constant));
}

/** The OP-stack operator fee as the chain charges it: gas x scalar / 1e6 + constant. */
export function operatorFeeWei(gas: bigint, scalar: bigint, constant: bigint): bigint {
  return (gas * scalar) / 1_000_000n + constant;
}

/** A receipt amount field (a node's hex string, or a number or bigint a
 *  formatter already decoded); null when the receipt does not carry it. */
function receiptAmount(receipt: unknown, field: string): bigint | null {
  const raw = (receipt as Record<string, unknown>)[field];
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'bigint' && raw >= 0n) return raw;
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) return BigInt(raw);
  if (typeof raw === 'string' && /^0x[0-9a-fA-F]+$/.test(raw)) return BigInt(raw);
  throw new Error(`the receipt's ${field} does not read as an amount (${String(raw)})`);
}

/** What a mined transaction paid outside its gas used times its effective
 *  gas price (#4201, Codex #4260 r2): 0 on a `gasOnly` chain; on an OP-stack
 *  chain the receipt's L1 data fee plus the operator fee, from the receipt's
 *  own operator-fee fields or, where the node leaves them out, the `L1Block`
 *  parameters at the transaction's block. Throws when a part cannot be read
 *  or the chain's fee model is unknown, so a settled amount never leaves a
 *  part out. */
export async function receiptNonGasFeeWei(
  client: Pick<PublicClient, 'readContract'>,
  chainId: number,
  receipt: { gasUsed: bigint; blockNumber: bigint },
): Promise<bigint> {
  const model = txFeeModel(chainId);
  if (model === null) throw new Error(`no transaction fee model is known for chain ${chainId}`);
  if (model === 'gasOnly') return 0n;
  const l1Fee = receiptAmount(receipt, 'l1Fee');
  if (l1Fee === null) throw new Error("the receipt carries no L1 data fee on a network that charges one");
  let scalar = receiptAmount(receipt, 'operatorFeeScalar');
  let constant = receiptAmount(receipt, 'operatorFeeConstant');
  if (scalar === null || constant === null) {
    const at = { blockNumber: receipt.blockNumber };
    const [s, c] = await Promise.all([
      client.readContract({ address: OP_L1_BLOCK, abi: OP_L1_BLOCK_ABI, functionName: 'operatorFeeScalar', ...at }),
      client.readContract({ address: OP_L1_BLOCK, abi: OP_L1_BLOCK_ABI, functionName: 'operatorFeeConstant', ...at }),
    ]);
    scalar = BigInt(s);
    constant = BigInt(c);
  }
  return l1Fee + operatorFeeWei(receipt.gasUsed, scalar, constant);
}

/** A fee's value, or why it has none. */
export type FeeValue = { kind: 'priced'; value: bigint } | { kind: 'unpriced'; reason: string };

/** `feeWei` (from {@link estimateTxFeeWei}) in 1e18 numeraire, by the
 *  Diamond's pricing rule, rounded UP so a borderline decision errs against
 *  spending the gas. */
export async function feeNumeraireValue(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  chainId: number,
  feeWei: bigint,
): Promise<FeeValue> {
  const gasToken = wrappedNativeToken(chainId);
  if (!gasToken) return { kind: 'unpriced', reason: 'no wrapped native token is known for this chain' };
  try {
    const value = (await client.readContract({
      address: diamond,
      abi: NumeraireValueFacetABI as Abi,
      functionName: 'getNumeraireValue',
      args: [gasToken, feeWei, true],
    })) as bigint;
    return { kind: 'priced', value };
  } catch (err) {
    return { kind: 'unpriced', reason: `${isRevert(err) ? 'price read refused' : 'price not read'}: the fee could not be valued: ${summarizeFailure(err, 120)}` };
  }
}
