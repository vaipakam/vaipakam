## Thread — The keeper records exchange rates every hour (#3683)

A token priced by an exchange rate, such as a wrapped or yield-bearing token,
is valued from the rate the price guard has accepted. That rate rises only by
a daily bound for the time since it was last recorded. When nobody records it,
it stops following honest growth and the collateral is valued too low, never
too high.

The keeper's price checkpoint duty gains a step that records every such rate
about once an hour. A loan keeps the rate settings it opened under, so the
step records every setting a token has ever had. It learns them from the
guard's own registration records, up to the finalized block. When there is
more to record than one run sends, the rest comes first in the next run, so a
rate the guard refuses never holds back another.

After a fall past its bound the guard distrusts a rate until its owner or
guardian confirms it. The operator is now told in the same run and once a day
after that, with the earliest time a confirmation can pass.
That time comes from what the record itself did on chain.

The checkpoints and the rate records share each run's time by turn, so slow
checkpoints never leave the rates no time.

Anyone may do this step. It moves no value, pays only gas and ships switched
off behind `RATE_RECORD_ENABLED`, inside the price checkpoint duty. It must be
on before the first token priced by an exchange rate is added on a network.

Advances #3683.
