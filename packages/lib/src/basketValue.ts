/**
 * @file basketValue.ts
 * @notice The off-chain twin of a basket loan's value rules (#4537 part E):
 *         each leg valued on its own, the basket's borrowing power with the
 *         weakest-leg limit, and its health factor. Design
 *         `docs/DesignsAndPlans/BasketCollateralDesign.md` sections 3.2 and
 *         3.3.
 *
 *         The weakest-leg limit applies tier by tier, from the deepest tier
 *         present down: each tier's legs count at most W / (1 - W) times
 *         what the tiers above it count. So a leg in a lower tier never lifts
 *         the limit on a deeper one, and a leg added below every other adds
 *         at most its own capped value. The other side: a small leg in the
 *         deepest tier holds the limit for every tier below it, so it can
 *         LOWER the basket's borrowing power; {@link BasketValuation} states
 *         how much ({@link BasketValuation.limitLowersBy}) so the app can
 *         show it before the borrower signs.
 *
 *         A basket loan holds two or three ERC-20 legs. Nothing here reads a
 *         chain: the caller supplies each leg's guarded value in the numeraire
 *         (1e18-scaled, as the contracts value) and the leg's own limits, and
 *         this module combines them. A leg whose price is not vouched for is
 *         never read as worth zero; the result says the figure is unknown and
 *         names the legs that make it so.
 *
 * @dev    Rounding follows the contracts' numeraire rule (`LibNumeraireValue`):
 *         collateral legs round DOWN, so every figure here is floored. The
 *         contract side of this rule is built in part A2; its tests and these
 *         must agree on the same figures, and `basketValue.test.ts` holds the
 *         worked figures both are checked against.
 */

/** Basis-point denominator. */
export const BPS = 10_000n;

/** 1e18, the scale of numeraire values and of the health factor. */
export const WAD = 10n ** 18n;

/**
 * @notice The weakest-leg share W: each tier's legs give at most W of what it
 *         and the tiers above it count together, that is at most W / (1 - W)
 *         times what the tiers above count. A bounded setting.
 * @dev    50%, approved by the owner on 2026-12-14, bounded 25% to 75%.
 */
export const WEAKEST_LEG_SHARE_DEFAULT_BPS = 5_000;
export const WEAKEST_LEG_SHARE_MIN_BPS = 2_500;
export const WEAKEST_LEG_SHARE_MAX_BPS = 7_500;

/** The fewest and the most legs a basket holds. */
export const BASKET_MIN_LEGS = 2;
export const BASKET_MAX_LEGS = 3;

/**
 * Whether the price guard vouches for a leg's price now.
 * - `vouched`: a price the guard stands behind.
 * - `unvouched`: a price the guard does not stand behind (stale, disputed,
 *   outside its checks).
 * - `none`: no price at all (for example a retired feed).
 */
export type LegPriceState = 'vouched' | 'unvouched' | 'none';

/** One leg, as the caller read it. */
export interface BasketLegInput {
  /** The leg's ERC-20 asset. */
  asset: string;
  /**
   * The leg's guarded value in the numeraire, 1e18-scaled. Read only when the
   * price is `vouched`; ignored otherwise.
   */
  value: bigint;
  /** Whether the guard vouches for the leg's price. */
  price: LegPriceState;
  /**
   * The leg's liquidity tier, as a rank: a higher number is a deeper tier.
   * Only the order matters (the lowest rank present is the weakest tier).
   */
  tier: number;
  /** The leg's opening cap in basis points (see {@link legOpeningCapBps}). */
  openingCapBps: number;
  /** The leg's tier liquidation line in basis points. */
  liquidationLineBps: number;
}

/** A leg's part of the result. */
export interface BasketLegFigure {
  asset: string;
  /** The leg's tier rank, as given. */
  tier: number;
  /** The leg's value times its opening cap, before the weakest-leg limit. */
  capped: bigint;
  /** The leg's value times its liquidation line. */
  coverable: bigint;
}

/** One tier's part of the borrowing power. */
export interface BasketTierFigure {
  /** The tier rank. */
  tier: number;
  /** The sum of its legs' capped values, before the limit. */
  part: bigint;
  /**
   * What the tier counts: its part, or at most W / (1 - W) times what the
   * tiers above it count, whichever is lower. The deepest tier present
   * counts its whole part.
   */
  counted: bigint;
  /** Whether the limit lowered this tier's count. */
  limited: boolean;
}

/** Why a figure is not stated. */
export type BasketUnknownReason =
  /** A leg's price is not vouched for, or it has none. */
  | 'price-not-vouched'
  /** No debt, so a health factor has no meaning. */
  | 'no-debt';

/** A figure that is either known or unknown with a reason. */
export type Known<T> =
  | { known: true; value: T }
  | { known: false; reason: BasketUnknownReason; legs: string[] };

export interface BasketValuation {
  /** One entry per leg, in the order given. Empty when a price is unknown. */
  legs: BasketLegFigure[];
  /** One entry per tier present, deepest first. */
  tiers: Known<BasketTierFigure[]>;
  /** Every leg's capped value summed, as if there were no weakest-leg limit. */
  uncapped: Known<bigint>;
  /** The borrowing power: the sum of what each tier counts. */
  borrowingPower: Known<bigint>;
  /** Whether the weakest-leg limit lowered the borrowing power. */
  weakestLimitBinds: Known<boolean>;
  /**
   * How much the weakest-leg limit takes off ({@link uncapped} less the
   * borrowing power). The figure the app shows before signing when a small
   * deepest-tier leg holds the limit for the rest.
   */
  limitLowersBy: Known<bigint>;
  /** Sum of each leg's value times its liquidation line (debt not applied). */
  coverable: Known<bigint>;
  /** The health factor, 1e18-scaled: coverable / debt. */
  healthFactor: Known<bigint>;
}

