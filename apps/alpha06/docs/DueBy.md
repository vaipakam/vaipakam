# Alpha06 • Due by

## Product decision

For a borrower posting an ERC-20 request, show **Due by** first. Keep **Due on** for funding today and **Fixed term** for a duration starting at funding. Keep existing drafts and signed terms unchanged. Reuse the UTC calendar and show the exact cutoff and local equivalent during review. For a date-only choice, propose 23:59:59 UTC on the selected date. This is an interface convention for review, not a contract requirement. Keep “Borrow until at least” as a separate search filter. An exact shared repayment time cannot be promised.

Example with a 30 December 23:59:59 UTC deadline

| Filled at UTC | Whole days | Scheduled due UTC |
| --- | --- | --- |
| 23 December 10:00 | 7 | 30 December 10:00 |
| 24 December 16:00 | 6 | 30 December 16:00 |

The earliest actual loan deadline drives a borrowing reminder. Grace follows each actual maturity. A network pause can extend the timeline. Display each loan's lender, APR, amount, term and deadline separately.

## One order book per market

Keep dated requests and fixed terms together. The borrower enters one request. Show matching amounts for the selected date and nearby dates from a single snapshot. Do not add amounts across alternative dates, double count a lender balance across slots, or mix networks. Label Auto-lend estimates separately. Never post duplicate requests to reach more lenders. Keep exact costs and terms per loan visible.

Wave 9 resolves the term before matching. A seven-day exact lender can match when seven days remain and may drop out when six remain. A shorter request can match a longer lender term if both use time-based interest, or if both use full-term interest and the lender explicitly accepts shorter terms. Respect every other eligibility check. Include compatible Auto-lend slots within their limits. Confirm with protocol previews before signing. See LibOfferMatch._durationsAgree and OfferMatchIntentFacet.

For lenders, surface the existing “This term or shorter” option when applicable. Require explicit consent. Preview the actual interest for the shorter term. Keep different interest modes distinct. Direct taking of an existing fixed offer must keep its signed terms.

Suggested borrower copy

- **Due by** — Each loan uses the whole days left when it starts. Your loans can have different repayment times.
- **Fixed term** — Each loan runs for the same number of days from funding. Later fills have later due dates.
- **Market comparison** — Show compatible amounts by date, the time checked and any missing sources. Show why amounts differ when the reason is known. Never imply that the quoted amount will fill.

Track whether compatible amounts change with the selection using test fixtures. Do not assume one choice always offers more funding. Test that the same funds never appear twice in a total, fixed and dated requests at the same resolved term are matched identically, and a change of day updates every view.

## Alternatives considered

Removing fixed terms would change existing lender and borrower choices. Separate books would hide compatible offers. Changing the calendar helper globally would also change continuous lending and fixed-term planning. A date-only search can share a book without changing those contracts.

## Recommendation

Keep one book and one date selection. Use the shared protocol clock for dated terms, and compare against the calendar selection before displaying any capacity.

## Root check

The shared rule for a dated request is LibDueBy.term, exposed to the app by @vaipakam/lib/dueBy. It already resolves fractional clocks and term boundaries. The host for comparing the selected date with the book is Depth. The calendar and a dated contract order have different inputs. planning.termDays counts calendar days and has no signed deadline or fill timestamp. Changing it globally would alter unrelated calendar users and would lose the precise cutoff of an arbitrary signed order.

| Consumers found in Alpha06 | Verdict |
| --- | --- |
| planning.termDays → Markets → Trade and Depth → useCapacity | Keep existing date selection and exact-day Auto-lend query. Depth passes its days to DateSources. |
| planning.termDays → EndDate and its month picker in Trade and Auto | Keep existing calendar bounds and fixed-term drafts. |
| planning.termDays → Auto maximum and planning.lendingWindow → Auto | Keep the existing latest maturity limit and continuous rule. |
| Depth → DateSources → comparisonTerm → offerTermView | New read-only consumer. Convert the calendar date to UTC end of day here. Suppress the comparison if its term differs from the book, including a stale render at midnight. tests/termComparison.test.ts covers that boundary. |
| DateSources → postedLenders, shorterConsent and forTerm | Compare the same posted rows at two terms. Only the current term can use the book estimate. No change to the direct take or instant loan. |
| model, protocol, marketChanges, accountFilters, holders and Portfolio | Keep dated restrictions now. Later resolve real dated rows at a block before exposing them, including their status and cancellation. |
| Trade, calendar, instant and loan confirmation | Existing signing, matching and receipts continue unchanged. Later dated review and acceptance need the actual deadline and block clock, with the checks below. |

## Implementation sequence

