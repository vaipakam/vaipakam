## Thread — Fresh testnet deploy on Base Sepolia, Arbitrum Sepolia and BNB testnet

A fresh deploy of every contract from main ee5c10b on the three testnets. All
three Diamonds sit at 0x8dfc4E2cb6e68A7427a165E16496cd9e7E4cD66B (161 facets);
the earlier Diamonds are recorded in the archive manifest, so the indexer starts
a new epoch on each chain. This change carries the new deployment records, the
consolidated deployments bundle the apps and Workers read, and nothing else.

Each Diamond was born paused. The cross-chain wiring, the test tokens, the
configure step (including the seventeen position-NFT pictures on IPFS), the
roles, Terms v1, the settings profile and the sanctions clearance were applied
before launch. The canonical reward pool on Base Sepolia holds 100,000 VPFI,
moved from the treasury to the admin by the owner and paid in by the admin with
fundRewardPool. Rewards are anchored at 15 Dec 00:00 UTC and armed from day 1,
so the launch is 16 Dec 00:00 UTC.

The fork rehearsal was skipped by owner decision; each contracts phase records
that reason. Base Sepolia's rehearsal had passed its contracts phase.

> Caveat: setInstantMaxFills(2) is not applied on Base Sepolia or BNB testnet. The contract's fill limit there is 1 (EIP-7825 gas cap), so both keep the network default of 1; Arbitrum Sepolia has 2. The desired-state file asks for 2 everywhere and needs an owner decision.
> Caveat: the arb-sepolia and bnb-testnet provenance stamps read "(dirty)" because the phases ran one after another and the first chain's uncommitted records counted; the source tree was clean.
> Caveat: deploy-plan.mjs still emits the reward-custody activation steps that configure now performs itself, and does not pin BNB testnet's gas price on its hand steps; both are follow-ups for the deploy tooling.
