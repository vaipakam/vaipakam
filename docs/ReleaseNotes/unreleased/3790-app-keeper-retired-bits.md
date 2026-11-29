## App — keeper settings offer only what a keeper can still do

Since the early-close (K1) and lender-exit (K2) changes, four of the five
keeper permissions the app offered had no contract path left that reads
them: starting an early close, finishing an offset close, listing a
position for sale and finishing a position sale. The last of these named a
`completeLoanSale` step that no longer exists outside the accept. A
keeper granted any of them could do nothing with it, while the settings
said it could.

The keeper settings now offer one permission, extending a loan in place,
which the auto-extension still checks. The opening text says plainly that
closing early and selling a position need no keeper permission: the
holder starts them, or sets their own sale instruction. A keeper that
still holds one of the four retired permissions is told so, and saving
its permissions clears them. Other permissions this page does not show
are still kept as they were.

The four bits remain grantable on-chain because they are still inside the
contract's set of allowed actions. Whether to take them out of that set is
a contract question, left to the contracts work.

Advances #3790.
