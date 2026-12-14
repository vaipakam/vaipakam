## Rate reference — an asset's confidence tier is earned on the chain (#4083)

How far the platform relies on an asset's measured depth tier used to be a
number the keeper set. It is now earned on the chain, by one rule every asset
is held to, as set out in `docs/DesignsAndPlans/OnChainConfidenceTierDesign.md`.
Anyone may record a reading of an asset's tier. A reading is the chain's own
measurement of the tier at each pool's average price over the reading window
(one hour). Each pool is read from its liquidity levels: the level at the
average price is rebuilt from the present one through the ticks between them,
and each stretch a sale from there meets is credited the lower of its own
level and the pool's average liquidity over the window. So a position added
for one transaction adds at most the average to any stretch, liquidity removed
lowers the reading by what was removed, and a dust position changes nothing
that matters. The walks are bounded; a walk that stops at its bound credits
nothing past it and the reading names the pool. A pool whose present price is
off the admission band, or whose level cannot be rebuilt, gives nothing: when
it is at least half as deep as the deepest pool (fixed in code) no reading is
taken at all and nothing is written, and otherwise the reading names it. A
reading moves no balance and gives the recorder nothing.

An hour's verdict is the lowest reading recorded in it, and only ended hours
count. A step is held once clearing hours add up to its time at depth (24
hours for the first two steps, 7 days for the top) inside twice that time,
one step at a time, after the step below was held; anyone may call a step
that is due. A new asset starts with no tier. With no reading for longer
than the confidence age (two hours) a held step reads as none until three
clearing hours in a row restore it; after a day of silence every step is
lost. Failing hours put new loans one step down and pause the count, and
three of them with no clearing hour among them lose the step at once.

The keeper's power is now only a hold: it may hold an asset below its
confidence tier with a reason from a fixed list (a sale route that does not
clear the size, or an outside source answering against the asset), and a
hold lapses by itself after the confidence age. Governance may lower an
asset's confidence tier, with its grounds, until it lifts the lowering;
lifting gives nothing back. The keeper's old tier setter and its getter are
removed. Each asset also keeps a proven tier, which the exposure limit (#4164)
will read: the first two steps are proven when held, and the top step only
after 30 days of clearing top hours inside 60.

Every step that reads an asset's tier now takes the lowest of its measured
tier and its confidence tier as it reads then, with any hold or lowering:
the cap on a new loan, the liquidation line, the discounted-liquidation
discount a loan stamps at its start, the floor of a forced sale and the
graded response to concentration. Open loans are not touched. An asset with
no confidence tier is given the most careful figures, as an untiered asset
already was.


The proven tier returns to none when the route the price guard prices the asset from leaves the register of feeds. The register records when each entry was removed, and is asked whether, since a given epoch, the asset was left with no entry on that route at the end of a whole proposal, so a change of source inside one proposal is not a departure, and an entry for another quote that the guard does not price from does not hide one. Which route that is comes from the same rule the price guard prices by: an asset priced through its underlying stands while that binding stands, and returns to none when the binding is gone; on a guard that reads prices in another currency first, an asset priced from its own direct feed stands while that feed is set, whatever the register's entries do, and returns to none when the feed is removed. Each confidence record keeps the register and epoch it was last written against; a departure after that, or a different register, puts the asset back at none, held steps and proven tier alike, and it earns them again from the next hour. Reads take an unreadable register as none; writes refuse until it can be read, so nothing is lost for good on a failed read.

Closes #4083

> Caveat: the keeper's reading pass ships disarmed; until it is armed (or
> anyone records readings), every asset reads with no confidence tier and
> new loans take the most careful figures.
> Caveat: the walks' bounds and their gas are not yet measured on real pools
> (tick density per network, and each venue's tick record checked against a
> fork); a pool past a bound reads below its depth and is named.
