## Thread — An Auto-lend slot's history, served by the index (PR #5151)

The index now serves one Auto-lend slot's history at `/loans/slot-history`. A history card can show it without working anything out itself. Every figure describes past loans and is labelled "past loans, not a forecast"; nothing in it suggests a rate to the slot's owner.

The slot's terms come from its own set and cancel records, with the time the terms in force were first set. Setting the same terms again keeps that time. Any changed term, a changed market link, or a set after a cancel starts it again. When the slot has more terms records than one answer reads, and they don't reach that moment, it is stated as unknown. When the slot's lowest rate follows a market rate, the answer says so.

The rate comparison covers loans opened on the same pair in the last 30 days that the slot could have made. It gives the lowest rate, the highest, and the rate below which half the amount opened. A loan counts only when its opening terms and amount are confirmed, its term is one the slot accepts, it is at least the slot's smallest fill, and its lender and borrower were different wallets. Loans left out are counted by reason, also those whose terms or amount are not confirmed. With fewer than five such loans, or fewer than three borrowers, the answer says there are not enough and gives no figure.

The share of time lent is the slot's principal out on loan divided by the money behind the slot, weighted by time. The money behind it is that principal plus what the slot could still lend: the lesser of its unused limit and its owner's lending balance in that asset, or nothing when that is under its smallest fill. One balance stands behind all the owner's slots in an asset, so it may count for several of them. The share covers up to 30 days, never from before the terms in force, and ends when the slot was cancelled or its lending window closed. When the record doesn't cover the period, the share is stated as unavailable with its reason, never estimated.

Every period ends at the time the index has read to, and the answer states that time. Until the index has first caught up with a network, the route gives no figure.

A slot that accepts several assets together is not covered and is refused by name. The route shares the lender reads' limit per address, and a migration adds two indexes so each read starts at the owner's own records.
