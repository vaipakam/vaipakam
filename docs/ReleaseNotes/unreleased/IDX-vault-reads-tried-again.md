## Thread — Vault protection events are read again after a refused read

A protected vault emits its own protection events: a lock, a change asked for, a replacement proposed. The indexer reads them in a second log read, beside the platform's own. When a network node refuses that second read, the indexer still moves on, so the rest of the network's records stay current. It now writes the refused range down in the same step and reads it again until it succeeds, waiting longer after each failure and asking for smaller pieces.

Events read this way go into the same records as any other, with their own time and place. The inbox and the calendar get them too, and the owner's inbox row says when the event happened, not when it was read.

The keeper follows these later reads. The owner of a protected vault gets the Telegram or Push alert for an event that arrived this way, once, with a first line saying that the alert is late and when the event happened. A change that waits for its time is finished by the keeper as usual, however late its request was read.

The indexer's health page lists, for each network, how many ranges are still to be read and since when.

> Caveat: a range still waiting when the indexer rebuilds a network after a deep reorganisation is read by the rebuild itself, and its events then reach the records and the inbox without a separate late alert.
