/**
 * #4786 — the one place that decides what a "Borrow now" transaction is made
 * of: which signed orders it fills whole, what is left for `borrowInstant`,
 * and how many loans that part may still open. Every limit the transaction
 * meets is an input here, before anything is chosen, so a plan the review
 * shows is one the protocol can carry out whole:
 *  - the instant market's switch: off, its standing sources are no source at
 *    all, so none can displace a signed order;
 *  - the loans one transaction may open: the market's fill bound (sized by the
 *    network's gas limit) and the most loans one borrowing holds, over the
 *    signed and the instant loans together;
 *  - each maker's free vault balance, shared by all of that maker's orders
 *    ({@link splitSigned});
 *  - the collateral offered, which the signed fills draw first, and what the
 *    wallet holds of it, which is where they draw it from.
 *
 * Both kinds of source are walked once, in the borrower's chosen order
 * (BorrowingDesign §12). The plan is worked out from what the app read; the
 * review asks the protocol, corrects the read by its answer (`learnFrom`) and
 * plans again until the plan expects what the protocol answers.
 */
import { BEST_RATE, estimateOf, replayFills, sourceKey, type BorrowNowTerms, type Candidate, type InstantLimit, type PlannedFill, type ReplayedFill, type SourceChoice, type SourceOrder } from './borrowNow';
import { splitSigned, type Grouping, type SignedSource, type SignedState } from './signedSources';

export interface BorrowMake {
  /** The signed orders filled whole, before the instant borrow. */
  signedFills: SignedSource[];
  grouping: Grouping | null;
  /** The collateral the signed fills take, all of it from the wallet. */
  signedCollateral: bigint;
  /** The standing sources the instant borrow names, in the order it names
   *  them: none while the market is off. */
  sources: Candidate[];
  /** Every fill the plan expects, signed and instant. */
  fills: ReplayedFill[];
  /** The instant borrow's own part of them. */
  instantFills: ReplayedFill[];
  /** What the instant borrow is asked for: the terms less the signed fills. */
  instantTerms: BorrowNowTerms;
  /** The most loans the whole transaction may open. */
  maxLoans: number;
  /** The most of those left for the instant borrow, and the most sources it
   *  may name. */
  instantLimit: InstantLimit;
  /** Whether the instant borrow can add anything: something is still wanted,
   *  with collateral, a source and a place for its loan. */
  instantWanted: boolean;
}

/** The instant market's switch and limits, as read. */
export type MarketConfig = { enabled: boolean } & InstantLimit;

export function planBorrow(t: BorrowNowTerms, signed: SignedState, found: readonly Candidate[], config: MarketConfig, walletHas: bigint | null = null): BorrowMake {
  const standing = config.enabled ? [...found] : [];
  const signedSources = signed.kind === 'read' ? signed.sources : [];
  // Loans that never join one borrowing have no borrowing to overfill.
  const capacity = signed.kind === 'read' && signed.capacity !== null ? signed.capacity : Number.POSITIVE_INFINITY;
  const combined = Math.min(config.maxFills, capacity);
  const split = splitSigned(signedSources, standing, t.amount, t.collateralOffered, combined, { order: t.order, maxSources: config.maxSources, walletHas });
  if (signed.kind !== 'read' || split.signed.length === 0) {
    // The instant borrow alone: the protocol holds it to its own bounds.
    const fills = replayFills(split.sources, t.amount, config.maxFills);
    return {
      signedFills: [],
      grouping: null,
      signedCollateral: 0n,
      sources: split.sources,
      fills,
      instantFills: fills,
      instantTerms: t,
      maxLoans: config.maxFills,
      instantLimit: { maxFills: config.maxFills, maxSources: config.maxSources },
      instantWanted: split.sources.length > 0,
    };
  }
  const room = Math.max(0, combined - split.signed.length);
  return {
    signedFills: split.signed,
    grouping: signed.grouping,
    signedCollateral: split.signedCollateral,
    sources: split.sources,
    fills: split.fills,
    instantFills: replayFills(split.sources, split.restAmount, room),
    instantTerms: { ...t, amount: split.restAmount, collateralOffered: split.restCollateral },
    maxLoans: combined,
    instantLimit: { maxFills: room, maxSources: config.maxSources },
    instantWanted: split.sources.length > 0 && room > 0 && split.restAmount > 0n && split.restCollateral > 0n,
  };
}

/** The collateral the wallet supplies: the signed fills' own, and the part of
 *  the instant borrow's the vault does not cover, when one is sent. */
export function walletNeed(make: Pick<BorrowMake, 'signedCollateral' | 'instantTerms'>, vaultFree: bigint, instantSent: boolean): { instant: bigint; all: bigint } {
  const offered = make.instantTerms.collateralOffered;
  const instant = instantSent && offered > vaultFree ? offered - vaultFree : 0n;
  return { instant, all: make.signedCollateral + instant };
}

/**
 * The sources an instant borrow may name when it shares its transaction with
 * signed fills. The call carries no bound of its own on how many loans it
 * opens beside them, so where the answer to the whole list opens more than
 * `maxFills`, the list is cut to the first `maxFills` that filled. Null when
 * the answer already fits.
 */
export function withinRoom<S>(filled: readonly S[], maxFills: number): S[] | null {
  return filled.length > maxFills ? filled.slice(0, maxFills) : null;
}

/** The plan with no signed order in it. */
export function planInstantAlone(t: BorrowNowTerms, found: readonly Candidate[], config: MarketConfig): BorrowMake {
  return planBorrow(t, { kind: 'off' }, found, config);
}

/** Whether a new plan expects exactly what the protocol already answered for
 *  the last one, so asking again would say nothing new. */
export function alreadyAnswered(next: BorrowMake, last: BorrowMake, answered: readonly PlannedFill[]): boolean {
  const signedIds = (m: BorrowMake) => m.signedFills.map((s) => s.order.orderHash).join();
  if (signedIds(next) !== signedIds(last)) return false;
  const expected = next.instantWanted ? next.instantFills : [];
  return expected.length === answered.length && expected.every((f, i) => sourceKey(f.candidate.source) === sourceKey(answered[i]!.source) && f.amount === answered[i]!.amount);
}

/** The chosen order's plan beside the other order's (BorrowingDesign §12),
 *  each over the whole borrow, signed orders included. */
export function planChoice(make: BorrowMake, t: BorrowNowTerms, otherSpreadBps: bigint, planIn: (t: BorrowNowTerms) => BorrowMake): SourceChoice {
  const other: SourceOrder = t.order.kind === 'best-rate' ? { kind: 'fewest-lenders', spreadBps: otherSpreadBps } : BEST_RATE;
  return { order: t.order, chosen: estimateOf(make.fills), other: { order: other, estimate: estimateOf(planIn({ ...t, order: other }).fills) } };
}
