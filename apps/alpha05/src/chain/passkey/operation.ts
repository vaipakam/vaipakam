/**
 * #4203 — one operation from start to sent: built, checked, signed, handed
 * to a relay (or to any ordinary wallet).
 *
 * Built: the account's next nonce from the EntryPoint, fee caps from the
 * network's own estimate, gas limits from the relay's estimate (with a
 * margin), and a validity window of minutes (C7). Checked: the call the
 * account will make is decoded and refused unless it is a plain call or a
 * batch of plain calls (C4). Signed: the passkey signs the operation's hash,
 * and with a second signer (choice 3) the second signer signs the same typed
 * data; the owners' signatures are packed in the Safe's order. Nothing here
 * is shown to anyone: the caller shows the decoded calls and the most the
 * operation can cost before asking for the first signature (C5).
 */
import { encodeFunctionData, type Hex, type PublicClient } from 'viem';
import { ENTRY_POINT_ABI, PINNED, SAFE_ABI } from './published';
import { deployCall, type AccountPlan, type AddedOwner } from './safeSetup';
import {
  assertOperationCall,
  assertOwnerChangeCall,
  ownerChangeCallData,
  encodeWebAuthnSignature,
  maxOperationCost,
  operationCallData,
  operationSignature,
  packSafeSignatures,
  safeOpHash,
  safeOpTypedData,
  validityFrom,
  type AccountCall,
  type OwnerSignature,
  type UserOperation,
  type Validity,
  type WebAuthnSignature,
} from './safeOp';
import { estimateOperation, type BundlerRoute } from './bundler';

type Address = `0x${string}`;

/** An operation ready to be shown and signed. */
export interface OperationDraft {
  chainId: number;
  /** `calls` for an ordinary step; `owner-change` only for the #4217 flow,
   *  whose one call is checked by its own rule. */
  kind: 'calls' | 'owner-change';
  op: UserOperation;
  validity: Validity;
  /** The calls the account will make, decoded from the operation itself. */
  calls: AccountCall[];
  /** The most it can cost, in the network's coin (wei). */
  maxCost: bigint;
  /** Whether the gas limits came from a relay or are this app's own. */
  gasSource: 'relay' | 'default';
}

/** The limits used when no relay can estimate (the any-wallet way): enough
 *  for the account's check through the fallback verifier, with the deploy
 *  when the operation carries it. The caps bound what they can cost. */
export const DEFAULT_GAS = {
  verificationWithDeploy: 1_000_000n,
  verification: 500_000n,
  call: 600_000n,
  preVerification: 120_000n,
} as const;

/** What the module and the account add around the call itself, on top of
 *  the call's own (already margined) gas. */
export const CALL_OVERHEAD = 60_000n;

/** The execution limit for calls whose own gas is `callGas` (the caller's
 *  margined estimate); never below the default. */
export function callGasLimitFor(callGas: bigint | undefined): bigint {
  if (callGas === undefined) return DEFAULT_GAS.call;
  const need = callGas + CALL_OVERHEAD;
  return need > DEFAULT_GAS.call ? need : DEFAULT_GAS.call;
}

/**
 * The execution limit when a relay estimated it: the larger of its margined
 * figure and the step's own need, never this app's flat default. A relay may
 * refuse an operation whose limit is far above what it uses, which the
 * default would be for a small step.
 */
export function relayedCallGasLimit(relayEstimate: bigint, callGas: bigint | undefined): bigint {
  const relayed = withMargin(relayEstimate);
  const own = (callGas ?? 0n) + CALL_OVERHEAD;
  return relayed > own ? relayed : own;
}

/**
 * The fee caps for an operation a relay sends: a quarter more than the
 * network's own suggested tip, and half again the latest base fee. A relay
 * refuses a cap close to the current fee, because the fee can rise before
 * its transaction lands. It is a ceiling: the account pays the fee of the
 * block the step lands in.
 */
export function relayedFeeCaps(fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }, baseFeePerGas: bigint | null): { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } {
  const tip = fees.maxPriorityFeePerGas + fees.maxPriorityFeePerGas / 4n;
  const suggested = fees.maxFeePerGas - fees.maxPriorityFeePerGas + tip;
  const fromBase = ((baseFeePerGas ?? 0n) * 3n) / 2n + tip;
  return { maxFeePerGas: fromBase > suggested ? fromBase : suggested, maxPriorityFeePerGas: tip };
}

/** A margin on a relay's estimate, in percent. */
const GAS_MARGIN_PCT = 20n;
const withMargin = (g: bigint) => g + (g * GAS_MARGIN_PCT) / 100n;

/** A stand-in passkey signature of the real shape, for estimating gas only. */
export function stubWebAuthnSignature(): WebAuthnSignature {
  return {
    authenticatorData: `0x${'49'.repeat(32)}0500000001`,
    clientDataJSON: `{"type":"webauthn.get","challenge":"${'A'.repeat(43)}","origin":"https://${'a'.repeat(24)}","crossOrigin":false}`,
    r: (1n << 255n) - 1n,
    s: (1n << 255n) - 1n,
  };
}

function stubOwners(second: Address | null): Hex {
  const sigs: OwnerSignature[] = [{ owner: PINNED.sharedSigner.address, kind: 'contract', data: encodeWebAuthnSignature(stubWebAuthnSignature()) }];
  if (second !== null) sigs.push({ owner: second, kind: 'ecdsa', data: `0x${'11'.repeat(64)}1b` });
  return packSafeSignatures(sigs);
}

