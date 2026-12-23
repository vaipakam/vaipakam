## Thread — alpha05 says what stays open when a step on a borrowed loan is held (PR #5085)

Taking collateral back is held while either of the loan's tokens is paused. The loan page and the review read that from one place, and the page says why and that the pause stops neither a repayment nor adding collateral.

When a step is held or refused, alpha05 says what the borrower can still do. The lines for a pause on taking collateral back, a standing instruction that was skipped and an exit instruction that cannot run say that a repayment from the wallet does not depend on them where the loan page offers one.

A pending order on the loan, such as a swap-to-repay order, does hold repayment and top-ups. Its line adds that the loan's dates keep running, so waiting for the order does not stop a default. It also says when a swap-to-repay order can be cancelled: once its end time has passed, or at once if the borrower position moved after it was placed, and never while the protocol is paused.

The note under health warnings says to check the loan rather than wait for the keeper. It no longer says that only the reader can repay.
