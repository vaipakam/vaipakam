## Thread — alpha05 says what stays open when a step on a borrowed loan is held (PR pending)

A borrower can add collateral while one of the loan's tokens is paused, as the protocol allows. For a loan opened on liquid collateral alpha05 now asks only whether the protocol has a price for it, so a thin market does not close the action. The loan page and the review read both from one place. Taking collateral back is held while either of the loan's tokens is paused, and the page says why.

When a step is held or refused, alpha05 says what the borrower can still do. The lines for collateral without a price, a pause on taking collateral back, a standing instruction that was skipped and an exit instruction that cannot run all say that repaying does not depend on them.

A pending swap-to-repay order does hold repayment and top-ups. Its line adds that the loan's dates keep running, so waiting for the order does not stop a default.

The note under health warnings says to add collateral or repay rather than wait for the keeper. It no longer says that only the reader can repay.
