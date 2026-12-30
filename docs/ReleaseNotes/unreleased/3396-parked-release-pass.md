## Keeper: payments a token refused are moved on once the token allows it (#3396, #3669)

When a token refuses a payment inside a larger step, the step still completes. The amount stays in the vault it came from, reserved for whoever it is owed to, as a record of its own: a lender payment on an open loan, a past lender's share of the interest, or a treasury share. Anyone may later release it, and the destination and the amount are the record's.

The keeper now does that step for all three with one new pass, `parkedRelease`. It finds the records in the platform's own events, read up to the finalized block, and keeps them in its own work queue. Each open record is tried without sending first, and a release is sent only when that trial succeeds, so a token that still refuses costs nothing. After a refusal the record waits an hour before its next try, then twice as long each time, up to a day. A paused platform stops the run and lengthens no wait.

A record leaves the queue only once both the latest and the finalized block show it gone, and one that someone else released first is reported as such, not as a failure.

The pass runs in the hourly position upkeep slot, at most eight releases per network per run. The passes in that slot now share its time by turn, so a slow one never leaves the next no time. The keeper pays only the gas and reports what arrived from the release's own event. It ships switched off behind `PARKED_RELEASE_ENABLED`.

Advances #3396. Advances #3669.
