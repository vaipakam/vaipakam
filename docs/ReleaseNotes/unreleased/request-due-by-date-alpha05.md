## Borrow request due by a date (alpha05 bridge)

A borrower posting their own request in alpha05 can now pick a date instead of a term. The protocol still stores a term in whole days counted from when a lender takes the request, so the app turns the date into two stored figures: the term is the whole days left to the end of that date, and the request's expiry is the end of the date less that term. A lender cannot take the request at or after its expiry, so every part taken is due on or before the date, plus any time the protocol is paused. Both figures are fixed from the chain's clock when the review opens, as every expiry already was.

The limitation is stated on the screen rather than hidden. Because the expiry falls within a day of posting, a part not taken by then lapses, and the rest has to be posted again, with one day fewer, after its own review. On the creator's own lapsed request that was posted by date, the offer page now offers to post the rest for the same date: it fills the borrow form with the amount not taken, collateral at the request's own ratio, and the same rate and terms, and nothing is posted until the borrower reviews it.

The date is the reader's local calendar day, the same rule the instant borrow and Auto-lend dates use. A date with less than a whole day left, or one past the longest term open on the network, is refused by name rather than given a different term. No contract changes.

A request due by a date is not offered the "take an open offer now" shortcut, because a direct take runs for the offer's own term and nothing on that route holds it to the date. Posting the rest keeps the amount range and smallest part a request allowed. A request is recognised as posted by date from any time zone; when the reader's zone differs from the poster's, the rest is due by the last day in the reader's zone that ends before the original cutoff, and the page says so.

This is a bridge until the contract change that sets the term at each fill lands; it advances #4734.

> Caveat: a request posted by date stays open for at most a day; the rest must be posted again each day until the date.
