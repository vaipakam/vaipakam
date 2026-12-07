## Thread — alpha05 reads the network's instant source limit

The protocol no longer takes a fixed list of up to sixteen sources in one
instant borrow: each network now has its own limit, worked out from its
per-transaction gas limit (the fill bound plus a small allowance for
sources that refuse), and a longer list is refused. alpha05's "Borrow now"
used to send up to sixteen sources, so on today's networks every borrow
with more than two to four sources standing would have been refused.

The app now reads the limit from the protocol at the same block as the
market's switch and fill bound, names no more sources than it allows, and
estimates the fills from the same shortened list, so the estimate and the
transaction cannot disagree on which sources are tried.

Advances #3985.
