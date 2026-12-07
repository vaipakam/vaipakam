## Secured vault — a pause queues no new payout

A protected account's payout to its owner waits a delay in a queue before
it is paid. During a pause the queue now takes nothing new, the escape
window included. Before the escape opens an owner's own withdrawal is refused
with the time it opens. In the escape window it pays the recovery address in
force at once, which needs no queue, and any attempt to queue there is refused
with a reason that says no payout can be queued in a pause.
A payment the platform owes the owner during a pause, from a step that stays
open, is kept in the owner's vault as free balance rather than queued, so
the step that pays it never fails because of the pause.

A payout queued before the pause is not paid while the pause lasts. It is
released once the pause ends or the escape route opens, whichever comes
first, and its own waiting time keeps running through the pause.

Closes #3968
