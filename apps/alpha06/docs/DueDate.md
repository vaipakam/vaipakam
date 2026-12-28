# One due date for public token requests

Borrowers choose a UTC repayment date. Keep the request available until one day before the end of that date by default. An optional “Funding today only” checkbox shortens availability to the next UTC midnight. Pin that instant when selected. If it passes, require a new choice. Show the actual cutoff in UTC and local time before review.

A June 8 deadline allows a June 1 fill for seven whole days or a June 3 fill for five. Each loan has its own due time. A borrower who needs funds until a particular hour must check the exact maturity. Lenders retain their term limits. Longer availability gives compatible orders more chances to match without guaranteeing a fill or repayment.

## Contract boundaries

- LibDueBy requires a nonzero expiry at least a day before the deadline. Submit durationDays zero and dueBy at 23:59:59 UTC. Review and submission must recheck remaining days and minimum terms age.
- LibOfferMatch and LibIntentTerms still enforce lender constraints. Partial fills concern amount. LibVaipakam's all-or-none can wait and its IOC uses an expiry window. Neither provides immediate fill-or-kill. Good-until-cancelled would violate the deadline rule.
- Preserve existing fixed orders, matching, NFT and refinancing flows. Expired fixed requests can seed a new draft. Expiry stops funding. Cancellation in Portfolio releases remaining collateral.

No change to smart contracts or canonical specifications.
