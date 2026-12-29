## The acceptance preview answers for NFT rentals (PR #5309)

The preview the apps ask before accepting an offer failed for every NFT rental,
because it asked the lending limit about a collateral a rental does not have. It
now asks that limit only for a loan of one ERC-20 against another, as opening a
loan does. A rental's preview says again whether the rental can be accepted.