/**
 * @notice A leg's opening cap: the lower of its tier's cap in force and the
 *         lender's own cap for that asset.
 * @param tierCapBps   The tier's cap in force (concentration included), as
 *                     the contract reports it.
 * @param lenderCapBps The lender's own cap; zero means the tier's cap alone.
 */
export function legOpeningCapBps(tierCapBps: number, lenderCapBps: number): number {
  assertBps(tierCapBps, 'tier cap');
  assertBps(lenderCapBps, 'lender cap');
  return lenderCapBps === 0 ? tierCapBps : Math.min(tierCapBps, lenderCapBps);
}

/**
 * @notice Value a basket: each leg on its own, the borrowing power with the
 *         weakest-leg limit, and the health factor.
 * @param legs                  The basket's legs (two or three, distinct
 *                              assets).
 * @param debt                  What the loan owes, in the numeraire,
 *                              1e18-scaled.
 * @param weakestLegShareBps    W, the weakest-leg share in force.
 * @throws when the input breaks a basket's shape (leg count, repeated asset,
 *         a basis-point figure out of range, a negative value or debt).
 */
export function valueBasket(
  legs: readonly BasketLegInput[],
  debt: bigint,
  weakestLegShareBps: number = WEAKEST_LEG_SHARE_DEFAULT_BPS,
): BasketValuation {
  if (legs.length < BASKET_MIN_LEGS || legs.length > BASKET_MAX_LEGS) {
    throw new RangeError(`a basket holds ${BASKET_MIN_LEGS} to ${BASKET_MAX_LEGS} legs, not ${legs.length}`);
  }
  if (
    !Number.isInteger(weakestLegShareBps) ||
    weakestLegShareBps < WEAKEST_LEG_SHARE_MIN_BPS ||
    weakestLegShareBps > WEAKEST_LEG_SHARE_MAX_BPS
  ) {
    throw new RangeError(
      `the weakest-leg share must be ${WEAKEST_LEG_SHARE_MIN_BPS} to ${WEAKEST_LEG_SHARE_MAX_BPS} bps, not ${weakestLegShareBps}`,
    );
  }
  if (debt < 0n) throw new RangeError('debt is negative');
  const seen = new Set<string>();
  for (const leg of legs) {
    const key = leg.asset.toLowerCase();
    if (seen.has(key)) throw new RangeError(`asset ${leg.asset} is in the basket twice`);
    seen.add(key);
    assertBps(leg.openingCapBps, 'opening cap');
    assertBps(leg.liquidationLineBps, 'liquidation line');
    if (!Number.isInteger(leg.tier)) throw new RangeError(`tier of ${leg.asset} is not a whole number`);
    if (leg.price === 'vouched' && leg.value < 0n) throw new RangeError(`value of ${leg.asset} is negative`);
  }

  const unpriced = legs.filter((l) => l.price !== 'vouched').map((l) => l.asset);
  if (unpriced.length > 0) {
    // Section 3.3: a leg is never read as worth zero. Every figure is unknown
    // while any leg's price is not vouched for.
    const unknown = { known: false as const, reason: 'price-not-vouched' as const, legs: unpriced };
    return {
      legs: [],
      tiers: unknown,
      uncapped: unknown,
      borrowingPower: unknown,
      weakestLimitBinds: unknown,
      limitLowersBy: unknown,
      coverable: unknown,
      healthFactor: unknown,
    };
  }

  const figures: BasketLegFigure[] = legs.map((l) => ({
    asset: l.asset,
    tier: l.tier,
    capped: (l.value * BigInt(l.openingCapBps)) / BPS,
    coverable: (l.value * BigInt(l.liquidationLineBps)) / BPS,
  }));

  // Each tier's part, deepest (highest rank) first.
  const parts = new Map<number, bigint>();
  let coverable = 0n;
  let uncapped = 0n;
  for (const f of figures) {
    parts.set(f.tier, (parts.get(f.tier) ?? 0n) + f.capped);
    coverable += f.coverable;
    uncapped += f.capped;
  }
  const W = BigInt(weakestLegShareBps);
  const tiers: BasketTierFigure[] = [];
  // What the tiers above the one being read count, together.
  let above = 0n;
  for (const tier of [...parts.keys()].sort((a, b) => b - a)) {
    const part = parts.get(tier)!;
    // The deepest tier counts whole; each one below it counts at most
    // W / (1 - W) times what the tiers above count (floored, as the
    // contracts round a collateral figure).
    const room = tiers.length === 0 ? part : (above * W) / (BPS - W);
    const counted = part < room ? part : room;
    tiers.push({ tier, part, counted, limited: counted < part });
    above += counted;
  }
  const borrowingPower = above;
  const binds = tiers.some((t) => t.limited);

  return {
    legs: figures,
    tiers: { known: true, value: tiers },
    uncapped: { known: true, value: uncapped },
    borrowingPower: { known: true, value: borrowingPower },
    weakestLimitBinds: { known: true, value: binds },
    limitLowersBy: { known: true, value: uncapped - borrowingPower },
    coverable: { known: true, value: coverable },
    healthFactor:
      debt === 0n
        ? { known: false, reason: 'no-debt', legs: [] }
        : { known: true, value: (coverable * WAD) / debt },
  };
}

function assertBps(v: number, what: string): void {
  if (!Number.isInteger(v) || v < 0 || v > Number(BPS)) {
    throw new RangeError(`${what} must be 0 to 10000 bps, not ${v}`);
  }
}
