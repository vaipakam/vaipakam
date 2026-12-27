# Fixed-rate market discovery

## Recommendation

One market per network and token pair. Let a visitor see the effect of a term before setting a date or connecting a wallet. Show a date, a duration and a posted token amount together. Changing the term should update the existing calendar and order book in place. Preserve the amount, rate, collateral, payment choices and side. Never create another order to reach a different set of lenders.

The goal is to make existing opportunities visible. Display changes cannot create funding or make two incompatible orders match. See [the deadline design](DueBy.md) for the transaction path.

## Root check

The current ticket compares exact dates of direct takes through planning.alternatives. Depth separately compares today and one day shorter through DateSources. A direct take keeps the maker's duration. A matched pair can have a shorter duration. Forcing the two paths through the direct filter hides amounts. Applying flexible matching to a direct take changes the meaning of the review.

Use one read-only comparison in termComparison.ts, hosted in Depth. Retain the calendar state in Markets. The following paths were checked against the current source.

| Path | Decision |
| --- | --- |
| model.quote, marketChanges.checkedQuote, datedOrder.currentOrders → Markets | Keep the active network, pair, remaining amount, posted rate bound and minimum per match. Resolve dated requests at the snapshot clock. Exclude own, duplicate, closed, malformed and unrelated rows. |
| Ticket → Markets → Depth → DateSources | One term explorer for both parties. Compare postings on the opposite side. Select a date explicitly. Clicking a term never copies a rate, requests a signature or changes permission. |
| Ticket → planning.alternatives, matches, routing.allocate → review | Keep the direct fallback in Find matches. Direct APR, size, collateral and repayment checks remain independent. In the posting form remove the second exact-only comparison. |
| EndDate → Trade and Auto | Preserve calendar and common dates. Show no term-editing controls when setting an Auto-lend rule. A comparison must never alter an ongoing instruction. |
| Depth → useCapacity → market/lend-book | Only show the fresh estimate for the selected term with verified switches. Use the balance-counted-once allocation. No extra queries per tile. Never sum it with posted amounts or carry it to a different day. |
| DateSources → shorterConsent | Keep the optional block-pinned read of full-term permission. A missing result stays unchecked. Keep full-term interest separate from the time-based form. |
| protocol, instantPlan, atomicPlan, receipts, Portfolio | No transaction changes. Review each loan's lender, amount, APR, collateral, term and deadline separately. A fresh quote and on-chain checks remain decisive. |

## What the contract allows

- LibDueBy.term counts whole days at fill. A public token request with **Due by** can shrink as time passes. Funding must close at least one day before the deadline. **Due on** is a fixed term with a funding window ending today UTC. **Fixed term** starts at each fill. Find matches uses a minimum borrowing term or maximum lending term. Dates in this comparison assume funding today UTC.
- LibOfferMatch._durationsAgree and _lifecycleTermsAgree require compatible interest modes. Time-based lenders can cover shorter requests. Full-term lenders need explicit shorter-term permission. Partial repayment, prepayment, cadence and other rules still apply. The comparison screens by term, without claiming eligibility.
- LibOfferMatch compares the two minimums and remaining amounts before choosing a fill. Show the number of time-based orders whose size ranges and posted APR limits overlap the draft. Count each independently. Never infer a complete route. All-or-nothing, rate links, current prices, collateral, fee bounds, age and account checks still apply.
- OfferMatchIntentFacet and LibOfferMatch check individual Auto-lend rules, including duration and lend-until. A later estimate can change and may include the viewer. The rules for one lender per loan and factual selection in docs/CanonicalSpec/platform.md govern presentation. There is no guaranteed combined APR or repayment date.

The duration and amount rules are also described in docs/FunctionalSpecs/ProjectDetailsREADME.md under Duration Compatibility and Match Amount and Rate. That duration paragraph describes the exact full-term case. The contract also admits the explicit shorter-term permission. Keep that exception visible only when verified and outside this form’s time-based amounts.

## Screen sequence

1. Before date selection show up to three distinct posted time-based terms, shortest first. With a date, show the selection and nearby posted terms in chronological order. If there is no posting on one side, use the adjacent day within the calendar so even a single offer can be compared. The calendar stays available for every other permitted date. Reuse the same snapshot across alternatives. Each number is independent.
2. Borrowing shows remaining time-based offers at that term or longer. Break the amount into exact and longer contributions. Keep the separate Auto-lend estimate and reveal full-term information on demand. Example with 10 at seven days, 20 at ten and 50 at six gives 30 at seven, 80 at six and 20 at ten. Never add the three.
3. Lending shows time-based requests at or below the chosen term. Split exact and shorter demand. Keep dated and fixed requests in the same view. A seven-day offer can match a six-day request. Direct acceptance still takes the request on its terms.
4. On narrow screens jump from the calendar to the same panel and return to the date field. Keep visible focus after changing a term. Make each date a single keyboard-operable control. Use text as well as colour. Show unavailability separately from zero in a known snapshot.
5. Test both themes, both widths, midnight rollover, own and duplicate rows, earlier and later dates, draft preservation, missing data, inaccessible permissions and a wallet-write counter. Keep fixture evidence separate from local contract tests.

## Alternatives considered

An exact-day-only book conceals longer offers. A date-only contract flow removes useful fixed terms. Sending duplicate requests can lock extra collateral. A single total across alternative dates, still-unchecked orders and Auto-lend can count funds twice. Sorting by the largest amount can look like an endorsement. Keep chronological examples, with the selection rule visible.

## How the screen explains dates

The term selector and the calendar previously sent people to a general explanation of partial fills. The lending comparison used borrower copy. A displayed date alone could mean a deadline, an expected repayment date, a search limit or a duration. The signed fields and matching rules already distinguish these cases.

1. Show the consequence of the selected timing immediately, beside the controls. Keep the funding cutoff and actual term visible in the review.
2. Use the existing information button for a comparison of all three modes. The calendar reuses that explanation for borrowing, and describes the upper or lower bound in search. The order list explains its exact duration filter. The APR grouping dialog describes its effect on the display.
3. The guide adds a worked UTC example. A request posted on June 1 for June 8 has five whole days left when filled on June 3 under Due by. Due on has stopped accepting funds by then. A fixed seven-day term funded on June 3 runs to June 10. Each loan has its own time. The link carries only the public topic slug.

The order comparison, calendar and review use the same help controls. Opening help does not update orders, grant permission, request a wallet connection or change the selected date. A loan's current recorded deadline governs after it opens.

### Funding cutoff and fill explanations

The date selector was translated but its next step used a separate English summary. The cutoff is exclusive and measured in UTC. A local timestamp can fall on another date. Keep both visible, show the selected repayment date separately and derive the approximate remaining time from the same instant used by the form. The selected date and cutoff sent for review stay unchanged.

A disabled partial-fill checkbox can mean the network setting is unknown. Wait for the setting before describing a full fill, unless the user has explicitly chosen one. When available, the pre-selected option explains that each part becomes its own loan. Borrowers also see that funding the minimum can close the request. The linked guide distinguishes partial fills from later repayments.

### What the risk control changes

The order form translated its amount labels but kept its retry control, status messages, slider names and explanations in English. Apply the display language to the draft panel and the shared Auto-lend slider. Store the check result independently of the language and translate it on render. Keep the opening cap, liquidation threshold and required health distinct. The left-to-right display of amounts and symbols keeps comparisons readable in Arabic. No changes to the block, formulas, rounding, consent or signed fields.
