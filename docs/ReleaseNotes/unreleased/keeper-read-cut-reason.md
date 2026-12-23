## Keeper: a read left for the next run says why (PR #4922)

When a keeper pass ran out of its read time, the reads it had not finished were logged as a bare "Error", which looked like a provider failure. A check of the keeper machine found such lines on Arbitrum Sepolia for two reads of the matcher pass, with nothing to say whether the provider or the deadline was the cause.

Those reads now carry their reason, so the line says the read was past the run deadline, or still in flight when the deadline came, and is read again next run. A read that came back with no result says that too. Nothing else changes: the reads are still treated as unread for this run, exactly as before.
