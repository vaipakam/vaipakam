### A rental's KYC value counts its rent (#3044)

Closes #3044.

The value the KYC tiers are compared against now has one rule, used by every
step that asks it. For an ERC-20 loan it is the liquid value of the principal
plus the liquid value of the collateral, as before. For an NFT rental it is
the whole term's rent, the daily rate times the duration in the payment asset,
which is what the specification calls a rental's total value. Before, a
rental was valued by the rented NFT, which counts as zero, so with KYC
enforcement on a rental never asked either party for a tier, whatever the
rent.

The accept, the match, the previews and the time-based default use the rule
for a loan about to open or already open, and so do the steps where a new
party steps into a live loan (a sale, a takeover or a borrower handover),
which before valued a rental at zero too.

Nothing changes on the retail deployment, where KYC enforcement is off.
