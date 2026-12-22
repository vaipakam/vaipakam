## Keeper — the matcher's basket match step (basket loans part D)

The keeper's matcher can now match a lender's basket offer with a borrower's basket offer through the permissionless basket match. It ships disarmed: the step runs only once an owner sets `BASKET_MATCH_ENABLED`, on top of `KEEPER_ENABLED`.

A basket offer names two or three collateral assets in place of one, and its single collateral reads as zero. Each run the matcher asks every such offer for its kind and legs, and keeps the basket offers out of the ordinary walk, where the single match would only refuse them. An offer whose kind could not be read stays in the ordinary walk, as before, and is read again next run.

For each pair of a lender's and a borrower's basket offer, the step first checks for free what it can read from the offers: the same lending asset and term, the borrower's whole amount within the lender's range and remaining room, and every asset the borrower pledges named by the lender. It then asks the contract's basket preview. That preview does not run loan creation's own checks (each leg's price and limits, the price-move guards, the opening health factor), so before sending the step simulates the match from the keeper's account. A refusal there costs no gas and is logged by its error name. Pairs are walked fairly across lender and borrower wallets, at most 100 previews and 5 sends a run.

The step moves no funds of its own. The loan opens through the borrower offer's ordinary acceptance, from the two parties' own vaults, and the keeper receives the matcher's slice of the opening fee the protocol sets. The permissionless-steps ledger now records the basket match as backed by this step.

Advances #4537. The basket Auto-lend slot fill follows with part A3d-2.
