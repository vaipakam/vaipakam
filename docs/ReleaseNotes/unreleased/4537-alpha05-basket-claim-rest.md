## Thread — A borrower's basket claim says what is still held (PR #5309)

A claim on a basket loan moves each collateral asset on its own. If one
asset's token refuses the move, that share stays held for the borrower and the
borrower's position stays open; the rest of the claim still pays.

The alpha05 claim screen now says so before the claim is sent, on the
borrower's side as it already did on the lender's. After the claim, the finish
card names each share that did not move, with its amount and where to collect
it. The loan stays on the Claims page until nothing is held, and a later claim
collects only what is left.

A claim in which every held share is refused moves nothing, and the app says
so and that the shares can be claimed later. The app also says when the asset
to lend cannot be sold easily enough right now for a loan backed by a basket.

Advances #4537.
