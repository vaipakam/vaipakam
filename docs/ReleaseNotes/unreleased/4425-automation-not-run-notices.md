## Keeper — notices on the term-scaled due window

The pre-grace warning now opens when the repayment steps open, a third of the
term-scaled lead before the due date, read from the loan clock's new due
window. That is one day ahead on loans of six days or longer and four hours
ahead on a one-day loan, where the old fixed 24-hour window covered the whole
loan. The due date it measures to is the contract's own, so paused time and a
sequencer outage are already in it.

A new notice tells the borrower-position holder when an automatic step they
set has not run. It goes once when the repayment steps open while an
extension or refinance is still pending, and once at the due date when
nothing has run and the loan is in its grace period. Each step's reason is
the contract's answer at the moment the notice goes: the network switch, the
lender's consent, the extension preview's refusal, the funding of the
holder's vault, an unfilled refinance request, or the payment plan's skip.
A reason that cannot be read is said to be unread. No amount is named.
Where the keeper's own pass for a step is not running on that network (the
keeper off, or the extension or payment pass not armed), the notice says the
step is not being tried there and the holder can act themselves, instead of
promising another try.

"Has not run" is read from the loan as it stands: an extension moves the due
date, which makes a new notice key, and a refinance or repayment closes the
loan. So the notice is right whoever ran the step. No offer in the book
silences it, the holder's due-date opt-out applies, and nothing is sent while
a pause is in force.

Each notice is recorded once per loan, due date, stage and holder in the
keeper's private database (migration 0023). A notice no channel took,
whatever the reason, is not recorded and is tried on the next run while it
still holds, so an owner who links a chat meanwhile gets it; one a channel took
is never sent twice for the other. The notices are read-only and ship
disarmed behind `AUTOMATION_NOTICE_ENABLED`.

Advances #4425.

> Caveat: the reasons are the contract's answers now, not a record of the last attempt's skip; between the pass's runs they can differ.
