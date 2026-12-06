## The indexer records the events a protected account's vault emits

A protected account's own vault announces its protection and recovery steps: a signer or payout address added or removed, a protection setting requested, a recovery address set, a recovery claim, a lock, a wallet replacement proposed, a move of positions. The indexer only read the platform's own contracts, so none of these reached the activity record, and the keeper's lock and replacement alerts and the protected-account finalize step had nothing to read.

The indexer now reads all 38 of these events by their topics on every scanned range. Anyone can send the same topics from a contract of their own, so a log is kept only when it came from the vault the platform's factory created for the account it names, and that vault was created earlier in the chain than the log. The record of each account's vault is a new table filled from the platform's own vault-creation event, as each block is scanned and, once, from the history already recorded. Checking against it needs no chain read and has no cap. A log from any other contract is counted on the health route and never written.

Until that one-time fill from history is complete, the scan stops before the first block carrying a vault event and continues on the next pass, so no event is dropped for want of a record.

Kept events are written to the activity record under the event's own name, filed under the account, with the vault that emitted them marked on the row. Each row is a hint: whatever acts on it still reads the vault's own state. The Activity page names the new kinds in all ten languages. A manager or recovery change still reaches the inbox, and can now be rebuilt from the record after a failed write.

The health route's report on this scan now says, per network, whether the record is complete, the last block that held a rejected log, and the last range a node refused to read by topic alone.
