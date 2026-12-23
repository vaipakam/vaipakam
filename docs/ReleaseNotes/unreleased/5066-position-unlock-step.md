## Thread — The keeper finishes the position-token unlocks holders ask for (#5066)

A holder can lock its position tokens and choose how long an unlock must wait
before it takes effect. Asking for the unlock, or for a shorter waiting time,
starts the wait. Once it is over, someone has to make a second call to apply
the request. Anyone may, but nothing did it for the holder.

The keeper's hourly protocol upkeep now has a step for it. It reads the
position token contract's own lists of pending requests and, once a request's
time has come by the chain's clock, applies it, the longest waiting first.
Unlocks and shorter waits each have their own share of a run's sends, so a
long list of one never holds up the other.

The step applies exactly what the holder asked for, and never before the
contract allows it. A holder can still withdraw a request until it is applied.
No value moves, and the keeper pays only the gas. A holder whose account has
protected mode on is left out and counted: that account's owner finishes its
own unlock.

It ships switched off behind `POSITION_UNLOCK_ENABLED`, which also needs the
protocol upkeep pass to be on.

Advances #5066.
