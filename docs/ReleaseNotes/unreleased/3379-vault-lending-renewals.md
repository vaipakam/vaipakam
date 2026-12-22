## Secured vault — a lending balance renews only what its own loans returned, within the owner's terms

An Auto-lend slot can lend again what its loans return: the keeper's roll of a repaid loan and its re-commit of a payment held while a loan runs. Until now, the Diamond widened the owner's lending-balance row in the vault for both. Now the vault widens it itself, and only within the renewal terms the owner signed when they set the money aside to lend.

The vault keeps its own record of each loan the balance funded. When a slot fills, or takes over a loan, the row gives up the principal. In that same transaction the vault records the loan against the row. It takes the figure from its own note of what the row gave up, so a record can never claim more than actually left the row. For each row it also keeps what its loans still owe.

A renewal names the loan whose return it sets aside again. The vault refuses it unless the row funded that loan. It counts as principal only what has arrived for the lender. The vault keeps that figure for each loan, and it goes up only when a payment of principal is booked as arrived, never when the debt falls. So a payment still waiting to be delivered, because the token refused the lender's vault, does not count until it is released, and a token that takes a cut on the way counts for what was received. Of what arrived, only the part not already renewed or paid out can be renewed. When the lender claims, while the loan runs, a payment held for them, the vault counts the principal in it as back, so a later renewal can never count that principal again. For a loan a slot bought below par, each unit of principal repaid returns its share of what the row paid; the discount comes back as interest. An advance the lender takes against the position is principal back too, since the loan repays that principal to the advance; if the lender repays the advance from their own money, that principal can be renewed again. Anything above that is interest. If the owner chose to lend interest again too, it is set aside with the principal. If not, only the principal is set aside, and the interest stays in the owner's vault as theirs to withdraw. A return that is only interest is then refused, so it stays claimable. The row, plus what the loans and the advances it funded still owe, must stay within the ceiling the owner signed. The renewal must come before the owner's end date. The vault must not be locked or recovered, and must not have been locked or replaced since the owner signed. The amount must also be free in the vault. Every renewal emits one event naming the row, the loan, the amount, the row after and the room left under the ceiling. Interest left out has its own event, and the roll and re-commit events state both amounts. A loan that ends without a renewal (the lender's claim, a sale, a takeover away) ends its record. A refused renewal reverts with the vault's reason.

The renewal now runs on one Diamond host on the lending-balance facet, and the roll and the re-commit call it. The aggregator adapter signs renewals without a bound or end date, because its own keeper or principal runs its rolls.

The rule for widening a row without a fresh owner proof is one shared helper in the vault. The borrowing reserve's refill rule will use it next.

The launch list's row for this rule now reads on, and every network expects it.

The Auto-lend form and its review now say so: the vault applies the signed limit, the interest choice and the end date, a limit of 0 stops re-lending even with the re-lend setting on, and interest left out stays the owner's.

Advances #3379.

> Caveat: the interest part of a renewal is bounded by the owner's ceiling and the vault's free balance, not by the loan's rate. The lender's vault does not record the rate.
> Caveat: "returned" means free in the vault. Arrivals are still booked by the Diamond until those bookings move into the vault.
> Caveat: the slot's own renewal switch stays in the Diamond for now.
