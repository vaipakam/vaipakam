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
import {
  BaseError,
  ExecutionRevertedError,
  createPublicClient,
  encodeDeployData,
  http,
  isAddressEqual,
  recoverTypedDataAddress,
  universalSignatureValidatorAbi,
  universalSignatureValidatorByteCode,
  type Address,
  type Hex,
} from 'viem';
import { safetyStepDigest, safetyStepTypedData, type SafetyStep } from './safetyStep';

/** The furthest ahead a deadline may be for the queue to take the message.
 *  The app signs a ten-minute deadline by default; an hour leaves room for a
 *  slow contract wallet while keeping a queued row from outliving the
 *  situation it was signed for. The entry itself accepts any deadline. */
export const MAX_SAFETY_DEADLINE_AHEAD_SEC = 60 * 60;

/** Why a step was not admitted. Each names what to do next:
 *  `unavailable` and `limited` mean try again, every other code means the
 *  message itself will never be admitted. */
export type SafetyStepRefusal =
  | { code: 'unknown-network'; chainId: number }
  | { code: 'wrong-diamond'; expected: Address; signed: Address }
  | { code: 'expired'; deadline: bigint; now: bigint }
  | { code: 'deadline-too-far'; deadline: bigint; latest: bigint }
  | { code: 'bad-signature'; signer: Address }
  | { code: 'nonce-used'; signer: Address; nonce: bigint }
  | { code: 'limited' }
  | { code: 'unavailable'; what: string };

export type SafetyStepAdmission = { ok: true; digest: Hex; via: 'ecdsa' | 'account' } | { ok: false; refused: SafetyStepRefusal };

/** The chain reads the rule needs. Each throws when it gets no answer, which
 *  the rule reports as `unavailable`, never as a refusal of the message. */
export interface SafetyStepReader {
  /** Does the account at `signer` accept `signature` over `digest`? The
   *  universal validator (ERC-1271, and ERC-6492 for an undeployed account).
   *  A revert is a no. */
  accountAccepts(signer: Address, digest: Hex, signature: Hex): Promise<boolean>;
  /** `isSafetyStepNonceUsed(signer, nonce)` on the Diamond. */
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
  let via: 'ecdsa' | 'account' | null = null;
  if ((step.signature.length - 2) / 2 === 65) {
    try {
      const recovered = await recoverTypedDataAddress({ ...(safetyStepTypedData(step) as object), signature: step.signature } as never);
      if (isAddressEqual(recovered, signer)) via = 'ecdsa';
    } catch {
      // Not a plain wallet's signature; the account decides below.
    }
  }

  if (ctx.chainReadAllowed && !(await ctx.chainReadAllowed())) return no({ code: 'limited' });

  if (via === null) {
    let accepts: boolean;
    try {
      accepts = await ctx.reader.accountAccepts(signer, digest, step.signature);
    } catch {
      return no({ code: 'unavailable', what: 'the signature check' });
    }
    if (!accepts) return no({ code: 'bad-signature', signer });
    via = 'account';
  }

  let used: boolean;
  try {
    used = await ctx.reader.nonceUsed(signer, nonce);
  } catch {
    return no({ code: 'unavailable', what: 'the nonce read' });
  }
  if (used) return no({ code: 'nonce-used', signer, nonce });
  return { ok: true, digest, via };
}

/** Per-call budget for the real reader. Below the app's request deadline so
 *  the agent never writes a row after the browser gave up on the answer. */
const RPC_CALL_TIMEOUT_MS = 2500;

/**
 * The real reader over one network's RPC. `expectedChainId` is checked once
 * per reader: a crossed endpoint must not answer for the wrong network.
 *
 * `nonceUsed` is passed in until the facet exists (#4201: the ABI is bound
 * last, from the compiled facet, never typed by hand). Without it the reader
 * says the nonce read is unavailable, so nothing is admitted.
 */
export function rpcSafetyStepReader(
  rpcUrl: string,
  expectedChainId: number,
  nonceUsed?: (client: ReturnType<typeof createPublicClient>, signer: Address, nonce: bigint) => Promise<boolean>,
): SafetyStepReader {
  const client = createPublicClient({ transport: http(rpcUrl, { timeout: RPC_CALL_TIMEOUT_MS, retryCount: 0 }) });
  let served: Promise<void> | null = null;
  const onRightNetwork = () => {
    served ??= client.getChainId().then((id) => {
      if (id !== expectedChainId) throw new Error('rpc endpoint serves a different network than configured');
    });
    return served;
  };
  return {
    async accountAccepts(signer, digest, signature) {
      await onRightNetwork();
      const data = encodeDeployData({
        abi: universalSignatureValidatorAbi,
        bytecode: universalSignatureValidatorByteCode,
        args: [signer, digest, signature],
      });
      try {
        const { data: result } = await client.call({ data });
        return result !== undefined && BigInt(result) === 1n;
      } catch (err) {
        // A revert is the account's no; any other failure is no answer.
        if (err instanceof BaseError && err.walk((e) => e instanceof ExecutionRevertedError)) return false;
        throw err;
      }
    },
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
    case 'nonce-used':
      return `nonce ${r.nonce} of ${r.signer} is already used or cancelled`;
    case 'limited':
      return 'too many checks from this caller; try again shortly';
    case 'unavailable':
      return `${r.what} could not be made now; try again shortly`;
  }
}
