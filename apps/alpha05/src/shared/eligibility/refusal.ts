/**
 * The one way an error becomes a refusal (RB-ELIG): the protocol's own
 * custom-error name first, read from the revert data; a wallet's decline;
 * and otherwise a refusal that says this build cannot name the reason. An
 * unrecognised error is STILL a refusal with a stated unknown, never a
 * swallowed one and never an invented reason (RB-FUNDS).
 */
import { formatUtc } from '../ui/format';
import { KNOWN_ERROR_SELECTORS, contractErrorRow, extractRevertName, extractRevertSelector, friendlyContractError, humanizeErrorName } from '@vaipakam/lib/decodeContractError';
import { decodeErrorResult, type Abi, type Hex } from 'viem';
import { SHARED_ABI } from '@vaipakam/contracts/abis';
import { copy } from '../../content/copy';
import { submissionUnknown } from '../tx/submission';
import type { Refusal } from './types';

/** Every error the Diamond's facets and the Diamond itself declare, once
 *  (#4443): a revert needs the errors only, not the whole Diamond ABI. */
const ERRORS = SHARED_ABI as Abi;

export const USER_REJECTED = 'UserRejected';
export const UNRECOGNISED = 'Unrecognised';
/** The wallet had the step and did not say whether it sent it. */
export const SUBMISSION_UNKNOWN = 'SubmissionUnknown';
/** #3412 — the protocol's refusal of a price-exposed transaction that landed
 *  after the deadline it carried (`LibTiming.DeadlinePassed`). */
export const DEADLINE_PASSED = 'DeadlinePassed';
/** The protocol's refusal for a wallet the sanctions screen flags, or one it
 *  confirmed as flagged before while the screen cannot be read (PLT-065). */
export const SANCTIONED = 'SanctionedAddress';
/** The opening screen, or the one a locked payout waits for, can't be read. */
export const SCREEN_UNREAD = 'SanctionsOracleUnavailable';
/** #4733 — a lifecycle flag the network's contracts do not know. */
export const LIFECYCLE_FLEX_UNKNOWN = 'LifecycleFlexUnknownBits';

function isUserRejection(err: unknown): boolean {
  let node: unknown = err;
  for (let depth = 0; node && typeof node === 'object' && depth < 6; depth++) {
    const n = node as { code?: unknown; name?: unknown; cause?: unknown };
    if (n.code === 4001 || n.code === 5000 || n.name === 'UserRejectedRequestError') return true;
    node = n.cause;
  }
  return false;
}

/** An error that already carries the refusal to state, written by the app
 *  where it knows more than the error does (a multi-step flow that stopped
 *  after an approval and says whether the approval was put back). */
export class StatedRefusal extends Error {
  readonly refusal: Refusal;
  constructor(refusal: Refusal) {
    super(refusal.reason);
    this.name = 'StatedRefusal';
    this.refusal = refusal;
  }
}

/** A flow's own stop before its call: nothing of the call was sent. What an
 *  earlier step of the flow left standing is put back by the tracker, which
 *  states it beside this reason (`TrackedTxOptions.unwind`). */
export function stopped(code: string, reason: string): StatedRefusal {
  return new StatedRefusal({ code, reason, reopensAt: null, remedy: null });
}

/** The same for an error the wallet raised on the flow's call: `words` puts
 *  its reason into the flow's sentence. A step that may have been sent is
 *  passed on as it is, so the tracker states it and puts nothing back. */
export function stoppedSend(code: string, err: unknown, words: (reason: string) => string): unknown {
  return submissionUnknown(err) ?? stopped(code, words(refusalFromError(err).reason));
}

