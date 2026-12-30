// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {FacetSelectors} from "../../script/lib/FacetSelectors.sol";
import {EncumbranceMutateFacet} from "../../src/facets/EncumbranceMutateFacet.sol";
import {IntentPreviewFacet} from "../../src/facets/IntentPreviewFacet.sol";
import {SettlementLegFacet} from "../../src/facets/SettlementLegFacet.sol";

/**
 * @title  RedeploySelectorParityTest
 * @notice Findings #778 / #779 guardrail. The curated upgrade scripts
 *         (`ReplaceStaleFacets`, `RedeployFacets`, `UpgradeOracleFacet`) now
 *         source their per-facet selector sets from the single
 *         {FacetSelectors} library instead of drift-prone local hand-lists. A
 *         `Replace` diamondCut must carry a facet's WHOLE routed surface — a
 *         partial subset leaves the unlisted selectors pointed at stale
 *         bytecode, splitting the Diamond.
 *
 * @dev    This test pins {FacetSelectors} to ground truth: for each covered
 *         facet it reads the compiled ABI's `methodIdentifiers` (the exact
 *         external/public selector set the compiler emitted) and asserts the
 *         library returns that set EXACTLY — same size, no missing, no extra.
 *         So a facet that grows or loses an external function fails CI here
 *         until the one shared list is updated. Same ABI-reading mechanism as
 *         `SelectorCoverageTest`.
 *
 *         When {FacetSelectors} gains another facet, add a matching case here.
 */
