## Rate reference — sequencer outage history is kept by feed round

The platform's record of sequencer outages follows the sequencer uptime feed round by round. It keeps the last round it took in and reads on from there, so a round counts whenever the feed publishes it, and a long run of rounds is taken in over several calls with nothing lost. When the price guard's feed is replaced, the outages and the recovery hour already recorded stay in force for all three uses: the late fee, the end of a loan's grace, and whether prices may be used. The change itself records them first, and it is refused while more rounds of the outgoing feed are waiting than one update reads. Anyone may bring the record up to date, and the change then goes through. A feed that cannot be read never holds its own replacement up.

Time in which the sequencer's state could not be read is one episode. It begins at the first failed read and ends at the first good read, whichever feed is being read by then. A failure inside the recovery hour after that good read carries the same episode on, with the same start and the same limit. Every finished episode is stored, so a later one never replaces it.

Prices wait for that recovery hour too. While an episode is open no price may be used, even if the feed answers again, until somebody records the good read; anyone may, and the keeper does. The hour starts at that record and always runs in full. The limit on an episode's length applies to deadlines, not to this hour.

One rule says what the sequencer's state is: up, down, or not readable. The price check, the health read, the record and the outage clock all take their answer from it. A round whose start is missing or lies in the future is not readable.

The record keeps two lists. Outages the feed shows and unreadable episodes count in late fees and can move an end of grace. Time nobody read counts in late fees only, for at most the guard's limit, and never moves an end of grace. Stored and live outages are joined before they are counted, so no second counts twice.

A periodic interest settlement reads the sequencer once, before it is known whether a sale is needed. When the read finds the sequencer readable again, the settlement records it, also during the recovery hour. The read never stops a settlement that needs no sale.

The keeper's `sequencerRecord` pass now makes one call, the record's own, under the existing `SEQUENCER_RECORD_ENABLED` flag. It alerts operators when the state cannot be read, when it can be read again, when a stretch of time was never read, and when the record falls behind. The price guard, its reader, the outage clock and the record are pinned to each other, so this reaches a network by a fresh deploy.

The confidence tier's view states the hours toward a restore only while the run still stands, and the keeper's alert for hours with no verdict says when the step has lapsed.

Advances #4455
