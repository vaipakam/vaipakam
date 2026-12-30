## Thread — Change an open loan by agreement (PR #5309)

The borrower and the lender of an open loan can now agree on another interest rate, a later due date, or both, without closing the loan. The loan keeps its number, its start, its principal, its collateral and both position tokens. This advances issue #4192.

Each side records its agreement to the same terms, from its own wallet and proven to its own vault. When the second agreement arrives and neither side has to wait, the same call makes the change; otherwise either side completes it once both count. An agreement stands for at most 14 days, can be taken back at any time, and ends by itself when either position changes hands.

What moves at the change is stated before it is signed. The borrower's side pays, from its vault, the interest and any late fee up to that moment at the old rate, and the opening fee for the days added. Its agreement carries the most that may leave the vault, and a change that would take more is refused. The lender's side pays nothing. The platform's share is the share of the interest it always was, so a lower rate lowers it too. The preview also says what of it the lender's side receives, what the borrower's reserve and other free balance can pay and from when, and what is owed at the due date before and after the change. Each payment has its own event where the money moves.

The due date can only move later, by whole days, and never so that the grace period ends sooner. After the change it lies ahead, so a loan past its due date is changed by adding enough days, not by the rate alone. The time left after a change is within a new loan's longest term, and the rate within a new loan's highest. An open offset, a sale listing of the lender's position or a similar step on the loan is ended first.

The automatic extension now goes through the same single step, so an open loan has one place where its rate or its end can change, and one event for it. That event replaces the extension's own, and says whether both sides agreed or the limits they had set applied.
