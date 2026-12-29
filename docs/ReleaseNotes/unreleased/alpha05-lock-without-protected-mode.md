## alpha05 — a lock on every account, and reviews that ask again (PR #5309)

Any account with a vault can be locked, with or without protected mode. The Account safety card now offers the lock and its unlock to both, says when an account without protected mode is locked, and states how long the unlock waits. Payouts and NFT withdrawals say they are held while the account is locked.

During a pause the card keeps open every step that makes an account stricter: switching protected mode on, locking position tokens, accepting to be a signer and asking for a second signature on every release. Only the steps that loosen an account wait for the pause to end, except the unlock, which can be asked for and applied.

When a review is read again and a figure changed, the reader's earlier consent is taken back, or the next press of Confirm only acknowledges the new figures. This now holds in every review, and a send that stopped before the wallet says that nothing was sent.

The fee explanation shown when accepting an offer no longer mentions a share paid to the person who accepts: no such share is paid.

A browser that can read its storage but not write to it is warned of a changed setting once, not each time.

Closes: n/a
