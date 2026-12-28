# One due date for public token requests

Borrowers choose a UTC repayment date. Keep the request available until one day before the end of that date by default. An optional “Funding today only” checkbox shortens availability to the next UTC midnight. Pin that instant when selected. If it passes, require a new choice. Show the actual cutoff in UTC and local time before review.

A June 8 deadline allows a June 1 fill for seven whole days or a June 3 fill for five. Each loan has its own due time. A borrower who needs funds until a particular hour must check the exact maturity. Lenders retain their term limits. Longer availability gives compatible orders more chances to match without guaranteeing a fill or repayment.

## Contract boundaries

- LibDueBy requires a nonzero expiry at least a day before the deadline. Submit durationDays zero and dueBy at 23:59:59 UTC. Review and submission must recheck remaining days and minimum terms age.
- LibOfferMatch and LibIntentTerms still enforce lender constraints. Partial fills concern amount. LibVaipakam's all-or-none can wait and its IOC uses an expiry window. Neither provides immediate fill-or-kill. Good-until-cancelled would violate the deadline rule.
- Preserve existing fixed orders, matching, NFT and refinancing flows. Expired fixed requests can seed a new draft. Expiry stops funding. Cancellation in Portfolio releases remaining collateral.

No change to smart contracts or canonical specifications.

## Lending against one date

Use the same UTC due date in the market and in Auto-lend. It caps agreed maturity at origination. Grace periods, defaults, pauses and extensions can delay actual repayment. The date never promises cash availability.

- For Auto-lend, use the full window by default. One shared lending balance can serve eligible shorter requests across funding days. LibIntentTerms.fitsLendUntil checks each start plus its term against 23:59:59 UTC. Show the last possible one-day start, existing UTC dates for this token, and the exposure and per-fill limits. Keep optional shorter terms and continuous lending behind an explicit choice. Never enable reinvestment by switching views.
- For a one-time offer, LibDueBy excludes lenders. Use the whole days to the date as the maximum term and expire at the next UTC midnight, exclusively. LibOfferMatch allows shorter compatible borrower terms. Direct acceptance keeps the entire posted term. Seven days of availability with this full term could overshoot the selected date. Keep the date when switching to Auto-lend, with independent amounts, permissions and review.
- Search keeps its term filter. Existing offers, private orders and existing rules retain their original semantics. No permission, rule or balance changes on date selection. Show the cutoff and date again at review. Reject a stale or too-short window before signing.

Reusing a date reduces demand for distinct date slots. It does not combine unrelated accounts, assets, networks or risks. Preserve the neutral presentation required by PLT-020.
