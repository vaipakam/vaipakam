## Basket loans: in-kind close-outs off-chain (#4537 C4)

When a basket loan is liquidated or defaulted and one of its collateral
assets finds no sale route, the chain now closes it out in kind: what the
earlier sales raised stands, and the rest of the debt is split over what is
left of every asset. The indexer now reads that close-out. The loan is
marked defaulted on the split itself as well as on the liquidation or default
announced beside it, its listing and sale intent are tidied, and its
collateral record is read again.

After the split, only the lender side's slices are left in that record. They
stay in the borrower's vault under the loan's lien until the lender position
holder claims them. Each slice that moves to the holder's vault updates the
record again, so a slice no longer shows as waiting once it has gone.

The statement shows the two moves the close-out makes: each asset's
protocol share leaving the borrower side, and each lender slice leaving the
borrower side and reaching the lender holder's vault, with a short arrival
said on the row. The split itself, the asset that found no buyer, and a slice
whose token refused the move are recorded but are not money rows.

Both parties are told once, by the liquidation or default the split rides in.
The slice hand-over is the lender holder's own claim, so it shows on the
Activity page rather than in the inbox. The app and the alpha app label all
six new events, in every language. A slice waiting for the claim is always
called collateral owed to the lender's side, never the borrower's collateral.