1. **Read and classify.** Use the installed @vaipakam/lib/dueBy helpers with the chain block timestamp. Keep missing dates distinct from zero. Fetch missing borrower detail at a consistent block. Show open and expired orders in Portfolio, including cancellation. Do not infer a term from an unread date. Preserve basket exclusions. Keep execution disabled until review and signing support land.
2. **Display and compare.** In Markets, Activity, order book and route previews, use the resolved term for every amount, rate filter, interest schedule, fee and grouping. Refresh at termChangesAt and on tab resume. Distinguish unknown, expired and currently eligible. Never use stored duration on dated rows.
3. **Borrower request.** On supported deployments only, post durationDays 0, the chosen dueBy and a positive expiresAt at or before dueBy minus 86,400 seconds. Check minimum offer age, expiry, network term limits and liquidation bounds. Opening checks must never prevent repayment, claim or withdrawal. Lender offers, rentals, refinancing and handovers do not get this option. Keep private signed requests separate until their review and signing path is tested.
4. **Lender acceptance.** Show “If filled now”, the current whole days, estimated maturity, next term change and request expiry. Pin the exact reviewed date and days. Re-read before signing and before sending. Refuse stale review, including OfferTermsMismatch(9), and request a fresh review without automatic resubmission. Verify the LoanTermFromDueBy event and read the actual loan on confirmation.
5. **Reconciliation.** Recompute remaining request terms after each fill. Show each actual deadline and earliest reminder in Portfolio and Activity. Keep network, deployment, account and position identifiers scoped. Do not re-create an expired request with an old date silently.
6. **Release.** Run the six official boundary vectors plus request expiry equality, two fills on different days, cross-boundary signing, unknown data, stale index, mixed fixed and dated requests, wallet cancellation, unsupported paths and unchanged fixed terms. Exercise both roles in both themes at 390 and 1366 on Anvil. Request Codex and protocol review for any changed signing or write path. Confirm deployment and indexer capabilities per network before live testing or enabling the feature.

## References checked

- Wave 9 handover section 4 at vaipakam/vaipakam-messages commit c5db09317cc04f3e99f7706c28290ca4a578b415
- contracts/src/libraries/LibDueBy.sol and contracts/src/facets/OfferAcceptTermsFacet.sol at c28cf3e19
- packages/lib/src/dueBy.ts
- apps/alpha06/src/calendar.ts, Trade.tsx, model.ts, protocol.ts, marketChanges.ts, holders.ts, accountFilters.ts, Portfolio.tsx, instant.ts

The existing “Due on” schedule constrains a fixed term to a same-day funding window. A Due by request instead signs a deadline and zero duration. The duration in a lender acceptance comes from the current block.

## First delivery and data limits

In Markets, choosing a date opens a comparison within the existing order book. Keep the book and the comparison on the same network and token pair. Make the comparison available even if there is already a single match. The existing direct action takes the posted term. A longer lender offer can contribute to a shorter term through matching, without changing that direct action. The heading describes the term today, with a second view of the same snapshot one day shorter. This is a sensitivity check, not a forecast.

The active-offer feed and market ladder serve different purposes. Use each active lender order ID once and its remaining posted amount. Distinguish exact terms, longer time-based offers, and longer full-term offers whose permission is verified. Missing permission is unknown. The public feed omits the shorter-term permission, so use a bounded, user-initiated, read-only check of offer details at one wallet block. Discard checks after a change of wallet, network, order set or date. Report incomplete coverage. A rate limit, minimum size, collateral requirement, consent or subsequent fill may change the amount that can execute. Do not present the term comparison as a quote.

Reuse the existing exact-day Auto-lend endpoint, which allocates each balance once. Show it separately because the service hides owner identities and can include the viewer. Do not reuse that figure for a different day. The order book's APR ladder and the executable instant preview remain authoritative for their own scopes. No new signatures, approvals, switches or changes to order submission in this delivery.

Release gate for later phases — cross-day posting and execution require the deployed Wave 9 interface, the opening eligibility check and review of the final signing paths. Until then preserve existing fixed-term requests and never admit a dated request into a fixed-term execution path.

## Screen review and regression coverage

The baseline at 390 pixels puts the order book below the complete form. A shortcut by the selected borrower date moves focus to the comparison. Edit date returns to the form and keeps the amount. The desktop layout puts the same comparison above the APR rows. Both use the existing help surface. Unknown permissions are shown without counting those longer full-term offers.

The deterministic screen test uses a 7-day selection, 10 for exactly 7 days and 20 for 10 days with time-based interest. Another 50 offered for 6 days joins only the 6-day comparison. Of the full-term offers, 30 matches exactly while the 14-day offer is unverified. The test checks both themes and viewport widths. The Anvil journey uses a real lender post with local test tokens and a controlled index snapshot. It checks the amount, focus flow and absence of wallet writes while comparing.

The comparison is limited to date discovery. It does not calculate a combined executable total, modify consent, or claim the lending balance will still be available. The calendar uses browser UTC for browsing. Contract time remains the source of truth for review and execution.

## Public request implementation

The shared clock resolves each visible request independently. Orders and depth refresh at the next term boundary and on tab return. Wallet reads resolve against a block. Portfolio retains dated requests for inspection and cancellation after expiry. A replacement needs fresh terms.

For public token requests the review checks the network opening status, minimum age and maximum duration. The lender compares the selected request, deadline, expiry and resolved term with the chain before signing. A changed term requires a new review. On confirmation the interface associates the date event with the offer, loan, parties and details emitted by the same deployment. Incomplete evidence leaves the actual maturity unknown. The loan record remains authoritative for later changes.

Private signed orders, basket collateral, rentals and refinancing stay outside this flow. The comparison remains separate from the executable quote. Real network readiness and the final security review are release checks.
