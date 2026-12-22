## Auto-lend — basket loans, part A3b-2: matching two basket offers (#4537)

A lender's basket offer can now be matched with a borrower's basket offer by
anyone, in one transaction, through a new match entry. The caller is the
matcher and is paid the matcher's share of the opening fee, exactly as on the
ordinary match. The same switches apply: the pause, the matcher's sanctions
screen, the matching switch and the matcher's service charge.

The borrower's basket offer is all or nothing, so a match fills it whole: its
amount, each of its legs as posted, and each leg's lowest accepted
liquidation line from its own record. Every leg must be an asset the lender's
offer names, and the lender's own cap for that asset governs the leg. A leg
the lender did not name refuses the match as an asset mismatch. The other
terms are checked by the ordinary match's own rules: both offers live and not
expired, no self-trade, the same lending asset, durations and lifecycle terms
that agree, the amount inside the lender's range and remaining capacity, the
lender's all-or-nothing rule, the rate overlap (including a rate linked to the
reference) and the terms' minimum age.

The loan opens through the ordinary accept of the borrower's offer with the
match as the fill, so the fee charge, delivery, screening, position tokens and
loan creation are the single loan's own, and the collateral is opened by the
one basket opening rule (each leg's price, exposure limit and line bound and
the basket's opening health factor). Each party's risk access is asked for the
pair of the lending asset and each leg when that gate is on.

The ordinary match refuses a basket offer, and the new entry refuses two
offers that are not both baskets, by name. A preview reports the entry's
switches, the match checks and the service charge; it does not report the
checks loan creation runs after them, and says so.

Until the collateral hold on a basket (part B) lands, no basket loan can open,
and a match that passes every check here stops at that step. The keeper's
basket pass (part D) will call this entry; until then it is recorded as owed.
