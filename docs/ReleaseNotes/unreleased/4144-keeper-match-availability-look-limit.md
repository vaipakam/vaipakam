## Keeper — the match availability record no longer misses new loans when its look limit fills (PR #<n>)

The keeper's internal match availability record reads at most 100 loans a network each run. Open episodes used to go first and could take the whole limit, so a loan that newly entered the priority window was never read while that lasted, and the weekly report did not say so.

Loans with no open episode now keep half the limit while open episodes would fill it, and either side's unused room goes to the other. Open episodes are read least recently seen first, so each is checked for its end in turn.

Whatever the limit leaves unread on a run is counted per network and week, and the weekly report states it: how many sightings of liquidatable loans not yet in an episode, and of open episodes, went unread, over how many looks. An open episode the limit skips stays open until a later look reads it, so its end is known only to within those looks.

It adds keeper migration 0014. It is still read-only and still disarmed behind `MATCH_AVAILABILITY_ENABLED`. Closes #4144.
