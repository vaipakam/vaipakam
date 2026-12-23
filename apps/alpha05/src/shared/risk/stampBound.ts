/**
 * #4475 — the bound a borrower signs on the opening stamp, kept apart from
 * the stamp's read (`openingStamp.ts`) so the message builders that sign it
 * import no ABI.
 */

/** The bound, field for field as the protocol's structs carry it
 *  (`minLiquidationLtvBps`, `maxLiqDiscountBps`). */
export interface StampBound {
  minLiquidationLtvBps: number;
  maxLiqDiscountBps: number;
}

/** The bound that accepts any stamp. Signed where no borrower is bound: a
 *  lender's offer or acceptance, a rental, or collateral with no market
 *  price (which stamps neither figure, so it meets any bound). */
export const NO_STAMP_BOUND: StampBound = { minLiquidationLtvBps: 0, maxLiqDiscountBps: 10_000 };
