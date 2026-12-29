## Close-outs — a loan priced at opening waits for its price (Issue #5020)

A loan has one standing, priced or unpriced, fixed when it opens. A loan priced at opening is now closed out only at a price the guard vouches for.

- Where an asset of the loan has no price source, or a token's decimal count can't be read, the default or liquidation refuses, names the asset, and moves nothing. The same call goes through once the price reads. The preview gives the same refusal as the step.
- Loans with one collateral asset and basket loans follow the same rule. For a basket it covers each collateral asset and the lending asset.
- The grace-period sale anyone may post waits in the same state, because it follows the default's route. The lender position's holder can still post their own.
- Repaying, adding collateral and closing early need no change and stay open until the grace period ends.
- A loan agreed as unpriced at opening settles in kind, as both parties agreed.

The event that marked a close-out done without a price, and the default route of the same name, are retired.
