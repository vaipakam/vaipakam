## Statement: your own share of money lent (part 2b of #4145)

The statement page now shows, for the period you picked, how much of the money you had out to lend in each asset was actually lent. It is about your own money only. It is past facts, never a rate, a forecast or a ranking.

The figure is sampled once a day at 00:00 UTC. Lent is the principal still owed on your open loans where you held the lender side at that moment. Waiting is what your open lender offers still had to lend: an offer with a range counts up to its larger amount, a collection offer by the loans it has left, and a signed offer once. Your lending balance counts as waiting only while an Auto-lend slot on that asset was active and Auto-lend was on. A lending balance only ever backs slots, never an offer, so no money is counted twice. The share is the sum of the daily lent amounts over the sum of lent plus waiting, across the days that held either. The page shows the share, the days counted and both sums, so the figure can be checked by hand.

A day whose inputs cannot be read exactly is left out and counted by its reason, never estimated. The reasons are: the index had not read that far; a held loan has no readable opening; who held a loan is not known because two wallets took it in the same second; a loan's principal is not stated by the stored events; an open offer's amount or end could not be read; and a loan's principal after an internal match was not read.

That last reason needed new data. An internal match states no principal for the loans it changes. So when the indexer handles a match it now stores the principal it reads at that match's block, one row per loan and match. If that read is missing, the day is left out.

The app checks every answer with the shared parser before showing it. The parser works the share out again from the two sums and refuses an answer whose stated share differs, or one for another wallet, network or period. While the index is still recording which wallets older events name, no figure is given and the page says why.

Advances #4145 (part 2b).
