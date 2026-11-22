## #3858 — The daily launch check reads a network's wind-down state

**What changed.** Each network can now be recorded as closed in its
deployment record, and the daily launch check compares that record with the
chain every day. A network that is open reports so. A network whose closing
switch is on reports, each day, how many loans and offers are still open and
the earliest day it can be closed; that day is an earliest day, never a
promise, and it reads "unknown" while any loan has no dated end. A network
recorded as closed must still show the switch on, no open loan, its
withdraw, claim, cancel-offer and slot-withdraw paths still available, and
its ownership unchanged; if the chain says otherwise, the check fails by
name. An open offer or capital left in a slot never holds a network back
from closed.

The governance runbook gains the steps for winding a network down, with the
signer and the readback for each, and the list of networks says that a main
network that has opened to users is never removed from it.

**Not yet.** The closing switch itself is a separate piece of work. Until it
lands, every network reports "closing switch not built", and a record set to
closed fails the check.
