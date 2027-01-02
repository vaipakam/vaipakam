/**
 * Which VPFI fee-discount tier applies to a wallet and why, from the
 * protocol's own answers (`getEffectiveDiscount`, `explainTier`): never
 * worked out from a balance. One model for both apps.
 */

/** Which holding rule keeps the tier below the tier the counted VPFI alone
 *  would give, in the protocol's own order (its `TierLimit`). */
export type TierLimit = 'none' | 'no-holding' | 'too-young' | 'average' | 'lookback-dip' | 'mirror';
const LIMITS: readonly TierLimit[] = ['none', 'no-holding', 'too-young', 'average', 'lookback-dip', 'mirror'];

/** The protocol's explanation of the wallet's tier (`explainTier`). On a
 *  network other than VPFI's home only `effective` and `heldBy` ('mirror')
 *  carry meaning. */
export interface TierExplanation {
  canonical: boolean;
  /** VPFI counted toward the tier now, and the tier it alone reaches. */
  counted: bigint;
  countedTier: number;
  /** When the current holding began (0: no current holding), and when its
   *  minimum holding period ends. */
  holdingSince: number;
  minHoldingEnds: number;
  /** The weighted average over the window, and its tier. */
  average: bigint;
  averageTier: number;
  /** The lowest tier over the look-back. */
  lookbackTier: number;
  /** The tier and capped discount that apply with the consent on. */
  effective: { tier: number; bps: bigint };
  /** The rule holding it down, or 'none'; null for a value this app does
   *  not know (then no rule is named). */
  heldBy: TierLimit | null;
}

/** `explainTier`'s answer as the contract returns it. */
export type RawExplanation = {
  canonical: boolean;
  countedBalance: bigint;
  balanceTier: number;
  stakeStartSec: number;
  minHoldingEndsSec: number;
  twa: bigint;
  rawTier: number;
  lookbackTier: number;
  effTier: number;
  effBps: number;
  heldBy: number;
};

export function explanationOf(r: RawExplanation): TierExplanation {
  return {
    canonical: r.canonical,
    counted: r.countedBalance,
    countedTier: Number(r.balanceTier),
    holdingSince: Number(r.stakeStartSec),
    minHoldingEnds: Number(r.minHoldingEndsSec),
    average: r.twa,
    averageTier: Number(r.rawTier),
    lookbackTier: Number(r.lookbackTier),
    effective: { tier: Number(r.effTier), bps: BigInt(r.effBps) },
    heldBy: LIMITS[Number(r.heldBy)] ?? null,
  };
}

/** The rule holding a tier down, with the figures its sentence names. */
export type HeldBy =
  | { by: 'no-holding' }
  | { by: 'too-young'; since: number; ends: number }
  | { by: 'average'; averageTier: number }
  | { by: 'lookback-dip'; lookbackTier: number }
  | { by: 'unnamed' };

/** What the tier card says, in order of what decides it. */
export type TierState =
  | { kind: 'unread' }
  /** `would`: the tier that would apply with the consent on (tier 0 when
   *  none would), or null when the explanation could not be read. */
  | { kind: 'consent-off'; would: { tier: number; bps: bigint } | null }
  | { kind: 'copy'; tier: number; bps: bigint }
  | { kind: 'held-down'; tier: number; bps: bigint; counted: number; held: HeldBy }
  | { kind: 'applies'; tier: number; bps: bigint; explained: boolean };

/** What a tier card is worked out from; null = not read. */
export interface TierFacts {
  consent: boolean | null;
  /** Whether this network is VPFI's home, where the rules are evaluated. */
  home: boolean | null;
  /** The tier and discount the protocol applies to a fee now. */
  effective: { tier: number; bps: bigint } | null;
  explain: TierExplanation | null;
}

function heldBy(e: TierExplanation): HeldBy {
  switch (e.heldBy) {
    case 'no-holding':
      return { by: 'no-holding' };
    case 'too-young':
      return { by: 'too-young', since: e.holdingSince, ends: e.minHoldingEnds };
    case 'average':
      return { by: 'average', averageTier: e.averageTier };
    case 'lookback-dip':
      return { by: 'lookback-dip', lookbackTier: e.lookbackTier };
    default:
      return { by: 'unnamed' };
  }
}

export function tierState(card: TierFacts): TierState {
  const e = card.explain;
  if (card.consent === false) return { kind: 'consent-off', would: e === null ? null : e.effective };
  if (card.consent === null || card.home === null || card.effective === null) return { kind: 'unread' };
  const { tier, bps } = card.effective;
  if (!card.home) return { kind: 'copy', tier, bps };
  // The explanation is the protocol's own: it names a rule exactly when the
  // tier it resolves is below the counted VPFI's. It is only used when it
  // resolves the same tier the fee path applies.
  if (e === null || !e.canonical || e.effective.tier !== tier) return { kind: 'applies', tier, bps, explained: false };
  if (e.countedTier > tier) return { kind: 'held-down', tier, bps, counted: e.countedTier, held: heldBy(e) };
  return { kind: 'applies', tier, bps, explained: true };
}
