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
 *         must agree on the same figures, and `basketValue.test.ts` holds the
 *         worked figures both are checked against.
 */

/** Basis-point denominator. */
export const BPS = 10_000n;

/** 1e18, the scale of numeraire values and of the health factor. */
export const WAD = 10n ** 18n;

/**
 * @notice The weakest-leg share W: the most of a basket's borrowing power the
 *         legs in its lowest tier may give. A bounded setting.
 * @dev    Default 50% (proposed in the design, for the owner to confirm),
 *         bounded 25% to 75%.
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
  /** The leg's value times its opening cap, before the weakest-leg limit. */
  capped: bigint;
  /** The leg's value times its liquidation line. */
  coverable: bigint;
  /** Whether this leg is in the weakest tier present. */
  weakest: boolean;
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
  /** The strong legs' part of the borrowing power (S). */
  strong: Known<bigint>;
  /** The weakest tier's part before the limit (T). */
  weakest: Known<bigint>;
  /** The borrowing power, S + min(T, W / (1 - W) x S); all legs if one tier. */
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
      strong: unknown,
      weakest: unknown,
      borrowingPower: unknown,
      weakestLimitBinds: unknown,
      coverable: unknown,
      healthFactor: unknown,
    };
  }

  const weakestTier = Math.min(...legs.map((l) => l.tier));
  const oneTier = legs.every((l) => l.tier === weakestTier);
  const figures: BasketLegFigure[] = legs.map((l) => ({
    asset: l.asset,
    capped: (l.value * BigInt(l.openingCapBps)) / BPS,
    coverable: (l.value * BigInt(l.liquidationLineBps)) / BPS,
    weakest: !oneTier && l.tier === weakestTier,
  }));

  let strong = 0n;
  let weakest = 0n;
  let coverable = 0n;
  for (const f of figures) {
    if (f.weakest) weakest += f.capped;
    else strong += f.capped;
    coverable += f.coverable;
  }

  let borrowingPower: bigint;
  let binds = false;
  if (oneTier) {
    // Every leg in one tier: the limit does not bind. All the legs count as
    // strong (T = 0), so S is the whole sum.
    borrowingPower = strong;
  } else {
    const W = BigInt(weakestLegShareBps);
    const room = (strong * W) / (BPS - W);
    binds = weakest > room;
    borrowingPower = strong + (binds ? room : weakest);
  }

  return {
    legs: figures,
    strong: { known: true, value: strong },
    weakest: { known: true, value: weakest },
    borrowingPower: { known: true, value: borrowingPower },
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