type Reader = Pick<PublicClient, 'readContract' | 'estimateFeesPerGas' | 'getBlock'>;

/** Builds the operation for `calls`; with `deploy` it also creates the
 *  account (its first operation). */
export async function prepareOperation(
  c: Reader,
  args: {
    chainId: number;
    account: Address;
    plan: AccountPlan;
    calls: readonly AccountCall[];
    deploy: boolean;
    routes: readonly BundlerRoute[];
    /** The calls' own gas, margined (the app's estimate for the step). The
     *  signed execution limit is never below it: a limit under the call's
     *  need would run the call out of gas inside a mined operation. */
    callGas?: bigint;
    /** Who signs with the passkey (default: the plan's second signer). */
    cosigner?: Address | null;
    /** #4217 only: the owner change, built and checked by its own rule;
     *  `calls` must then be empty. */
    ownerChange?: AddedOwner;
  },
): Promise<OperationDraft> {
  if (args.ownerChange !== undefined && (args.calls.length > 0 || args.deploy)) throw new Error('an owner change is an operation of its own');
  const [nonce, fees, block] = await Promise.all([
    args.deploy
      ? Promise.resolve(0n)
      : (c.readContract({ address: PINNED.entryPoint.address, abi: ENTRY_POINT_ABI, functionName: 'getNonce', args: [args.account, 0n] }) as Promise<bigint>),
    c.estimateFeesPerGas(),
    c.getBlock(),
  ]);
  const validity = validityFrom(Number(block.timestamp));
  const { factory, factoryData } = args.deploy ? deployCall(args.plan) : { factory: null, factoryData: null };
  const kind: OperationDraft['kind'] = args.ownerChange === undefined ? 'calls' : 'owner-change';
  const callData = args.ownerChange === undefined ? operationCallData(args.calls) : ownerChangeCallData(args.account, args.ownerChange);
  const decoded = draftCalls(kind, callData, args.account);
  const caps = args.routes.length > 0 ? relayedFeeCaps(fees, block.baseFeePerGas ?? null) : fees;
  const op: UserOperation = {
    sender: args.account,
    nonce,
    factory,
    factoryData,
    callData,
    callGasLimit: callGasLimitFor(args.callGas),
    verificationGasLimit: args.deploy ? DEFAULT_GAS.verificationWithDeploy : DEFAULT_GAS.verification,
    preVerificationGas: DEFAULT_GAS.preVerification,
    maxFeePerGas: caps.maxFeePerGas,
    maxPriorityFeePerGas: caps.maxPriorityFeePerGas,
    signature: operationSignature(validity, stubOwners(args.cosigner === undefined ? args.plan.second : args.cosigner)),
  };
  let gasSource: OperationDraft['gasSource'] = 'default';
  if (args.routes.length > 0) {
    try {
      const g = await estimateOperation(args.routes, op);
      op.callGasLimit = relayedCallGasLimit(g.callGasLimit, args.callGas);
      op.verificationGasLimit = withMargin(g.verificationGasLimit);
      op.preVerificationGas = withMargin(g.preVerificationGas);
      gasSource = 'relay';
    } catch {
      // Every relay refused to estimate; the defaults stand, and the send
      // will say whether a relay takes it.
    }
  }
  op.signature = '0x';
  return { chainId: args.chainId, kind, op, validity, calls: decoded, maxCost: maxOperationCost(op), gasSource };
}

/** The calls a draft makes, by the rule for its kind. An owner change is
 *  shown as the one call it is: to the account, no value. */
function draftCalls(kind: OperationDraft['kind'], callData: Hex, account: Address): AccountCall[] {
  if (kind === 'calls') return assertOperationCall(callData, account);
  const change = assertOwnerChangeCall(callData, account);
  return [{ to: account, value: 0n, data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'addOwnerWithThreshold', args: [change.owner, change.threshold] }) }];
}

/** Who signs an operation: the passkey always; the second signer with
 *  choice 3. The second signer signs the module's typed data. */
export interface OperationSigners {
  passkey: (hash: Hex) => Promise<WebAuthnSignature>;
  second: { address: Address; signTypedData: (typedData: ReturnType<typeof safeOpTypedData>) => Promise<Hex> } | null;
}

/** Signs the draft; returns the operation with its signature. The calls are
 *  checked again here, so nothing reaches a signer unchecked. */
export async function signOperation(draft: OperationDraft, signers: OperationSigners): Promise<UserOperation> {
  draftCalls(draft.kind, draft.op.callData, draft.op.sender);
  const hash = safeOpHash(draft.chainId, draft.op, draft.validity);
  const sigs: OwnerSignature[] = [{ owner: PINNED.sharedSigner.address, kind: 'contract', data: encodeWebAuthnSignature(await signers.passkey(hash)) }];
  if (signers.second !== null) {
    const data = await signers.second.signTypedData(safeOpTypedData(draft.chainId, draft.op, draft.validity));
    sigs.push({ owner: signers.second.address, kind: 'ecdsa', data });
  }
  return { ...draft.op, signature: operationSignature(draft.validity, packSafeSignatures(sigs)) };
}
