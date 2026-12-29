// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {InstantMarketBase} from "./InstantMarketTest.t.sol";
import {InstantMarketFacet} from "../src/facets/InstantMarketFacet.sol";
import {InstantFillFacet} from "../src/facets/InstantFillFacet.sol";
import {LenderCashOutFacet} from "../src/facets/LenderCashOutFacet.sol";
import {LenderAdvanceFacet} from "../src/facets/LenderAdvanceFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {CollateralSwapCheckFacet} from "../src/facets/CollateralSwapCheckFacet.sol";
import {AutoLifecycleSettingsFacet} from "../src/facets/AutoLifecycleSettingsFacet.sol";
import {OfferMutateFacet} from "../src/facets/OfferMutateFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {LegalFacet} from "../src/facets/LegalFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibSettingsLoosening} from "../src/libraries/LibSettingsLoosening.sol";
import {LibTerms} from "../src/libraries/LibTerms.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";

/**
 * @title  SettingsOpeningRuleTest
 * @notice Every setting that widens what a wallet commits asks what its own
 *         run will be asked: both parts of the opening rule, the Terms part
 *         or the closing part. Switching a setting off asks neither. One table
 *         of the settings and offer edits, walked in both states (Terms not
 *         accepted; network closing).
 */
contract SettingsOpeningRuleTest is InstantMarketBase {
    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal constant DELAY = 2 days;

    /// @dev What a row asks while its setting is on.
    enum Asks {
        Both,
        TermsOnly,
        ClosingOnly
    }

    struct Row {
        string name;
        address who;
        Asks asks;
        bytes on;
        bytes off; // empty: no off form (an offer edit)
    }

    uint256 internal loanId;
    uint256 internal offerId;

    /// @dev `lender`'s slot lends to `taker` (one open loan); `lender2` has a
    ///      funded slot with no consent and one open lending offer.
    function _world() internal {
        _slot(lender, 500, PRINCIPAL, true);
        _slot(lender2, 600, PRINCIPAL, false);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        (, InstantMarketFacet.InstantFill[] memory fills) = _borrow(_req(PRINCIPAL, 2000 ether, 700, PRINCIPAL), srcs);
        loanId = fills[0].loanId;
        LibVaipakam.CreateOfferParams memory p;
        p.offerType = LibVaipakam.OfferType.Lender;
        p.lendingAsset = mockERC20;
        p.amount = PRINCIPAL;
        p.amountMax = PRINCIPAL;
        p.interestRateBps = 500;
        p.interestRateBpsMax = 500;
        p.collateralAsset = mockCollateralERC20;
        p.collateralAmount = 2000 ether;
        p.collateralAmountMax = 2000 ether;
        p.durationDays = 30;
        p.assetType = LibVaipakam.AssetType.ERC20;
        p.creatorRiskAndTermsConsent = true;
        p.prepayAsset = mockERC20;
        p.collateralAssetType = LibVaipakam.AssetType.ERC20;
        p.fillMode = LibVaipakam.FillMode.Partial;
        p.maxLiqDiscountBps = 10_000;
        ERC20Mock(mockERC20).mint(lender2, PRINCIPAL);
        vm.prank(lender2);
        ERC20Mock(mockERC20).approve(address(diamond), PRINCIPAL);
        vm.prank(lender2);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        // The shorter term first, so that the default term is a widening.
        vm.prank(taker);
        _al().setTermAfterContinuing(0, loanId, 7);
    }

    function _al() internal view returns (AutoLifecycleSettingsFacet) {
        return AutoLifecycleSettingsFacet(address(diamond));
    }

    function _rows() internal view returns (Row[] memory r) {
        r = new Row[](16);
        address a = mockERC20;
        address c = mockCollateralERC20;
        uint64 max = type(uint64).max;
        uint64 far = uint64(vm.getBlockTimestamp() + 60 days);
        r[0] = Row(
            "setInstantSlot", lender2, Asks.Both,
            abi.encodeCall(InstantMarketFacet.setInstantSlot, (a, c, 0, true, true, true, true, max)),
            abi.encodeCall(InstantMarketFacet.setInstantSlot, (a, c, 0, false, false, false, true, max))
        );
        r[1] = Row(
            "setBuyingSlot", lender2, Asks.Both,
            abi.encodeCall(LenderCashOutFacet.setBuyingSlot, (a, c, 0, true, max)),
            abi.encodeCall(LenderCashOutFacet.setBuyingSlot, (a, c, 0, false, max))
        );
        r[2] = Row(
            "setAdvanceSlot", lender2, Asks.Both,
            abi.encodeCall(LenderAdvanceFacet.setAdvanceSlot, (a, c, 0, true, 0)),
            abi.encodeCall(LenderAdvanceFacet.setAdvanceSlot, (a, c, 0, false, 0))
        );
        r[3] = Row(
            "setRelendReturns", lender2, Asks.Both,
            abi.encodeCall(LendingBalanceFacet.setRelendReturns, (a, c, 0, true)),
            abi.encodeCall(LendingBalanceFacet.setRelendReturns, (a, c, 0, false))
        );
        r[4] = Row(
            "setSwapInSlot", lender2, Asks.TermsOnly,
            abi.encodeCall(CollateralSwapCheckFacet.setSwapInSlot, (a, c, 0, true)),
            abi.encodeCall(CollateralSwapCheckFacet.setSwapInSlot, (a, c, 0, false))
        );
        r[5] = Row(
            "setAutoExtendBorrowerCaps", taker, Asks.Both,
            abi.encodeCall(AutoLifecycleSettingsFacet.setAutoExtendBorrowerCaps, (0, loanId, true, 0, 900, far, 1 ether)),
            abi.encodeCall(AutoLifecycleSettingsFacet.setAutoExtendBorrowerCaps, (0, loanId, false, 0, 0, 0, 0))
        );
        r[6] = Row(
            "setAutoExtendLenderCaps", lender, Asks.Both,
            abi.encodeCall(AutoLifecycleSettingsFacet.setAutoExtendLenderCaps, (loanId, true, 0, 900, far)),
            abi.encodeCall(AutoLifecycleSettingsFacet.setAutoExtendLenderCaps, (loanId, false, 0, 0, 0))
        );
        r[7] = Row(
            "setTermAfterContinuing", taker, Asks.Both,
            abi.encodeCall(AutoLifecycleSettingsFacet.setTermAfterContinuing, (0, loanId, 30)),
            abi.encodeCall(AutoLifecycleSettingsFacet.setTermAfterContinuing, (0, loanId, 7))
        );
        r[8] = Row(
            "setAutoRefinanceCaps", taker, Asks.Both,
            abi.encodeCall(AutoLifecycleSettingsFacet.setAutoRefinanceCaps, (loanId, true, 900, far)),
            abi.encodeCall(AutoLifecycleSettingsFacet.setAutoRefinanceCaps, (loanId, false, 0, 0))
        );
        r[9] = Row(
            "setDefaultAutoRefinanceCaps", taker, Asks.Both,
            abi.encodeCall(AutoLifecycleSettingsFacet.setDefaultAutoRefinanceCaps, (true, 900, far)),
            abi.encodeCall(AutoLifecycleSettingsFacet.setDefaultAutoRefinanceCaps, (false, 0, 0))
        );
        r[10] = Row(
            "setAutoOptInOnNewLoan", taker, Asks.Both,
            abi.encodeCall(AutoLifecycleSettingsFacet.setAutoOptInOnNewLoan, (true)),
            abi.encodeCall(AutoLifecycleSettingsFacet.setAutoOptInOnNewLoan, (false))
        );
        r[11] = Row(
            "setSaleInstruction", lender, Asks.ClosingOnly,
            abi.encodeCall(
                LenderCashOutFacet.setSaleInstruction,
                (loanId, LibVaipakam.SaleInstructionKind.AtPrice, 9_000, 0, uint64(vm.getBlockTimestamp() + 1 days))
            ),
            abi.encodeCall(LenderCashOutFacet.clearSaleInstruction, (loanId))
        );
        r[12] = Row(
            "setOfferAmount", lender2, Asks.Both,
            abi.encodeCall(OfferMutateFacet.setOfferAmount, (offerId, PRINCIPAL / 2, PRINCIPAL / 2, max)), ""
        );
        r[13] = Row(
            "setOfferRate", lender2, Asks.Both,
            abi.encodeCall(OfferMutateFacet.setOfferRate, (offerId, 550, 550, 0, 0, true, max)), ""
        );
        r[14] = Row(
            "setOfferCollateral", lender2, Asks.Both,
            abi.encodeCall(OfferMutateFacet.setOfferCollateral, (offerId, 2100 ether, 2100 ether, max)), ""
        );
        r[15] = Row(
            "modifyOffer", lender2, Asks.Both,
            abi.encodeCall(
                OfferMutateFacet.modifyOffer,
                (
                    offerId,
                    LibVaipakam.OfferModifyParams({
                        amount: PRINCIPAL,
                        amountMax: PRINCIPAL,
                        interestRateBps: 560,
                        interestRateBpsMax: 560,
                        collateralAmount: 2000 ether,
                        collateralAmountMax: 2000 ether,
                        linkKind: 0,
                        linkMarginBps: 0,
                        rateFarFromAverageAcknowledged: true
                    }),
                    max
                )
            ),
            ""
        );
    }

    /// @dev Walk the table: "on" must end as `refusal` where the row asks this
    ///      state's part and go through elsewhere; "off" always goes through.
    ///      Each call starts from the same state.
    function _walk(Asks notAsked, bool closing) internal {
        Row[] memory r = _rows();
        for (uint256 i; i < r.length; ++i) {
            uint256 snap = vm.snapshotState();
            vm.prank(r[i].who);
            (bool ok, bytes memory ret) = address(diamond).call(r[i].on);
            if (r[i].asks == notAsked) {
                assertTrue(ok, string.concat(r[i].name, ": on, this part is not asked"));
            } else {
                assertFalse(ok, string.concat(r[i].name, ": on, refused"));
                assertEq(ret, _refusal(closing, r[i].who), string.concat(r[i].name, ": the reason"));
            }
            vm.revertToState(snap);
            if (r[i].off.length == 0) continue;
            vm.prank(r[i].who);
            (ok,) = address(diamond).call(r[i].off);
            assertTrue(ok, string.concat(r[i].name, ": off is always open"));
            vm.revertToState(snap);
        }
        // Cancelling asks nothing (once a new offer's own cancel wait is over).
        vm.warp(vm.getBlockTimestamp() + LibVaipakam.MIN_OFFER_CANCEL_DELAY);
        vm.prank(lender2);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
    }

    function _refusal(bool closing, address who) internal view returns (bytes memory) {
        if (!closing) return abi.encodeWithSelector(LibTerms.TermsNotAccepted.selector, who, uint32(1));
        (, uint64 since) = LegalFacet(address(diamond)).getNetworkClosing();
        return abi.encodeWithSelector(LibTerms.NetworkClosing.selector, since);
    }

    /// @dev The table's own check: with the network open and no Terms in
    ///      force, every "on" goes through, so a refusal below is the rule's.
    function test_everySettingGoesThroughInTheOpenState() public {
        _world();
        Row[] memory r = _rows();
        for (uint256 i; i < r.length; ++i) {
            uint256 snap = vm.snapshotState();
            vm.prank(r[i].who);
            (bool ok,) = address(diamond).call(r[i].on);
            assertTrue(ok, r[i].name);
            vm.revertToState(snap);
        }
    }

    /// @custom:spec PLT-070 functional settings-ask-the-terms
    function test_termsNotAccepted_settingsOnRefused_offOpen() public {
        _world();
        LegalFacet(address(diamond)).announceTos(1, keccak256("Vaipakam ToS v1"), uint64(vm.getBlockTimestamp()));
        _walk(Asks.ClosingOnly, false);
    }

    function test_networkClosing_settingsOnRefused_offOpen() public {
        _world();
        LegalFacet(address(diamond)).setNetworkClosing(true);
        _walk(Asks.TermsOnly, true);
    }

    // ─── A protected account's renewal limits ───────────────────────────

    /// @dev A later last date and a higher fee limit each loosen the renewal
    ///      limits, so on a protected account each waits the delay; lowering
    ///      them applies at once.
    function test_protectedAccount_laterDateOrHigherFeeWaits() public {
        _world();
        AdminFacet(address(diamond)).setAutoExtendEnabled(true);
        uint64 near = uint64(vm.getBlockTimestamp() + 60 days);
        uint64 far = near + 30 days;
        vm.prank(taker);
        _al().setAutoExtendBorrowerCaps(0, loanId, true, 0, 900, near, 1 ether);
        LibTestProtection.enable(address(diamond), taker, uint32(DELAY));
        uint256 snap = vm.snapshotState();

        // Only the date.
        vm.prank(taker);
        _al().setAutoExtendBorrowerCaps(0, loanId, true, 0, 900, far, 1 ether);
        assertEq(_al().getAutoExtendBorrowerCaps(loanId).maxNewExpiry, near, "a later date waits");
        vm.warp(vm.getBlockTimestamp() + DELAY);
        assertEq(_al().getAutoExtendBorrowerCaps(loanId).maxNewExpiry, far, "and applies after the delay");
        vm.revertToState(snap);

        // Only the fee limit.
        vm.prank(taker);
        _al().setAutoExtendBorrowerCaps(0, loanId, true, 0, 900, near, 2 ether);
        assertEq(_al().getAutoExtendBorrowerCaps(loanId).maxExtensionFee, 1 ether, "a higher fee limit waits");
        vm.warp(vm.getBlockTimestamp() + DELAY);
        assertEq(_al().getAutoExtendBorrowerCaps(loanId).maxExtensionFee, 2 ether, "and applies after the delay");
        vm.revertToState(snap);

        // Both lower: at once.
        vm.prank(taker);
        _al().setAutoExtendBorrowerCaps(0, loanId, true, 0, 900, near - 1 days, 0.5 ether);
        assertEq(_al().getAutoExtendBorrowerCaps(loanId).maxNewExpiry, near - 1 days, "an earlier date at once");
        assertEq(_al().getAutoExtendBorrowerCaps(loanId).maxExtensionFee, 0.5 ether, "a lower fee limit at once");
    }

    /// @dev The rule itself, which a gather of a loan into a borrowing reads
    ///      too: each limit counts by itself; a lower least rate does not.
    function test_extendLoosens_countsEveryLimit() public pure {
        LibVaipakam.BorrowerExtendLimits memory cur =
            LibVaipakam.BorrowerExtendLimits(true, 100, 900, 1_000, 5, address(1));
        LibVaipakam.BorrowerExtendLimits memory next = cur;
        assertFalse(LibSettingsLoosening.extendLoosens(cur, true, next, true), "the same limits");
        next = LibVaipakam.BorrowerExtendLimits(true, 100, 900, 1_001, 5, address(1));
        assertTrue(LibSettingsLoosening.extendLoosens(cur, true, next, true), "a later date");
        next = LibVaipakam.BorrowerExtendLimits(true, 100, 900, 1_000, 6, address(1));
        assertTrue(LibSettingsLoosening.extendLoosens(cur, true, next, true), "a higher fee limit");
        next = LibVaipakam.BorrowerExtendLimits(true, 100, 901, 1_000, 5, address(1));
        assertTrue(LibSettingsLoosening.extendLoosens(cur, true, next, true), "a higher rate");
        next = LibVaipakam.BorrowerExtendLimits(true, 0, 800, 999, 4, address(1));
        assertFalse(LibSettingsLoosening.extendLoosens(cur, true, next, true), "all lower");
        assertTrue(LibSettingsLoosening.extendLoosens(cur, false, next, true), "switching on");
        assertFalse(LibSettingsLoosening.extendLoosens(cur, true, next, false), "switching off");
    }
}
