## alpha05 — repay any day, and what a short term changes (PR #5166)

A loan's term is its last date, not a wait. Where a loan charges interest by
time, the borrower's screens now say so in one sentence: repay any day before
the due date, and pay interest only up to the moment you repay.

The loan's own page tells its borrower what repaying in full costs now, split
into the principal and what comes on top. The figure is the protocol's own,
and one that cannot be read is said to be unread. It shows for as long as the
loan can be repaid in full, also when the loan is in fallback.

One day and three days join the terms offered when posting a request or an
offer, inside the longest term the network allows. Borrow now shows the same
terms beside its days field. No short term is chosen for the reader.

A borrower's review of a term under a week also states what does not shrink
with the term: the grace period, and the late fee in the borrowed asset. It
says that a longer term with interest by time can be repaid on the same day,
and that the initiation fee is set by the full term and is not returned.

Closes #4546.