contract RedeploySelectorParityTest is Test {
    function test_OracleSelectors_MatchCompiledAbi() public view {
        _assertParity("OracleFacet", FacetSelectors.oracle());
    }

    function test_VaultFactorySelectors_MatchCompiledAbi() public view {
        _assertParity("VaultFactoryFacet", FacetSelectors.vaultFactory());
    }

    function test_ProfileSelectors_MatchCompiledAbi() public view {
        _assertParity("ProfileFacet", FacetSelectors.profile());
    }

    /// @dev #1649 / #3326 — the curated scripts cut this facet not for its own
    ///      sake but because the hosts they refresh cross-call it (the match
    ///      core asks `initRiskBounds`). Pin the list so a preview selector
    ///      added to the facet cannot be silently left out of the curated
    ///      refresh: the omission would not fail a compile, it would fail a live
    ///      call. The sale reads moved to `SaleAdmissionFacet` in #3843, and
    ///      `previewIntent` to `IntentPreviewFacet`.
    function test_RiskPreviewSelectors_MatchCompiledAbi() public view {
        _assertParity("RiskPreviewFacet", FacetSelectors.riskPreview());
    }

    /// @dev #3843 — `previewIntent`, split off `RiskPreviewFacet`. It inlines
    ///      the match core, so the curated scripts carry it with the match
    ///      hosts and RiskPreviewFacet. Pin the list for the same reason.
    function test_IntentPreviewSelectors_MatchCompiledAbi() public view {
        _assertParity("IntentPreviewFacet", FacetSelectors.intentPreview());
    }

    /// @dev #1649, split off `RiskPreviewFacet` in #3843 — the sale hosts the
    ///      curated scripts refresh cross-call `saleAdmission`
    ///      (`SaleExitVerdictFacet`, which both early-withdrawal entries
    ///      self-call, in `RedeployFacets`; `OfferAcceptFacet` in
    ///      `ReplaceStaleFacets`). Pin the list for the same reason.
    function test_SaleAdmissionSelectors_MatchCompiledAbi() public view {
        _assertParity("SaleAdmissionFacet", FacetSelectors.saleAdmission());
    }

    /// @dev #1649 — `ReplaceStaleFacets` refreshes `OfferAcceptFacet`, which
    ///      after #1503 refuses a sale that fails admission. The preview must be
    ///      refreshed with it or a partial refresh reintroduces the
    ///      preview-says-fine / accept-reverts divergence.
    function test_OfferPreviewSelectors_MatchCompiledAbi() public view {
        _assertParity("OfferPreviewFacet", FacetSelectors.offerPreview());
    }

    /// @dev #1123 wires the fail-closed movement gate INLINE into
    ///      `transferFrom`/`safeTransferFrom`, so the curated redeploy re-cuts
    ///      this facet from `FacetSelectors.vaipakamNFT()`. Pin that list to the
    ///      facet's ROUTED surface so a future NFT selector change can't silently
    ///      leave it incomplete and reintroduce the stale-bytecode split.
    ///
    ///      `supportsInterface(bytes4)` is compiled into this facet's ABI but is
    ///      deliberately NOT cut to it — `DiamondLoupeFacet` owns that selector
    ///      (see `DeployDiamond._getNFTSelectors`). So the routed surface is the
    ///      compiled ABI MINUS that one loupe-owned selector; assert against that.
    function test_VaipakamNFTSelectors_MatchRoutedSurface() public view {
        bytes4 loupeOwned = bytes4(keccak256("supportsInterface(bytes4)"));
        _assertParityExcept("VaipakamNFTFacet", FacetSelectors.vaipakamNFT(), loupeOwned);
    }

    /// @dev #1503 item 28 — the two facets that WRITE the seller's paid-through
    ///      mark. They joined {FacetSelectors} because a curated refresh that
    ///      installs the reading sale routes without them leaves the mark
    ///      unwritten, silently reintroducing the double-charge item 28 fixes.
    ///      Pin both surfaces so neither can drift out of the refresh.
    function test_RepayPeriodicSelectors_MatchCompiledAbi() public view {
        _assertParity("RepayPeriodicFacet", FacetSelectors.repayPeriodic());
    }

    function test_EncumbranceMutateSelectors_MatchCompiledAbi() public view {
        _assertParity("EncumbranceMutateFacet", FacetSelectors.encumbranceMutate());
    }

    /// @dev #1566 slice 2 - RiskFacet, DefaultedFacet and ClaimFacet self-call
    ///      this host for the fallback entry, the retried swap and the
    ///      disposal, so `RedeployFacets` refreshes it with them. The list is
    ///      also the one `DeployDiamond` and `HelperTest` return. Pin it so a
    ///      selector added to the host cannot be left unrouted by a curated
    ///      refresh: the omission would not fail a compile, it would fail a
    ///      live liquidation, default or fallback claim.
    function test_FallbackCustodySelectors_MatchCompiledAbi() public view {
        _assertParity("FallbackCustodyFacet", FacetSelectors.fallbackCustody());
    }

    /// @dev #2472 - every failover seller self-calls this host for each swap
    ///      attempt, so `RedeployFacets` refreshes it with them. Pinned for the
    ///      same reason as the fallback host: an unrouted selector here fails
    ///      a live liquidation, not a compile.
    function test_SwapAttemptSelectors_MatchCompiledAbi() public view {
        _assertParity("SwapAttemptFacet", FacetSelectors.swapAttempt());
    }

    /// @dev #2440 - every fee-charging facet self-calls this host for a fee
    ///      into the treasury, so both curated scripts refresh it with them.
    ///      Pinned for the same reason as the swap-attempt host: an unrouted
    ///      selector here fails a live repayment or default, not a compile.
    function test_TreasuryFeeSelectors_MatchCompiledAbi() public view {
        _assertParity("TreasuryFeeFacet", FacetSelectors.treasuryFee());
    }

    /// @dev #2419 - RiskFacet and the LibRiskMath inliners value every
    ///      amount through this host, so both curated scripts refresh it with
    ///      them. Pinned like the treasury fee host: an unrouted selector here
    ///      fails every health-factor read, not a compile.
    function test_NumeraireValueSelectors_MatchCompiledAbi() public view {
        _assertParity("NumeraireValueFacet", FacetSelectors.numeraireValue());
    }

    /// @dev #2769 - `RedeployFacets` cuts the paid-notification fee host with
    ///      LoanFacet and ProfileFacet, which it moved off. Pinned so an
    ///      unlisted selector cannot stay routed to the old host's code.
    function test_NotificationFeeSelectors_MatchCompiledAbi() public view {
        _assertParity("NotificationFeeFacet", FacetSelectors.notificationFee());
    }

    /// @dev #2795 - `RedeployFacets` cuts the forced-sale host with
    ///      RepayPeriodicFacet, which self-calls it on every periodic
    ///      settlement that sells. Pinned so the curated cut carries its whole
    ///      surface.
    function test_ForcedSaleSelectors_MatchCompiledAbi() public view {
        _assertParity("ForcedSaleFacet", FacetSelectors.forcedSale());
        _assertParity("ForcedSalePreviewFacet", FacetSelectors.forcedSalePreview());
    }

    /// @dev #1841 - the sale-exit verdict host, cut by `RedeployFacets`
    ///      alongside both lender-exit entries.
    function test_SaleExitVerdictSelectors_MatchCompiledAbi() public view {
        _assertParity("SaleExitVerdictFacet", FacetSelectors.saleExitVerdict());
    }

    /// @dev #1209 / #1808 - the seller-claim host; the one list `DeployDiamond`
    ///      and `HelperTest` cut.
    function test_SellerClaimSelectors_MatchCompiledAbi() public view {
        _assertParity("SellerClaimFacet", FacetSelectors.sellerClaim());
    }

    /// @dev The final recovery's division, split off the seller-claim host.
    function test_LenderRecoverySelectors_MatchCompiledAbi() public view {
        _assertParity("LenderRecoveryFacet", FacetSelectors.lenderRecovery());
    }

    /// @dev #1558 - the refinance payoff-permit host; the one list
    ///      `DeployDiamond` and `HelperTest` cut.
    function test_RefinancePayoffSelectors_MatchCompiledAbi() public view {
        _assertParity("RefinancePayoffFacet", FacetSelectors.refinancePayoff());
    }

    /// @dev #1503 item 28 — the RETIRED 3-argument resident-payout selector must
    ///      be GONE from the facet's compiled surface, so the curated refresh's
    ///      Remove leg targets a genuinely-retired entry point and no dual entry
    ///      survives a fresh deploy. Same shape as the #1221 keeper-widen pin
    ///      below, and for the same reason: a signature change is only complete
    ///      when the old selector is unroutable.
    function test_RetiredResidentPayoutSelector_IsGone() public view {
        bytes4 retired = FacetSelectors.retiredResidentPayoutSelector();
        bytes4[] memory live = FacetSelectors.encumbranceMutate();
        for (uint256 i = 0; i < live.length; i++) {
            assertTrue(
                live[i] != retired,
                "the 3-arg holdActiveLenderResident must not be in the live surface"
            );
        }
        // #3396 — the resident payout moved to SettlementLegFacet as
        // `holdLenderResidentOrPark`; the retired selector is not it either.
        assertTrue(
            retired != SettlementLegFacet.holdLenderResidentOrPark.selector,
            "retired and current resident-payout selectors must differ"
        );
    }

    /// @dev #2459 r4 — `previewIntent` gained the route's outer initiator, so the
    ///      six-argument selector the curated refreshes Remove must be GONE from
    ///      the facet's compiled surface and differ from the live one. Its
    ///      host is `IntentPreviewFacet` since #3843.
    function test_RetiredPreviewIntentSelector_IsGone() public view {
        bytes4 retired = FacetSelectors.retiredPreviewIntentSelector();
        bytes4[] memory live = FacetSelectors.intentPreview();
        for (uint256 i = 0; i < live.length; i++) {
            assertTrue(live[i] != retired, "the 6-arg previewIntent must not be in the live surface");
        }
        assertTrue(
            retired != IntentPreviewFacet.previewIntent.selector,
            "retired and current previewIntent selectors must differ"
        );
    }

    /// @dev `updateRiskParams` dropped the retired reserve factor (#2696) and
    ///      the reward limit (#4525), so the four- and three-argument selectors
    ///      `RedeployFacets` Removes must be GONE from RiskFacet's compiled
    ///      surface, and the two-argument one present.
    function test_RetiredUpdateRiskParamsSelector_IsGone() public view {
        bytes4[] memory abiSels = _abiSelectorsExcept("RiskFacet", bytes4(0));
        bytes4 retired = FacetSelectors.retiredUpdateRiskParamsSelector();
        assertFalse(_contains(abiSels, retired), "the 4-arg updateRiskParams must not be compiled");
        assertFalse(
            _contains(abiSels, FacetSelectors.retiredUpdateRiskParamsWithBonusSelector()),
            "the 3-arg updateRiskParams must not be compiled"
        );
        assertTrue(
            _contains(abiSels, bytes4(keccak256("updateRiskParams(address,uint256)"))),
            "the 2-arg updateRiskParams is the live setter"
        );
    }

    /// @dev #1980 — the borrower LIF VPFI-custody path was retired, so the
    ///      `getBorrowerLifRebate` selector `RedeployFacets` Removes must be
    ///      GONE from ClaimFacet's compiled surface.
    function test_RetiredBorrowerLifRebateSelector_IsGone() public view {
        bytes4[] memory abiSels = _abiSelectorsExcept("ClaimFacet", bytes4(0));
        assertFalse(
            _contains(abiSels, FacetSelectors.retiredBorrowerLifRebateSelector()),
            "getBorrowerLifRebate must not be compiled"
        );
    }

    /// @dev #2812 — the range master flags were retired, so every selector
    ///      `ReplaceStaleFacets` Removes for them must be GONE from ConfigFacet's
    ///      compiled surface, while the matching kill-switch stays.
    function test_RetiredRangeFlagSelectors_AreGone() public view {
        bytes4[] memory abiSels = _abiSelectorsExcept("ConfigFacet", bytes4(0));
        bytes4[] memory retired = FacetSelectors.retiredRangeFlagSelectors();
        for (uint256 i; i < retired.length; ++i) {
            assertFalse(_contains(abiSels, retired[i]), "a retired range-flag selector is still compiled");
        }
        assertTrue(
            _contains(abiSels, bytes4(keccak256("setPartialFillEnabled(bool)"))),
            "setPartialFillEnabled is the live matching kill-switch"
        );
    }

    /// @dev #1221 — the keeper action bitmask widened uint8→uint16, changing the
    ///      selectors of `approveKeeper`/`setKeeperActions`. `RedeployFacets`
    ///      Removes the OLD uint8 selectors from a pre-widen diamond. Pin the
    ///      widen's completeness: the legacy uint8 selectors must be GONE from
    ///      the facet's compiled surface (so the Remove targets genuinely-retired
    ///      entries, and no dual entry point survives a fresh deploy) while the
    ///      new uint16 selectors are present. If a future change reintroduced a
    ///      uint8 keeper signature, this fails before it could re-split routing.
    function test_LegacyKeeperUint8Selectors_Retired() public view {
        bytes4[] memory abiSels = _abiSelectorsExcept("ProfileFacet", bytes4(0));

        bytes4 oldApprove = bytes4(keccak256("approveKeeper(address,uint8)"));
        bytes4 oldSet = bytes4(keccak256("setKeeperActions(address,uint8)"));
        assertFalse(
            _contains(abiSels, oldApprove),
            "legacy approveKeeper(address,uint8) still on ProfileFacet - widen incomplete"
        );
        assertFalse(
            _contains(abiSels, oldSet),
            "legacy setKeeperActions(address,uint8) still on ProfileFacet - widen incomplete"
        );

        bytes4 newApprove = bytes4(keccak256("approveKeeper(address,uint16)"));
        bytes4 newSet = bytes4(keccak256("setKeeperActions(address,uint16)"));
        assertTrue(
            _contains(abiSels, newApprove),
            "widened approveKeeper(address,uint16) missing from ProfileFacet"
        );
        assertTrue(
            _contains(abiSels, newSet),
            "widened setKeeperActions(address,uint16) missing from ProfileFacet"
        );
    }

    /// @dev Assert `libSelectors` equals the facet's compiled-ABI selector set.
    function _assertParity(string memory facet, bytes4[] memory libSelectors)
        private
        view
    {
        _assertParityExcept(facet, libSelectors, bytes4(0));
    }

    /// @dev Same as {_assertParity} but drops `excluded` from the compiled-ABI
    ///      set first — for a facet that exposes a selector routed to ANOTHER
    ///      facet in the Diamond (so its routed surface is the ABI minus that
    ///      selector). `bytes4(0)` excludes nothing.
    function _assertParityExcept(
        string memory facet,
        bytes4[] memory libSelectors,
        bytes4 excluded
    ) private view {
        bytes4[] memory abiSelectors = _abiSelectorsExcept(facet, excluded);

        assertEq(
            libSelectors.length,
            abiSelectors.length,
            string.concat(
                "FacetSelectors.",
                facet,
                " count != compiled ABI methodIdentifiers count"
            )
        );

        // Every compiled-ABI selector must be present in the library list.
        for (uint256 i; i < abiSelectors.length; ++i) {
            assertTrue(
                _contains(libSelectors, abiSelectors[i]),
                string.concat(
                    "FacetSelectors.",
                    facet,
                    " is MISSING a compiled selector -> a Replace cut would ",
                    "leave it on stale bytecode; add it to script/lib/FacetSelectors.sol"
                )
            );
        }
        // ...and every library selector must exist on the facet (no phantom).
        for (uint256 i; i < libSelectors.length; ++i) {
            assertTrue(
                _contains(abiSelectors, libSelectors[i]),
                string.concat(
                    "FacetSelectors.",
                    facet,
                    " lists a selector the facet no longer exposes; remove it"
                )
            );
        }
    }

    /// @dev The facet's authoritative selectors from its compiled artifact,
    ///      minus `excluded` (pass `bytes4(0)` to exclude nothing).
    function _abiSelectorsExcept(string memory facet, bytes4 excluded)
        private
        view
        returns (bytes4[] memory sels)
    {
        // forge-lint: disable-next-line(unsafe-cheatcode)
        string memory json = vm.readFile(
            string.concat("out/", facet, ".sol/", facet, ".json")
        );
        string[] memory sigs = vm.parseJsonKeys(json, ".methodIdentifiers");
        uint256 n;
        bytes4[] memory buf = new bytes4[](sigs.length);
        for (uint256 i; i < sigs.length; ++i) {
            bytes4 sel = bytes4(keccak256(bytes(sigs[i])));
            if (sel == excluded) continue;
            buf[n++] = sel;
        }
        sels = new bytes4[](n);
        for (uint256 i; i < n; ++i) {
            sels[i] = buf[i];
        }
    }

    function _contains(bytes4[] memory set, bytes4 needle)
        private
        pure
        returns (bool)
    {
        for (uint256 i; i < set.length; ++i) {
            if (set[i] == needle) return true;
        }
        return false;
    }
}
