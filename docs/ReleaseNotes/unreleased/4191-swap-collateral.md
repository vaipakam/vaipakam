## Cash-out — swap the collateral of an open loan

A borrower can now swap the whole collateral of an open loan for another
token in one step, without repaying and borrowing again. The swap sells the
whole collateral through the usual swap routes, keeps the output in the same
vault under the loan's lien, and the loan carries on as the same record with
the same lender, principal, rate and due date. There is no opening fee and no
platform fee; the borrower bears what the route costs, and the sale must
reach at least the higher of the borrower's own minimum and the oracle's
expected output less the swap-to-repay slippage cap.

The lender agrees in advance, never in the moment. The lender position's
current holder turns on a swap-in consent on their Auto-lend slot for the
lending asset and the new collateral. The loan must then meet that slot's
terms as if it were opened now: its rate, its term, its lifecycle settings,
the calm-price check and, after the swap, the slot's loan-to-value ceiling.
The consent waits the same settling time as the slot's terms, and setting the
slot again or cancelling it clears the consent. No money leaves the slot's
lending balance. A loan that an Auto-lend slot holds moves to the consenting
slot with the swap, so it counts toward that slot's amount and exposure
limits, and it must fit them; a loan no slot holds stays held by none.

After the swap the loan is checked as a new loan on the new collateral: its
collateral stamps (the liquidation threshold, the opening cap, the
concentration level and the discounted-liquidation tier) are taken again by
the same rule origination uses, now shared in one library, and the loan must
pass the opening check. A swap is therefore no rescue for a weak loan: the
holder adds collateral first. If anything fails, the whole call reverts, the
sale with it.

A swap is refused while the loan counts in a borrowing (take it out first),
is past its due date or owes interest for an ended period, is under another
open step (an offset offer, a sale listing of either side, a commit or a
refinance request), has an advance open on its lender side, or when the new
asset is not a liquid token. A preview states the expected output, the
least accepted, the loan-to-value and health factor after, the opening cap,
the slot's ceiling and the first refusal, by running the step itself and
unwinding it.

The step lives on two new facets, the swap and its rules, refreshed
together. The loan's collateral asset now has one writer, shared with the
collateral amount, and a swap moves the loan's pair-keyed records (the
internal-match candidates and the market ledger) to the new pair. The
indexer updates the loan's collateral asset and amount, and the activity
statement shows the sale and the purchase and names the new asset on every
later row of the loan. A lender inbox notice for a swap is a follow-up.

Closes #4191
