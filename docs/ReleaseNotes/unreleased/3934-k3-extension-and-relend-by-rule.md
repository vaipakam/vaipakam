## Auto-lend — extension by rule and re-lending on a slot setting, both open to anyone (K3)

A loan's in-place extension now takes the loan alone, and anyone may run it. The caller chooses nothing. The rate is the loan's own rate where it lies inside both sides' limits; otherwise it is the midpoint of the range both sides allow, rounded down toward the borrower. With no rate in common there is no extension. The term is the borrower's "term after continuing", cut to the earlier latest date either side allows (and to an Auto-lend slot's end date while its owner still holds the loan), in whole days.

The term after continuing is the due-date plan's own setting, set beside the renewal limits. It takes one of the base terms the instant market offers (7 or 30 days) and reads 30 days when none is chosen; the read says when it is the default. Changing it neither sells collateral sooner nor raises a rate, so it applies at once, protected account or not. A later due-date plan step reuses the same setting.

One preview states the rate and the term the extension would take now, and when it would refuse, the refusal by name. A run by anyone other than the borrower position holder is an automated one: it is refused while the platform's automatic-extension switch is off, and it skips a locked or replaced borrower account. The holder may still extend while the switch is off. No keeper approval is read, and no service-capacity charge is taken. The step runs once per window, because a run moves the window.

An Auto-lend slot gains the setting "lend again what comes back". With it on, anyone may run the roll of a repaid loan and the re-commit of a held payment for that slot's loans; the money only ever goes back into the owner's lending balance. With it off, only the owner may, and what comes back stays free in the lending balance. A slot with no end date has it on unless the owner chooses otherwise; a slot with an end date has it off. A terms change keeps the owner's choice and a cancel clears it. The read gives the value in effect and whether it was chosen. A sold position never rolls, whoever runs it.

The keeper approval constants for these two steps stay until the last part of the keeper approvals review (K4) retires them. The keeper passes behind the two open steps get their own arming flags in the keeper's work, shipped disarmed.

Advances #3934.

> Caveat: the instant market does not yet refuse a borrow term outside the base terms; the term after continuing does.
