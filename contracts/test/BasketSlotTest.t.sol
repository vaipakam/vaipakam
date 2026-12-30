// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibAssetKind} from "../src/libraries/LibAssetKind.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketSlotFacet} from "../src/facets/BasketSlotFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {LenderIntentViewFacet} from "../src/facets/LenderIntentViewFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {MarketLedgerFacet} from "../src/facets/MarketLedgerFacet.sol";
import {OfferMatchIntentFacet} from "../src/facets/OfferMatchIntentFacet.sol";
import {IntentPreviewFacet} from "../src/facets/IntentPreviewFacet.sol";
import {InstantMarketFacet} from "../src/facets/InstantMarketFacet.sol";
import {InstantFillFacet} from "../src/facets/InstantFillFacet.sol";
import {LenderAdvanceFacet} from "../src/facets/LenderAdvanceFacet.sol";
import {LenderAdvanceRuleFacet} from "../src/facets/LenderAdvanceRuleFacet.sol";
import {LenderCashOutFacet} from "../src/facets/LenderCashOutFacet.sol";
import {CollateralSwapCheckFacet} from "../src/facets/CollateralSwapCheckFacet.sol";
import {OfferPriceGuardFacet} from "../src/facets/OfferPriceGuardFacet.sol";
import {IntegratorFacet} from "../src/facets/IntegratorFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibMetricsTypes} from "../src/libraries/LibMetricsTypes.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice #4537 A3d-1 — a lender's basket Auto-lend slot: set, cancel,
///         its place in the shared slot lists and the ledger, and the
///         refusal of its key on every route built for one collateral asset.
contract BasketSlotTest is SetupTest {
    event BasketSlotSet(
        address indexed owner,
        address indexed lendingAsset,
        uint8 slot,
        BasketSlotFacet.BasketSlotTerms terms,
        uint8 linkKind,
        int16 linkMarginBps,
        uint8 warnings,
        address[] assets,
        uint16[] lenderCapsBps
    );
    event BasketSlotCancelled(address indexed owner, address indexed lendingAsset, uint8 slot);

    address internal legB;

    function setUp() public {
        setupHelper();
        legB = address(new ERC20Mock("MockLegB", "MLB", 18));
        _priced(mockCollateralERC20);
        _priced(legB);
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(true);
        admitBasketTiers();
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _priced(address asset) internal {
        mockOracleLiquidity(asset, LibVaipakam.LiquidityStatus.Liquid);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, asset),
            abi.encode(OracleFacet.PriceStatus.Priced, uint256(1e8), uint8(8))
        );
    }

    function _terms(uint256 exposure, uint256 minFill) internal pure returns (BasketSlotFacet.BasketSlotTerms memory) {
        return BasketSlotFacet.BasketSlotTerms({
            maxExposure: exposure,
            minRateBps: 500,
            maxDurationDays: 30,
            minFillAmount: minFill,
            requiresKeeperAuth: false,
            lendUntil: 0,
            acceptsProRata: false
        });
    }

    function _legs() internal view returns (LibVaipakam.BasketLeg[] memory legs) {
        legs = new LibVaipakam.BasketLeg[](2);
        legs[0] = LibVaipakam.BasketLeg(mockCollateralERC20, 0, 0, 6000, 0);
        legs[1] = LibVaipakam.BasketLeg(legB, 0, 0, 5000, 0);
    }

    function _set(uint8 slot, BasketSlotFacet.BasketSlotTerms memory t, LibVaipakam.BasketLeg[] memory legs) internal {
        vm.prank(lender);
        BasketSlotFacet(address(diamond)).setBasketSlot(
            mockERC20, slot, t, legs, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
    }

    function _setPair(uint8 slot, uint256 exposure, uint256 minFill) internal {
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, slot, exposure, 500, 5000, 30, minFill, false, 0, false, true,
            LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
    }

    function _fund(uint256 amount) internal {
        ERC20Mock(mockERC20).mint(lender, amount);
        vm.prank(lender);
        IERC20(mockERC20).approve(address(diamond), amount);
        vm.prank(lender);
        LibTestOfferPost.addLendingBalance(address(diamond), mockERC20, amount);
    }

    function _refused(bytes4 route) internal {
        vm.expectRevert(abi.encodeWithSelector(LibLoanCollateral.BasketNotSupported.selector, route));
    }

    // ─── Set, read, cancel ────────────────────────────────────────────────

    function test_setStoresTermsAndAssets() public {
        address[] memory assets = new address[](2);
        assets[0] = mockCollateralERC20;
        assets[1] = legB;
        uint16[] memory caps = new uint16[](2);
        caps[0] = 6000;
        caps[1] = 5000;
        vm.expectEmit(true, true, false, true, address(diamond));
        emit BasketSlotSet(lender, mockERC20, 2, _terms(1_000 ether, 100 ether), 0, 0, 0, assets, caps);
        _set(2, _terms(1_000 ether, 100 ether), _legs());

        (LibVaipakam.LenderIntent memory intent, LibVaipakam.BasketLeg[] memory legs, uint256 live) =
            BasketSlotFacet(address(diamond)).getBasketSlot(lender, mockERC20, 2);
        assertTrue(intent.active);
        assertEq(intent.maxExposure, 1_000 ether);
        assertEq(intent.minFillAmount, 100 ether);
        assertEq(intent.maxInitLtvBps, 0, "the legs' caps replace the ceiling");
        assertEq(intent.termsSetAt, block.timestamp);
        assertEq(legs.length, 2);
        assertEq(legs[0].asset, mockCollateralERC20);
        assertEq(legs[0].lenderCapBps, 6000);
        assertEq(legs[0].amount, 0);
        assertEq(legs[1].lenderCapBps, 5000);
        assertEq(live, 0);
        // The basket key reads through the one route.
        assertTrue(LenderIntentViewFacet(address(diamond)).getLenderIntent(lender, mockERC20, address(0), 2).active);
    }

    function test_reSetReplacesTheAssets() public {
        _set(0, _terms(1_000 ether, 100 ether), _legs());
        address legC = address(new ERC20Mock("MockLegC", "MLC", 18));
        _priced(legC);
        LibVaipakam.BasketLeg[] memory three = new LibVaipakam.BasketLeg[](3);
        three[0] = LibVaipakam.BasketLeg(legB, 0, 0, 4000, 0);
        three[1] = LibVaipakam.BasketLeg(legC, 0, 0, 3000, 0);
        three[2] = LibVaipakam.BasketLeg(mockCollateralERC20, 0, 0, 10_000, 0);
        _set(0, _terms(2_000 ether, 100 ether), three);
        (LibVaipakam.LenderIntent memory intent, LibVaipakam.BasketLeg[] memory legs,) =
            BasketSlotFacet(address(diamond)).getBasketSlot(lender, mockERC20, 0);
        assertEq(intent.maxExposure, 2_000 ether);
        assertEq(legs.length, 3);
        assertEq(legs[0].asset, legB);
        assertEq(legs[2].lenderCapBps, 10_000, "100% is allowed");
    }

    function test_cancelTakesItOffTheLists() public {
        _set(1, _terms(1_000 ether, 100 ether), _legs());
        assertEq(LenderIntentViewFacet(address(diamond)).getOwnerAssetSlots(lender, mockERC20).length, 1);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit BasketSlotCancelled(lender, mockERC20, 1);
        vm.prank(lender);
        BasketSlotFacet(address(diamond)).cancelBasketSlot(mockERC20, 1);
        (LibVaipakam.LenderIntent memory intent,,) = BasketSlotFacet(address(diamond)).getBasketSlot(lender, mockERC20, 1);
        assertFalse(intent.active);
        assertEq(LenderIntentViewFacet(address(diamond)).getOwnerAssetSlots(lender, mockERC20).length, 0);
        vm.prank(lender);
        vm.expectRevert(LenderIntentFacet.LenderIntentNotActive.selector);
        BasketSlotFacet(address(diamond)).cancelBasketSlot(mockERC20, 1);
    }

    function test_cancelStaysOpenWhileSwitchedOff() public {
        _set(0, _terms(1_000 ether, 100 ether), _legs());
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(false);
        vm.prank(lender);
        BasketSlotFacet(address(diamond)).cancelBasketSlot(mockERC20, 0);
    }

    // ─── One rule across both kinds ───────────────────────────────────────

    function test_sharesTheSlotListAndFloorWithPairSlots() public {
        _setPair(0, 1_000 ether, 100 ether);
        _set(0, _terms(1_000 ether, 200 ether), _legs());

        LibMetricsTypes.LenderIntentSummary[] memory rows =
            LenderIntentViewFacet(address(diamond)).getOwnerAssetSlots(lender, mockERC20);
        assertEq(rows.length, 2, "one list, both kinds");
        assertEq(rows[1].collateralAsset, address(0), "the basket row");
        assertEq(rows[1].minFillAmount, 200 ether, "read through the one route");

        (,, uint256 floor,) = MarketLedgerFacet(address(diamond)).getLenderLedger(lender, mockERC20);
        assertEq(floor, 100 ether, "the smallest fill of both kinds");
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).cancelLenderIntent(mockERC20, mockCollateralERC20, 0);
        (,, floor,) = MarketLedgerFacet(address(diamond)).getLenderLedger(lender, mockERC20);
        assertEq(floor, 200 ether, "the basket slot's smallest fill counts");
    }

    function test_roomJoinsTheLedgerOnce() public {
        _setPair(0, 1_000 ether, 100 ether);
        _set(0, _terms(500 ether, 100 ether), _legs());
        _fund(5_000 ether);
        (uint256 room, uint256 couldFill,) =
            MarketLedgerFacet(address(diamond)).getSlotLedger(lender, mockERC20, address(0), 0);
        assertEq(room, 500 ether);
        assertEq(couldFill, 500 ether);
        (uint256 balance, uint256 openRoom,, uint256 available) =
            MarketLedgerFacet(address(diamond)).getLenderLedger(lender, mockERC20);
        assertEq(balance, 5_000 ether);
        assertEq(openRoom, 1_500 ether, "pair room plus basket room, each once");
        assertEq(available, 1_500 ether);
    }

    // ─── Refusals at setting ──────────────────────────────────────────────

    function test_refusedWhileSwitchedOff() public {
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(false);
        vm.expectRevert(BasketFacet.BasketsDisabled.selector);
        _set(0, _terms(1_000 ether, 100 ether), _legs());
    }

    function test_capAboveAllRefused() public {
        LibVaipakam.BasketLeg[] memory legs = _legs();
        legs[1].lenderCapBps = 10_001;
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegTermsInvalid.selector, legB));
        _set(0, _terms(1_000 ether, 100 ether), legs);
    }

    function test_zeroCapRefused() public {
        LibVaipakam.BasketLeg[] memory legs = _legs();
        legs[0].lenderCapBps = 0;
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegTermsInvalid.selector, mockCollateralERC20));
        _set(0, _terms(1_000 ether, 100 ether), legs);
    }

    /// @notice #4475: a slot's legs are the lender's and carry no line
    ///         bound; the bound is the borrower's, from its offer at the fill.
    function test_lineBoundOnSlotLegRefused() public {
        LibVaipakam.BasketLeg[] memory legs = _legs();
        legs[0].minLineBps = 7000;
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegTermsInvalid.selector, mockCollateralERC20));
        _set(0, _terms(1_000 ether, 100 ether), legs);
    }

    function test_oneLegOrTheLendingAssetRefused() public {
        LibVaipakam.BasketLeg[] memory one = new LibVaipakam.BasketLeg[](1);
        one[0] = LibVaipakam.BasketLeg(legB, 0, 0, 5000, 0);
        vm.expectRevert(LibLoanCollateral.BasketLegsInvalid.selector);
        _set(0, _terms(1_000 ether, 100 ether), one);
        LibVaipakam.BasketLeg[] memory legs = _legs();
        legs[1].asset = mockERC20;
        vm.expectRevert(LibLoanCollateral.BasketLegsInvalid.selector);
        _set(0, _terms(1_000 ether, 100 ether), legs);
    }

    function test_badBoundsAndSlotRefused() public {
        vm.expectRevert(LenderIntentFacet.LenderIntentInvalidBounds.selector);
        _set(0, _terms(0, 0), _legs());
        vm.expectRevert(LenderIntentFacet.LenderIntentInvalidBounds.selector);
        _set(0, _terms(100 ether, 200 ether), _legs());
        vm.expectRevert(abi.encodeWithSelector(LenderIntentFacet.LenderIntentSlotOutOfRange.selector, uint8(8)));
        _set(8, _terms(1_000 ether, 100 ether), _legs());
    }

    function test_consentRequired() public {
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSignature("RiskAndTermsConsentRequired()"));
        BasketSlotFacet(address(diamond)).setBasketSlot(
            mockERC20, 0, _terms(1_000 ether, 100 ether), _legs(), false,
            LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
    }

    /// PLT-110: a basket slot lends no asset that answers as an NFT.
    function test_basketSlotRefusesAnNftToLend() public {
        BasketSlotFacet.BasketSlotTerms memory t = _terms(1_000 ether, 100 ether);
        LibVaipakam.BasketLeg[] memory legs = _legs();
        vm.mockCall(mockERC20, abi.encodeWithSignature("supportsInterface(bytes4)", bytes4(0x80ac58cd)), abi.encode(true));
        vm.expectRevert(abi.encodeWithSelector(LibAssetKind.AssetNotOfStatedKind.selector, mockERC20, uint8(0)));
        _set(0, t, legs);
    }

    // ─── Single-asset routes refuse the basket key by name ────────────────

    /// A basket slot with no end date reads relend OFF: its loans are not
    /// rolled or re-committed in v1, so the pair-slot default (on) would
    /// advertise a reuse no route performs.
    function test_relendReadsOffForABasketSlot() public {
        _set(0, _terms(1_000 ether, 100 ether), _legs());
        (bool enabled, bool chosen) =
            LenderIntentViewFacet(address(diamond)).getRelendReturns(lender, mockERC20, address(0), 0);
        assertFalse(enabled, "basket slot never relends in v1");
        assertFalse(chosen, "no setting was made");
    }

    function test_pairSlotEntriesRefuseTheBasketKey() public {
        _set(0, _terms(1_000 ether, 100 ether), _legs());
        address d = address(diamond);
        vm.startPrank(lender);

        _refused(LenderIntentFacet.setLenderIntent.selector);
        LenderIntentFacet(d).setLenderIntent(
            mockERC20, address(0), 0, 1_000 ether, 500, 5000, 30, 100 ether, false, 0, false, true,
            LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        _refused(LenderIntentFacet.cancelLenderIntent.selector);
        LenderIntentFacet(d).cancelLenderIntent(mockERC20, address(0), 0);
        _refused(LenderIntentFacet.setLenderIntentPriority.selector);
        LenderIntentFacet(d).setLenderIntentPriority(mockERC20, address(0), 0, true);
        _refused(InstantMarketFacet.setInstantSlot.selector);
        InstantMarketFacet(d).setInstantSlot(mockERC20, address(0), 0, true, true, true, true, type(uint64).max);
        _refused(LenderAdvanceFacet.setAdvanceSlot.selector);
        LenderAdvanceFacet(d).setAdvanceSlot(mockERC20, address(0), 0, true, 5000);
        _refused(LenderCashOutFacet.setBuyingSlot.selector);
        LenderCashOutFacet(d).setBuyingSlot(mockERC20, address(0), 0, true, type(uint64).max);
        _refused(CollateralSwapCheckFacet.setSwapInSlot.selector);
        CollateralSwapCheckFacet(d).setSwapInSlot(mockERC20, address(0), 0, true);
        _refused(LendingBalanceFacet.setRelendReturns.selector);
        LendingBalanceFacet(d).setRelendReturns(mockERC20, address(0), 0, true);
        _refused(OfferPriceGuardFacet.setIntentCalmCheck.selector);
        OfferPriceGuardFacet(d).setIntentCalmCheck(mockERC20, address(0), 0, false);
        _refused(IntegratorFacet.nameLenderIntentIntegrator.selector);
        IntegratorFacet(d).nameLenderIntentIntegrator(lender, mockERC20, address(0), 0, borrower);
        vm.stopPrank();

        _refused(OfferMatchIntentFacet.matchIntent.selector);
        OfferMatchIntentFacet(d).matchIntent(lender, mockERC20, address(0), 0, 1, 100 ether);
        _refused(IntentPreviewFacet.previewIntent.selector);
        IntentPreviewFacet(d).previewIntent(borrower, borrower, lender, mockERC20, address(0), 0, 1, 100 ether);
        _refused(LenderAdvanceRuleFacet.requireAdvanceSlotLive.selector);
        LenderAdvanceRuleFacet(d).requireAdvanceSlotLive(lender, mockERC20, address(0), 0);

        InstantMarketFacet.InstantBorrowRequest memory req;
        req.lendingAsset = mockERC20;
        req.validUntil = type(uint64).max;
        _refused(InstantMarketFacet.borrowInstant.selector);
        vm.prank(borrower);
        InstantMarketFacet(d).borrowInstant(req, new InstantFillFacet.InstantSource[](0));
    }
}
