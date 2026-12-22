# Release Notes — 2026-12-16

Today's changes cover the alpha05 app, how the app handles unreadable figures, the indexer, and a fresh testnet deploy.

**alpha05.** A MetaMask wallet that has accepted MetaMask's smart account upgrade is no longer shown as an unknown delegation. The app keeps a short per-network list of wallet providers' own smart account contracts and names a match calmly, with an explanation behind the help icon. The owner still confirms it once per wallet and network before any signature. A delegation to any other contract keeps the strong warning and still stops every signature until the owner confirms it.

**Unknown, not zero.** A failed contract read now shows as unknown, never as zero or "nothing there". The screen says it cannot read the figure and does not offer Max or a claim from it. This fixes the VPFI page, where an unreadable pledged amount made the whole vault balance look free to withdraw. Only a confirmed missing route may read as absent, and then the screen hides that feature instead of showing a zero. One gap remains: the Claim Center's claim-all card still leaves out a leg whose read failed without saying so. That is tracked separately.

**Indexer.** The indexer builds its event table the first time a log is decoded, and each distinct event signature is hashed once. Worker startup drops from about 1.8 seconds to about 0.1 seconds, which is back within Cloudflare's startup limit. What the indexer decodes is unchanged.

**Testnet deploy.** All contracts are freshly deployed on Base Sepolia, Arbitrum Sepolia and BNB testnet. This change carries the new deployment records and the deployments bundle only.
- All three Diamonds share one address, with 161 facets each, and the indexer starts a new epoch on each chain.
- Each Diamond was born paused. Setup was applied before launch, and the Base Sepolia reward pool holds 100,000 VPFI.
- Rewards are armed from day 1, so launch is 16 Dec 00:00 UTC.
- The fork rehearsal was skipped by owner decision.
- Base Sepolia and BNB testnet keep an instant-market fill limit of 1, while Arbitrum Sepolia has 2. The desired-state file asks for 2 everywhere and needs an owner decision.

## alpha05: MetaMask's own smart account is no longer shown as an unknown delegation

A MetaMask wallet that has accepted MetaMask's smart account upgrade carries an EIP-7702 delegation to MetaMask's own account contract. The new app read that as a delegation the owner had not confirmed, showed the red warning and stopped every signature until the owner pressed "I set this delegation", although the owner had set nothing outside the wallet itself.

The app now keeps a short list of wallet providers' own smart account contracts, per network, each taken from the provider's published deployments (for MetaMask, its delegation framework 1.3.0 smart account, listed in MetaMask's deployments package on every network the app serves). A wallet delegated to one of them is named calmly as that provider's smart account, with an explanation behind the help icon, in place of the red warning. It is still a delegation, so it is confirmed once per wallet and network with a plain "I use this MetaMask smart account" button before the app asks for a signature, as the specification asks of every delegation.

A delegation to any other contract, or to a listed contract on a network the provider does not list, keeps the strong warning and still stops every signature until the owner confirms it. The help panel now also fills the provider's name into its explanation.

_Committed 2026-12-16 05:44 UTC (dd65a5349)._
<!-- assembled-fragment: 3434-wallet-provider-delegation.md sha256=963d6d67b806c095fa4de58edb6d83bb5cc7f152efb657b518abccb7f38bdb2f -->

## Thread — An unreadable figure shows as unknown, never zero (PR #4642)

Several app reads turned a failed contract read into zero or "nothing there". The clearest case was the VPFI page: when the amount of VPFI pledged to open loans could not be read, it was taken as zero, so the whole vault balance looked free to withdraw and Max offered all of it.

The rule is now one sentence. A failed read is unknown: the screen says it cannot read the figure now, and never offers Max or a claim from it. Only a confirmed missing route, where the Diamond itself answers that it has no such function, may read as "absent", and only where the screen then hides that feature: absence is never shown as a zero balance, claim or entitlement. Every other failure, a revert or empty return data included, is unknown.

Applied reader by reader: the pledged VPFI amount and the protected-account hold-back feed the withdrawable figure and Max, so any failure of either, a missing route included, leaves the VPFI snapshot unknown. The vault's deposit list is read the same way, so a deposit never drops off the vault page. The interaction rewards card is hidden on a network without rewards rather than saying there is nothing to claim, and the held sanctions reward shows no line there. A loan's fee entitlement, the reward claim window and the reward expiry countdown, where absent, each hide their own line and draw no figure. The reward claim preview no longer reads empty return data as "nothing owed"; it reports the preview as unavailable.

A sweep of the other catch blocks near contract reads found no further reader that turns a failure into a figure: the rest already read named contract errors, return unknown, or refuse the step.

Closes #4641.

> Caveat: the Claim Center's claim-all card still leaves out a leg whose read failed without saying so; that is tracked separately.

_Committed 2026-12-16 09:22 UTC (2b7a86cb8)._
<!-- assembled-fragment: 4641-unknown-not-zero.md sha256=f38b2d134547b735f1d1379cc398e8b3b52bee5a47bf761c1cd342aa5aff112c -->

## Indexer starts within Cloudflare's startup limit again

The indexer built every event's topic hash when the Worker loaded, once per facet that repeats the shared events. As the contracts grew, that work passed Cloudflare's startup CPU limit and the fresh testnet deploy's indexer publish was refused, leaving the live indexer on an older build.

The table of events is now built the first time a log is decoded, and each distinct event signature is hashed once. Measured locally, the Worker's startup went from about 1.8 seconds to about 0.1 seconds. What the indexer decodes is unchanged.

_Committed 2026-12-16 02:29 UTC (eaf9718a2)._
<!-- assembled-fragment: indexer-startup-cpu.md sha256=78db94634916bdf7a82526beedf3f800cf0cedd1ee442d6072e977b2c3bd789a -->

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

_Committed 2026-12-16 02:29 UTC (eaf9718a2)._
<!-- assembled-fragment: testnet-fresh-deploy-base-arb-bnb.md sha256=f2508af1ad6b924ae98535fa831f96fdb65d9cda1d94cc364f664a42713370fa -->
