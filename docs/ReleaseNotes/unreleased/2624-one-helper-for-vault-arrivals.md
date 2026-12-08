## Secured vault — one helper puts assets into a vault and books them

When the platform puts an asset into a user's vault from its own balance (a
sale's proceeds, a refinance payment to the old lender, the unused collateral
of a swap-to-repay, a collateral sale's proceeds, the lender's share of an
extension, a consolidation leg, a payment held for a sanctioned party, a
reward), it has to do two things together: move the asset, and raise that
user's recorded holding by what actually arrived. Until now each of those
places did both by hand, side by side, and a few recorded the amount asked
for rather than the amount received.

All of them now go through one helper. It checks that the vault it was given
is the named owner's own vault, moves the asset, and records what arrived (and,
for a payment that is the owner's to withdraw, adds it to their withdrawable
balance in the same step). A vault that is not the owner's is refused before
anything moves, so the asset and the record can never name different people.
The deposits a user makes from their own wallet go through the same helper.
The reward credit from the platform's balance now also refuses a delivery that
arrives short, instead of recording the full amount.

A new pre-deploy check (step 1d7) refuses any other place that raises a vault's
recorded holding, unless it is listed with its reason: the outflow rules that
move value from one vault to another, the owner's own NFT deposits, the
protected-account payment writer, the adoption of tokens already in a vault,
the flash-loan fee a vault measured itself, the reward custody release, and
the treasury's seeding of the protocol's own backstop vault.

Returning a swap-to-repay's unspent collateral to the borrower's vault and
putting it back under the loan's lien now runs in one place, on the collateral
lien facet, which both swap-to-repay routes call; the two swap-to-repay facets
had no room left for the check. They are refreshed together with it.

No amount any user receives changes. The sanctions exemption windows that some
of these places open now cover only the finding of the vault, never the token
transfer.

Closes #2624
