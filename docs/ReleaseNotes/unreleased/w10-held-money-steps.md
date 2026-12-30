## Thread — Money held for a lender moves and is paid in one step (PR #5309)

While a loan is open, money can wait for its lender: a part repayment, a top-up at an early close, a matched liquidation. It sits in the lender's vault under a reservation until the holder of the position takes it.

When a lender position is sold, that waiting money goes with it. The money and its reservation now move in one shared step, used by the instant sale and the listed sale alike. If the buyer is the wallet the money already waits with, nothing moves.

The final claim now takes the waiting money off the books as it pays it, the way every other step that pays it out does. After the claim, the public figures show nothing held.

The figures for a loan's automatic extension follow the same limits as the charge. What the vault can pay now counts only what the borrower may withdraw, and the preview says when the balance falls short, naming what the extension costs and what is available. The preview, the funding figures and the extension itself give one answer.
