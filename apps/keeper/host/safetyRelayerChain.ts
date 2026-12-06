/**
 * The fee relayer's chain side for one network (#4201): balance, the
 * simulated call, the send and the receipt, from the relayer's own key.
 *
 * The call itself is SafetyStepFacet's `runSafetyRepay` /
 * `runSafetyAddCollateral` / `runSafetyClaim`, and the nonce read its
 * `isSafetyStepNonceUsed`. Their ABI comes from the compiled facet once it
 * exists, never typed by hand, so they arrive through {@link SafetyStepCalls}.
 * This build carries none ({@link BOUND_SAFETY_STEP_CALLS} is null): the
 * client reports itself unbound and the relayer sends nothing.
 */
import {
  TransactionReceiptNotFoundError,
  createPublicClient,
  http,
  keccak256,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { summarizeFailure } from '@vaipakam/lib/errorDescription';
import type { SafetyStep } from '@vaipakam/lib/safetyStep';
import { rpcSafetyStepReader } from '@vaipakam/lib/safetyStepAdmission';
import type { RelayerChain, RelayerQuote } from '../src/safetyRelayer';

/** The facet calls the relayer needs, bound from the compiled ABI. */
export interface SafetyStepCalls {
  /** The calldata of the step's entry, with its signature. */
  calldata(step: SafetyStep): Hex;
  /** `isSafetyStepNonceUsed(signer, nonce)`. */
  nonceUsed(client: PublicClient, diamond: Address, signer: Address, nonce: bigint): Promise<boolean>;
}

/** Null until SafetyStepFacet's ABI is exported (#4201: bound last). */
export const BOUND_SAFETY_STEP_CALLS: SafetyStepCalls | null = null;

/** Gas headroom over the estimate, in percent. */
const GAS_HEADROOM_PCT = 20n;

/** The receipt's L1 data fee (OP-stack networks such as Base and Optimism),
 *  in wei; 0 where the network has none. The client is built without a
 *  chain, so viem's OP formatter does not run and the field arrives as the
 *  node's hex string, which is decoded here rather than added as text. */
export function l1FeeWei(receipt: unknown): bigint {
  const raw = (receipt as { l1Fee?: unknown }).l1Fee;
  if (raw === null || raw === undefined) return 0n;
  if (typeof raw === 'bigint') return raw;
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) return BigInt(raw);
  if (typeof raw === 'string' && /^0x[0-9a-fA-F]+$/.test(raw)) return BigInt(raw);
  throw new Error(`the receipt's L1 fee does not read as an amount (${String(raw)})`);
}

export function safetyRelayerChain(opts: {
  chainId: number;
  rpc: string;
  diamond: Address;
  privateKey: Hex;
  calls?: SafetyStepCalls | null;
}): RelayerChain {
  const calls = opts.calls === undefined ? BOUND_SAFETY_STEP_CALLS : opts.calls;
  const account = privateKeyToAccount(opts.privateKey);
  const transport = http(opts.rpc, { timeout: 15_000, retryCount: 1 });
  const client = createPublicClient({ transport }) as PublicClient;
  const reader = rpcSafetyStepReader(
    opts.rpc,
    opts.chainId,
    calls ? (c, signer, nonce) => calls.nonceUsed(c as PublicClient, opts.diamond, signer, nonce) : undefined,
  );
  const unboundReason = 'this build carries no SafetyStepFacet binding, so the relayer cannot send yet';

  return {
    chainId: opts.chainId,
    diamond: opts.diamond,
    relayer: account.address,
    reader,
    unbound: calls ? null : unboundReason,
    balance: () => client.getBalance({ address: account.address }),
    async quote(step): Promise<RelayerQuote> {
      if (!calls) return { ok: false, reason: unboundReason };
      if ((await client.getChainId()) !== opts.chainId) throw new Error('rpc endpoint serves a different network than configured');
      const data = calls.calldata(step);
      let gas: bigint;
      try {
        gas = await client.estimateGas({ account: account.address, to: opts.diamond, data });
      } catch (err) {
        const why = summarizeFailure(err);
        return { ok: false, reason: why };
      }
      const fees = await client.estimateFeesPerGas();
      return { ok: true, gas: (gas * (100n + GAS_HEADROOM_PCT)) / 100n, maxFeePerGas: fees.maxFeePerGas };
    },
    async sign(step, gas, maxFeePerGas) {
      if (!calls) throw new Error(unboundReason);
      // Signed here, sent separately, so the hash is known (and recorded)
      // before anything reaches the network.
      const fees = await client.estimateFeesPerGas();
      const maxPriorityFeePerGas = fees.maxPriorityFeePerGas < maxFeePerGas ? fees.maxPriorityFeePerGas : maxFeePerGas;
      const nonce = await client.getTransactionCount({ address: account.address, blockTag: 'pending' });
      const raw = await account.signTransaction({
        type: 'eip1559',
        chainId: opts.chainId,
        nonce,
        to: opts.diamond,
        data: calls.calldata(step),
        value: 0n,
        gas,
        maxFeePerGas,
        maxPriorityFeePerGas,
      });
      return { hash: keccak256(raw), raw };
    },
    async broadcast(raw) {
      await client.sendRawTransaction({ serializedTransaction: raw });
    },
    async receipt(hash) {
      try {
        const r = await client.getTransactionReceipt({ hash });
        return { status: r.status, feeWei: r.gasUsed * r.effectiveGasPrice + l1FeeWei(r) };
      } catch (err) {
        if (err instanceof TransactionReceiptNotFoundError) return 'pending';
        throw err;
      }
    },
  };
}
