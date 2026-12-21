/**
 * #4537 — what a basket loan's `BasketRepaySettled` (and `BasketLegSold`)
 * `kind` means for the loan, read in one place.
 *
 * The kinds are `LibBasketSale`'s constants: 4 and 5 are the holder's own
 * swap-to-repay (full, partial; C3b), 6 and 7 the exit instruction's close and
 * reduce, run by anyone for the holder (C3c). A close ends the loan as repaid;
 * a partial leaves it open with a lower principal and lower legs. Every
 * reader (the indexer's loan rows, its inbox and its statements) asks this
 * function, so a new kind is added once.
 */

/** `LibBasketSale.KIND_SWAP_TO_REPAY_FULL`. */
export const BASKET_KIND_SWAP_TO_REPAY_FULL = 4;
/** `LibBasketSale.KIND_SWAP_TO_REPAY_PARTIAL`. */
export const BASKET_KIND_SWAP_TO_REPAY_PARTIAL = 5;
/** `LibBasketSale.KIND_EXIT_CLOSE`. */
export const BASKET_KIND_EXIT_CLOSE = 6;
/** `LibBasketSale.KIND_EXIT_REDUCE`. */
export const BASKET_KIND_EXIT_REDUCE = 7;

/** What a `BasketRepaySettled` of this kind does to its loan: `close` (the
 *  loan is repaid), `partial` (the loan stays open, reduced), or `null` for a
 *  kind the contracts do not emit on that event. */
export function basketSettlementForm(kind: unknown): 'close' | 'partial' | null {
  const k = Number(kind);
  if (k === BASKET_KIND_SWAP_TO_REPAY_FULL || k === BASKET_KIND_EXIT_CLOSE) return 'close';
  if (k === BASKET_KIND_SWAP_TO_REPAY_PARTIAL || k === BASKET_KIND_EXIT_REDUCE) return 'partial';
  return null;
}

/** Whether the settlement was the exit instruction's run (anyone may run it
 *  for the holder) rather than the holder's own step. */
export function basketSettlementByInstruction(kind: unknown): boolean {
  const k = Number(kind);
  return k === BASKET_KIND_EXIT_CLOSE || k === BASKET_KIND_EXIT_REDUCE;
}
