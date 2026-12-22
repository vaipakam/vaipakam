## Thread — Basket lowest tier in the apps and the activity feed

The lowest liquidity tier an asset may have to be named in a basket is now
shown beside the basket switch. The connected app's Protocol Console has a
"Lowest tier in a basket" row, read from the indexer's settings snapshot or
from the Diamond when the snapshot is missing, with a hint that states the
scale (1 is the thinnest tier, 3 the deepest) and that loans already open
keep every step. alpha05's console lists the same setting under offers.

The setting's change event, which names who changed it, is recorded among the
admin events the activity feed attributes to the person who made the change.

The two refusals the setting adds read as plain text in all ten app
languages: an asset below the lowest tier (the user removes it or picks a
deeper asset), and a value outside 1 to 3 (an operator's mistake).

Advances #4829.
