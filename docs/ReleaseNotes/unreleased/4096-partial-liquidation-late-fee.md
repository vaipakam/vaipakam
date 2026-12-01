## Desktop — Late fee on a partial liquidation and the automatic reduce (PR #4096)

A partial health-factor liquidation was closed from the due date on, so a
loan that fell below its liquidation level in the days between the due date
and the end of grace could only be liquidated in full. It now stays open
until grace ends, as the default does. Past the due date it charges the late
fee on the principal the slice retires, through the same rule every partial
repayment uses, in the order interest, late fee, principal. The fee is the
borrower's: the liquidator's bonus and the handling fee are sized on the
interest and principal only, and the lender's interest and principal are
never reduced by it. The slice's split is one closed form, so a slice always
covers interest, fee, principal and its charges, and is never short. A new
statement of the late fee is emitted beside the partial-liquidation event.
After grace ends the partial is refused by a renamed error, and the default
route applies as before.

The late fee is rounded down on each part, so several partials and a final
repayment never charge more than one settlement of the whole principal on
the same day, and fall short of it by at most one unit per part.

The automatic reduce in the exit instruction sized its sale as if every unit
of proceeds after interest retired principal. Since the partial swap-to-repay
now also takes the late fee from those proceeds, a reduce run after the due
date could undersize the sale and be refused by the loan's opening limit, or
stop short of the holder's target. The sizing now counts the late fee with
the same rule and split the partial route uses. Inside the term nothing
changes. Past the due date, where the late fee widens the search beyond the
checks a run makes, the run takes the conservative sale, which reaches both
bounds and is the least to within one unit.

The reference keeper still tries a partial only before the due date, because
its sizing does not yet count the late fee; past it, loans go to the full
route as before.

Advances #3819.
