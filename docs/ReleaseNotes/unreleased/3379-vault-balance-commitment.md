## Secured vault — lending balance and reserves under the owner's commitment (PR pending)

Adding to a lending balance and funding a borrowing's reserve now work like posting an offer: the owner signs a commitment (or authorizes it from their wallet in the same transaction, or signs the transfer permit that carries it), and the vault itself widens the matching set-aside row only under that commitment. Before this change the platform wrote those rows on its own word. Now a lending balance or reserve the owner did not sign for cannot be set aside, and the vault refuses a commitment that the platform tries to apply to a different balance or reserve than the one the owner named.

Two new commitment kinds carry these steps. A lending balance commitment names the asset and the amount, and also the owner's renewal terms: the most the balance may be lent out in total through keeper renewals, whether interest may be renewed, and the date renewals stop. A ceiling of zero states that no renewal is wanted, but for now the vault only records the terms, beside the row and in an event, and the Auto-lend's own setting for lending returned money again decides whether that happens. A reserve commitment names the borrowing or loan and which reserve it funds.

Renewals themselves (the keeper rolling a repaid loan back into the same balance) are still written by the platform in this step. The next step moves them into the vault, which will only widen a balance by an amount it measured coming back from a loan that balance funded, each return used once, and never past the owner's ceiling or after the end date. The commitment already carries those terms, so the owner's signature does not change again.

Advances #3379.

> Caveat: keeper renewals of a lending balance are still platform-written until the next step of #3379 lands; the vault records the owner's renewal terms but does not yet enforce them.
