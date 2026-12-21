/**
 * #4811 step 4 (on #4810) — who may take a private order, and from when, in
 * stages that only widen: a named wallet first, then the wallets on a list,
 * then any wallet. The four signed fields (`allowedTaker`, `takerRoot`,
 * `listOpenAt`, `openToAllAt`) cover all seven forms:
 *
 *   anyone · W · L · W then L · W then anyone · L then anyone · W, L, anyone
 *
 * `stagePlan` refuses a form the protocol refuses (the static half of
 * `LibSignedOffer.takerRule`, the same refusals the book's intake makes) and
 * the forms this app never signs: a stage time not after the review's clock,
 * or not before the order ends (a stage that never opens). `stageFor` reads
 * the rule for one wallet at one time, the way a fill would, for the page a
 * link lands on.
 *
 * Pure. The sentences that state a plan live with the copy; this module only
 * says what each stage is.
 */
type Hex = `0x${string}`;

const ZERO_ADDRESS = /^0x0{40}$/i;
const ZERO_ROOT = /^0x0{64}$/i;

/** The order's taker fields as the wire carries them. */
export interface TakerFields {
  allowedTaker: string;
  takerRoot: string;
  listOpenAt: string | bigint;
  openToAllAt: string | bigint;
}

/** Who a stage lets take the order. */
export type StageWho = 'named' | 'list' | 'anyone';

/** One stage: who may take from `from` (null = from the moment it is signed)
 *  until the next stage widens it, or the order ends. */
export interface Stage {
  who: StageWho;
  from: bigint | null;
}

export type StageProblem =
  /** `SignedOfferListTimeWithoutBoth`. */
  | 'listTimeWithoutBoth'
  /** `SignedOfferTakerListAndTaker`. */
  | 'listAndTakerWithoutListTime'
  /** `SignedOfferOpenTimeWithoutTaker`. */
  | 'openTimeWithoutTaker'
  /** `SignedOfferOpenTimeNotAfterListTime`. */
  | 'openTimeNotAfterListTime'
  /** This app's rule: a stage time already reached at review. */
  | 'timeNotAhead'
  /** This app's rule: a stage that opens only at or after the order ends. */
  | 'timeAfterEnd';

/** The stages of a valid order, with when it ends (its `expiresAt`). */
export interface StagePlan {
  stages: Stage[];
  ends: bigint;
  /** Whether the order reaches the public book: only once any wallet may
   *  take it, from that stage's time (the book holds it out until then). */
  publicFrom: bigint | null;
}

const big = (v: string | bigint): bigint => (typeof v === 'bigint' ? v : BigInt(v));

/** The protocol's static refusal of the fields, or null when the form is one
 *  it takes. */
export function stageFormProblem(f: TakerFields): StageProblem | null {
  const named = !ZERO_ADDRESS.test(f.allowedTaker);
  const listed = !ZERO_ROOT.test(f.takerRoot);
  const listOpenAt = big(f.listOpenAt);
  const openToAllAt = big(f.openToAllAt);
  if (listOpenAt !== 0n) {
    if (!(named && listed)) return 'listTimeWithoutBoth';
  } else if (named && listed) {
    return 'listAndTakerWithoutListTime';
  }
  if (openToAllAt !== 0n) {
    if (!named && !listed) return 'openTimeWithoutTaker';
    if (listOpenAt !== 0n && openToAllAt <= listOpenAt) return 'openTimeNotAfterListTime';
  }
  return null;
}

/**
 * The stages an order would be signed with, or why it is not signed: every
 * protocol refusal, then each stage time must lie after `now` (the review's
 * chain clock) and before `expiresAt`.
 */
export function stagePlan(f: TakerFields, expiresAt: bigint, now: bigint): StagePlan | { problem: StageProblem } {
  const form = stageFormProblem(f);
  if (form !== null) return { problem: form };
  const named = !ZERO_ADDRESS.test(f.allowedTaker);
  const listed = !ZERO_ROOT.test(f.takerRoot);
  const listOpenAt = big(f.listOpenAt);
  const openToAllAt = big(f.openToAllAt);
  for (const t of [listOpenAt, openToAllAt]) {
    if (t === 0n) continue;
    if (t <= now) return { problem: 'timeNotAhead' };
    if (t >= expiresAt) return { problem: 'timeAfterEnd' };
  }
  const stages: Stage[] = [];
  if (named) stages.push({ who: 'named', from: null });
  if (listed) stages.push({ who: 'list', from: named ? listOpenAt : null });
  if (openToAllAt !== 0n || (!named && !listed)) stages.push({ who: 'anyone', from: openToAllAt === 0n ? null : openToAllAt });
  const publicFrom = !named && !listed ? 0n : openToAllAt === 0n ? null : openToAllAt;
  return { stages, ends: expiresAt, publicFrom };
}

/** What the order's rule says to one wallet now. */
export type StageForWallet =
  /** The wallet may take it now. `onlyUntil` is set while it is the named
   *  wallet's turn alone, when the next stage widens it. */
  | { kind: 'openNow'; onlyUntil: bigint | null }
  /** A listed wallet before the list's time. */
  | { kind: 'from'; at: bigint }
  /** Not this wallet, now or later (beyond any open-to-all time). */
  | { kind: 'notThisWallet' };

/**
 * The rule as a fill at `now` would apply it to `wallet` (`onList`: the
 * wallet holds a proof that checks against the order's root). An open-to-all
 * time already reached lets anyone; the named wallet may always take; a
 * listed wallet from the list's time; anyone where no rule is set. The
 * open-to-all time is stated separately by the page, from the order.
 */
export function stageFor(f: TakerFields, wallet: Hex, onList: boolean, now: bigint): StageForWallet {
  if (stageFormProblem(f) !== null) return { kind: 'notThisWallet' };
  const named = !ZERO_ADDRESS.test(f.allowedTaker);
  const listed = !ZERO_ROOT.test(f.takerRoot);
  const listOpenAt = big(f.listOpenAt);
  const openToAllAt = big(f.openToAllAt);
  if (!named && !listed) return { kind: 'openNow', onlyUntil: null };
  if (openToAllAt !== 0n && now >= openToAllAt) return { kind: 'openNow', onlyUntil: null };
  if (named && f.allowedTaker.toLowerCase() === wallet.toLowerCase()) {
    // The named wallet's turn is its own until the list or anyone joins it.
    const next = listed ? listOpenAt : openToAllAt;
    return { kind: 'openNow', onlyUntil: next !== 0n && now < next ? next : null };
  }
  if (listed && onList) {
    if (listOpenAt !== 0n && now < listOpenAt) return { kind: 'from', at: listOpenAt };
    return { kind: 'openNow', onlyUntil: null };
  }
  return { kind: 'notThisWallet' };
}
