# How the platform treats any token

This page is for teams behind a token or a collection. It says what the platform reads about an asset, what each reading decides, and what the platform never does for a project. It gives no advice on pricing, token sales or rewards.

## There is no listing

<!-- claim:open-to-any-token -->
There is nothing to apply for. A lender or a borrower can name any ERC-20 token, ERC-721 item or ERC-1155 item in an offer, and the platform reads the same facts about every asset, from the chain, at the moment a step needs them. No form, fee, vote or review puts a token on the platform, and none takes it off.

<!-- claim:asset-pause -->
The platform's pause keys can stop new offers and new loans in one asset. While the pause holds, repaying, adding collateral, liquidation, default and collecting what is owed stay open. Steps that let backing leave a loan, or bring in a new party or a new term, wait until the pause lifts: selling a lender position, an advance against one, handing a loan to a new borrower, extending a loan in place and withdrawing spare collateral. Each pause and each lift is recorded on the chain, where anyone can read it.

## The three readings

<!-- claim:price-guard -->
**Price.** The platform reads an asset's price through its price guard, from the price feeds on that network. When the guard cannot give a price it trusts, for example because a feed is stale or its sources disagree, the step that needed the price is refused and nothing moves.

<!-- claim:depth-tiers -->
**Depth.** The platform asks how far below that price a sale of a set size would fill on the exchanges of the same network. It asks at a small floor size and at three larger sizes. An asset with a price that passes at the floor size is liquid. Passing at the next size as well gives the first tier, then the second, then the third. Passing at a larger size never makes up for failing at a smaller one, and no other network is asked.

<!-- claim:keeper-confirmation -->
**Confirmation.** The tier a new loan uses is the lower of the tier the chain measures and the tier the platform's keeper has confirmed from its own checks. Until the keeper confirms more, an asset reads no higher than the first tier. The confirmation can only hold an asset below what the chain measures. Nobody can raise an asset above it: not the platform's team, not the keeper and not the project.

## Three separate answers

The platform answers three questions about an asset, and keeps them apart.

<!-- claim:unpriced-worth -->
**What it is worth.** A liquid asset is valued at the guard's price. An asset that is not liquid is worth nothing to every risk figure, whatever it trades for elsewhere.

<!-- claim:tier-caps -->
**What limit a loan against it opens at.** A new loan against a liquid asset opens at or below a cap on its loan-to-value, and the cap is set by the collateral's tier. The tier caps are a network setting. While they are on, a liquid asset whose depth earned no tier has a cap of zero, so it cannot back a new loan.

<!-- claim:vault-access -->
**Which vaults may use it.** Each vault owner chooses the kind of asset their vault may deal in. Every vault starts able to use only the deepest assets: the third tier, the assets the depth test sells into, and the network's coin in its wrapped form. The owner may raise the setting to every liquid asset with a tier, or to a custom setting that names each pair with an asset that is not liquid. A raise takes effect only after a wait the network sets, and a lowering takes effect at once. These vault settings are a network switch, the access gate. While a network's gate is off, every vault may use any asset and the setting has no effect.

## An asset that is not liquid

<!-- claim:unpriced-loans -->
An asset that is not liquid can still be lent or pledged, but only where both parties named it as not liquid in what they agreed to, and each party's vault has the custom setting for that pair. The custom setting is asked for only while the network's access gate is on. Such a loan has no loan-to-value and no health factor, and no price can liquidate it. If the borrower defaults, the whole collateral goes to the lender, whatever it is worth in a market. The lender may recover much less than was lent, and both parties agree to exactly that.

<!-- claim:rentals -->
An ERC-721 or ERC-1155 item is never liquid, whatever market it has. It can also be rented: the owner offers it, a renter rents it for a term, and the item stays in the owner's vault, with the renter recorded as its user until the term ends.

## What the platform never does for a project

- It never lists, reviews, ranks, promotes or endorses a token or a project.
- It never charges a project to be usable, and sells no faster way to a tier.
- It never raises a tier on request. A tier comes from the readings above, on the chain.
- It gives no advice on pricing, token sales or rewards, and makes no claim about demand for any asset.
