/**
 * Transaction tracking (rulebook §3.2): submitted, mined, MEASURED outcome,
 * partial success. A receipt proves inclusion, not the effect: the outcome
 * is read back from the chain (the position's new state, the balance that
 * moved) and a batch may land some legs and not others. A page therefore
 * renders three values, never a boolean, and never a figure the read-back
 * did not substantiate (RB-FUNDS).
 */

export type TxPhase =
  | { kind: 'idle' }
  | { kind: 'review' }
  | { kind: 'signing' }
  /** `viaAccount`: `hash` is a contract wallet's own transaction id (#3770),
   *  which runs under a chain hash of its own once its owners approve. */
  | { kind: 'submitted'; hash: `0x${string}`; at: number; viaAccount?: true }
  /** `hash` is the transaction that MINED; `submittedHash` the one this flow
   *  sent. They differ only when the wallet repriced it (sped it up: the same
   *  call at a higher fee), which still runs the intended action. */
  | { kind: 'mined'; hash: `0x${string}`; submittedHash: `0x${string}`; blockNumber: bigint; reverted: boolean }
  /** `blockNumber`: the block the measured transaction mined in. */
  | { kind: 'measured'; hash: `0x${string}`; submittedHash: `0x${string}`; blockNumber: bigint; outcome: MeasuredOutcome }
  /** The wallet replaced the submitted transaction with one that does NOT
   *  run the intended action: `cancelled` (the nonce was spent on an empty
   *  self-transfer) or `replaced` (a different call took its place). The
   *  intended effects are not measured, because they cannot have happened
   *  through this flow; both hashes are kept so the page can say so.
   *  #3770: an account wallet's owners can also end its transaction before
   *  it ever reaches the network (`account-cancelled`, `account-failed`);
   *  nothing mined then, so `minedHash` and `blockNumber` are null, and the
   *  flow's clean-up and earlier steps are read and shown the same way. */
  | {
      kind: 'superseded';
      submittedHash: `0x${string}`;
      minedHash: `0x${string}` | null;
      reason: SupersededReason;
      blockNumber: bigint | null;
      /** What the flow's clean-up put back or took back (or could not),
       *  one leg per step that had something standing; empty when there
       *  was nothing to undo. */
      unwound?: readonly LegOutcome[];
      /** What the earlier transactions of a multi-transaction action did
       *  (`landedBefore`, Codex #3489 r20): they took effect even though
       *  this one was superseded. Empty for a one-transaction action. */
      landed?: readonly LegOutcome[];
    }
  /** Submitted, but the receipt could not be read (the node timed out or
   *  went away): the transaction may still execute, so the hash is kept and
   *  shown, tracking can resume, and no new review starts from here. */
  | { kind: 'receipt-unknown'; hash: `0x${string}`; at: number; message: string; viaAccount?: true }
  /** The flow stopped at the wallet, with no hash. `maybeSent`: the wallet had
   *  the step and did not say whether it sent it, so nothing was put back;
   *  `approvalLeft` when an approval made for it stands.
   *  Otherwise nothing was sent, and `unwound` is what the clean-up did about
   *  the steps before it, as in `superseded`. */
  | { kind: 'failed'; message: string; maybeSent?: true; approvalLeft?: true; unwound?: readonly LegOutcome[] };

export type SupersededReason = 'cancelled' | 'replaced' | 'account-cancelled' | 'account-failed';

/** What shows that a part did not happen: `reverted`, the transaction failed
 *  or was never sent; `stated`, the transaction's own record says it was
 *  skipped, refused or came out otherwise; `read-back`, the chain read after
 *  the transaction shows it did not take effect. */
export type NotDoneProof = 'reverted' | 'stated' | 'read-back';

export type LegOutcome =
  /** `note`: what else to say of a part that landed, such as an amount other
   *  than the reviewed one. */
  | { status: 'done'; label: string; note?: string }
  /** Never said without proof: a record that is only missing is `unknown`. */
  | { status: 'not-done'; label: string; reason: string; proof: NotDoneProof }
  | { status: 'unknown'; label: string; reason: string };

/** The leg for a record the transaction should carry and does not. A missing
 *  record proves nothing by itself, so the leg is `unknown`, unless the chain
 *  was read back after the transaction and still shows the old value
 *  (`stillAsBefore` true; false or null when it moved or could not be read). */
export function missing(label: string, reason: string, stillAsBefore: boolean | null = null): LegOutcome {
  return stillAsBefore === true ? { status: 'not-done', label, reason, proof: 'read-back' } : { status: 'unknown', label, reason };
}

/** The leg for a record that is not the reviewed one: `stated` when the
 *  transaction recorded another value, `missing` when it recorded none. */
export function recordedOther(recorded: unknown, label: string, reason: string): LegOutcome {
  return recorded === null || recorded === undefined ? missing(label, reason) : { status: 'not-done', label, reason, proof: 'stated' };
}

export interface MeasuredOutcome {
  /** `partial` when at least one leg is done and at least one is not. */
  verdict: 'done' | 'partial' | 'not-done' | 'unknown';
  legs: readonly LegOutcome[];
  /** When the read-back that produced this verdict completed. */
  measuredAt: number;
}

export function summarize(legs: readonly LegOutcome[], measuredAt: number): MeasuredOutcome {
  const done = legs.filter((l) => l.status === 'done').length;
  const unknown = legs.filter((l) => l.status === 'unknown').length;
  let verdict: MeasuredOutcome['verdict'];
  if (legs.length === 0) verdict = 'unknown';
  else if (done === legs.length) verdict = 'done';
  // `partial` is reserved for a batch with at least one CONFIRMED successful
  // leg. With none confirmed, an unknown leg makes the whole outcome unknown:
  // a reverted claim beside one whose read-back failed has substantiated no
  // payout, and saying "partial success" would present one (RB-FUNDS).
  else if (done === 0) verdict = unknown > 0 ? 'unknown' : 'not-done';
  else verdict = 'partial';
  return { verdict, legs, measuredAt };
}

/** True only when no part of the action reached the chain: every part's
 *  transaction failed or was never sent. */
export function nothingChanged(legs: readonly LegOutcome[]): boolean {
  return legs.length > 0 && legs.every((l) => l.status === 'not-done' && l.proof === 'reverted');
}

/** What a `partial` verdict is made of, so the summary sentence states only
 *  what the legs substantiate (RB-FUNDS): `failed` when every unconfirmed
 *  leg is known not to have landed, `unknown` when none of them could be
 *  read back, `mixed` when both kinds are present. A done-only or
 *  unconfirmed-only set is not partial and is not asked here.
 */
export type PartialMix = 'failed' | 'unknown' | 'mixed';

export function partialMix(legs: readonly LegOutcome[]): PartialMix {
  const notDone = legs.some((l) => l.status === 'not-done');
  const unknown = legs.some((l) => l.status === 'unknown');
  if (notDone && unknown) return 'mixed';
  return unknown ? 'unknown' : 'failed';
}
