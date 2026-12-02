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
import type { Hex, PublicClient } from 'viem';
import { ENTRY_POINT_ABI, PINNED } from './published';
import { deployCall, type AccountPlan } from './safeSetup';
import {
  assertOperationCall,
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

function stubOwners(plan: AccountPlan): Hex {
  const sigs: OwnerSignature[] = [{ owner: PINNED.sharedSigner.address, kind: 'contract', data: encodeWebAuthnSignature(stubWebAuthnSignature()) }];
  if (plan.second !== null) sigs.push({ owner: plan.second, kind: 'ecdsa', data: `0x${'11'.repeat(64)}1b` });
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
  },
): Promise<OperationDraft> {
  const [nonce, fees, block] = await Promise.all([
    args.deploy
      ? Promise.resolve(0n)
      : (c.readContract({ address: PINNED.entryPoint.address, abi: ENTRY_POINT_ABI, functionName: 'getNonce', args: [args.account, 0n] }) as Promise<bigint>),
    c.estimateFeesPerGas(),
    c.getBlock(),
  ]);
  const validity = validityFrom(Number(block.timestamp));
  const { factory, factoryData } = args.deploy ? deployCall(args.plan) : { factory: null, factoryData: null };
  const callData = operationCallData(args.calls);
  const decoded = assertOperationCall(callData, args.account);
  const op: UserOperation = {
    sender: args.account,
    nonce,
    factory,
    factoryData,
    callData,
    callGasLimit: callGasLimitFor(args.callGas),
    verificationGasLimit: args.deploy ? DEFAULT_GAS.verificationWithDeploy : DEFAULT_GAS.verification,
    preVerificationGas: DEFAULT_GAS.preVerification,
    maxFeePerGas: fees.maxFeePerGas,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    signature: operationSignature(validity, stubOwners(args.plan)),
  };
  let gasSource: OperationDraft['gasSource'] = 'default';
  if (args.routes.length > 0) {
    try {
      const g = await estimateOperation(args.routes, op);
      const relayCall = withMargin(g.callGasLimit);
      op.callGasLimit = relayCall > op.callGasLimit ? relayCall : op.callGasLimit;
      op.verificationGasLimit = withMargin(g.verificationGasLimit);
      op.preVerificationGas = withMargin(g.preVerificationGas);
      gasSource = 'relay';
    } catch {
      // Every relay refused to estimate; the defaults stand, and the send
      // will say whether a relay takes it.
    }
  }
  op.signature = '0x';
  return { chainId: args.chainId, op, validity, calls: decoded, maxCost: maxOperationCost(op), gasSource };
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
  assertOperationCall(draft.op.callData, draft.op.sender);
  const hash = safeOpHash(draft.chainId, draft.op, draft.validity);
  const sigs: OwnerSignature[] = [{ owner: PINNED.sharedSigner.address, kind: 'contract', data: encodeWebAuthnSignature(await signers.passkey(hash)) }];
  if (signers.second !== null) {
    const data = await signers.second.signTypedData(safeOpTypedData(draft.chainId, draft.op, draft.validity));
    sigs.push({ owner: signers.second.address, kind: 'ecdsa', data });
  }
  return { ...draft.op, signature: operationSignature(draft.validity, packSafeSignatures(sigs)) };
}
