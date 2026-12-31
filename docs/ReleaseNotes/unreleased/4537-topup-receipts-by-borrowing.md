## Thread — A top-up's result is read for its own borrowing (#4537)

When a basket loan's top-up step completes, both apps read the result from the transaction's own record. They now match that record by the borrowing the step named, and by the token for a step that moves tokens. If the step opened a new borrowing, they find it by the loan that joined it. So a transaction that changes two borrowings states each result separately.

When a transaction does not state one clear result for the step, the app says the result is unknown and reads the current settings again.

The list of unused reserves in the main app now says how a reserve comes back: it is released to the vault's free balance first, then withdrawn to the wallet, and a release is refused while the platform is paused or the account is restricted.

No transaction changes, and no funds move differently.
