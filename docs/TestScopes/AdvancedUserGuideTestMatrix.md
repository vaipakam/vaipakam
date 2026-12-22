# Advanced-User-Guide-driven Test Matrix

> **The positive-flow half of this matrix describes a retired layout.**
> `SepoliaPositiveFlows.s.sol` and `AnvilNewPositiveFlows.s.sol` were split
> into the modules under
> [`contracts/script/positive-flows/`](../../contracts/script/positive-flows/)
> (#848), and each scenario now runs under the `PF-###` id of its row in
> [`PositiveFlowCoverage.md`](PositiveFlowCoverage.md), whose "Script module
> map" is the current record of which module walks which flow.
> `PositiveFlowsBase.sol` maps the old `1`-`15` and `N1`-`N26` labels used
> below to those ids. The partial and negative scripts named here are
> unchanged.

> **A sibling surface, not a replacement.** These scripts run under `forge`
> against a freshly-bootstrapped diamond and are the canonical flow coverage.
> [`ForkVerification-BaseSepolia-2026-09-24.md`](ForkVerification-BaseSepolia-2026-09-24.md)
> answers a different question — whether the deployment that is *live* behaves
> as documented — by driving a fork of it from
> [`contracts/script/fork-scenarios/`](../../contracts/script/fork-scenarios/README.md),
> with no compiler. Read them together: a fresh deploy proves the source tree
> is self-consistent, a fork proves the deployed bytecode and that
> deployment's own configuration are. Several findings in the fork write-up
> are properties of the deployment (the faucet mocks' feed and pool spot
> moving independently, so a feed-only reprice trips the oracle's
> consistency band; the registered swap venue; an artifact that no longer
> matches the chain) and could not have surfaced here.

This is the single source of truth for the three new on-chain test
scripts that exercise every flow documented in
[`packages/user-guide/content/userguide/Advanced.en.md`](../../packages/user-guide/content/userguide/Advanced.en.md):

- `contracts/script/AnvilNewPositiveFlows.s.sol` — happy paths
- `contracts/script/positive-flows/PositiveFlowsMidpoints.s.sol` — UI-testable midpoint states (chain stays at end-state for manual UI checks). It replaced `AnvilNewPartialFlows.s.sol`, `BaseSepoliaPartialFlows.s.sol` and their composer `PartialFlows.s.sol` (#3574), which posted and filled in one broadcast and stopped once the offer-age rule arrived; it also replaces the testnet seeders `SepoliaOpenOffers.s.sol` and `SepoliaActiveLoan.s.sol` (their states are MID-G, a varied open-offer book, and MID-C). It carries the states under ids MID-A to MID-G and P-G, P-H, P-N, P-O, P-P, P-Q, P-T, P-U, and P-T (a listed position with no buyer) now actually posts the listing.
- `contracts/script/positive-flows/PositiveFlowsRefusals.s.sol` — documented reverts / constraints, each required by its exact error. It replaced `AnvilNegativeFlows.s.sol` and its `NegativeFlows.s.sol` wrapper (#3574), which accepted any revert as a pass and stopped under the offer-age rule; it carries the same ids (NEG-RA1 to NEG-RA3, NEG-2, NEG-3, NEG-4, NEG-9, NEG-15, NEG-20).

For chain-agnostic full-flow runs (covering both the legacy
Sepolia-prefixed scripts AND the new-features Anvil-prefixed scripts
in one invocation per flow type), use the wrappers:

- `contracts/script/PositiveFlows.s.sol` — appends
  `SepoliaPositiveFlows` (15) + `AnvilNewPositiveFlows` (18) = 33 scenarios.

The wrappers do NOT merge state — each child's `external run()` is
dispatched in append order so the on-chain effect is exactly the
union of the children's broadcasts. Both halves of each composition
already use `Deployments.lib` for the diamond address and the
standard env-var topology, so the wrappers inherit chain-agnosticism
unchanged. See `docs/ops/DeploymentRunbook.md` §5c.

Every row below maps a guide section → a scenario in each underlying
file (the wrappers don't add scenarios; they just compose). Where a
section is read-only or out of scope for Anvil, the cell is "n/a"
with a one-line reason. Status column is updated as scenarios land.

## Landed status as of 2026-05-04

All three Anvil-broadcast scripts are complete and exit `EXIT=0`
end-to-end against a freshly-bootstrapped diamond. Per-script tally:

- **AnvilNewPositiveFlows.s.sol** — 18 scenarios PASS:
  N1, N3, N4, N5, N6, N7, N8 (with auto-unlock branch), N9, N10, N11,
  N12, N13 (zero-accrual fallback), N14 (partial unstake), N15
  (sellLoanViaBuyOffer), N18, N19, N20 (surface check), N22.
- **AnvilNewPartialFlows.s.sol** — 7 scenarios PASS:
  P-G, P-H, P-N, P-O, P-P, P-Q, P-U. (P-T skipped — pre-existing
  `createLoanSaleOffer` bugs; deeper fix tracked separately.)
- **AnvilNegativeFlows.s.sol** — 9 NEG scenarios PASS via
  `vm.prank` + simulation-only low-level call pattern:
  NEG-RA1, NEG-RA2, NEG-RA3, NEG-2, NEG-3, NEG-4, NEG-9, NEG-15, NEG-20.

Skipped on Anvil with rationale + unit-test pointers:
- N16 HF liquidation, N17 markDefaulted, N21 cancel cooldown,
  N23 swap-adapter failover, N24 secondary-oracle quorum — all need
  chain-time advance which `forge --broadcast` cannot deliver. Covered
  by per-facet `forge test` units.

  **Two of those five are now also covered end-to-end against a live
  deployment** (2026-09-24). The fork driver described in the next section
  drives the node's own `evm_increaseTime`, which is exactly what
  `forge --broadcast` cannot, so N16 (HF liquidation) and N17 (time-based
  default, via `triggerDefault`) are exercised there as A3.* — including the
  grace-window boundary and the full proceeds split. That does not retire
  their unit coverage: the fork run is a single parameterisation against one
  deployment, where the units sweep the branch space. It does close the gap
  where NEITHER a broadcast script nor a unit test showed the whole
  settlement moving real balances.
- The remaining ~20 NEG-* paths in the matrix below are covered by
  per-facet unit tests with `vm.expectRevert` for fine-grained
  message matching.

Three Diamond-level changes landed alongside the test scripts:
- `OfferFacet.createOfferInternal` — cross-facet entry that skips the
  diamond-shared `nonReentrant` modifier for callers that already
  hold it.
- `PrecloseFacet.completeOffsetInternal` — same shape, fixes the
  reentrancy collision in N6's auto-link.
- `OfferCancelFacet` — carved out of `OfferFacet` to fit EIP-170.

For the corresponding deploy / verification workflow, see
`docs/ops/DeploymentRunbook.md` §5a "Local Anvil regression sweep".

## Live testnet sweep — 2026-05-05 (Base Sepolia)

All four scripts also pass against the live Base Sepolia diamond
(`0x94F551549898d23a5645F8628dE57d2E0C56c776`, chainId 84532) after
the master-flag flip. Run order: SepoliaPositiveFlows →
AnvilNewPositiveFlows → AnvilNewPartialFlows → AnvilNegativeFlows.
Each forge script exits `EXIT=0`.

- **SepoliaPositiveFlows.s.sol** — 15/15 PASS (NFT/illiquid/classic
  ERC-20 lifecycle).
- **AnvilNewPositiveFlows.s.sol** — 18/18 PASS.
- **AnvilNewPartialFlows.s.sol** — 7/7 PASS.
- **AnvilNegativeFlows.s.sol** — 9/9 PASS.

**Total: 49 scenarios green end-to-end on the live Base Sepolia
diamond.** Same coverage holds on Sepolia (mirror) by construction
since the diamond bytecode is identical and the master flags are
flipped on both chains.

The first attempted run had AnvilNewPositive failing at N22 and
AnvilNewPartial failing immediately, both with `FunctionDisabled(1)`,
because the Range Orders Phase 1 master kill switches default
`false` on every fresh deploy and `deploy-chain.sh` was not flipping
them. The fix (added `[5b]` master-flag flip step to
`deploy-chain.sh`) is detailed in `docs/ReleaseNotes/ReleaseNotes-2026-05-05.md`.

---


| Advanced Guide § | Positive | Partial midpoint | Negative | Status |
|---|---|---|---|---|
| **§ Dashboard > Your Vaipakam Vault** | (read-only state surface) | P-A: leave non-zero ERC-20 + ERC-721 + ERC-1155 holdings in user's vault so the table renders all three asset types | n/a | partial-only |
| **§ Dashboard > Your Loans** | (read-only state surface) | P-B: leave 1 active + 1 repaid-claimable + 1 defaulted loan visible to the same user | n/a | partial-only |
| **§ Dashboard > VPFI on this chain** | (read-only state surface) | P-C: user holds VPFI in wallet + vault so the "balance / staked / tier" badges are non-trivial | n/a | partial-only |
| **§ Dashboard > Fee-discount consent** | N10: opt-in via `setVPFIDiscountConsent(true)`, user takes a loan and receives the tier discount at acceptance (borrower LIF) or settlement (lender yield fee); no borrower rebate exists since #1980 | P-D: user has `vpfiDiscountConsent=true` + non-zero vault VPFI but no active loan yet | NEG-1: try opting in while a loan is mid-cycle and verify discount applies only to NEW loans | ✓ landed 2026-05-04 |
| **§ Dashboard > Your VPFI rewards** | (claims path covered under § Rewards below) | P-E: user has accrued staking + interaction rewards but hasn't claimed | n/a | partial-only |
| **§ Offer Book > Filters / Lender Offers / Borrower Offers** | (read-only — covered by SeedAnvilOffers + scenarios that create offers) | P-F: leave 5+ active lender offers and 5+ active borrower offers across multiple assets so the filter UI exercises | n/a | partial-only |
| **§ Offer Book > Your Active Offers** | (already covered in existing flows) | P-G: leave 1 fully-filled lender offer (closed), 1 partial-filled lender offer (open with `amountFilled > 0`), 1 cancelled offer | n/a | partial-only |
| **§ Create Offer > Offer Type (Lender/Borrower)** | covered by N1 (range lender offer) + N3 (lender offer) + N4 (borrower offer) | covered | NEG-2: `creatorFallbackConsent=false` reverts `FallbackConsentRequired`. NEG-3: `lendingAsset == collateralAsset` reverts `SelfCollateralizedOffer`. NEG-4: `durationDays == 0` reverts `InvalidOfferType`. NEG-5: `durationDays > maxOfferDurationDays` reverts `OfferDurationExceedsCap`. | ✓ positive landed 2026-05-04; NEGs in `forge test` units |
| **§ Create Offer > Lending Asset (ERC-20 / ERC-721 / ERC-1155)** | covered by SepoliaPositiveFlows scenarios 1, 9, 10, 11, 12, 13 | covered | NEG-6: NFT lending offer without `prepayAsset` set reverts `InvalidAssetType` | ✓ positive landed 2026-05-04; NEGs in `forge test` units |
| **§ Create Offer > NFT Details** | covered by Sepolia-12, Sepolia-13 | covered | NEG-7: NFT-rental offer where creator no longer owns the tokenId at acceptance reverts on `safeTransferFrom` | ✓ positive landed 2026-05-04; NEGs in `forge test` units |
| **§ Create Offer > Collateral** | covered | covered | NEG-8: borrower offer where `collateralAmount` ceiling is below `amountMax × liqThreshold / 1.5` reverts `MaxLendingAboveCeiling` (Range Orders gate). NEG-9: lender offer where `collateralAmount < minCollateralFloor` reverts `MinCollateralBelowFloor`. | ✓ positive landed 2026-05-04; NEGs in `forge test` units |
| **§ Create Offer > Risk Disclosures** | covered (consent toggle) | covered | NEG-10: acceptor passes `acceptorFallbackConsent=false` → reverts `FallbackConsentRequired` | ✓ positive landed 2026-05-04; NEGs in `forge test` units |
| **§ Create Offer > Advanced Options (`allowsPartialRepay`, range, periodic interest)** | N3 (partial repay), N1 (range), N2 (periodic interest, deferred) | covered | NEG-11: range offer when `partialFillEnabled=false` reverts `FunctionDisabled(3)`. NEG-12: periodic-interest offer when `periodicInterestEnabled=false` reverts `PeriodicInterestDisabled`. NEG-13: cadence shorter than `durationDays` reverts `CadenceNotAllowed`. NEG-14: cadence on illiquid leg reverts `CadenceNotAllowedForIlliquid`. | ✓ positive landed 2026-05-04; NEGs in `forge test` units |
| **§ Claim Center > Claimable Funds** | covered (every scenario claims via `_claimBoth`) | P-H: leave 1 lender-claimable + 1 borrower-claimable visible side-by-side | NEG-15: claim before loan terminates reverts `NotClaimable`. NEG-16: double-claim reverts `AlreadyClaimed`. | ✓ positive landed 2026-05-04; NEGs in `forge test` units |
| **§ Activity > Activity Feed** | (read-only — populated by every other scenario) | P-I: ensure activity entries from at least 4 distinct flow types (createOffer, acceptOffer, repayLoan, transferObligation) are visible | n/a | partial-only |
| **§ Buy VPFI > Buying VPFI / Step 1-3** | **REMOVED** — the protocol purchase flow was deleted in #687-A; there is nothing to test. | n/a | n/a | retired (#687-A) |
| **§ Buy VPFI > Your VPFI Discount Status** | (read-only — depends on § Fee-discount consent) | P-J: user has VPFI staked at each tier boundary (Tier 0/1/2/3) so the badge colour-codes exercise | n/a | ✓ landed 2026-05-04 |
| **§ Rewards > Claim Rewards** | N13 (NEW): user accrues staking rewards for ≥1 day, claims via `RewardReporterFacet` | P-K: user has unclaimed staking + interaction rewards visible | NEG-17: claim before rewards accrue reverts | ✓ landed 2026-05-04 |
| **§ Rewards > Withdraw Staked VPFI** | N14 (NEW): user calls `withdrawVPFIFromVault(amount)` with sufficient unstaked balance | P-L: user has VPFI partially withdrawn (some still staked, some withdrawn) | NEG-18: withdraw more than staked reverts | ✓ landed 2026-05-04 |
| **§ Loan Details > Actions > Repay** | covered (every scenario repays) | P-M: loan with accrued interest (mid-term, partway through duration) so the live "owed" calc is non-trivial | NEG-19: repay past `gracePeriod` reverts `RepaymentPastGracePeriod` | ✓ positive landed 2026-05-04; NEGs in `forge test` units |
| **§ Loan Details > Actions > Partial repay** | N3 (already passing) | P-N: loan with one partial-repay applied, principal reduced, still active | NEG-20: partial repay when `allowsPartialRepay=false` reverts `PartialRepayNotAllowed`. NEG-21: partial below `minPartialBps` reverts `InsufficientPartialAmount`. | ✓ positive landed 2026-05-04; NEGs in `forge test` units |
| **§ Loan Details > Actions > Add collateral** | Sepolia-4 (already passing) | P-O: loan with 2x collateral added mid-flight | NEG-22: add collateral on a defaulted loan reverts | ✓ positive landed 2026-05-04; NEGs in `forge test` units |
| **§ Loan Details > Parties** | (read-only — populated by every loan creation) | covered by P-B | n/a | n/a |
| **§ Allowances > Allowances** | (frontend-only ERC-20 management) | n/a | n/a | n/a (frontend) |
| **§ Alerts > Threshold Ladder + Delivery Channels** | (HF watcher Cloudflare side, not contract flow) | n/a — separate fixture | n/a | deferred (worker) |
| **§ NFT Verifier** | (pure oracle view, no state change) | n/a | n/a | n/a |
| **§ Keeper Settings > Approved Keepers** | N12 (NEW): user calls `setLoanKeeperEnabled(loanId, keeper, actionBits)`, keeper executes `triggerLiquidation` / `precloseDirect` on user's behalf | P-P: user has 1 keeper enabled with `KEEPER_ACTION_TRIGGER_LIQUIDATION` action bit set on an active loan | NEG-23: keeper without action bit calls protected fn → reverts `KeeperAccessRequired`. NEG-24: non-owner / non-keeper calls protected fn → reverts | ✓ landed 2026-05-04 (N12 + P-P) |
| **§ Public Analytics Dashboard** | (read-only frontend page, no state change) | n/a | n/a | n/a |
| **§ Refinance > Step 1 + 2** | N4 (already passing) | P-Q: borrower has posted a refinance offer but new lender hasn't accepted yet (offer is open + linked) | NEG-25: refinance with smaller offer.amountMax than original principal reverts `InvalidRefinanceOffer`. NEG-26: refinance when periodic-interest period overdue reverts `RefinanceRequiresPeriodSettle`. | ✓ positive landed 2026-05-04; NEGs in `forge test` units |
| **§ Preclose > Direct (Option 1)** | Sepolia-7 (already passing) | covered by P-M (mid-term loan) | NEG-27: preclose by non-borrower reverts `KeeperAccessRequired` | ✓ positive landed 2026-05-04; NEGs in `forge test` units |
| **§ Preclose > Transfer Obligation (Option 2)** | N5 (already passing) | P-R: existing loan + Ben's takeover offer posted but Alice hasn't called transferObligation yet | NEG-28: takeover offer with `collateralAmount < loan.collateralAmount` reverts `InsufficientCollateral`. NEG-29: takeover offer with `durationDays > remainingDays` reverts `InvalidOfferTerms`. | ✓ positive landed 2026-05-04; NEGs in `forge test` units |
| **§ Preclose > Offset (Option 3)** | N6 (in flight — `completeOffsetInternal` fix building) | P-S: Alice's offset offer posted, NFT locked, Charlie hasn't accepted yet | NEG-30: cancel the offset offer (release the borrower-NFT lock) and verify lock cleared | ✓ landed 2026-05-04 (N6 + completeOffsetInternal cross-facet entry) |
| **§ Early Withdrawal (Lender)** | Sepolia-8 (already passing — sellLoanViaBuyOffer path) + N15 (NEW): the `createLoanSaleOffer + completeLoanSale` auto-link path (currently broken — same bug as completeOffset; fix mirrors `completeOffsetInternal`) | P-T: lender has posted a sale offer, link mapping `saleOfferToLoanId` populated, no buyer yet | NEG-31: sale offer where `interestRateBps` decreases reverts (lender-disadvantageous) | partial: N15 (sellLoanViaBuyOffer) landed 2026-05-04. createLoanSaleOffer auto-link path SKIPPED — pre-existing bugs (P-T rationale) |
| **§ Stuck-Token Recovery > Recovery flow** | N7 (already passing) | P-U: user's vault holds a stray ERC-20 (not in `protocolTrackedVaultBalance`), recovery untriggered | NEG-32: bad EIP-712 signature reverts. NEG-33: `declaredSource == user` reverts. NEG-34: replay with stale nonce reverts. NEG-35: deadline passed reverts. | ✓ positive landed 2026-05-04; NEGs in `forge test` units |
| **§ Stuck-Token Recovery > Sanctioned-source ban** | N8 (NEW): random sanctioned address sends tokens to user's vault; user signs recovery; oracle returns true → `vaultBannedSource[user]` set, recovery does NOT execute, ban event emitted | P-V: user is in banned state (`vaultBannedSource[user] != address(0)`) and oracle still flags the source | NEG-36: lender vault operations from a banned user revert SanctionedAddress (Tier-1) but `repayLoan` / claim still work (Tier-2) | ✓ positive landed 2026-05-04; NEGs in `forge test` units |
| **§ Stuck-Token Recovery > Disowning** | N9 (NEW): user calls `disown(token)` on tokens they don't want | P-W: user has called disown on one stray asset (event emitted) | NEG-37: disown on a token with zero balance — verify behaviour (event-only, no revert) | ✓ positive landed 2026-05-04; NEGs in `forge test` units |

## Protocol flows NOT in the Advanced User Guide

The Advanced Guide deliberately omits bot/keeper-driven, MEV-defensive, admin-only, and cross-chain mechanics. These rows complete the test scope.

| Flow class | Positive | Partial midpoint | Negative | Source |
|---|---|---|---|---|
| **Range Orders matching (bot)** | N1 (already passing — match + partial fill + dust auto-close) | P-X: lender offer with `[1k, 5k]` posted but `amountFilled == 0` (no match yet), borrower offer compatible — bot's `previewMatch` should return `Ok` | NEG-R1: matchOffers when `partialFillEnabled=false` reverts `FunctionDisabled(3)`. NEG-R2: pair with no amount overlap reverts `AmountNoOverlap`. NEG-R3: pair with no rate overlap reverts `RateNoOverlap`. NEG-R4: borrower's collateral below midpoint required reverts `CollateralBelowRequired`. NEG-R5: synthetic HF below 1.5e18 reverts `MatchHFTooLow`. NEG-R6: asset mismatch reverts `AssetMismatch`. NEG-R7: duration mismatch reverts `DurationMismatch`. | RangeOffersDesign.md |
| **HF-based liquidation (permissionless)** | N16 (NEW): borrower's HF drops < 1e18 (collateral price tanks via mock oracle), keeper calls `RiskFacet.triggerLiquidation`, 0x mock swap fires, lender + matcher receive bonus | P-Y: loan with HF in 1.0–1.5 range (warning band) so HF watcher's threshold ladder fires alerts but liquidation NOT yet permitted | NEG-L1: triggerLiquidation when HF >= 1.0 reverts `HealthFactorAboveThreshold`. NEG-L2: triggerLiquidation on a Settled loan reverts `InvalidLoanStatus`. NEG-L3: triggerLiquidation when no swap adapter configured reverts `NoSwapAdapterAvailable`. | RiskFacet.sol + Phase 7a |
| **Time-based default + liquidation** | N17 (NEW): loan duration + grace period elapsed, keeper calls `DefaultedFacet.markDefaulted`, liquid collateral swapped (0x), illiquid transferred direct to lender | P-Z: loan with `block.timestamp > endTime + gracePeriod` but `markDefaulted` NOT yet called (transitional state where someone could still race repay-vs-default) | NEG-D1: markDefaulted before grace expired reverts `LoanNotDefaultable`. NEG-D2: double markDefaulted reverts `InvalidLoanStatus`. NEG-D3: illiquid both legs without `creatorFallbackConsent && acceptorFallbackConsent` should never have been allowed at offer-create — verify enforcement. | DefaultedFacet.sol |
| **Periodic Interest Payment (T-034)** | N2 (deferred): 400-day loan with annual cadence; lender or keeper calls `settlePeriodicInterest` when period elapsed; treasury share + lender share split | P-AA: long-duration loan past first cadence boundary but not yet settled (overdue interest pending) | NEG-PI1: settle before cadence interval elapses reverts `PeriodicInterestNotDue`. NEG-PI2: settle on a non-cadence loan (`cadence == None`) reverts. | PeriodicInterestPaymentDesign.md |
| **Per-asset pause (admin)** | N18 (NEW): admin calls `pauseAsset(USDC)`, then `pauseAsset(USDC)` second time is idempotent; `unpauseAsset(USDC)` reverses | P-AB: asset paused, existing loans active, but no new offers using the paused asset can be created | NEG-PB1 (already in cross-cutting): paused asset rejects `createOffer` and `acceptOffer` | AdminFacet |
| **Global pause (admin)** | N19 (NEW): admin calls `pause()`, all entry points revert, then `unpause()` | P-AC: paused diamond, every state-modifying call reverts | NEG-PB2 (already in cross-cutting): every state-modifying entry reverts `EnforcedPause` | AdminFacet |
| **Treasury fee accrual** | N20 (NEW): take a loan, repay with interest, verify `treasuryAccruedERC20[asset]` increased by treasuryShare; admin calls `withdrawTreasury` to extract | P-AD: treasury has accrued fees from multiple loans; `getTreasuryAccrued(asset)` returns non-zero | NEG-T1: non-treasurer calls `withdrawTreasury` reverts `AccessControl`. NEG-T2: withdraw more than accrued reverts. | TreasuryFacet |
| **Per-action keeper authorization (Phase 6)** | N12 in matrix above | P-P in matrix above | NEG-23, NEG-24 in matrix above | ProfileFacet.setLoanKeeperEnabled |
| **Match-fee 1% LIF kickback** | covered by N1 (matcher receives 1% of lender's LIF) | P-AE: completed match where matcher's wallet shows the 1% kickback in lending asset | NEG-MF1: matcher == address(0) edge case — verify routed to msg.sender or treasury (consult LibOfferMatch.matcherShareOf) | RangeOffersDesign §"1% match fee" |
| **Cancel cooldown (MEV defense)** | N21 (NEW): 0-fill cancel after `block.timestamp >= createdAt + 5 min` succeeds; partial-filled cancel succeeds immediately (no cooldown) | P-AF: open offer at `createdAt + 2 min` — within cooldown window; cancel attempt should revert | NEG-CC1, NEG-CC2 in cross-cutting | RangeOffersDesign §9.2 |
| **Borrower NFT lock during preclose-offset** | covered by P-S (offset offer posted) | covered | NEG-32 (cross-cutting): try to transfer the locked borrower NFT directly via `safeTransferFrom` reverts via `LibERC721._enforceLock` | PrecloseFacet §Option 3 |
| **Range-amount + range-rate auto-collapse** | (covered by N1 + N3 — auto-collapse keeps legacy single-value byte-identical) | n/a — no distinct UI state | NEG-RA1: `amountMax < amount` reverts `InvalidAmountRange`. NEG-RA2: `interestRateBpsMax < interestRateBps` reverts `InvalidRateRange`. NEG-RA3: `interestRateBpsMax > MAX_INTEREST_BPS` reverts `InterestRateAboveCeiling`. | RangeOffersDesign §2.1 |
| **Master flag dormancy** | N22 (NEW): with `partialFillEnabled = false`, every legacy single-value offer + acceptOffer flow works byte-identically (regression that flag dormancy is non-breaking) | n/a | NEG-MF1: any range offer reverts `FunctionDisabled(1/2/3)` while flag off | RangeOffersDesign §15 |
| **Phase 7a swap adapter failover** | N23 (NEW): liquidation when 0x is degraded → falls back to 1inch → succeeds | P-AG: triggerLiquidation flow ready (HF<1) but adapter chain has only 0x configured | NEG-S7a1: all adapters disabled reverts `NoSwapAdapterAvailable` | LibSwap.sol + Phase 7a |
| **Phase 7b secondary-oracle quorum** | N24 (NEW): primary Chainlink stale → quorum from API3 + DIA returns price → loan operations continue | P-AH: primary feed at staleness threshold boundary | NEG-S7b1: only 1 of 3 oracles available reverts `OracleQuorumNotReached` | Phase 7b.2 |
| **Cross-chain VPFI buy adapter mode** | **REMOVED** — the adapter and its `VPFIBuyAdapterPaymentTokenTest.t.sol` were deleted in #687-A | n/a | n/a | retired (#687-A) |
| **Reward OApp delivery** | OUT OF SCOPE — needs LZ multi-chain setup | n/a | covered by `RewardOAppDeliveryTest.t.sol` | VaipakamRewardOApp.sol |
| **DVN policy enforcement** | OUT OF SCOPE — admin script (ConfigureLZConfig) | n/a | covered by `LZConfig.t.sol` | ConfigureLZConfig.s.sol |
| **Storage chokepoint counter parity (T-051)** | implicit in every flow that ticks `protocolTrackedVaultBalance` | n/a | NEG-CT1: directly transfer ERC-20 to a user's vault proxy + try to use the counter-tracked path → underflow reverts (this is exactly the bug we found in SepoliaPositiveFlows scenarios 3/10/11; covered by Option A patch) | T-051 design |

## Every external entry-point coverage check

Run `grep -rn "external nonReentrant" contracts/src/facets/` — every entry must have at least one positive + one negative scenario in this matrix. As of 2026-05-04 the entry-point list is:

```
AddCollateralFacet.addCollateral
ClaimFacet.claimAsLender / claimAsBorrower
DefaultedFacet.markDefaulted
EarlyWithdrawalFacet.createLoanSaleOffer / completeLoanSale / sellLoanViaBuyOffer / cancelLoanSaleOffer
LoanFacet.initiateLoan
OfferFacet.createOffer / createOfferWithPermit / acceptOffer / acceptOfferWithPermit
OfferCancelFacet.cancelOffer
OfferMatchFacet.matchOffers
PartialWithdrawalFacet.partialWithdraw
PrecloseFacet.precloseDirect / offsetWithNewOffer / completeOffset / transferObligationViaOffer
RefinanceFacet.refinanceLoan
RepayFacet.repayLoan / repayPartial / autoDeductDaily
RiskFacet.triggerLiquidation
TreasuryFacet.mintVPFI / withdrawTreasury / rotateTreasury
VPFIDiscountFacet.depositVPFIToVault / withdrawVPFIFromVault / setVPFIDiscountConsent
```

Cross-reference each against the matrix rows above. Anything missing gets added with a new N## or P-## or NEG-## ID.

## Cross-cutting negative flows (not tied to a specific guide section)

| ID | Scenario | Guide context |
|---|---|---|
| NEG-S1 | Sanctions Tier-1 deny: sanctioned address calls `createOffer` → reverts `SanctionedAddress` | retail policy doc + every Tier-1 entry |
| NEG-S2 | Sanctions Tier-2 close-out: sanctioned address can still call `repayLoan` / `claimAsBorrower` | retail policy doc |
| NEG-K1 | KYC threshold: transaction value > `KYC_THRESHOLD_USD = 2000e18` and user has `KYCTier.Tier0` → reverts `KYCRequired` (when `kycEnforcementEnabled = true` — currently OFF on retail) | KYC tier ladder |
| NEG-CC1 | Cancel cooldown: cancel an unfilled offer when `partialFillEnabled=true` and `block.timestamp < createdAt + 5 min` → reverts `CancelCooldownActive` | cancel offer |
| NEG-CC2 | Cancel cooldown bypass: cancel a partial-filled offer (`amountFilled > 0`) immediately after the partial fill — should succeed | range orders design |
| NEG-PB1 | Asset paused: `pauseAsset(USDC)` → `createOffer(usdc-as-principal)` reverts `AssetPaused` | per-asset pause |
| NEG-PB2 | Diamond paused: `pause()` → every entry-point reverts `EnforcedPause` | global pause |
| NEG-PE1 | Permit2 bad signature: `acceptOfferWithPermit` with corrupted sig reverts | Permit2 |
| NEG-PE2 | Permit2 wrong asset: `acceptOfferWithPermit` where `permit.permitted.token != offer.collateralAsset` → reverts `InvalidAssetType` | Permit2 |

## File scaffolding

```
contracts/script/
├── AnvilNewPositiveFlows.s.sol     # N1, N3, N4, N5, N6, N7 + N8/N9/N10/N11/N12/N13/N14/N15 to add
├── positive-flows/PositiveFlowsMidpoints.s.sol  # UI-testable midpoint states (staged)
└── positive-flows/PositiveFlowsRefusals.s.sol  # NEG-RA1..RA3, NEG-2, NEG-3, NEG-4, NEG-9, NEG-15, NEG-20 (staged)
```

Each script reuses the same env-var topology (`PRIVATE_KEY`,
`ADMIN_PRIVATE_KEY`, `ADMIN_ADDRESS`, `LENDER_PRIVATE_KEY` /
`LENDER_ADDRESS`, `BORROWER_PRIVATE_KEY` / `BORROWER_ADDRESS`,
`NEW_LENDER_*`, `NEW_BORROWER_*`) and the same setup pattern
(`MockChainlinkRegistry` + `MockUniswapV3Factory` + `MockSanctionsList`
deployed inside the script for chain-self-containment).

## How to add a new scenario

1. Pick the row in this matrix it satisfies. Mark status pending → in-flight → done.
2. Write the scenario inside the relevant file as a `_scenarioXX_*()` private fn.
3. Add it to `run()`'s scenario sequence.
4. Run against fresh anvil:
   ```bash
   bash contracts/script/anvil-bootstrap.sh
   forge script contracts/script/AnvilNew*.s.sol --rpc-url http://localhost:8545 --broadcast --slow
   ```
5. If a contract fix is needed, land it with the test (don't merge a test that depends on broken contract code).
6. Update the **Status** column in this file.

## Out-of-scope rationale

- **Buy VPFI** flow needs LayerZero endpoint mocks + cross-chain message simulation. Anvil is a single-chain testbed; this belongs in a separate fork test or LZ-multi-chain harness.
- **Alerts** is a Cloudflare Worker concern (`ops/hf-watcher`); covered by worker integration tests, not the contract test suite.
- **NFT Verifier** is a pure oracle view (`OracleFacet.checkLiquidity`); already exercised indirectly by every NFT scenario.
- **Public Analytics Dashboard** is a frontend page reading indexer counts and the Diamond's own view functions; no state change.
- **Allowances** is a frontend ERC-20 approval-management surface; the contract side is just `IERC20.approve` which has no Vaipakam-specific code path.
