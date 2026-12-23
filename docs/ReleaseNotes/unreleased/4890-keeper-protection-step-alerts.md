## The keeper alerts every protection step (#4890) (PR #4916)

The keeper's protected-account pass now tells the owner of every step of a change to their protected account, not only the request that starts it. It reads the same list of events the app's bell reads and names each step with the one shared classifier, so the chat, Push and the bell agree on what happened: a change asked for, asked again, cancelled, dropped by another step, or in force. That covers a signer change cancelled, a recovery address set or cleared, a clawback, a recovery claim run, an owner replacement completed, the asset access level raised, an illiquid pair consent given or taken back, and a payout paid out in full or in part, with what the recipient measurably received and what stays queued.

A lock, a queued payout with its request code, the first proposal of an owner replacement and a queued gather keep their own alerts. A role change recorded in the same transaction as a more specific step is not sent twice, and when a page of events stops in the middle of a transaction, the rest of that transaction waits for the next run so it is read whole. Only a step that still waits offers the LOCK advice, since nothing is left to stop once a step is done.

A step of the recovery address, a recovery claim or a clawback is also sent to the account's signers and, on a recovered account, to its recovery address in force, as the vault rules ask. These copies are best effort: the owner's alert is never held back by them, and the run's log counts the copies sent and missed.

One moment is still not announced: a recovery address coming into force by its wait alone, which no transaction records. The keeper says a step is in force only when the chain says so, never from the clock alone, so this notice needs a read of the vault's own record at that time and is tracked in #4915.

Advances #4890.
