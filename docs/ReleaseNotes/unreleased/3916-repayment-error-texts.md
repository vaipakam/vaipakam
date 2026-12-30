## Thread — Error texts say when repaying stays open (#3916)

When a step on a loan is refused, the message now says whether the loan can still be repaid from the wallet. A refusal that stops another way of repaying (from the vault, by selling a token, or by swapping collateral) carries one shared line: a payment that is due can usually still be made from the wallet before the loan's deadline, once an open sale or swap order on the loan is cancelled.

The two cases where that is not always true are worded on their own. A pause can be of the platform, which leaves wallet repayment open and adds the paused time to loan deadlines, or of a token, which can stop the wallet too. The borrower's own open order on the loan stops repayment itself, so the message about an open order says that the loan's dates keep running and that such an order is cancelled before repaying.

Messages about a paused asset, a network outage and a sale during the grace period now say what happens to the loan's deadline. Adding collateral is no longer offered as an answer to a passed due date, because it does not move the deadline. A basket sale with nothing to collect now says that the loan can still have a balance.

The shared line is left out for loans with a basket of collateral, whose full repayment from the wallet is not built yet.

A check keeps this complete: every error that can stop another way of repaying, and not a repayment from the wallet, must either carry the shared line or state why it does not. The texts are in all ten languages of the main app, and alpha05 reads the same source.
