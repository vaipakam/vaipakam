## Thread — A wallet on the sanctions list can't send a default or an exit run (PR #4983)

Anyone may close a loan once its grace period has ended, and anyone may run a borrower's exit instruction once its level is reached. Both steps sell collateral on routes the sender picks. A sender on the sanctions list is now refused on all six of them: the default and the basket default, and the exit instruction's close and reduce on a single collateral and on a basket. It makes no difference whether the sender is a party to the loan. The liquidations and the periodic settlements already refused one.

A refused call changes nothing. No collateral moves, no failed sale is recorded, and the loan stays open for anyone else. Only the sender is checked. A lender, a borrower or an instruction's holder who is on the list never holds back somebody else's call, and what such a party is owed is held for them as before. The keeper's default and exit passes send from their own wallet and are not affected.

While the list can't be read these steps stay open, so an outage never leaves an overdue loan stuck. The exception is a wallet already confirmed as listed, which stays refused.

Two steps stay open to every sender on purpose: running a loan's payments on its owner's instruction, and finishing a fallback in kind. Their sender picks nothing and is paid nothing. A listed borrower can still repay by hand.

A pre-deploy check now holds the rule: a step anyone may send that takes a sale route from its sender must screen that sender.

Advances #4537.
