## Keeper — the match availability record no longer misses new loans when its look limit fills (PR #4143)

The keeper's internal match availability record reads at most 100 loans a network each run. Open episodes used to go first and could take the whole limit, so a loan that newly entered the priority window was never read while that lasted, and the weekly report did not say so.

Loans with no open episode now keep half the limit while open episodes would fill it, and either side's unused room goes to the other. Within each side, the loans least recently looked at go first. Every attempted look counts, whether its reads succeed or not and whatever they found, so a loan whose reads keep failing, or that keeps reading outside the window, cannot hold its place and starve the rest; the window's own figures still come only from looks that read. Route lookups rotate the same way, so episodes whose closing route is never found cannot hold up newer ones.

Whatever the limit leaves unread on a run is counted per network and week, and the weekly report states it: how many sightings of liquidatable loans not yet in an episode, and of open episodes, went unread, over how many looks. An open episode the limit skips stays open until a later look reads it, so its end is known only to within those looks.

It adds keeper migration 0014. It is still read-only and still disarmed behind `MATCH_AVAILABILITY_ENABLED`. Closes #4144.
