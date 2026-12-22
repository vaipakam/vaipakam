/**
 * @file basketValue.ts
 * @notice The off-chain twin of a basket loan's value rules (#4537 part E):
 *         each leg valued on its own, the basket's borrowing power with the
 *         weakest-leg limit, and its health factor. Design note
 *         `designs/notes/2026-12-14-basket-collateral-design.md` section 3.2
 *         and 3.3.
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
 *         must agree on the same figures: both read the one vector set in
 *         `contracts/test/vectors/basket-value.json`.
 */

/** Basis-point denominator. */
export const BPS = 10_000n;

/** 1e18, the scale of numeraire values and of the health factor. */
export const WAD = 10n ** 18n;

/**
 * @notice The weakest-leg share W: each thinner tier counts at most
 *         W / (1 - W) times what the deeper tiers count. A bounded setting.
 * @dev    Default 50% (owner decision 2026-12-14), bounded 25% to 75%.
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
   * Only the order matters.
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
  /** Its legs' capped values summed, before the limit. */
  part: bigint;
  /** What it counts: its part, or its room if lower. The deepest tier counts whole. */
  counted: bigint;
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
  /** Every leg's capped value summed, with no limit. */
  uncapped: Known<bigint>;
  /**
   * The borrowing power: the deepest tier counts whole, and each thinner tier
   * counts at most W / (1 - W) times what the tiers above it count.
   */
  borrowingPower: Known<bigint>;
  /** Whether the weakest-leg limit lowered the borrowing power. */
  weakestLimitBinds: Known<boolean>;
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
 *         weakest-leg limit applied tier by tier from the deepest down, and
 *         the health factor. The same rule as `LibBasketMath` on the contract
 *         side; both are checked against `contracts/test/vectors/basket-value.json`.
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

  // The tiers present, deepest first, each with its legs' capped values.
  const order = [...new Set(legs.map((l) => l.tier))].sort((a, b) => b - a);
  const tiers: BasketTierFigure[] = order.map((tier) => ({
    tier,
    part: figures.filter((f) => f.tier === tier).reduce((sum, f) => sum + f.capped, 0n),
    counted: 0n,
  }));

  // Tier by tier from the deepest down (LibBasketMath.borrowingPower): the
  // deepest tier counts whole; each thinner tier counts at most
  // W / (1 - W) times what the tiers above it count, floored in wei.
  const W = BigInt(weakestLegShareBps);
  let power = 0n;
  let uncapped = 0n;
  let binds = false;
  tiers.forEach((t, j) => {
    const room = j === 0 ? t.part : (power * W) / (BPS - W);
    t.counted = t.part < room ? t.part : room;
    if (t.counted < t.part) binds = true;
    power += t.counted;
    uncapped += t.part;
  });
  const coverable = figures.reduce((sum, f) => sum + f.coverable, 0n);

  return {
    legs: figures,
    tiers: { known: true, value: tiers },
    uncapped: { known: true, value: uncapped },
    borrowingPower: { known: true, value: power },
    weakestLimitBinds: { known: true, value: binds },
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
