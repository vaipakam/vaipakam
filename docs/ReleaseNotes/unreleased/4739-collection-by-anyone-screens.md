## alpha05 — collection by anyone on the loan page (advances #4739)

The loan page now carries the screens for a side's collection run by someone
else (#4736). The holder of a side on a running or repaid loan can allow
anyone to collect that side once the loan is repaid, and withdraw the
allowance at any time. An allowance that lapsed because the position token
moved is said as such, and the holder can give it again.

Another wallet sees a repaid side whose holder allowed it, with the holder
named, and can run the collection. The screen and the review say what the
protocol does: the run is the holder's own claim, it pays exactly that into
the holder's own vault, the runner names no recipient, swap or route, and the
runner is paid nothing beyond paying their own network fee.

The network's switch for this feature ships off. The holder is told when it
is off, rather than the choice being hidden; an allowance already given stays
recorded and the screen says nobody can run it while the switch is off. A
default, a liquidation, a loan in fallback and a side already collected offer
nothing, as the protocol refuses a run on them.

Every step is offered on the protocol's own dry run, re-read each block while
under review, and its outcome is measured from the transaction's own record:
the allowance change, the run, and the side's claim record with what it paid.
The indexer and activity rows for these events were already in place. The
reserve refill screens stay with #4534.
