# Position management in Alpha06

## Token loans

Manage reads the current position owner, effective deadlines and payoff at one block. The quote for a borrower to close the loan can differ from the lender's proceeds. A held payment has its own amount and collection permission. A closed loan's claim and a withdrawal are separate operations.

| Time | Lending position | Borrowing position |
| --- | --- | --- |
| In term | Review terms, held payments and renewal consent. Check eligible early access routes separately. | Review full repayment, permitted partial repayment, interest, collateral addition, conversion, refinancing and automation. |
| Near maturity | Review the renewal limits and pending instructions. Check whether a listing still has enough time. | Show the effective deadline and any upcoming periodic payment separately. A pending refinance does not close the current loan. |
| After maturity through grace end | Sales and new advances have closed. A held balance can still have its own collection restriction. | Show the current payoff including applicable charges. Full ordinary repayment must confirm by grace end. Other actions need their own checks. |
| After grace | Default eligibility and completed settlement are different states. Read the outcome before presenting a claim. | Ordinary repayment closes. A pending fallback may allow full repayment before the lender claim. Read the fallback state again before confirmation. |

These are conditional capabilities. Manage reads eligibility before presenting the corresponding review. The holder can also specify an individual offer or slot directly.

## Early access checks and execution

Use the deployed lender position token ID, account and requested amount with LenderCashOutFacet.cashOptions. Check deployment support and the holder first. Display a refusal per route. A missing read means availability unknown.

- Sell now transfers the whole outstanding position. The review shows the specified offer or slot, held payment treatment and minimum net vault credit. Check previewSellNow for the selected sources. Eligibility does not establish a buyer.
- List at a price uses EarlyWithdrawalFacet.createLoanSaleOffer. Show expiry, cancellation, minimum duration and conflicts with other instructions. Listing alone does not pay the holder.
- An advance keeps the position and incurs debt. LenderAdvanceFacet.previewAdvance supplies the actual slot terms. Show the repayment obligation, interest through grace, proceeds applied to that obligation and sale restrictions. A ceiling is not a quote.

SaleExitVerdictFacet and LenderAdvanceFacet close these new routes at maturity. LoanClockFacet.getLoanDeadlines incorporates pause credit and outage adjustments. AutoLifecycleFacet and LibAutoExtend define a renewal window starting up to three days before effective maturity, no earlier than one day after start, through grace end. Both consents, limits and execution checks apply. A deadline alone does not prove renewal. RepayFacet, RepayPeriodicFacet, RefinanceFacet and DefaultedFacet check their own time and status conditions. A missing deployment capability disables that action. Test boundary seconds, ownership changes, stale quotes, unavailable buyers and conflicting instructions on a local fork.

## Implementation design for token loans

Manage opens with one current position, the selected network and a block-stamped timeline. Re-read the position NFT holder and clock. A read failure is distinct from a refusal. Existing orders, grouped payments, automation, repayment by conversion and refinancing retain their own checks. No standing permission is created by Manage.

| State | Borrower | Lender | Shared rules |
| --- | --- | --- | --- |
| Active before maturity | Full or permitted partial repayment, interest, add collateral, conversion, refinance and standing instructions | Sell to a specified offer or consenting slot, list and cancel, take or repay an advance, collect held funds | A sale is whole. Amounts and a consent to list are reviewed separately. A buyer or slot is never inferred from a rate. |
| Renewal window and grace | Review payment and extension terms | Review renewal and held funds | Check extensionPlan for this caller. An extension executes both sides’ existing instructions and may charge the borrower. New sales and advances close at maturity. |
| Active past effective grace | Ordinary repayments closed | No new sale | Read default eligibility separately. Forced swaps require an independently verified execution route. Use the registered test adapter for quoted sales. A zero plan follows the documented no-sale path only if simulation succeeds. |
| Fallback pending | Full cure or add collateral if admitted. A top-up can remain pledged without curing. | Claim against the recorded split. A matching route can change settlement. | Read the live finish date. When finishable, either party can finish in kind. This ends cure and retry opportunities. Claims follow separately. |
| Closed | Claim recorded collateral and surplus | Claim proceeds after earlier entitlements | Pay the current position holder’s vault. Distinguish an already settled loan from a pending claim. |

Every new write uses an explicit review, wallet and chain guards, fresh holder and state checks, simulation, receipt and refresh. Show the user a changed quote before a new signature. Chain execution can still differ. Listing bounds and sale/advance minimums are contract arguments. Extension and fallback settlement use the protocol's live state at confirmation and cannot lock a preview.

References in docs/FunctionalSpecs/ProjectDetailsREADME.md include Loan Closure & Repayment, Liquidation and Default, Dated fallback completion and Lender cash access and current position worth. See also BorrowingOperations.md and KeeperOperations.md. This scope covers the ERC-20 Manage dialog. NFT rental returns and NFT collateral auctions have separate settlement rules.

## Buyer search and sale permissions

1. Find buyers on request. Use a bounded network snapshot of active offers and funded slots, with a continuation for larger books. Only a positive contract simulation can show proceeds. Missing data and a refusal are different.
2. Select up to eight alternatives. Show each quote in descending order of vault credit, with a common minimum and a held-payment ceiling. One transaction tries them in order, and the first successful buyer takes the whole position. Never lower the reviewed minimum when refreshing.
3. A standing instruction is a separate permission. Show the eligible caller, source, percentage of remaining principal, start and end, expiry on transfer, and how clearing competes with execution. Never set it by default.
4. NFT collateral and rentals have separate management cards. Resolve the current holder on chain, show the asset and effective deadlines, distinguish the renter's use from ownership, and separate return, payment, default and claim. Simulate using the connected account before submitting.
