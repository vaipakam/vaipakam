/**
 * Signed safety steps (#4201): the one admission rule the agent applies before
 * it writes a message to the relayer's queue, and the relayer applies again,
 * row by row, before it sends.
 *
 * Design: `docs/DesignsAndPlans/SignedSafetyStepDesign.md` §5. The agent
 * checks the shape, the digest, the signature (a contract wallet's through a
 * read call), the deadline and that the nonce is unused, and only then writes
 * the row. The relayer treats every row as untrusted and recomputes the same
 * answer; it shares this module so the two can never disagree about what a
 * well-formed, live, signed step is.
 *
 * What this rule does NOT decide: whether the step would run (the holder,
 * the asset, the ceiling, pause and sanctions). Those are the entry's own
 * checks; the relayer simulates the real call before it sends, and the
 * facet's preview reads answer them for the app.
 *
 * Chain access is injected ({@link SafetyStepReader}), so the rule is plain
 * and testable; {@link rpcSafetyStepReader} is the real reader.
 */
import { createPublicClient, isAddressEqual, type Address, type Hex } from 'viem';
import {
  ACCOUNT_SIGNATURE_RPC_TIMEOUT_MS,
  hasDeployedCode,
  isErc6492Wrapped,
  recoversTo,
  unwrapErc6492,
  verifyHashSignature,
  endpointTransport,
  type HashSignatureVerdict,
  type RpcEndpoint,
} from './hashSignature';
import { safetyStepDigest, type SafetyStep } from './safetyStep';

/** The furthest ahead a deadline may be for the queue to take the message.
 *  The app signs a ten-minute deadline by default; an hour leaves room for a
 *  slow contract wallet while keeping a queued row from outliving the
 *  situation it was signed for. The entry itself accepts any deadline. */
export const MAX_SAFETY_DEADLINE_AHEAD_SEC = 60 * 60;

/** Why a step was not admitted. Each names what to do next:
 *  `unavailable` and `limited` mean try again, `account-not-set-up` means
 *  set the account up on the network first, every other code means the
 *  message itself will never be admitted. */
export type SafetyStepRefusal =
  | { code: 'unknown-network'; chainId: number }
  | { code: 'wrong-diamond'; expected: Address; signed: Address }
  | { code: 'expired'; deadline: bigint; now: bigint }
  | { code: 'deadline-too-far'; deadline: bigint; latest: bigint }
  | { code: 'bad-signature'; signer: Address }
  | { code: 'account-not-set-up'; signer: Address }
  | { code: 'nonce-used'; signer: Address; nonce: bigint }
  | { code: 'limited' }
  | { code: 'unavailable'; what: string };

/** An admitted step. `signature` is the one to store and send: for an
 *  EIP-6492 wrapped signature it is the INNER signature, because the entry
 *  checks contract wallets through EIP-1271 only and an account that has
 *  code needs no wrapper. Otherwise it is the signature as given. */
export type SafetyStepAdmission =
  | { ok: true; digest: Hex; via: 'ecdsa' | 'account'; signature: Hex }
  | { ok: false; refused: SafetyStepRefusal };

/** The chain reads the rule needs. */
export interface SafetyStepReader {
  /** The shared signature rule (`@vaipakam/lib/hashSignature`): ECDSA, then
   *  the account's own check through the universal validator. Never throws:
   *  no answer is the verdict `unavailable`. */
  checkSignature(signer: Address, digest: Hex, signature: Hex): Promise<HashSignatureVerdict>;
  /** Does `signer` have code on the step's network? Throws when it gets no
   *  answer, which the rule reports as `unavailable`. */
  hasCode(signer: Address): Promise<boolean>;
  /** `isSafetyStepNonceUsed(signer, nonce)` on the Diamond. Throws when it
   *  gets no answer, which the rule reports as `unavailable`. */
  nonceUsed(signer: Address, nonce: bigint): Promise<boolean>;
}

export interface SafetyStepAdmissionContext {
  nowSec: bigint;
  /** The Diamond this service acts for on the step's network, or undefined
   *  when it serves no Diamond there. */
  diamondFor(chainId: number): Address | undefined;
  /** The reader for the step's network. */
  reader: SafetyStepReader;
  /** Called once, just before the first chain read a free check could not
   *  avoid. Returns false when the caller's budget for chain reads is spent. */
  chainReadAllowed?: () => Promise<boolean>;
  maxDeadlineAheadSec?: number;
}

/**
 * Admit `step` or say why not. Free checks first (network, Diamond,
 * deadline, a plain wallet's signature), then the chain reads (a contract
 * wallet's signature, the nonce), behind the caller's budget.
 *
 * An EIP-6492 wrapped signature is admitted only for an account that already
 * has code on the network, and then by its inner signature, which is what is
 * stored and sent: the entry does not deploy accounts. An account with no
 * code is refused as not set up on this network yet.
 */
