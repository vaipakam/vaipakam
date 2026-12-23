/**
 * Whether a loan with ERC-20 collateral is backed by a basket: several tokens
 * in place of one. The protocol keeps a basket's tokens as their own list and
 * leaves the loan's single collateral address zero (`LibLoanCollateral`), and
 * every step that moves the one collateral refuses such a loan
 * (`BasketNotSupported`). A step on the single collateral asks this before it
 * reads or offers anything about that token.
 */
const ZERO = /^0x0{40}$/i;

export function isBasketCollateral(collateralAsset: string): boolean {
  return ZERO.test(collateralAsset);
}
