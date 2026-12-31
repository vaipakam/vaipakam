# Loan settlement and price availability

## Which actions remain open

A token loan can be repaid in full after grace until default or another
close succeeds. Warn that default can win the race. After grace, part
repayment is available only during the protocol's price wait, including
a running last sale while the collateral remains. Check the live answer
again before signing. An overdue loan keeps its collateral. A borrower
cannot take excess back after due or while a due interest payment is short.

A cash part payment needs no price. A part payment from collateral must
leave health at least as high as before, counting outstanding interest
and late fees. This comparison also governs baskets. An offset pays the
exiting lender on the same basis as an early close.

## Restoration or close

The protocol states the required action, amount and reason before a sale.
Below a health factor of one and at or above 0.95, a sale normally restores
health to 1.05 and keeps the loan open. Verify the result or undo the sale.
Close instead below 0.95, after grace, for very small debt, or where
restoration is impossible or would leave too little debt. The caller
cannot choose a fraction. A discounted full payoff is available only for
a close. This decision covers individual, basket, split-route and matched
settlements. An explicit match names two or three compatible loans.

Treat all routes for a single collateral asset as one attempt. If all
fail or the token cannot leave its vault, undo that asset's attempt and
record the failure. In a basket, book the proceeds of earlier successful
legs, undo only the failing leg and stop before any later legs. Unsold
collateral stays reserved. If collateral cannot follow a transferred
position, settle from the vault where it remains for the current holder.
Fallback entry verifies the reservation in place and transfers nothing.

A subsequent failure
can open eligible in-kind fallback after ten minutes of usable time.
Subtract pause time and sequencer downtime including recovery independently.
Overlapping time may therefore be deducted twice for both the opening
wait and expiry of old failure evidence. Use the reported opening time.
Added collateral
or a partial liquidation clears the history only when health is at least
one and grace has not ended. A failed
restoration does not authorize an in-kind close while the loan remains
in the restoration band within grace. A lender who brings routes to a
claim must complete the sale or leave the claim intact. Successful sales
use the ordinary proceeds split.

## Waiting for a price and the last sale

Priced or unpriced status is agreed at opening. An agreed unpriced loan
settles in kind. For a priced loan, missing or distrusted prices and unread
decimals hold ordinary default, liquidation and automatic grace listing.
Identify the affected asset, including any basket leg or the lending asset.
A price refusal is distinct from an unsuccessful attempt to sell.

Anyone may report a silent primary source. Confirmation requires
unbroken silence through the applicable wait and a fresh check. A
response clears the silence record. A pending record prevents advances.
Under [canonical price rules](../CanonicalSpec/price.md), only a
confirmed end of the source permits the guarded last resort for a
priced loan. A guardian stop never counts as silence or toward any
last resort. Recheck before starting, buying or finishing in kind.
Recovery stops the sale and its associated in-kind finish.

The broader 180-day observation route in the
[December 30 note](../ReleaseNotes/ReleaseNotes-2026-12-30.md),
including stopped prices, awaits owner reconciliation with PRC-016,
PRC-215 and PRC-354. Elapsed time without a usable price alone cannot
authorize disposal of collateral.

After grace and confirmation, anyone can start a falling-price sale.
The starting price is roughly four thousand times the opening amount,
independent of later part payments. It reaches four times debt a third
of the way through and falls to the debt at the end. The buyer pays in
full and receives the collateral atomically. The treasury receives its
interest share, lenders receive what is owed and borrower surplus is held
for collection. With no buyer the lender side takes the collateral and
the treasury receives none of that in-kind transfer.

For a basket, sell the priced legs through ordinary default if they cover
the debt and return the rest to the borrower. Otherwise offer the entire
basket together. If unsold, sell the priced legs for the lender and
deliver the remaining legs to that side in kind.

## NFT grace sale

Where enabled, the automatic NFT sale falls from a high opening price to
the buffered debt by grace end, excluding paused and sequencer downtime.
Direct purchase, marketplace orders and qualifying bids share the price.
A refused marketplace listing leaves direct purchase available. A cheaper
borrower listing stays until the price reaches it. The borrower may opt
out or repay. Surplus belongs to the borrower. An unsold NFT passes to the
lender side after grace. The switch starts off on mainnets and app and
keeper availability must be established separately.
