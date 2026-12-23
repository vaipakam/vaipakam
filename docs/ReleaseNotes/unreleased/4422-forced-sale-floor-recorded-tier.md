## Forced sale: the floor reads the higher of the loan's recorded tier and the tier now (#4422) (PR #4944)

A forced sale's tight slippage floor now reads the higher of two tiers: the effective tier the loan recorded for its collateral when it opened, and the effective tier of that moment, with depth read as a close-out reads it. Before, the floor read only the tier at the moment of the sale. So nothing that happens after a loan opens can widen the room its forced sale is given: a lower confidence tier, a keeper hold or thinner measured depth can no longer move a loan's floor out. A later rise in the tier can still tighten it. A sale that cannot clear at its floor takes the failed-sale rules that exist today.

The tier of that moment is the effective tier (the close-out depth tier, lowered by the asset's confidence tier and any hold), so a live reading narrows the floor only once the asset has earned that tier. A loan that opened with no tier, on an asset that later earned one, gets that tier's floor. A collateral swap re-records the tier for the new asset, and the floor reads the loan's collateral as it stands with that record. Collateral with neither tier keeps the full floor. The calm test and the cushion test are unchanged and still widen to the full floor when they fail.

The floor now takes the loan itself and reads the recorded tier from the loan, so no caller can hand it another tier. It reports the recorded tier, the tier of that moment, the tier it was read at and whether the record set it. A swap that is no loan's sale carries no record. Every forced sale and its preview read the same rule: the periodic sale, the liquidation on each route, the part liquidation and the default by time.

Statements: PRC-650 and PRC-621 (changed), with PRC-620 unchanged.
