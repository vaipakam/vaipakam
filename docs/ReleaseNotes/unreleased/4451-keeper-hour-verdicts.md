# Confidence tier: the hour's verdict comes from the keeper's readings only (#4451)

A liquidity reading now gives two figures. The capped figure credits each stretch of a pool with the lower of its depth now and its average depth over the reading window; it is the only figure that can clear a step. The live figure credits each stretch with its depth as it stands; it is the only figure that can fail a step. Liquidity added for one transaction cannot raise the capped figure past the average, and liquidity pulled for a few blocks cannot lower the live figure when the pool stands deep.

Only the keeper's readings decide an hour. An hour fails a step when two keeper readings, at least five minutes apart in different blocks, are both below it at live depth. An hour clears a step when two keeper readings, the same gap apart, both clear it at capped depth and no keeper reading in that hour is below it at live depth. Anything else says nothing on that step. Readings by anyone else are still taken and published, and change nothing: they clear nothing, fail nothing and keep nothing from lapsing.

A size a reading cannot decide within its fixed limits says nothing on that step when the keeper reads it; anyone else's reading in that case is refused, with nothing written. The ceiling bound (a size the unread range could not carry at average depth fails) applies to the capped figure only.

When the keeper's reading is refused because a material pool is off the admission band, the refusal is recorded instead of reverting: the hour is marked refused unless a keeper reading is recorded in it. A refused keeper reading counts against loss through silence, and does nothing else.

A held step now lapses when no ended hour has cleared it within the confidence age, counted from the end of the last hour that cleared it. The platform records that hour for each step, and a clearing hour clears every step up to its level. Keeper hours that give no verdict, refused hours and anyone else's readings no longer keep a step from lapsing. While a held step is lapsed, a lower step that hours still clear keeps reading. A lapse is still not a loss: clearing hours in a row restore the step, and steps are lost only by failing hours, by the keeper's silence past the first steps' time at depth, or by governance. The confidence view now says when the held step lapses unless another hour clears it. A stranger's refused reading still reverts and marks nothing.

The confidence reading event now carries the capped figure's tier and its highest possible tier, the live figure's tier, and whether the reading counted; a new event names a refused keeper reading and the pool behind it. The hour view also says whether an hour was refused. One rule moved with this: at tier none, an undecided size now refuses a stranger's reading only when it could decide the tier, as at every other tier.

Statements: PRC-527, PRC-528, PRC-544, PRC-545, PRC-546, PRC-552, PRC-553, PRC-554, PRM-116.
