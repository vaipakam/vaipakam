// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {DeployDiamond} from "../../script/DeployDiamond.s.sol";
import {DiamondFacetNames} from "./DiamondFacetNames.sol";

/**
 * @title  SelectorCoverageTest
 * @notice Issue #71 guardrail — two static, pre-deploy checks on the
 *         Diamond's selector routing:
 *
 *         1. `test_DeployDiamond_RoutesEveryFacetSelector` — every
 *            external/public function compiled into a facet is actually
 *            cut into the Diamond by `DeployDiamond.s.sol`.
 *         2. `test_NoSelectorCollisionAcrossFacets` — no two distinct
 *            function signatures across the facet set hash to the same
 *            4-byte selector (a real collision makes `diamondCut`
 *            revert, so the Diamond cannot be deployed at all).
 *
 * @dev    The Diamond's selector -> facet routing is hand-maintained in
 *         the `_get<Facet>Selectors()` lists of `DeployDiamond.s.sol`.
 *         When a new external/public function is added to a facet, its
 *         selector must be added to the matching list by hand. If that
 *         is missed, the function exists on the facet contract but the
 *         Diamond never routes it — every call reverts
 *         `FunctionDoesNotExist`, silently, until runtime. The
 *         `.facetCount` source-of-truth check (Issue #69) catches a
 *         missing whole *facet*; it cannot catch a facet that is present
 *         but missing some of its *selectors*. This test closes that gap.
 *
 *         How the coverage check works — with no second hand-maintained
 *         selector list to drift against:
 *           1. The authoritative selector set of a facet is its compiled
 *              ABI. Each facet artifact (`out/<Facet>.sol/<Facet>.json`)
 *              carries a `methodIdentifiers` object listing every
 *              external/public signature the compiler emitted.
 *           2. This test contract inherits `DeployDiamond`, so it calls
 *              the very same `_get<Facet>Selectors()` lists the real
 *              deploy uses and unions them into one routed set.
 *           3. For every facet, every signature in its `methodIdentifiers`
 *              is hashed to its 4-byte selector and checked against that
 *              routed set.
 *
 *         A *global* routed set (not per-facet) is used deliberately: a
 *         function inherited by several facets — e.g. `supportsInterface`
 *         appears in `DiamondLoupeFacet` and in any ERC-165 facet — is
 *         cut exactly once, under a single owning facet. A per-facet
 *         check would false-positive on the other facets; the global set
 *         does not, while still catching a selector cut by *no* facet.
 *
 *         The facet set comes from the shared `DiamondFacetNames` list,
 *         which both this test and `FacetSizeLimitTest` consume — so the
 *         two guardrails cannot drift onto different facet sets.
 *
 *         Scope: this test guards the production `DeployDiamond` list.
 *         `HelperTest.sol`'s parallel test-Diamond lists are exercised
 *         by every `forge test` run already (a missing selector breaks
 *         whichever test calls it), so they are not re-checked here.
 *
 *         Maintenance: when a facet is added to the Diamond, add it to
 *         `DiamondFacetNames.cutFacetNames()` AND add its
 *         `_get<Facet>Selectors()` call to `_populateRoutedSet()` below.
 */
