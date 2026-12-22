## Auto-lend — basket loans, part A3d-2: filling a borrower's basket from a basket slot (#4537)

A lender's basket Auto-lend slot can now fill a borrower's basket offer. Anyone
may send the fill, as with an ordinary slot fill; the caller is the matcher and
is paid the matcher's share of the opening fee. The same switches apply: the
pause, both parties' sanctions screens, the matching switch, the slot switch
and the pause of platform-run slots.

The slot is checked by the ordinary slot rules: it must be active, its terms
must have stood the minimum age, its owner must be able to open a loan, and a
slot that asks for keeper consent is filled only by its owner or an approved
keeper. The borrower's offer is filled whole, so its amount must be at least
the slot's smallest fill, must fit in the slot's exposure room, its term must
be within the slot's longest term and lend-until date, and its interest mode
and repayment shape must be ones the slot accepts.

Before any money moves, each of the borrower's legs that the slot accepts must
pass the calm-price check against the lending asset: no move past the calm
bound against either of the last two hourly checkpoints, both checkpoints
present and both prices readable. A refusal names the pair. A basket slot's
calm check cannot be switched off.

The fill then runs the basket match: every leg must be an asset the slot
names, the slot's own cap for that asset governs the leg, the rate is the
slot's floor or the market link, and the lent money comes from the owner's
lending balance in the step that delivers it. The loan opens through the
ordinary accept with the one basket opening rule, and the fill records the
slot as the loan's source, counts its principal against the slot and reports
it with the same slot-fill event as a pair slot, naming no single collateral
asset. A preview reports the switches, the slot's presence and the match
checks, and says which checks it does not report.

Until the collateral hold on a basket (part B) lands, no basket loan can open:
a slot fill that passes every check here stops at that step, with nothing
moved. The keeper's basket slot pass (part D) will call this entry; until then
it is recorded as owed.
