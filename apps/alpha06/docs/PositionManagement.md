# Position management in Alpha06

## Token loans

Manage reads the current position owner, effective deadlines and payoff at one block. The quote for a borrower to close the loan can differ from the lender's proceeds. A held payment has its own amount and collection permission. A closed loan's claim and a withdrawal are separate operations.

| Time | Lending position | Borrowing position |
| --- | --- | --- |
| In term | Review terms, held payments and renewal consent. Check eligible early access routes separately. | Review full repayment, permitted partial repayment, interest, collateral addition, conversion, refinancing and automation. |
| Near maturity | Review the renewal limits and pending instructions. Check whether a listing still has enough time. | Show the effective deadline and any upcoming periodic payment separately. A pending refinance does not close the current loan. |
| After maturity through grace end | Sales and new advances have closed. A held balance can still have its own collection restriction. | Show the current payoff including applicable charges. Full ordinary repayment must confirm by grace end. Other actions need their own checks. |
| After grace | Default eligibility and completed settlement are different states. Read the outcome before presenting a claim. | Ordinary repayment closes. A pending fallback may allow full repayment before the lender claim. Read the fallback state again before confirmation. |

These are conditional capabilities. Alpha06 does not expose every contract action. This change adds read-only lender options, the deadline display and separates the borrower payoff quote from lender balances. It does not enable new transfers.

## Read-only checks and follow-up for execution

Use the deployed lender position token ID, account and requested amount with LenderCashOutFacet.cashOptions. Check deployment support and the holder first. Display a refusal per route. A missing read means availability unknown.

- Sell now transfers the whole outstanding position. Show each eligible buy offer or slot, price, fees, held payment treatment, minimum proceeds, expiry and net vault credit. Check previewSellNow for the selected sources. Eligibility does not establish a buyer.
- List at a price uses EarlyWithdrawalFacet.createLoanSaleOffer. Show expiry, cancellation, minimum duration and conflicts with other instructions. Listing alone does not pay the holder.
- An advance keeps the position and incurs debt. LenderAdvanceFacet.previewAdvance supplies the actual slot terms. Show the repayment obligation, interest through grace, proceeds applied to that obligation and sale restrictions. A ceiling is not a quote.

SaleExitVerdictFacet and LenderAdvanceFacet close these new routes at maturity. LoanClockFacet.getLoanDeadlines incorporates pause credit and outage adjustments. AutoLifecycleFacet and LibAutoExtend define a renewal window starting up to three days before effective maturity, no earlier than one day after start, through grace end. Both consents, limits and execution checks apply. A deadline alone does not prove renewal. RepayFacet, RepayPeriodicFacet, RefinanceFacet and DefaultedFacet check their own time and status conditions. Check current deployment support, preview and simulate before adding any of these actions. Test boundary seconds, ownership changes, stale quotes, unavailable buyers and conflicting instructions on a local fork.
