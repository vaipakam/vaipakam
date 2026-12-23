/**
 * What a read of ONE lending pair covers (#4537).
 *
 * A basket loan, offer or Auto-lend slot takes two or three collateral assets
 * and records the zero address where a pair records its one collateral. Under
 * that key sit baskets with nothing else in common, so it is no pair: a read
 * of one pair refuses it by name, and a scan that groups rows into pairs
 * leaves those rows out. A total over the whole lending asset keeps them.
 */

/** The collateral address every basket records; never a real asset. */
export const BASKET_COLLATERAL = '0x0000000000000000000000000000000000000000';

/** Whether a collateral address names a basket rather than one asset. */
export const isBasketCollateral = (collateral: string): boolean => collateral.toLowerCase() === BASKET_COLLATERAL;

/** The same in SQL, for a scan that groups rows into pairs. */
export const pairCollateralSql = (column: string): string => `${column} <> '${BASKET_COLLATERAL}'`;

/** The refusal of a one-pair read asked for the basket key. */
export const BASKET_NOT_A_PAIR = {
  error: 'basket-not-a-pair',
  reason: 'The zero address stands for baskets, which take two or three collateral assets each; it is not a lending pair.',
} as const;