export async function admitSafetyStep(step: SafetyStep, ctx: SafetyStepAdmissionContext): Promise<SafetyStepAdmission> {
  const no = (refused: SafetyStepRefusal): SafetyStepAdmission => ({ ok: false, refused });
  const expected = ctx.diamondFor(step.chainId);
  if (expected === undefined) return no({ code: 'unknown-network', chainId: step.chainId });
  if (!isAddressEqual(expected, step.diamond)) return no({ code: 'wrong-diamond', expected, signed: step.diamond });

  const { deadline, signer, nonce } = step.message;
  if (deadline < ctx.nowSec) return no({ code: 'expired', deadline, now: ctx.nowSec });
  const latest = ctx.nowSec + BigInt(ctx.maxDeadlineAheadSec ?? MAX_SAFETY_DEADLINE_AHEAD_SEC);
  if (deadline > latest) return no({ code: 'deadline-too-far', deadline, latest });

  const digest = safetyStepDigest(step);
  const wrapped = isErc6492Wrapped(step.signature);
  const free = !wrapped && (await recoversTo(digest, step.signature, signer));

  if (ctx.chainReadAllowed && !(await ctx.chainReadAllowed())) return no({ code: 'limited' });

  let signature: Hex = step.signature;
  let via: 'ecdsa' | 'account' = 'ecdsa';
  if (!free) {
    if (wrapped) {
      let deployed: boolean;
      try {
        deployed = await ctx.reader.hasCode(signer);
      } catch {
        return no({ code: 'unavailable', what: 'the account read' });
      }
      if (!deployed) return no({ code: 'account-not-set-up', signer });
      const inner = unwrapErc6492(step.signature);
      if (inner === null) return no({ code: 'bad-signature', signer });
      signature = inner;
    }
    const verdict = await ctx.reader.checkSignature(signer, digest, signature);
    if (!verdict.ok) {
      return verdict.reason === 'unavailable'
        ? no({ code: 'unavailable', what: 'the signature check' })
        : no({ code: 'bad-signature', signer });
    }
    via = verdict.via === 'ecdsa' ? 'ecdsa' : 'account';
  }

  let used: boolean;
  try {
    used = await ctx.reader.nonceUsed(signer, nonce);
  } catch {
    return no({ code: 'unavailable', what: 'the nonce read' });
  }
  if (used) return no({ code: 'nonce-used', signer, nonce });
  return { ok: true, digest, via, signature };
}

/**
 * The real reader over one network's RPC, built on the shared signature
 * rule. Every read checks that the endpoint serves `expectedChainId`: a
 * crossed endpoint must not answer for the wrong network.
 *
 * `nonceUsed` is passed in until the facet exists (#4201: the ABI is bound
 * last, from the compiled facet, never typed by hand). Without it the reader
 * says the nonce read is unavailable, so nothing is admitted.
 */
export function rpcSafetyStepReader(
  rpc: RpcEndpoint,
  expectedChainId: number,
  nonceUsed?: (client: ReturnType<typeof createPublicClient>, signer: Address, nonce: bigint) => Promise<boolean>,
): SafetyStepReader {
  const client = createPublicClient({ transport: endpointTransport(rpc, ACCOUNT_SIGNATURE_RPC_TIMEOUT_MS) });
  let served: Promise<void> | null = null;
  const onRightNetwork = () => {
    served ??= client.getChainId().then((id) => {
      if (id !== expectedChainId) throw new Error('rpc endpoint serves a different network than configured');
    });
    return served;
  };
  return {
    checkSignature: (signer, digest, signature) => verifyHashSignature(rpc, expectedChainId, signer, digest, signature),
    hasCode: (signer) => hasDeployedCode(rpc, expectedChainId, signer),
    async nonceUsed(signer, nonce) {
      if (!nonceUsed) throw new Error('the safety-step facet is not bound yet');
      await onRightNetwork();
      return nonceUsed(client, signer, nonce);
    },
  };
}

/** The plain sentence for a refusal, for the queue row and the app. */
export function describeSafetyRefusal(r: SafetyStepRefusal): string {
  switch (r.code) {
    case 'unknown-network':
      return `no Vaipakam Diamond is served on network ${r.chainId}`;
    case 'wrong-diamond':
      return `the message is for Diamond ${r.signed}, not ${r.expected}`;
    case 'expired':
      return `the deadline ${r.deadline} has passed (now ${r.now})`;
    case 'deadline-too-far':
      return `the deadline ${r.deadline} is later than the queue takes (${r.latest})`;
    case 'bad-signature':
      return `the signature is not ${r.signer}'s`;
    case 'account-not-set-up':
      return `this account is not set up on this network yet (${r.signer} has no code here); set it up, then sign again`;
    case 'nonce-used':
      return `nonce ${r.nonce} of ${r.signer} is already used or cancelled`;
    case 'limited':
      return 'too many checks from this caller; try again shortly';
    case 'unavailable':
      return `${r.what} could not be made now; try again shortly`;
  }
}