export function refusalFromError(err: unknown, remedy: Refusal['remedy'] = null): Refusal {
  const unknown = submissionUnknown(err);
  if (unknown) return { code: SUBMISSION_UNKNOWN, reason: unknown.message, reopensAt: null, remedy };
  if (err instanceof StatedRefusal) return remedy ? { ...err.refusal, remedy } : err.refusal;
  if (isUserRejection(err)) {
    return { code: USER_REJECTED, reason: 'You declined in the wallet. Nothing was sent.', reopensAt: null, remedy };
  }
  const selector = extractRevertSelector(err);
  // The selector table names a signature (`Name(uint256)`); the code is the name.
  const name = extractRevertName(err) ?? (selector ? KNOWN_ERROR_SELECTORS[selector]?.replace(/\(.*\)$/, '') : undefined);
  // A deadline that ran out is worded in the app's own copy: it is the one
  // refusal every price-exposed flow shares, and what it asks of the reader
  // (review and send again) is the same everywhere.
  if (name === DEADLINE_PASSED) return { code: name, reason: copy.flow.deadlinePassed.text, reopensAt: null, remedy };
  // The same error answers a wallet's own withdrawal, a claim and an offer, so
  // it is worded for any step; the catalogue's text speaks of pairing two
  // parties. A flow that knows whose wallet it is still says so itself.
  if (name === SCREEN_UNREAD) return { code: name, reason: copy.flow.screenUnavailable.text, reopensAt: null, remedy };
  if (name === SANCTIONED) return { code: name, reason: copy.flow.flaggedWallet.text, reopensAt: null, remedy };
  // #4733 — the one lifecycle flag this app sends is "this term or shorter";
  // a network whose contracts predate it refuses the flag as unknown, which
  // is a fact about the network, said as one.
  if (name === LIFECYCLE_FLEX_UNKNOWN) return { code: name, reason: copy.flow.shorterTermUnavailable.text, reopensAt: null, remedy };
  const dated = datedReason(name, revertArgs(err));
  if (name && dated !== null) return { code: name, reason: dated, reopensAt: null, remedy };
  if (name) {
    // The error catalogue's text (#3916). An internal error is a fault of the
    // platform, so it is never worded as the protocol refusing the step.
    const friendly = friendlyContractError({ name, selector }) ?? humanizeErrorName(name);
    if (contractErrorRow({ name, selector })?.internal) return { code: name, reason: friendly, reopensAt: null, remedy };
    return { code: name, reason: `The protocol refused this step: ${friendly}`, reopensAt: null, remedy };
  }
  if (selector) {
    return { code: selector, reason: `The protocol refused this step with an error this build cannot name (${selector}).`, reopensAt: null, remedy };
  }
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const short = message.split('\n')[0]?.slice(0, 160) ?? '';
  return {
    code: UNRECOGNISED,
    reason: short ? `The step was refused for a reason this build cannot name: ${short}` : 'The step was refused for a reason this build cannot name.',
    reopensAt: null,
    remedy,
  };
}

/** Refusals whose figures are dates the reader decides by, worded with them;
 *  null for any other, or when the figures were not decoded. */
function datedReason(name: string | undefined, args: readonly unknown[] | null): string | null {
  const at = (i: number): string | null => (typeof args?.[i] === 'bigint' ? formatUtc(args[i]) : null);
  if (name === 'LoanEndsPastBuyerTerms') {
    const [ends, latest] = [at(1), at(2)];
    return ends === null || latest === null ? null : fill(copy.flow.loanEndsPastTerms.text, { ends, latest });
  }
  if (name === 'PauseEndedRecently') {
    const ready = at(0);
    return ready === null ? null : fill(copy.flow.pauseEndedRecently.text, { at: ready });
  }
  return null;
}

const fill = (template: string, values: Record<string, string>): string => template.replace(/\{\{(\w+)\}\}/g, (_, k: string) => values[k] ?? '');

/**
 * The arguments the protocol's custom error carried, as viem decoded them
 * (a `ContractFunctionRevertedError` anywhere in the cause chain); null when
 * the error was not decoded, so a figure is never invented from a message.
 */
export function revertArgs(err: unknown): readonly unknown[] | null {
  let node: unknown = err;
  let raw: Hex | null = null;
  for (let depth = 0; node && typeof node === 'object' && depth < 6; depth++) {
    const n = node as { data?: unknown; raw?: unknown; cause?: unknown };
    const data = n.data as { args?: unknown } | undefined;
    if (data && typeof data === 'object' && Array.isArray(data.args)) return data.args as readonly unknown[];
    if (raw === null) raw = rawRevert(n.raw) ?? rawRevert(n.data);
    node = n.cause;
  }
  // A revert the calling ABI does not declare (an error another facet raises
  // through a self-call) reaches viem undecoded: read its raw bytes with the
  // shared list, which names every error a facet or the Diamond declares.
  if (raw === null) return null;
  try {
    const args = decodeErrorResult({ abi: ERRORS, data: raw }).args;
    return Array.isArray(args) ? (args as readonly unknown[]) : null;
  } catch {
    return null;
  }
}

function rawRevert(v: unknown): Hex | null {
  return typeof v === 'string' && /^0x[0-9a-fA-F]{8,}$/.test(v) ? (v as Hex) : null;
}

/**
 * A refusal the protocol returned as data rather than as a revert: the
 * ABI-encoded custom error a verdict view lists (`saleExitVerdict`), with
 * the earliest time it can lift (0 = it needs a decision, or never). Read
 * with the shared list, so every error a facet declares is named.
 */
export function refusalFromData(data: Hex, reopensAt: bigint): Refusal {
  const lifts = reopensAt === 0n ? null : Number(reopensAt);
  let name: string | null = null;
  try {
    name = decodeErrorResult({ abi: ERRORS, data }).errorName;
  } catch {
    name = null;
  }
  const selector = data.slice(0, 10);
  if (name) {
    const friendly = friendlyContractError({ name, selector }) ?? humanizeErrorName(name);
    if (contractErrorRow({ name, selector })?.internal) return { code: name, reason: friendly, reopensAt: lifts, remedy: null };
    return { code: name, reason: `The protocol refuses this for now: ${friendly}`, reopensAt: lifts, remedy: null };
  }
  return { code: selector, reason: `The protocol refuses this for a reason this build cannot name (${selector}).`, reopensAt: lifts, remedy: null };
}
