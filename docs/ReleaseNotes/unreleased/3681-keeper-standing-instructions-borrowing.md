## Keeper — standing instructions run over borrowings

The keeper gains a standing-instructions pass built on the borrowing form of the instructions (Borrowing A). A borrower's top-up and payment instructions are set on a borrowing, and each runs as one walk over the borrowing's loans: the top-up walk lowest health factor first, the payment walk over ended-period interest and due repayments in the order each fell due. The pass has two steps, each behind its own arming flag, `STANDING_TOPUP_ENABLED` and `STANDING_PAYMENTS_ENABLED`, as well as `KEEPER_ENABLED`. Interest and repayments are one step with one flag, as the borrowing design asks.

Every minute, the pass reads the borrowings the indexer's ledger of instruction settings names, and for each one asks the contract for its own plan of both walks, the same plan the walks carry out. A walk is sent only when that plan moves something. A walk that would only record skips (an empty or short reserve, a locked account, a moved token, a missing price) is not sent, because it would cost gas and change nothing; the run's line names each loan it holds and why. A walk that lands having moved nothing, for a reason the plan could not see, is held for thirty minutes before it is tried again.

The caller chooses nothing and receives nothing: the borrowing's settings, its loans and the owner's reserve fix every amount and the order. Every call is simulated first, and each step keeps its own share of a run's sends, top-ups first.

The permissionless-steps ledger now names this pass behind the two walks. The prune of a borrowing's list stays a recorded gap: every add prunes first and every walk skips a loan that no longer counts, so a keeper prune would buy nothing.

The pass ships disarmed. Arming either flag is the owner's call.

Advances #3681.

> Caveat: the per-loan pass's borrower alerts (a reserve that will not cover the next payment, a top-up that ran, a recorded skip) and the published per-network list of armed steps are not part of this change; both return with their own change.