contract SelectorCoverageTest is Test, DeployDiamond, DiamondFacetNames {
    /// @dev Global set of every selector routed by DeployDiamond's cut
    ///      lists — the union of all `_get<Facet>Selectors()`.
    mapping(bytes4 => bool) private _routed;

    /// @dev Collision tracking — selector -> the first signature seen to
    ///      hash to it. A second, *different* signature hashing to the
    ///      same selector is a 4-byte collision.
    mapping(bytes4 => string) private _firstSigFor;

    // ─── 1. Coverage ──────────────────────────────────────────────────

    /// @notice Every compiled facet selector must be cut into the Diamond.
    function test_DeployDiamond_RoutesEveryFacetSelector() public {
        _populateRoutedSet();

        string[204] memory facets = cutFacetNames();
        uint256 missing;
        for (uint256 i; i < facets.length; ++i) {
            string memory name = facets[i];
            string[] memory sigs = this.facetSelectorSignatures(name);
            for (uint256 j; j < sigs.length; ++j) {
                bytes4 sel = bytes4(keccak256(bytes(sigs[j])));
                if (!_routed[sel]) {
                    ++missing;
                    emit log_named_string(
                        string.concat("UNCUT  ", name, " ::"), sigs[j]
                    );
                }
            }
        }
        assertEq(
            missing,
            0,
            "facet function(s) logged above are not cut into the Diamond "
            "by DeployDiamond.s.sol -- add each selector to the matching "
            "_get<Facet>Selectors() list"
        );
    }

    // ─── 2. Collision ─────────────────────────────────────────────────

    /// @notice No two distinct facet function signatures may share a
    ///         4-byte selector — such a collision makes `diamondCut`
    ///         revert and the Diamond undeployable.
    function test_NoSelectorCollisionAcrossFacets() public {
        string[204] memory facets = cutFacetNames();
        uint256 collisions;
        for (uint256 i; i < facets.length; ++i) {
            collisions += _recordAndCountCollisions(facets[i]);
        }
        // `DiamondCutFacet` is absent from `cutFacetNames()` (it is
        // constructor-installed, not cut), but its `diamondCut` selector
        // IS live on the Diamond from construction onward. A facet
        // function colliding with it would make the real `Add` cut
        // revert, so it must be in the collision scan.
        collisions += _recordAndCountCollisions("DiamondCutFacet");
        assertEq(
            collisions,
            0,
            "4-byte selector collision(s) logged above -- two distinct "
            "facet functions hash to the same selector; the Diamond "
            "cannot be cut until one is renamed"
        );
    }

    /// @dev Record a facet's selectors into `_firstSigFor` and count any
    ///      that collide with an already-seen *different* signature. An
    ///      identical signature inherited by two facets is not a
    ///      collision — it is cut once, under one owning facet.
    function _recordAndCountCollisions(string memory facet)
        private
        returns (uint256 found)
    {
        string[] memory sigs = this.facetSelectorSignatures(facet);
        for (uint256 j; j < sigs.length; ++j) {
            bytes4 sel = bytes4(keccak256(bytes(sigs[j])));
            string memory seen = _firstSigFor[sel];
            if (bytes(seen).length == 0) {
                _firstSigFor[sel] = sigs[j];
            } else if (keccak256(bytes(seen)) != keccak256(bytes(sigs[j]))) {
                ++found;
                emit log_named_string(
                    "COLLISION  selector clash",
                    string.concat(seen, "  <=>  ", sigs[j])
                );
            }
        }
    }

    // ─── Helpers ──────────────────────────────────────────────────────

    /// @dev Read a facet's full external/public signature set from its
    ///      compiled artifact. forge writes one artifact per source file
    ///      at `out/<File>.sol/<Contract>.json`; for every facet the file
    ///      basename equals the contract name.
    ///      Read through an external self-call (#4211): the artifact JSON is
    ///      large and EVM memory is never freed within a frame, so reading
    ///      all of the facets in the test's own frame ran past the memory
    ///      limit once the facet count grew. Each read now lives in its own
    ///      call frame and only the signatures come back.
    function facetSelectorSignatures(string memory facet)
        external
        view
        returns (string[] memory)
    {
        // forge-lint: disable-next-line(unsafe-cheatcode)
        string memory json = vm.readFile(
            string.concat("out/", facet, ".sol/", facet, ".json")
        );
        return vm.parseJsonKeys(json, ".methodIdentifiers");
    }

    /// @dev Union every `_get<Facet>Selectors()` list into `_routed`.
    ///      Mirrors the `cuts[0..34]` assignments of `DeployDiamond.run()`
    ///      — keep this in step when a facet is added or removed.
    function _populateRoutedSet() private {
        _addAll(_getLoupeSelectors());
        _addAll(_getOwnershipSelectors());
        _addAll(_getAccessControlSelectors());
        _addAll(_getAdminSelectors());
        _addAll(_getProfileSelectors());
        _addAll(_getOracleSelectors());
        _addAll(_getOracleAdminSelectors());
        _addAll(_getNftSelectors());
        _addAll(_getVaultFactorySelectors());
        _addAll(_getOfferCreateSelectors());
        _addAll(_getOfferParallelSaleSelectors());
        _addAll(_getOfferAcceptSelectors());
        // #1835 — borrower-LIF charge split out of OfferAcceptFacet.
        _addAll(_getOfferAcceptFeeSelectors());
        _addAll(_getOfferAcceptTermsSelectors());
        _addAll(_getOfferPreviewSelectors());
        _addAll(_getLoanSelectors());
        _addAll(_getLoanOpenRecordSelectors()); // #3851
        _addAll(_getCadenceAdmissionSelectors()); // #4475
        _addAll(_getBasketSelectors()); // #4537
        _addAll(_getBasketOfferSelectors()); // #4537 A3
        _addAll(_getBasketLoanSelectors()); // #4537 A3b
        _addAll(_getBasketAcceptSelectors()); // #4537 A3b
        _addAll(_getBasketSignedOfferSelectors()); // #4537 A3c
        _addAll(_getBasketSlotSelectors()); // #4537 A3d
        _addAll(_getBasketSaleSelectors()); // #4537 part C
        _addAll(_getBasketLiquidationSelectors()); // #4537 part C2
        _addAll(_getBasketReduceSelectors()); // #4537 part C2b
        _addAll(_getBasketReduceSaleSelectors()); // #4537 the liquidation's leg sales
        _addAll(_getBasketMatchSelectors()); // #4537 A3b-2
        _addAll(_getBasketSlotMatchSelectors()); // #4537 A3d-2
        _addAll(_getBasketOpenSaleSelectors()); // #4537 part C3
        _addAll(_getBasketOpenStepSelectors()); // #4537 part C3
        _addAll(_getBasketHolderStepSelectors()); // #4537 part C3b
        _addAll(_getBasketExitSelectors()); // #4537 part C3c
        _addAll(_getBasketExitPlanSelectors()); // #4537 part C3c
        _addAll(_getBasketInKindSelectors()); // #4537 part C4
        _addAll(_getSignedCollectionOfferSelectors()); // #4734
        _addAll(_getMatchPreviewSelectors()); // #4734
        _addAll(_getRepaySelectors());
        // Issue #66 — periodic-interest + NFT-rental daily-deduction
        // cluster split out of RepayFacet.
        _addAll(_getRepayPeriodicFacetSelectors());
        // T-090 — Borrower-initiated swap-to-repay surface.
        _addAll(_getSwapToRepayFacetSelectors());
        _addAll(_getSwapToRepayPartialFacetSelectors());
        // T-090 v1.1 (#389) — intent-based swap-to-repay sibling.
        _addAll(_getSwapToRepayIntentFacetSelectors());
        // T-090 v1.1 (#389) — intent-based swap-to-repay config knobs.
        _addAll(_getIntentConfigSelectors());
        _addAll(_getDefaultedSelectors());
        _addAll(_getRiskSelectors());
        _addAll(_getClaimSelectors());
        _addAll(_getClaimViewSelectors());
        _addAll(_getLenderIntentViewSelectors());
        _addAll(_getAddCollateralSelectors());
        _addAll(_getTreasurySelectors());
        _addAll(_getEarlyWithdrawalSelectors());
        _addAll(_getEarlyWithdrawalDirectSelectors());
        _addAll(_getPartialWithdrawalSelectors());
        _addAll(_getPrecloseSelectors());
        _addAll(_getRefinanceSelectors());
        _addAll(_getMetricsSelectors());
        _addAll(_getVpfiTokenSelectors());
        _addAll(_getVpfiDiscountSelectors());
        // T-087 Sub 1.B — single-home accumulator facet (carved off
        // {LibVPFIDiscount} for EIP-170 budget; see facet docstring).
        _addAll(_getVpfiDiscountAccumulatorSelectors());
        // T-087 Sub 2.C — mirror-side Diamond ingress for the cross-
        // chain tier push. Owns the `userTierCache` writer.
        _addAll(_getMirrorTierReceiverSelectors());
        // T-087 Sub 2.D — protocol-funded mirror broadcast orchestrator.
        _addAll(_getProtocolBroadcastSelectors());
        // T-087 Sub 3.B — 1inch LOP v4 callback dispatcher.
        _addAll(_getIntentDispatchFacetSelectors());
        // T-092 Phase 1 (#499) — auto-lifecycle consent surface.
        _addAll(_getAutoLifecycleFacetSelectors());
        // #407 PR 2 (2026-06-12) — encumbrance mutate facet.
        _addAll(_getEncumbranceMutateFacetSelectors());
        // #396 v0.5 — gasless signed off-chain offer book.
        _addAll(_getSignedOfferFacetSelectors());
        // #393 v1 — LenderIntentVault standing-terms surface.
        _addAll(_getLenderIntentFacetSelectors());
        _addAll(_getAggregatorAdapterFactorySelectors());
        _addAll(_getFlashLoanFacetSelectors());
        _addAll(_getVaultRepaySelectors());
        _addAll(_getVaultAssetRepaySelectors());
        // #594 — consolidation primitive: Diamond NFT receiver hooks +
        // standalone holder-only entry points.
        _addAll(_getReceiverFacetSelectors());
        _addAll(_getConsolidationFacetSelectors());
        // #671 — self-sovereign progressive risk-access facet.
        _addAll(_getRiskAccessFacetSelectors());
        // #1104 — RiskPreviewFacet: preview cluster + cross-facet gate asserts.
        _addAll(_getRiskPreviewFacetSelectors());
        // #687-B: _getStakingRewardsSelectors removed with the 5% staking yield.
        _addAll(_getInteractionRewardsSelectors());
        _addAll(_getRewardClaimFacetSelectors());
        _addAll(_getRewardHorizonSweepSelectors());
        _addAll(_getPerkSelectors());
        _addAll(_getRewardBroadcastSelectors());
        _addAll(_getInteractionRewardsLensSelectors());
        _addAll(_getRewardReporterSelectors());
        _addAll(_getRewardAggregatorSelectors());
        _addAll(_getRewardRemittanceSelectors());
        _addAll(_getRewardRemittanceLensSelectors());
        _addAll(_getRewardRemitDestinationSelectors());
        _addAll(_getRewardCompensationDispatchSelectors());
        _addAll(_getRewardCommitmentSelectors());
        _addAll(_getRewardCustodySelectors());
        _addAll(_getRewardReconciliationSelectors());
        _addAll(_getRewardIngressSelectors());
        _addAll(_getRewardEpochSelectors());
        _addAll(_getRewardEpochViewSelectors());
        _addAll(_getRewardStagingSelectors());
        _addAll(_getRewardClaimWalkSelectors());
        _addAll(_getRewardSweepWalkSelectors());
        _addAll(_getRewardForfeitWalkSelectors());
        _addAll(_getRewardStagingSettleSelectors());
        _addAll(_getRewardStagingDomainSelectors());
        _addAll(_getRewardClosureSelectors());
        _addAll(_getRewardEraSelectors());
        _addAll(_getServiceCapacitySelectors());
        _addAll(_getOfferMatchIntentSelectors());
        // #1566 slice 2 - the fallback-custody host.
        _addAll(_getFallbackCustodySelectors());
        // #2472 - the swap-attempt host.
        _addAll(_getSwapAttemptSelectors());
        _addAll(_getTreasuryFeeSelectors());
        // #2419 - the valuation host.
        _addAll(_getNumeraireValueSelectors());
        // #2769 - the paid-notification fee host.
        _addAll(_getNotificationFeeSelectors());
        _addAll(_getSaleExitVerdictSelectors());
        _addAll(_getSellerClaimSelectors());
        _addAll(_getLenderRecoverySelectors());
        _addAll(_getRefinancePayoffSelectors());
        _addAll(_getForcedSaleSelectors());
        _addAll(_getRateModelSelectors());
        _addAll(_getNftMetadataSelectors());
        _addAll(_getRepatriationSelectors());
        _addAll(_getConfigSelectors());
        _addAll(_getNumeraireConfigSelectors());
        _addAll(_getLegalSelectors());
        _addAll(_getOfferMatchSelectors());
        _addAll(_getOfferCancelSelectors());
        // #193 — in-place offer modification facet.
        _addAll(_getOfferMutateSelectors());
        _addAll(_getMetricsDashboardSelectors());
        _addAll(_getPayrollSelectors());
        _addAll(_getRiskMatchLiquidationSelectors());
        // #66 + #633 — split-route HF liquidator carved out of RiskFacet.
        _addAll(_getRiskSplitLiquidationSelectors());
        // The discounted liquidation route, moved off RiskFacet (EIP-170).
        _addAll(_getRiskDiscountedLiquidationSelectors());
        // Protected account mode and the depository vault.
        _addAll(_getProtectedAccountSelectors());
        _addAll(_getVaultPayoutSelectors());
        _addAll(_getVaultDepositorySelectors());
        // #3242 — the offer book's entry step and bounds.
        _addAll(_getOfferBookSelectors());
        _addAll(_getSaleFloorSelectors());
        _addAll(_getPriceRecordSelectors());
        _addAll(_getLiquidationFormSelectors());
        _addAll(_getLoanFiguresSelectors());
        _addAll(_getVaultOutflowSelectors());
        _addAll(_getForcedSalePreviewSelectors());
        _addAll(_getOfferPriceGuardSelectors());
        // #3443 — the signed-offer keeper-matcher, split off OfferMatchFacet.
        _addAll(_getSignedOfferMatchSelectors());
        _addAll(_getAutoLifecycleSettingsSelectors());
        _addAll(_getPrecloseOffsetSelectors());
        // #3410 — the loan clock's disclosure, split off LoanFacet.
        _addAll(_getLoanClockSelectors());
        _addAll(_getMarketLedgerSelectors());
        _addAll(_getInstantMarketSelectors());
        _addAll(_getInstantFillSelectors());
        _addAll(_getInstantTakeoverSelectors());
        _addAll(_getOfferMaterializeSelectors());
        _addAll(_getCollectionOfferSelectors());
        _addAll(_getReadyBalanceSelectors());
        _addAll(_getFeeLevelsSelectors());
        // #3669 — the refused settlement leg host.
        _addAll(_getSettlementLegSelectors());
        // #3246 part 2 — the clawback host.
        _addAll(_getRecoveryClawbackSelectors());
        // #3685 — the new-loan cap host and collateral concentration.
        _addAll(_getCollateralConcentrationSelectors());
        _addAll(_getCollateralLienSelectors());
        _addAll(_getStandingInstructionSelectors());
        _addAll(_getIntegratorSelectors());
        _addAll(_getStandingOfferCheckSelectors());
        _addAll(_getReferralSelectors());
        _addAll(_getRateLinkSelectors());
        // #3843 — the sale reads, split off RiskPreviewFacet.
        _addAll(_getSaleAdmissionSelectors());
        _addAll(_getIntentPreviewSelectors());
        _addAll(_getExitInstructionSelectors());
        _addAll(_getLendingBalanceSelectors());
        _addAll(_getBorrowingSelectors());
        _addAll(_getStandingInstructionPlanSelectors());
        _addAll(_getExitInstructionSettingsSelectors());
        // #3902 — split off EarlyWithdrawal and RewardStagingDomain.
        _addAll(_getEarlyWithdrawalSettleSelectors());
        _addAll(_getRewardStagingViewSelectors());
        _addAll(_getAutoExtendChargeSelectors());
        // #3760 — lender cash-out; #3667 part D — the position worth read.
        _addAll(_getLenderCashOutSelectors());
        _addAll(_getLenderAdvanceSelectors());
        _addAll(_getLenderAdvanceRuleSelectors());
        _addAll(_getLenderSideSelectors());
        _addAll(_getPositionWorthSelectors());
        _addAll(_getFallbackMatchLegSelectors());
        _addAll(_getOutflowLimitSelectors());
        _addAll(_getOutflowLimitViewSelectors());
        _addAll(_getGraceSaleSelectors());
        _addAll(_getGraceSaleQuoteSelectors());
        _addAll(_getGraceNftSaleSelectors());
        _addAll(_getLastSaleSelectors());
        _addAll(_getLastSaleViewSelectors());
        _addAll(_getSafetyStepSelectors());
        _addAll(_getLoanTermsSelectors());
        _addAll(_getLoanChangeSelectors());
        _addAll(_getClaimPartsSelectors());
        _addAll(_getSharedTopUpSelectors());
        _addAll(_getReserveRefillSelectors());
        _addAll(_getStandingInstructionStepSelectors());
        _addAll(_getSwapToRepaySettleSelectors());
        _addAll(_getCollateralSwapSelectors());
        _addAll(_getCollateralSwapCheckSelectors());
        _addAll(_getTreasuryParkSelectors());
        // #4132 — the rate auction.
        _addAll(_getRateAuctionSelectors());
        _addAll(_getRateAuctionSettleSelectors());
        _addAll(_getConfidenceTierSelectors()); // #4083
        _addAll(_getConfidenceReadingSelectors()); // #4083 split
        // T-086 step 5 — `PrepayListingFacet` (executor↔diamond trust
        // boundary for Seaport prepay collateral sales). Selector
        // helper lives on `DeployDiamond.s.sol` like every other facet.
        _addAll(_getPrepayListingSelectors());
        // T-086 step 6 — `NFTPrepayListingFacet` (borrower-facing
        // post / update / cancel / cancelExpired entry points for
        // the FIXED-PRICE Seaport prepay listing flow).
        _addAll(_getNFTPrepayListingSelectors());
        // T-086 Round-5 Block B (#309) — `NFTPrepayDutchListingFacet`
        // (Dutch-decay sibling facet).
        _addAll(_getNFTPrepayDutchListingSelectors());
        // T-086 Round-6 / Block D (#345) — `NFTPrepayListingAtomicFacet`
        // (the new `matchOpenSeaOffer` entry point that kills the
        // v1 English-mode race window via Seaport
        // `matchAdvancedOrders`).
        _addAll(_getNFTPrepayListingAtomicSelectors());
        // T-086 Round-7 (#355) — `NFTPrepayAutoListFacet` (the new
        // permissionless `autoListAtFloorOnGrace` entry point that
        // posts / rotates listings down to the protocol floor while
        // a loan is in its grace window).
        _addAll(_getNFTPrepayAutoListSelectors());
        // #1212 (E-10 Claim-All) — generic best-effort delegatecall batcher.
        _addAll(_getMulticallFacetSelectors());
        // #1347 (M2 PR-5a/5b) — Full VPFI tariff surface.
        _addAll(_getFeeEntitlementFacetSelectors());
    }

    /// @dev Add a selector list to the routed set, rejecting two faults:
    ///
    ///      - A zero selector — a `bytes4(0)` entry means a
    ///        `_get*Selectors()` array was declared larger than the
    ///        slots it fills (the `new bytes4[](N)` size drifted past
    ///        the `s[i] = ...` assignments), leaving an unwired hole.
    ///      - A duplicate selector — the same selector appearing twice,
    ///        within one `_get*Selectors()` array or across two cut
    ///        lists. `LibDiamond.addFunctions` rejects an `Add` for a
    ///        selector that already maps to a facet, so a duplicate
    ///        makes the real `diamondCut` revert and the cut list
    ///        undeployable. A silent overwrite here would leave the
    ///        coverage test green on an undeployable list.
    function _addAll(bytes4[] memory sels) private {
        for (uint256 i; i < sels.length; ++i) {
            assertTrue(
                sels[i] != bytes4(0),
                "DeployDiamond._get*Selectors() has an unfilled (zero) "
                "slot -- the new bytes4[](N) size exceeds the assignments"
            );
            assertFalse(
                _routed[sels[i]],
                "DeployDiamond's cut lists route the same selector twice "
                "-- diamondCut's Add rejects an already-mapped selector, "
                "so the cut is undeployable; remove the duplicate"
            );
            _routed[sels[i]] = true;
        }
    }
}
