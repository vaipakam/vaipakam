## alpha05: lend again what a running Auto-lend loan already paid (#3631)

A loan made from your Auto-lend slot can pay part of what it owes before it ends: a part repayment, a rental day, or a sale made for a missed interest period. The platform holds that amount in your vault for the loan's claim. The loan page now offers to put it back behind the slot the loan came from, so the slot can lend it again while the loan runs.

The app cannot read which slot a loan came from, so it asks the protocol's own dry run. The step is offered only when that dry run passes. A loan that is not one of your Auto-lend loans shows nothing new, and any other refusal (the slot's window has ended, the token is paused, an advance is open) is said in the protocol's words. The review states the amount, says nothing leaves your vault, and notes that a keeper you let roll your Auto-lend loans may take the same step. The result is read from the step's own record.
