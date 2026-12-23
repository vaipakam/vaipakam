## Cash-out — a side's collection run by another, into the holder's vault (PR #4944)

A position holder can now allow, for one side of one loan, that anyone run
that side's collection once the loan is repaid. It saves the holder a step
after a repayment: a keeper (or anyone) can run the claim, and the money lands
where the holder's own claim would put it, in the holder's own vault.

The run is the holder's ordinary claim, done for the holder's manager. It pays
exactly what that claim pays and to the same place. The caller names no
recipient, no swap and no route, and is paid nothing. A new event names the
loan, the side, the holder paid and who ran it, beside the side's ordinary
claim event.

The allowance is the side's manager's own step. It names the holder and the
position token as held at that moment, so it lapses as soon as the token moves
(also when it moves away and back). A run uses it up, and the manager of the
named holder can withdraw it at any time, also while the platform is paused or
the feature is switched off.

Only a repaid loan can be collected this way. After a default, a liquidation
or a fallback the holder collects for themselves, so no caller can drive a
claim-time step that would pay it. A run with no allowance in force, on a loan
not repaid, or with the switch off is refused with one named refusal that
gives the loan and the side. A flagged caller or holder is refused. The rule is
vault statements VLT-036 and VLT-046.

The feature has its own ADMIN switch and ships off. Off refuses new
allowances and runs, never the holder's own claim.

Advances #4736. The keeper pass that runs these claims is #4738 (it ships
disarmed).

> Caveat: the switch ships off; the deploy record of the switch and its state at launch is still owed (DPL).
