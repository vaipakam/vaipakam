## Keeper — internal match availability record (PR #<n>)

While a liquidatable loan's LTV is below its liquidation threshold plus the priority window, the outside liquidation routes refuse it and only an internal match may close it. The keeper now measures how that window behaves: how often a match was there to be had, how often one was made and by whom, and how long a match stayed available.

It runs as the liquidator's last phase, after every network's liquidation submits and the health-factor band pass, so it never sits on the liquidation path. It reads at the block the liquidator's scan was pinned to, so it sees each loan before anything the keeper sent in that run. Every loan in the window is asked the same match preview the liquidator uses before an internal match. It is read-only and sends nothing.

Each stretch a loan spends in the window is one episode in the keeper's private database: when it opened and at which LTV, the looks that found a match, and how it ended. An episode ends matched (by the platform's keeper or by an outside matcher), cured, left upward into the outside routes, closed another way, or with the switch turned off. The closing route is read from the event log, from the transaction whose status change took the loan out of Active, so a partial match or partial liquidation that leaves the loan open is never taken for its close. A route not found within seven days is recorded as unresolved. A look that could not tell whether a match was there is counted as unread, never as "no match". Each run previews at most 20 loans, longest-unpreviewed first, so with more loans in the window the previews rotate and every episode is read in turn, while every open episode is still checked for its end.

Each Monday the keeper posts last week's figures for each network to the ops chat, once: episodes seen, episodes with a match available, and of those the share matched, the share matched by an outside matcher, the share that left unmatched and the share still open, plus the median time a match stayed available. The report states its limits. Every time is a look's, about a minute apart, and a loan in and out of the window between two looks is not seen.

It ships disarmed behind `MATCH_AVAILABILITY_ENABLED`. There is nothing to measure until the internal match switch is on, so it is armed with the switch. It adds keeper migration 0013. Closes #4142.

> Caveat: durations are known only to within the keeper's look interval (about a minute), and a look past the run's deadline or its 20-preview budget is unread.
