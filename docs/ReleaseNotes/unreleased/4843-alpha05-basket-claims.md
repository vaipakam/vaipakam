## alpha05 — collecting a basket loan closed in kind

A basket loan whose collateral could not all be sold at a liquidation or default is closed in kind: what the earlier legs raised pays first, the rest of the debt is split leg by leg, the borrower's part of each leg is held for the borrower's side, and the lender's shares stay recorded under the loan until collected. alpha05's claim flow did not know about either part, so it could not show them, measure them, or collect a share a token had refused.

The lender's review now lists each leg's share after its own payouts, worked out the way the contract does (the leg's record less the rest held for the borrower), read from the chain at the review's block. When the record says shares remain but their amounts cannot be read, the review says so and shows no figure. The borrower's review lists each rest held for that side, and a held rest on its own keeps the borrower's payout open, as the contract's close-out rule does.

Each token moves on its own. If a token refuses the move, the lender's claim still completes, the share stays recorded and the lender position token is kept. The position then stays listed on Claims and on the loan page, also after the loan has settled, and its action becomes "Basket collateral still recorded for you": the retry, `claimBasketSlices`, reviewed and checked with the protocol's dry run first, like any claim. Once no share is left recorded, the position token is burned.

The finish card reads the transaction itself: each share handed over and what arrived in the holder's vault, each share a token refused again (stated as still recorded, to collect later from the loan page), and each held rest released. A reviewed share or rest the transaction recorded nothing for is stated as not done. Claim everything leaves basket loans out and names them as collected on their own, because each leg's outcome needs its own card.

Closes #4843.
