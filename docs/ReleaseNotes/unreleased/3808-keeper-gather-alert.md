## Keeper — protected-account owners are told when a loan is queued to join a borrowing

On a protected account, adding a loan to one of the account's borrowings is a delayed change: it is queued first and can complete only after the account's delay. Once it joins, that borrowing's exit instruction can sell the loan's collateral, so it is a change the owner needs to hear about while there is still time to cancel it, the same as a queued payout or a proposed replacement of the primary wallet.

The keeper's owner alerts now carry it. When the shared event ledger records a queued gather, the keeper reads the borrowing's owner (the event itself names only the borrowing and the loan), and tells whoever manages that account, on Telegram through the agent and on Push when subscribed: which loan, which borrowing, which wallet queued it, and the earliest time it can join, in UTC. The message says to cancel it in the app before then if it was not asked for, and says that locking the vault also cancels it. The wording is in all ten app languages.

The lock now settles a borrowing's waiting changes in the locking transaction: every waiting gather and every waiting exit-instruction change is cancelled, including an exit change whose wait has ended but which has not been applied. On a protected account even a first exit instruction waits the delay, so a lock after that wait but before anything wrote it cancels it too; the lock alerts tell the owner to set such changes again after unlocking. The lock alerts (the keeper's answer to a LOCK from Telegram, and the notice that the vault was locked) now say so, beside the queued payouts and position transfers they already named.

If the borrowing's owner cannot be read, the alert waits and is sent on a later run rather than skipped; the events behind it wait too. Rows older than an hour are passed over without the read, like every other owner alert. Nothing is sent on chain, and the alert rides the existing `PROTECTED_ALERTS_ENABLED` arming, which ships unset.

Advances #3808 and #3088.

> Caveat: the other delayed changes of a protected account (setting changes, signer and allowlist additions, loosening an exit instruction) are still not alerted; only the lock, a queued payout, a proposed replacement and now a queued gather are.
