## A waiting withdrawal has a last date

A withdrawal the limit holds carries a last date from the moment it is asked: its own time, and 48 hours more. The setting lies between 24 hours and seven days. A later change of it never moves a withdrawal that already waits.

Until the last date a waiting withdrawal needs a price that is vouched for and room in every limit. From that date it waits for neither the shared room of all vaults, nor a room in the token's own units, nor a price. Only the vault's own room still holds it, at the lower of the value when it was asked and the value now. A withdrawal with neither value is paid whole. Whatever is left 30 days after the last date is paid whole.

Time in a pause since the withdrawal was asked is added to both dates, and a raise of the account's own delay moves both. A lock, a cancel, a flagged recipient and a removed destination still stop the payment, on any date.

A read says for each waiting withdrawal what can be paid now, why nothing can, when to look again, and both dates. A payment whose value is not known empties the vault's own room and leaves the room other vaults share alone. Both the platform and the vault keep the dates, and a payment needs both.
