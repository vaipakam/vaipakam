// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestAccessLevel} from "./helpers/LibTestAccessLevel.sol";
import {LibTestSettingsVersion} from "./helpers/LibTestSettingsVersion.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {ReadyBalanceFacet} from "../src/facets/ReadyBalanceFacet.sol";
import {LibAssetKind} from "../src/libraries/LibAssetKind.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {RateAuctionFacet} from "../src/facets/RateAuctionFacet.sol";
import {RateAuctionSettleFacet} from "../src/facets/RateAuctionSettleFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {LibTerms} from "../src/libraries/LibTerms.sol";
import {LegalFacet} from "../src/facets/LegalFacet.sol";
import {RiskAccessFacet} from "../src/facets/RiskAccessFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {LibTestExposure} from "./helpers/LibTestExposure.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LibOpeningAssets} from "../src/libraries/LibOpeningAssets.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {LibOfferAdmission} from "../src/libraries/LibOfferAdmission.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {LibRiskAccess} from "../src/libraries/LibRiskAccess.sol";
import {LibBorrowing} from "../src/libraries/LibBorrowing.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibRateAuction} from "../src/libraries/LibRateAuction.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {RiskPreviewFacet} from "../src/facets/RiskPreviewFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Vm} from "forge-std/Vm.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {IPriceGuardConfig} from "../src/interfaces/IPriceGuardConfig.sol";
import {LibCollateralStamp} from "../src/libraries/LibCollateralStamp.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {LibPriceGuard} from "../src/libraries/LibPriceGuard.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";
import {LibVaultLienRows} from "../src/vault/LibVaultLienRows.sol";
import {LibVaultLienTypes as LT} from "../src/vault/LibVaultLienTypes.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";

/**
 * @title  RateAuctionTest
 * @notice #4132 — the rate auction, step 1: open, cancel, add collateral,
 *         bid, improve, close, release and the views. Statement ids
 *         (AUC-0xx) name what each test holds (draft 3). The borrowing cap is
 *         set to 16 in setUp, so the least smallest bid is 12.5% of the
 *         amount wanted (AUC-056). Settle follows in the next part.
 */
contract RateAuctionTest is SetupTest {
    address internal taker;
    address internal bidderA;
    address internal bidderB;
    address internal bidderC;

    uint256 internal constant WANT = 10_000 ether;
    uint256 internal constant COLL = 40_000 ether;
    uint256 internal constant MAX_RATE = 1_200; // 12% → steps of 5 bps
    uint32 internal constant TERM = 30;
    uint256 internal constant SMALL = 1_250 ether; // 2 x 10,000 / 16

    function setUp() public {
        setupHelper();
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionEnabled(true);
        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(16);
        // SetupTest lowers the offer value floor to one wei; the auction's
        // smallest loan (AUC-054) is read from it, so restore the $10 default.
        vm.prank(owner);
        NumeraireConfigFacet(address(diamond)).setMinOfferValueNumeraire(0);
        taker = _party("auctionTaker");
        bidderA = _party("auctionBidderA");
        bidderB = _party("auctionBidderB");
        bidderC = _party("auctionBidderC");
    }

    /// @dev Ends a test's own mocks and keeps what {setupHelper} answers for
    ///      the assets and the risk reads: a clear drops every mock.
    function _dropTestMocks() private {
        vm.clearMockedCalls();
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(mockERC20, 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1e8, 8);
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector), abi.encode(2e18)
        );
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector), abi.encode(6666));
        LibTestExposure.deepAsset(address(diamond), mockCollateralERC20, 3);
        LibTestExposure.deepAsset(address(diamond), mockERC20, 3);
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _party(string memory name) internal returns (address a) {
        a = makeAddr(name);
        ERC20Mock(mockERC20).mint(a, 1_000_000 ether);
        ERC20Mock(mockCollateralERC20).mint(a, 1_000_000 ether);
        vm.prank(a);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(a);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(a);
        ProfileFacet(address(diamond)).setUserCountry("US");
    }

    function _req() internal view returns (RateAuctionFacet.OpenRequest memory r) {
        r.lendingAsset = mockERC20;
        r.collateralAsset = mockCollateralERC20;
        r.amountWanted = WANT;
        r.collateralPosted = COLL;
        r.termDays = TERM;
        r.maxRateBps = MAX_RATE;
        r.leastAmount = WANT;
        r.smallestBid = SMALL;
        r.closeAt = uint64(vm.getBlockTimestamp() + 2 hours);
        r.validUntil = vm.getBlockTimestamp() + 1 hours;
        r.riskAndTermsConsent = true;
        r.maxLiqDiscountBps = 10_000; // with a zero line: no bound (#4475)
    }

    function _open(RateAuctionFacet.OpenRequest memory r) internal returns (uint256 id) {
        vm.prank(taker);
        id = RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    function _bid(address who, uint256 id, uint256 amount, uint256 rate) internal returns (uint256 bidId) {
        vm.prank(who);
        bidId = RateAuctionFacet(address(diamond)).bidRateAuction(
            id, amount, rate, vm.getBlockTimestamp() + 1 hours, true, false
        );
    }

    /// @dev As {_open} and {_bid}, for a wallet that raised its risk level: it
    ///      names the version of its settings it was shown (VLT-752).
    function _openNaming(RateAuctionFacet.OpenRequest memory r) internal returns (uint256) {
        bytes memory step = abi.encodeCall(RateAuctionFacet.openRateAuction, (r));
        return abi.decode(LibTestSettingsVersion.send(address(diamond), taker, step), (uint256));
    }

    function _bidNaming(address who, uint256 id, uint256 amount, uint256 rate) internal returns (uint256) {
        bytes memory step = abi.encodeCall(
            RateAuctionFacet.bidRateAuction, (id, amount, rate, vm.getBlockTimestamp() + 1 hours, true, false)
        );
        return abi.decode(LibTestSettingsVersion.send(address(diamond), who, step), (uint256));
    }

    function _view(uint256 id) internal view returns (RateAuctionFacet.AuctionView memory) {
        return RateAuctionFacet(address(diamond)).getRateAuction(id);
    }

    function _held(address who, address asset) internal view returns (uint256) {
        return RateAuctionFacet(address(diamond)).getAuctionHeld(who, asset);
    }

    function _vaultBal(address who, address asset) internal view returns (uint256) {
        address v = VaultFactoryFacet(address(diamond)).getUserVaultAddress(who);
        return v == address(0) ? 0 : ERC20(asset).balanceOf(v);
    }

    uint8 internal constant K20 = uint8(LibVaipakam.AssetType.ERC20);

    /// What `who` may take out of its vault now.
    function _canWithdraw(address who, address asset) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).withdrawableNow(who, K20, asset, 0);
    }

    function _withdrawAll(address who, address asset) internal {
        uint256 all = _canWithdraw(who, asset);
        uint256 before = ERC20(asset).balanceOf(who);
        vm.prank(who);
        VaultDepositoryFacet(address(diamond)).withdrawFromVault(who, K20, asset, 0, all, who, all);
        assertEq(ERC20(asset).balanceOf(who) - before, all, "all of it in the wallet");
    }

    function _settle() internal view returns (RateAuctionSettleFacet) {
        return RateAuctionSettleFacet(address(diamond));
    }

    // ─── The ladder (AUC-014) ─────────────────────────────────────────────

    function test_ladder_smallestSizeKeepsAtMost256Steps() public view {
        RateAuctionFacet f = RateAuctionFacet(address(diamond));
        (uint16 size, uint16 n) = f.rateAuctionLadder(255);
        assertEq(size, 1);
        assertEq(n, 255);
        (size, n) = f.rateAuctionLadder(256);
        assertEq(size, 1);
        assertEq(n, 256);
        (size, n) = f.rateAuctionLadder(1_200);
        assertEq(size, 5);
        assertEq(n, 240);
        (size, n) = f.rateAuctionLadder(3_000);
        assertEq(size, 12);
        assertEq(n, 250);
    }

    function testFuzz_ladder_topExactBottomAboveZero(uint256 top) public pure {
        top = bound(top, 1, LibVaipakam.MAX_INTEREST_BPS);
        (uint16 size, uint16 n) = LibRateAuction.ladder(top);
        assertLe(n, 256, "at most 256 steps");
        uint256 bottom = top - uint256(n - 1) * size;
        assertGt(bottom, 0, "no step at zero");
        assertLe(bottom, size, "runs down as far as it can");
        if (size > 1) assertGt((top - 1) / (size - 1) + 1, 256, "size is the smallest that fits");
    }

    // ─── Opening (AUC-010 to AUC-019) ─────────────────────────────────────

    /// AUC-002, AUC-011, AUC-014, AUC-015: the collateral is held at once in
    /// the borrower's vault under the auction's lien, from the wallet when
    /// the vault has none; the ladder and times are fixed.
    function test_open_holdsCollateralInBorrowersVault() public {
        uint256 walletBefore = ERC20(mockCollateralERC20).balanceOf(taker);
        uint256 id = _open(_req());
        assertEq(ERC20(mockCollateralERC20).balanceOf(taker), walletBefore - COLL, "wallet paid");
        assertEq(_vaultBal(taker, mockCollateralERC20), COLL, "in the borrower's own vault");
        assertEq(ERC20(mockCollateralERC20).balanceOf(address(diamond)), 0, "nothing in the Diamond");
        assertEq(_held(taker, mockCollateralERC20), COLL, "held under the auction lien");
        RateAuctionFacet.AuctionView memory v = _view(id);
        assertEq(v.auction.collateralHeld, COLL);
        assertEq(v.auction.stepBps, 5);
        assertEq(v.auction.stepCount, 240);
        assertEq(v.phase, 1, "open");
        assertEq(v.latestEndAt, v.auction.firstCloseAt + 1 hours + 6 hours, "latest end");
        assertEq(RateAuctionFacet(address(diamond)).getOpenRateAuctionCount(taker), 1);
    }

    /// AUC-007: the switch off refuses every open.
    function test_open_refusedWhileSwitchOff() public {
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionEnabled(false);
        RateAuctionFacet.OpenRequest memory r = _req();
        vm.prank(taker);
        vm.expectRevert(RateAuctionFacet.RateAuctionDisabled.selector);
        RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    /// AUC-007: the contract's own default is off.
    function test_switch_defaultOff() public {
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionEnabled(false);
        assertFalse(RateAuctionFacet(address(diamond)).getRateAuctionSettings().enabled);
    }

    /// AUC-010: the amount wanted at least the smallest auction size.
    function test_open_refusedBelowSmallestSize() public {
        RateAuctionFacet.OpenRequest memory r = _req();
        r.amountWanted = 9_999 ether;
        r.leastAmount = 9_999 ether;
        vm.prank(taker);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector,
                bytes32("amountWanted"),
                9_999e18,
                10_000e18,
                type(uint256).max
            )
        );
        RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    /// AUC-010, AUC-056: the smallest bid at least twice the amount wanted
    /// divided by the borrowing's cap in force at the open (16 here: 12.5%).
    function test_open_refusedSmallestBidBelowCapShare() public {
        RateAuctionFacet.OpenRequest memory r = _req();
        r.smallestBid = SMALL - 1;
        vm.prank(taker);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector, bytes32("smallestBid"), SMALL - 1, SMALL, WANT
            )
        );
        RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    /// AUC-056: a cap of 1 leaves no valid smallest bid, so the open and its
    /// check refuse by name, stating the cap.
    function test_open_refusedAtCapOfOne() public {
        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(1);
        RateAuctionFacet.OpenRequest memory r = _req();
        r.smallestBid = WANT;
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.RateAuctionLoanCapTooLow.selector, 1));
        RateAuctionFacet(address(diamond)).checkOpenRateAuction(r, taker);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.RateAuctionLoanCapTooLow.selector, 1));
        RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    /// AUC-056, AUC-056a: at the default cap of 8 the smallest bid is 25%;
    /// the figure and the smallest loan are fixed at the open, and a later
    /// change of the cap does not move an open auction.
    function test_open_smallestBidFollowsCapFixedAtOpen() public {
        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(0); // the default, 8
        RateAuctionFacet.OpenRequest memory r = _req();
        r.smallestBid = 2_500 ether - 1;
        vm.prank(taker);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector, bytes32("smallestBid"), 2_500 ether - 1, 2_500 ether, WANT
            )
        );
        RateAuctionFacet(address(diamond)).openRateAuction(r);
        r.smallestBid = 2_500 ether;
        uint256 id = _open(r);
        LibVaipakam.RateAuction memory a = _view(id).auction;
        assertEq(a.loanCap, 8, "cap in force at the open");
        assertEq(
            a.minLoanAmount,
            NumeraireValueFacet(address(diamond)).getAmountForNumeraireValue(mockERC20, 10e18, true),
            "the smallest loan, from the offer value floor"
        );
        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(16);
        assertEq(_view(id).auction.loanCap, 8, "unchanged by a later cap change");
        assertEq(_view(id).auction.smallestBid, 2_500 ether);
    }

    /// AUC-054 / AUC-056: the smallest bid is never below the smallest loan
    /// the platform opens (the offer value floor). With the floor above the
    /// cap-derived figure, a smallest bid under the floor is refused at the
    /// open, naming the floor's amount, so a full bid can never be one the
    /// settle's loan opening would refuse.
    function test_open_smallestBidAtLeastTheOfferValueFloor() public {
        uint256 floorValue = NumeraireValueFacet(address(diamond)).getNumeraireValue(mockERC20, 2 * SMALL, false);
        vm.prank(owner);
        NumeraireConfigFacet(address(diamond)).setMinOfferValueNumeraire(floorValue);
        uint256 floorAmount =
            NumeraireValueFacet(address(diamond)).getAmountForNumeraireValue(mockERC20, floorValue, true);
        assertGt(floorAmount, SMALL, "the floor is above the cap-derived smallest bid");
        RateAuctionFacet.OpenRequest memory r = _req();
        r.smallestBid = SMALL;
        vm.prank(taker);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector, bytes32("smallestBid"), SMALL, floorAmount, WANT
            )
        );
        RateAuctionFacet(address(diamond)).openRateAuction(r);
        r.smallestBid = floorAmount;
        uint256 id = _open(r);
        assertEq(_view(id).auction.smallestBid, floorAmount);
        assertEq(_view(id).auction.minLoanAmount, floorAmount, "smallest bid and smallest loan agree");
    }

    /// AUC-010: the closing time between one hour away and the ceiling.
    function test_open_refusedCloseOutOfRange() public {
        RateAuctionFacet.OpenRequest memory r = _req();
        r.closeAt = uint64(vm.getBlockTimestamp() + 59 minutes);
        vm.prank(taker);
        vm.expectRevert();
        RateAuctionFacet(address(diamond)).openRateAuction(r);
        r.closeAt = uint64(vm.getBlockTimestamp() + 72 hours + 1);
        vm.prank(taker);
        vm.expectRevert();
        RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    /// AUC-012: the collateral must meet the loan-opening rule plus the cushion.
    function test_open_refusedWithoutCushion() public {
        RateAuctionFacet.OpenRequest memory r = _req();
        (uint256 required, uint256 smallestLoan) = RateAuctionFacet(address(diamond)).checkOpenRateAuction(r, taker);
        assertGt(smallestLoan, 0, "the smallest loan is reported");
        assertGt(required, 0);
        r.collateralPosted = required - 1;
        vm.prank(taker);
        vm.expectRevert(
            abi.encodeWithSelector(RateAuctionFacet.RateAuctionCollateralBelowRequired.selector, required, required - 1)
        );
        RateAuctionFacet(address(diamond)).openRateAuction(r);
        r.collateralPosted = required;
        _open(r);
    }

    /// AUC-017: at most the stated number of auctions open at once.
    function test_open_refusedPastPerWalletLimit() public {
        _open(_req());
        _open(_req());
        RateAuctionFacet.OpenRequest memory r = _req();
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.RateAuctionTooManyOpen.selector, taker, 2, 2));
        RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    /// AUC-016: a paused asset refuses the open.
    function test_open_refusedOnPausedAsset() public {
        vm.prank(owner);
        AdminFacet(address(diamond)).pauseAsset(mockCollateralERC20, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        RateAuctionFacet.OpenRequest memory r = _req();
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, mockCollateralERC20));
        RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    /// An auction loan carries no periodic cadence, so a multi-year term the
    /// cadence rule refuses without one is refused at the open, before any
    /// collateral or bid is held, not found at the settle.
    function test_open_refusedMultiYearTermWhileAnnualFloorBinds() public {
        vm.prank(owner);
        ConfigFacet(address(diamond)).setMaxOfferDurationDays(730);
        vm.prank(owner);
        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(true);
        RateAuctionFacet.OpenRequest memory r = _req();
        r.termDays = 400;
        vm.prank(taker);
        vm.expectPartialRevert(IVaipakamErrors.CadenceNotAllowed.selector);
        RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    /// AUC-019: cancel before any bid releases the collateral to free balance
    /// in the borrower's vault; nothing leaves the vault.
    function test_cancel_releasesCollateralBeforeAnyBid() public {
        uint256 id = _open(_req());
        vm.prank(taker);
        RateAuctionFacet(address(diamond)).cancelRateAuction(id);
        assertEq(_held(taker, mockCollateralERC20), 0, "lien gone");
        assertEq(_vaultBal(taker, mockCollateralERC20), COLL, "still in the vault");
        assertEq(_view(id).phase, 6, "cancelled");
        assertEq(RateAuctionFacet(address(diamond)).getOpenRateAuctionCount(taker), 0);
    }

    /// AUC-019: from the first bid the borrower is bound.
    function test_cancel_refusedOnceABidStands() public {
        uint256 id = _open(_req());
        _bid(bidderA, id, SMALL, 1_000);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.RateAuctionBidStands.selector, id, 1));
        RateAuctionFacet(address(diamond)).cancelRateAuction(id);
    }

    /// AUC-019: from the end time the release is the one way out, whether it
    /// has run or not; the cancel moves nothing and says why.
    function test_cancel_refusedFromEnd() public {
        uint256 id = _open(_req());
        uint256 endAt = _view(id).endAt;
        bytes memory over = abi.encodeWithSelector(RateAuctionFacet.RateAuctionEnded.selector, id, endAt);
        vm.warp(endAt);
        vm.prank(taker);
        vm.expectRevert(over);
        RateAuctionFacet(address(diamond)).cancelRateAuction(id);
        assertEq(_settle().releaseRateAuctionCollateral(id), COLL, "the release gives it back");
        assertEq(_canWithdraw(taker, mockCollateralERC20), COLL, "to take out");
        vm.prank(taker);
        vm.expectRevert(over);
        RateAuctionFacet(address(diamond)).cancelRateAuction(id);
    }

    /// AUC-013 and state model 1.2: added collateral is held too; refused
    /// from the end time.
    function test_addCollateral_heldAndRefusedFromEnd() public {
        uint256 id = _open(_req());
        vm.prank(taker);
        RateAuctionFacet(address(diamond)).addRateAuctionCollateral(id, 5_000 ether, vm.getBlockTimestamp() + 1);
        assertEq(_view(id).auction.collateralPosted, COLL + 5_000 ether);
        assertEq(_held(taker, mockCollateralERC20), COLL + 5_000 ether);
        uint256 endAt = _view(id).endAt;
        vm.warp(endAt);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.RateAuctionEnded.selector, id, endAt));
        RateAuctionFacet(address(diamond)).addRateAuctionCollateral(id, 1 ether, vm.getBlockTimestamp() + 1);
    }

    /// AUC-013, PLT-065: adding collateral is screened as an opening whatever
    /// pays for it. Here the vault already holds the whole amount.
    function test_addCollateral_fromTheVault_isScreened() public {
        uint256 freed = _open(_req());
        vm.prank(taker);
        RateAuctionFacet(address(diamond)).cancelRateAuction(freed);
        uint256 id = _open(_req());
        uint256 posted = _view(id).auction.collateralPosted;
        ERC20Mock(mockCollateralERC20).mint(taker, 1 ether);
        vm.prank(taker);
        VaultDepositoryFacet(address(diamond)).depositToVault(0, mockCollateralERC20, 0, 1 ether);

        MockSanctionsList m = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(taker, true);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSignature("SanctionedAddress(address)", taker));
        RateAuctionFacet(address(diamond)).addRateAuctionCollateral(id, 1 ether, vm.getBlockTimestamp() + 1);

        m.setFlagged(taker, false);
        m.setRevertOnRead(true);
        vm.prank(taker);
        vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        RateAuctionFacet(address(diamond)).addRateAuctionCollateral(id, 1 ether, vm.getBlockTimestamp() + 1);

        m.setRevertOnRead(false);
        vm.prank(taker);
        RateAuctionFacet(address(diamond)).addRateAuctionCollateral(id, 1 ether, vm.getBlockTimestamp() + 1);
        assertEq(_view(id).auction.collateralPosted, posted + 1 ether);
    }

    /// AUC-013, VLT-410: adding collateral is refused from a locked account and
    /// on a closing network, from the wallet too, and nothing held changes.
    function test_addCollateral_lockedOrClosing_refused() public {
        uint256 id = _open(_req());
        uint256 posted = _view(id).auction.collateralPosted;
        uint256 wallet = ERC20Mock(mockCollateralERC20).balanceOf(taker);
        vm.prank(owner);
        LegalFacet(address(diamond)).setNetworkClosing(true);
        vm.prank(taker);
        vm.expectPartialRevert(LibTerms.NetworkClosing.selector);
        RateAuctionFacet(address(diamond)).addRateAuctionCollateral(id, 1 ether, vm.getBlockTimestamp() + 1);
        vm.prank(owner);
        LegalFacet(address(diamond)).setNetworkClosing(false);

        LibTestProtection.enableWithNfts(address(diamond), taker, 2 days);
        LibTestProtection.lock(address(diamond), taker, taker);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, taker));
        RateAuctionFacet(address(diamond)).addRateAuctionCollateral(id, 1 ether, vm.getBlockTimestamp() + 1);
        assertEq(_view(id).auction.collateralPosted, posted, "nothing more is held");
        assertEq(ERC20Mock(mockCollateralERC20).balanceOf(taker), wallet, "nothing left the wallet");
    }

    /// AUC-065: a borrower adds collateral on the Terms version it opened
    /// under, after a newer one comes into force.
    function test_addCollateral_onTheTermsOfTheOpening() public {
        uint256 id = _open(_req());
        uint256 posted = _view(id).auction.collateralPosted;
        vm.prank(owner);
        LegalFacet(address(diamond)).announceTos(1, keccak256("v1"), uint64(vm.getBlockTimestamp()));
        assertFalse(LegalFacet(address(diamond)).isTermsCurrent(taker), "fixture-live: not on the version in force");
        vm.prank(taker);
        RateAuctionFacet(address(diamond)).addRateAuctionCollateral(id, 1 ether, vm.getBlockTimestamp() + 1);
        assertEq(_view(id).auction.collateralPosted, posted + 1 ether);
    }

    /// PLT-065: the settle opens loans, so its sender passes the opening
    /// screen: refused when flagged and while the list cannot be read.
    function test_settle_screensItsSender() public {
        uint256 id = _open(_req());
        uint256 bidId = _bid(bidderA, id, 6_000 ether, 800);
        _bid(bidderB, id, 4_000 ether, 900);
        vm.warp(_view(id).auction.closeAt);
        address sender = makeAddr("settler");
        MockSanctionsList m = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(sender, true);
        vm.prank(sender);
        _settle().closeRateAuction(id);
        vm.prank(sender);
        vm.expectRevert(abi.encodeWithSignature("SanctionedAddress(address)", sender));
        _settle().settleRateAuction(id, _ids(bidId));

        m.setFlagged(sender, false);
        m.setRevertOnRead(true);
        vm.prank(sender);
        vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        _settle().settleRateAuction(id, _ids(bidId));

        m.setRevertOnRead(false);
        vm.prank(sender);
        (uint256 opened,,) = _settle().settleRateAuction(id, _ids(bidId));
        assertEq(opened, 1, "a clean sender settles");
    }

    /// The close and both releases stay open to anyone, a flagged sender
    /// included, and while the list cannot be read: they open nothing.
    function test_closeAndRelease_openToAnySender() public {
        uint256 id = _open(_req());
        uint256 bidId = _bid(bidderA, id, SMALL, 1_000);
        vm.warp(_view(id).auction.closeAt);
        address sender = makeAddr("settler");
        MockSanctionsList m = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(sender, true);
        vm.prank(sender);
        _settle().closeRateAuction(id);
        assertEq(_view(id).auction.status, LibRateAuction.STATUS_LAPSED, "fixture-live: too little was bid");
        vm.prank(sender);
        _settle().releaseAuctionBid(bidId);
        m.setRevertOnRead(true);
        vm.prank(sender);
        _settle().releaseRateAuctionCollateral(id);
    }

    /// PLT-065: every step that sets money aside (open, add, bid, improve) is
    /// refused to a flagged wallet and while the list cannot be read.
    function test_everyFundingStep_isScreened() public {
        uint256 id = _open(_req());
        uint256 bidId = _bid(bidderA, id, SMALL, 1_000);
        MockSanctionsList m = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(taker, true);
        m.setFlagged(bidderA, true);
        _expectFundingRefused(id, bidId, true);
        m.setFlagged(taker, false);
        m.setFlagged(bidderA, false);
        m.setRevertOnRead(true);
        _expectFundingRefused(id, bidId, false);
    }

    function _expectFundingRefused(uint256 id, uint256 bidId, bool flagged) internal {
        bytes memory unread = abi.encodeWithSelector(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        bytes memory byTaker = flagged ? abi.encodeWithSignature("SanctionedAddress(address)", taker) : unread;
        bytes memory byBidder = flagged ? abi.encodeWithSignature("SanctionedAddress(address)", bidderA) : unread;
        RateAuctionFacet a = RateAuctionFacet(address(diamond));
        uint256 until = vm.getBlockTimestamp() + 1;
        RateAuctionFacet.OpenRequest memory r = _req();
        vm.prank(taker);
        vm.expectRevert(byTaker);
        a.openRateAuction(r);
        vm.prank(taker);
        vm.expectRevert(byTaker);
        a.addRateAuctionCollateral(id, 1 ether, until);
        vm.prank(bidderA);
        vm.expectRevert(byBidder);
        a.bidRateAuction(id, SMALL, 900, until, true, true);
        vm.prank(bidderA);
        vm.expectRevert(byBidder);
        a.improveRateAuctionBid(bidId, 900, 1 ether, until, true);
    }

    /// PLT-110: an asset that answers as an NFT is on neither side of an
    /// auction, asked when it opens and at every bid.
    function test_refusal_anNftOnEitherSide() public {
        uint256 id = _open(_req());
        address[2] memory sides = [mockERC20, mockCollateralERC20];
        for (uint256 i; i < 2; ++i) {
            vm.mockCall(sides[i], abi.encodeWithSignature("supportsInterface(bytes4)", bytes4(0x80ac58cd)), abi.encode(true));
            bytes memory err = abi.encodeWithSelector(LibAssetKind.AssetNotOfStatedKind.selector, sides[i], uint8(0));
            RateAuctionFacet.OpenRequest memory r = _req();
            vm.prank(taker);
            vm.expectRevert(err);
            RateAuctionFacet(address(diamond)).openRateAuction(r);
            uint256 until = vm.getBlockTimestamp() + 1;
            vm.prank(bidderA);
            vm.expectRevert(err);
            RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL, 1_000, until, true, true);
            vm.mockCall(sides[i], abi.encodeWithSignature("supportsInterface(bytes4)", bytes4(0x80ac58cd)), abi.encode(false));
        }
    }

    // ─── Bidding (AUC-030 to AUC-040) ─────────────────────────────────────

    /// AUC-030, AUC-031, AUC-040: the bid's money is held at once in the
    /// bidder's own vault; the step total follows; every bid is readable.
    function test_bid_holdsMoneyInBiddersVault() public {
        uint256 id = _open(_req());
        uint256 bidId = _bid(bidderA, id, 2_000 ether, 1_000);
        assertEq(_vaultBal(bidderA, mockERC20), 2_000 ether, "in the bidder's vault");
        assertEq(_held(bidderA, mockERC20), 2_000 ether, "under the bid lien");
        assertEq(ERC20(mockERC20).balanceOf(address(diamond)), 0, "nothing in the Diamond");
        (uint256[] memory rates, uint256[] memory totals) =
            RateAuctionFacet(address(diamond)).getRateAuctionSteps(id, 40, 1);
        assertEq(rates[0], 1_000);
        assertEq(totals[0], 2_000 ether);
        (RateAuctionFacet.BidRow[] memory rows, uint256 total) =
            RateAuctionFacet(address(diamond)).getRateAuctionBids(id, 0, 10);
        assertEq(total, 1);
        assertEq(rows[0].bidId, bidId);
        assertEq(rows[0].bidder, bidderA);
        assertEq(rows[0].rateBps, 1_000);
        assertEq(rows[0].amount, 2_000 ether);
        (uint256 lastAuction, uint256 lastBid) = RateAuctionFacet(address(diamond)).getLastRateAuctionId();
        assertEq(lastAuction, id, "newest auction id");
        assertEq(lastBid, bidId, "newest bid id");
    }

    /// AUC-031: what the vault holds free pays the bid first; the wallet pays
    /// only the rest.
    function test_bid_drawsFreeVaultBalanceBeforeTheWallet() public {
        LibTestSettingsVersion.deposit(address(diamond), bidderA, K20, mockERC20, 0, 400 ether);
        uint256 id = _open(_req());
        uint256 walletBefore = ERC20(mockERC20).balanceOf(bidderA);
        _bid(bidderA, id, SMALL, 1_000);
        assertEq(walletBefore - ERC20(mockERC20).balanceOf(bidderA), SMALL - 400 ether, "the wallet pays the rest");
        assertEq(_vaultBal(bidderA, mockERC20), SMALL, "the whole bid stands in the vault");
        assertEq(_held(bidderA, mockERC20), SMALL, "and all of it is held");
        assertEq(_canWithdraw(bidderA, mockERC20), 0, "nothing left to take out");
    }

    /// AUC-035, AUC-T04: the borrower may not bid in its own auction.
    function test_bid_refusedFromBorrower() public {
        uint256 id = _open(_req());
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionSelfBid.selector, id));
        RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL, 1_000, vm.getBlockTimestamp() + 1, true, false);
    }

    /// AUC-030: a rate off the ladder, above the top, or at zero is refused.
    function test_bid_refusedOffLadder() public {
        uint256 id = _open(_req());
        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionRateNotOnLadder.selector, 1_001, MAX_RATE, 5));
        RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL, 1_001, vm.getBlockTimestamp() + 1, true, false);
        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionRateNotOnLadder.selector, 1_205, MAX_RATE, 5));
        RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL, 1_205, vm.getBlockTimestamp() + 1, true, false);
        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionRateNotOnLadder.selector, 0, MAX_RATE, 5));
        RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL, 0, vm.getBlockTimestamp() + 1, true, false);
    }

    /// AUC-030: a bid below the smallest bid is refused.
    function test_bid_refusedBelowSmallest() public {
        uint256 id = _open(_req());
        vm.prank(bidderA);
        vm.expectRevert(
            abi.encodeWithSelector(RateAuctionFacet.AuctionBidBelowSmallest.selector, SMALL - 1, SMALL)
        );
        RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL - 1, 1_000, vm.getBlockTimestamp() + 1, true, false);
    }

    /// AUC-033: a step holds at most the amount wanted.
    function test_bid_refusedPastStepRoom() public {
        uint256 id = _open(_req());
        _bid(bidderA, id, 6_000 ether, 1_000);
        vm.prank(bidderB);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionStepFull.selector, 1_000, 4_000 ether));
        RateAuctionFacet(address(diamond)).bidRateAuction(id, 4_001 ether, 1_000, vm.getBlockTimestamp() + 1, true, false);
        _bid(bidderB, id, 4_000 ether, 1_000);
    }

    /// AUC-034: at most 8 bids per wallet, on different steps.
    function test_bid_eightPerWalletOnDifferentSteps() public {
        uint256 id = _open(_req());
        for (uint256 i; i < 8; ++i) {
            _bid(bidderA, id, SMALL, 1_000 - i * 5);
        }
        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionTooManyBids.selector, bidderA, 8));
        RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL, 900, vm.getBlockTimestamp() + 1, true, false);

        uint256 first = _bid(bidderB, id, SMALL, 800);
        vm.prank(bidderB);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionStepAlreadyBid.selector, first));
        RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL, 800, vm.getBlockTimestamp() + 1, true, false);
    }

    /// AUC-035: no bid at or after the closing time.
    function test_bid_refusedAtClosingTime() public {
        uint256 id = _open(_req());
        vm.warp(_view(id).auction.closeAt);
        vm.prank(bidderA);
        vm.expectRevert();
        RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL, 1_000, vm.getBlockTimestamp() + 1, true, false);
    }

    /// AUC-038, AUC-032: an improvement lowers the rate or raises the amount;
    /// the step totals follow; raising the rate is refused.
    function test_improve_lowersRateAndRaisesAmount() public {
        uint256 id = _open(_req());
        uint256 bidId = _bid(bidderA, id, SMALL, 1_000);
        vm.prank(bidderA);
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(bidId, 900, 500 ether, vm.getBlockTimestamp() + 1, false);
        (, uint256[] memory totals) = RateAuctionFacet(address(diamond)).getRateAuctionSteps(id, 40, 21);
        assertEq(totals[0], 0, "old step emptied");
        assertEq(totals[20], 1_750 ether, "new step holds the whole bid");
        assertEq(_held(bidderA, mockERC20), 1_750 ether, "added money held");
        assertEq(_view(id).auction.totalBid, 1_750 ether);

        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionImproveInvalid.selector, bidId, 950, 0));
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(bidId, 950, 0, vm.getBlockTimestamp() + 1, false);
        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionImproveInvalid.selector, bidId, 900, 0));
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(bidId, 900, 0, vm.getBlockTimestamp() + 1, false);
        vm.prank(bidderB);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionNotBidder.selector, bidId, bidderB));
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(bidId, 850, 0, vm.getBlockTimestamp() + 1, false);
    }

    /// AUC-039, AUC-072: a late bid moves the closing time to ten minutes
    /// after it, never past one hour after the first closing time.
    function test_lateBid_movesCloseCappedAtOneHour() public {
        uint256 id = _open(_req());
        uint64 first = _view(id).auction.firstCloseAt;
        vm.warp(first - 5 minutes);
        _bid(bidderA, id, SMALL, 1_000);
        assertEq(_view(id).auction.closeAt, first + 5 minutes, "moved to ten minutes after the bid");
        for (uint256 i; i < 8; ++i) {
            vm.warp(_view(id).auction.closeAt - 1);
            _bid(i % 2 == 0 ? bidderB : bidderC, id, SMALL, 995 - i * 5);
        }
        assertEq(_view(id).auction.closeAt, first + 1 hours, "never past one hour");
        assertEq(_view(id).endAt, _view(id).latestEndAt, "end time at its stated latest");
    }

    // ─── Close and release (AUC-050 to AUC-057, AUC-070 to AUC-074) ───────

    /// AUC-051: below the least amount the auction lapses, and every bid and
    /// the collateral can be released at once, to free balance in each
    /// owner's own vault.
    function test_close_lapsesAndReleasesEverything() public {
        uint256 id = _open(_req());
        uint256 bidId = _bid(bidderA, id, 3_000 ether, 1_000);
        vm.warp(_view(id).auction.closeAt);
        assertEq(_view(id).phase, 2, "awaiting close");
        assertTrue(_settle().closeRateAuction(id), "lapsed");
        assertEq(_view(id).phase, 3);

        _settle().releaseAuctionBid(bidId);
        _settle().releaseRateAuctionCollateral(id);
        assertEq(_held(bidderA, mockERC20), 0);
        assertEq(_held(taker, mockCollateralERC20), 0);
        assertEq(_vaultBal(bidderA, mockERC20), 3_000 ether, "money stayed in the bidder's vault");
        assertEq(_vaultBal(taker, mockCollateralERC20), COLL, "collateral stayed in the borrower's vault");
        assertEq(RateAuctionFacet(address(diamond)).getOpenRateAuctionCount(taker), 0);
    }

    /// AUC-052, AUC-055: the clearing step is the lowest step at which the
    /// bids at or below it reach the amount to fill; a bid above it can be
    /// released from the close, the others cannot before the end time.
    function test_close_findsClearingStep() public {
        uint256 id = _open(_req());
        uint256 cheap = _bid(bidderA, id, 6_000 ether, 800);
        uint256 mid = _bid(bidderB, id, 6_000 ether, 900);
        uint256 dear = _bid(bidderC, id, 2_000 ether, 1_100);
        vm.warp(_view(id).auction.closeAt);
        assertFalse(_settle().closeRateAuction(id));
        RateAuctionFacet.AuctionView memory v = _view(id);
        assertEq(v.phase, 4, "closed");
        assertEq(v.clearingRateBps, 900, "one rate for every loan");
        assertEq(v.auction.fillAmount, WANT, "fills the amount wanted");
        assertEq(v.auction.clearingLeft, 4_000 ether, "what the clearing step shares");

        _settle().releaseAuctionBid(dear);
        assertEq(_held(bidderC, mockERC20), 0, "above the clearing step released");
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.AuctionBidNotReleasable.selector, cheap));
        _settle().releaseAuctionBid(cheap);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.AuctionBidNotReleasable.selector, mid));
        _settle().releaseAuctionBid(mid);
    }

    /// AUC-055: bids that do not cover the amount wanted but reach the least
    /// amount fill in full at the highest bid's rate.
    function test_close_underCoveredFillsAllAtHighestBidRate() public {
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionSettings(1_000, 100, 72 hours, 6 hours, 1_000, 2);
        RateAuctionFacet.OpenRequest memory r = _req();
        r.leastAmount = 5_000 ether;
        uint256 id = _open(r);
        _bid(bidderA, id, 3_000 ether, 800);
        _bid(bidderB, id, 3_000 ether, 1_000);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        RateAuctionFacet.AuctionView memory v = _view(id);
        assertEq(v.clearingRateBps, 1_000);
        assertEq(v.auction.fillAmount, 6_000 ether);
        assertEq(v.auction.clearingLeft, 3_000 ether, "the whole clearing step");
    }

    /// AUC-050: the close is refused before the closing time and from the
    /// end time.
    function test_close_window() public {
        uint256 id = _open(_req());
        _bid(bidderA, id, WANT, 1_000);
        uint64 closeAt = _view(id).auction.closeAt;
        vm.expectRevert(
            abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionNotYetClosable.selector, id, closeAt)
        );
        _settle().closeRateAuction(id);
        uint256 endAt = _view(id).endAt;
        vm.warp(endAt);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionEnded.selector, id, endAt));
        _settle().closeRateAuction(id);
    }

    /// AUC-070, AUC-071: from the end time anyone releases everything not
    /// lent, while paused, whether or not the close ran.
    function test_release_fromEndWhilePausedWithoutClose() public {
        uint256 id = _open(_req());
        uint256 a = _bid(bidderA, id, WANT, 1_000);
        vm.warp(_view(id).endAt);
        vm.prank(owner);
        AdminFacet(address(diamond)).pause();
        vm.prank(makeAddr("anyone"));
        _settle().releaseAuctionBid(a);
        vm.prank(makeAddr("anyone"));
        _settle().releaseRateAuctionCollateral(id);
        assertEq(_held(bidderA, mockERC20), 0);
        assertEq(_held(taker, mockCollateralERC20), 0);
        assertEq(_vaultBal(bidderA, mockERC20), WANT);
        assertEq(_vaultBal(taker, mockCollateralERC20), COLL);
        assertEq(_view(id).phase, 5, "ended");
        assertEq(RateAuctionFacet(address(diamond)).getOpenRateAuctionCount(taker), 0);
    }

    /// AUC-073: before the end time nothing of an open auction is released.
    function test_release_refusedBeforeCloseOrEnd() public {
        uint256 id = _open(_req());
        uint256 a = _bid(bidderA, id, WANT, 1_000);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.AuctionBidNotReleasable.selector, a));
        _settle().releaseAuctionBid(a);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionCollateralNotReleasable.selector, id));
        _settle().releaseRateAuctionCollateral(id);
    }

    /// AUC-074: after a sequence of steps, each owner's held figure equals the
    /// sum of its standing liens, and the Diamond holds nothing.
    function test_held_equalsSumOfStandingLiens() public {
        uint256 id1 = _open(_req());
        uint256 id2 = _open(_req());
        uint256 a1 = _bid(bidderA, id1, 2_000 ether, 1_000);
        uint256 a2 = _bid(bidderA, id2, 3_000 ether, 900);
        vm.prank(bidderA);
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(a1, 950, 1_000 ether, vm.getBlockTimestamp() + 1, false);
        assertEq(_held(bidderA, mockERC20), 6_000 ether);
        assertEq(_held(taker, mockCollateralERC20), 2 * COLL);
        vm.warp(_view(id2).endAt);
        _settle().releaseAuctionBid(a2);
        assertEq(_held(bidderA, mockERC20), 3_000 ether);
        LibVaipakam.AuctionBid memory b1 = RateAuctionFacet(address(diamond)).getAuctionBid(a1);
        assertEq(b1.held, 3_000 ether, "held equals the one standing lien");
        assertEq(ERC20(mockERC20).balanceOf(address(diamond)), 0);
        assertEq(ERC20(mockCollateralERC20).balanceOf(address(diamond)), 0);
    }

    /// @dev The lien of `class_` for `ref` as `who`'s own vault records it.
    function _vaultRow(address who, uint8 class_, uint256 ref) internal returns (LT.Lien memory) {
        return abi.decode(_vaultRecord(who).ledger(abi.encodeCall(VaultLedger.lienOf, (class_, ref))), (LT.Lien));
    }

    /// @dev What `who`'s own vault records as held under any lien in `asset`.
    function _vaultLiened(address who, address asset) internal returns (uint256 liened) {
        (, liened,) = abi.decode(
            _vaultRecord(who).ledger(abi.encodeCall(VaultLedger.figures, (asset, uint256(0)))),
            (uint256, uint256, uint256)
        );
    }

    function _vaultRecord(address who) internal view returns (VaipakamVaultImplementation) {
        return VaipakamVaultImplementation(VaultFactoryFacet(address(diamond)).getUserVaultAddress(who));
    }

    /// AUC-071, AUC-074: every hold has its own row in the holder's vault,
    /// from the step that places it to the step that ends it: the auction's
    /// collateral, and each bid by itself, also two bids of one wallet.
    function test_held_everyHoldHasItsOwnRowInTheVault() public {
        uint256 id = _open(_req());
        uint256 first = _bid(bidderA, id, 2_000 ether, 1_000);
        uint256 second = _bid(bidderA, id, 3_000 ether, 900);

        LT.Lien memory c = _vaultRow(taker, LT.AUCTION_COLLATERAL, id);
        assertEq(c.class_, LT.AUCTION_COLLATERAL);
        assertEq(c.asset, mockCollateralERC20);
        assertEq(c.amount, COLL);
        assertEq(_vaultRow(bidderA, LT.AUCTION_BID, first).amount, 2_000 ether);
        assertEq(_vaultRow(bidderA, LT.AUCTION_BID, second).amount, 3_000 ether);
        assertEq(_vaultRow(bidderA, LT.AUCTION_BID, second).asset, mockERC20);
        assertEq(_vaultLiened(bidderA, mockERC20), 5_000 ether, "the figure is the sum of the rows");

        vm.prank(taker);
        RateAuctionFacet(address(diamond)).addRateAuctionCollateral(id, 1_000 ether, vm.getBlockTimestamp() + 1);
        assertEq(_vaultRow(taker, LT.AUCTION_COLLATERAL, id).amount, COLL + 1_000 ether);
        vm.prank(bidderA);
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(
            first, 950, 1_000 ether, vm.getBlockTimestamp() + 1, false
        );
        assertEq(_vaultRow(bidderA, LT.AUCTION_BID, first).amount, 3_000 ether);

        vm.warp(_view(id).endAt);
        _settle().releaseAuctionBid(second);
        assertEq(_vaultRow(bidderA, LT.AUCTION_BID, second).class_, LT.NONE, "the row ends with its hold");
        assertEq(_vaultRow(bidderA, LT.AUCTION_BID, first).amount, 3_000 ether, "the other bid's row stands");
        _settle().releaseAuctionBid(first);
        _settle().releaseRateAuctionCollateral(id);
        assertEq(_vaultRow(taker, LT.AUCTION_COLLATERAL, id).class_, LT.NONE);
        assertEq(_vaultLiened(bidderA, mockERC20), 0);
        assertEq(_vaultLiened(taker, mockCollateralERC20), 0);
    }

    /// AUC-073: the vault itself refuses, from the Diamond too, a release past
    /// what THIS bid holds, though the wallet's holds together would cover it.
    function test_held_vaultRefusesOneBidsReleaseFromAnother() public {
        uint256 id = _open(_req());
        uint256 first = _bid(bidderA, id, 2_000 ether, 1_000);
        _bid(bidderA, id, 3_000 ether, 900);
        VaipakamVaultImplementation v = _vaultRecord(bidderA);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibVaultLienRows.LienUnderflow.selector, LT.key(LT.AUCTION_BID, first), 2_001 ether, 2_000 ether
            )
        );
        vm.prank(address(diamond));
        v.ledger(
            abi.encodeCall(
                VaultLedger.lienAdjust, (LT.AUCTION_BID, first, mockERC20, uint256(0), 2_001 ether, false)
            )
        );
        vm.expectRevert(
            abi.encodeWithSelector(LibVaultLienRows.LienClassUnknown.selector, LT.LAST_CLASS + 1)
        );
        vm.prank(address(diamond));
        v.ledger(
            abi.encodeCall(VaultLedger.lienAdjust, (LT.LAST_CLASS + 1, first, mockERC20, uint256(0), 1, true))
        );
    }

    /// AUC-053, AUC-057: on the clearing step bids fill earliest first, each
    /// in full until the next is larger than what remains; that one fills in
    /// part and the rest fill nothing (released from the close). The close
    /// names each fill.
    function test_close_earliestFirstOnClearingStep() public {
        uint256 id = _open(_req());
        _bid(bidderA, id, 6_000 ether, 800);
        uint256 b1 = _bid(bidderB, id, 2_000 ether, 900);
        uint256 b2 = _bid(bidderC, id, 3_000 ether, 900);
        uint256 b3 = _bid(bidderA, id, 1_500 ether, 900);
        vm.warp(_view(id).auction.closeAt);
        uint256[] memory ids = new uint256[](2);
        uint256[] memory fills = new uint256[](2);
        (ids[0], ids[1], fills[0], fills[1]) = (b1, b2, 2_000 ether, 2_000 ether);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit RateAuctionSettleFacet.RateAuctionClosed(id, 900, WANT, 12_500 ether, ids, fills, b2, 0);
        _settle().closeRateAuction(id);

        RateAuctionFacet f = RateAuctionFacet(address(diamond));
        assertEq(f.getAuctionBid(b1).fill, 2_000 ether, "first on the step, in full");
        assertEq(f.getAuctionBid(b2).fill, 2_000 ether, "second, for what remains");
        assertEq(f.getAuctionBid(b3).fill, 0, "third, nothing");
        assertEq(_view(id).auction.partialBidId, b2, "at most one bid in part");
        assertEq(_view(id).auction.clearingLeft, 4_000 ether);

        _settle().releaseAuctionBid(b3);
        assertEq(f.getAuctionBid(b3).held, 0, "filled nothing: released from the close");
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.AuctionBidNotReleasable.selector, b2));
        _settle().releaseAuctionBid(b2);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.AuctionBidNotReleasable.selector, b1));
        _settle().releaseAuctionBid(b1);
    }

    /// AUC-053a: an improved bid leaves its place and joins the back of the
    /// step it is then on, so a small early bid cannot be grown into an
    /// early place.
    function test_close_improvedBidJoinsTheBack() public {
        uint256 id = _open(_req());
        _bid(bidderA, id, 6_000 ether, 800);
        uint256 early = _bid(bidderB, id, 2_000 ether, 900);
        uint256 late = _bid(bidderC, id, 3_000 ether, 900);
        vm.prank(bidderB);
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(early, 900, 500 ether, vm.getBlockTimestamp() + 1, false);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        RateAuctionFacet f = RateAuctionFacet(address(diamond));
        assertEq(f.getAuctionBid(late).fill, 3_000 ether, "now first on the step");
        assertEq(f.getAuctionBid(early).fill, 1_000 ether, "now behind it, filled in part");
        assertEq(_view(id).auction.partialBidId, early);
    }

    /// AUC-053a: a bid moved to a lower rate joins the back of its new step.
    function test_close_movedBidJoinsBackOfNewStep() public {
        uint256 id = _open(_req());
        _bid(bidderA, id, 6_000 ether, 800);
        uint256 there = _bid(bidderB, id, 3_000 ether, 900);
        uint256 moved = _bid(bidderC, id, 2_000 ether, 1_000);
        vm.prank(bidderC);
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(moved, 900, 0, vm.getBlockTimestamp() + 1, false);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        RateAuctionFacet f = RateAuctionFacet(address(diamond));
        assertEq(f.getAuctionBid(there).fill, 3_000 ether);
        assertEq(f.getAuctionBid(moved).fill, 1_000 ether);
    }

    /// AUC-054 (design test 14): what remains for the one bid filled in
    /// part, below the smallest loan, is not filled; the amount to fill is
    /// lower by it and that bid can be released from the close. With the
    /// least amount equal to the amount wanted the auction still closes, not
    /// lapses: the lapse is read on the bids standing at the close.
    function test_close_remainderBelowSmallestLoanUnfilled() public {
        uint256 id = _open(_req());
        uint256 minLoan = _view(id).auction.minLoanAmount;
        assertGt(minLoan, 1, "a smallest loan is recorded");
        uint256 rest = minLoan - 1;
        _bid(bidderA, id, WANT - rest, 800);
        uint256 b = _bid(bidderB, id, 2_000 ether, 900);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        LibVaipakam.RateAuction memory a = _view(id).auction;
        assertEq(a.remainderUnfilled, rest, "stated");
        assertEq(a.fillAmount, WANT - rest, "the amount to fill is lower by it");
        assertEq(a.leastAmount, WANT, "least amount equals the amount wanted");
        assertEq(a.status, LibRateAuction.STATUS_CLOSED, "closed, not lapsed, below the least amount");
        assertEq(a.partialBidId, 0, "no bid in part");
        assertEq(RateAuctionFacet(address(diamond)).getAuctionBid(b).fill, 0);
        _settle().releaseAuctionBid(b);
        assertEq(_held(bidderB, mockERC20), 0);
    }

    /// AUC-050, AUC-056: the close reads at most half the cap plus one bids
    /// of the clearing step, however many stand behind them.
    function testFuzz_close_atMostOnePartial(uint256 seed) public {
        uint256 id = _open(_req());
        address[3] memory who = [bidderA, bidderB, bidderC];
        uint256 total;
        for (uint256 i; i < 3; ++i) {
            uint256 amt = SMALL + (uint256(keccak256(abi.encode(seed, i))) % 2_000 ether);
            _bid(who[i], id, amt, 900);
            total += amt;
        }
        _bid(bidderA, id, 6_500 ether, 800);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        LibVaipakam.RateAuction memory a = _view(id).auction;
        RateAuctionFacet f = RateAuctionFacet(address(diamond));
        uint256 filled;
        uint256 parts;
        for (uint256 i = 1; i <= 3; ++i) {
            LibVaipakam.AuctionBid memory b = f.getAuctionBid(i);
            filled += b.fill;
            if (b.fill != 0 && b.fill < b.amount) ++parts;
        }
        assertLe(parts, 1, "at most one bid in part");
        assertEq(filled + 6_500 ether, a.fillAmount, "fills add up to the amount to fill");
    }

    // ─── Settings ─────────────────────────────────────────────────────────

    function test_settings_boundedAndAdminOnly() public {
        vm.prank(bidderA);
        vm.expectRevert();
        RateAuctionFacet(address(diamond)).setRateAuctionSettings(10_000, 100, 72 hours, 6 hours, 1_000, 2);
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.ParameterOutOfRange.selector, bytes32("cushionBps"), 2_501, 0, 2_500)
        );
        RateAuctionFacet(address(diamond)).setRateAuctionSettings(10_000, 100, 72 hours, 6 hours, 2_501, 2);
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionSettings(1_000, 50, 1 hours, 1 hours, 0, 8);
        LibRateAuction.Settings memory c = RateAuctionFacet(address(diamond)).getRateAuctionSettings();
        assertEq(c.cushionBps, 0, "a zero cushion is kept, not read as the default");
        assertEq(c.maxOpenPerWallet, 8);
    }

    /// AUC-072: a settle-window change does not reach an auction already open.
    function test_settleWindowRecordedAtOpen() public {
        uint256 id = _open(_req());
        uint256 endBefore = _view(id).endAt;
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionSettings(10_000, 100, 72 hours, 48 hours, 1_000, 2);
        assertEq(_view(id).endAt, endBefore);
    }

    // ─── Settle (AUC-060 to AUC-067) ──────────────────────────────────────

    /// Up to `count` filled bids that have not had their turn, cheapest rate
    /// first and earliest first within one rate, as a settler would name
    /// them. It asks the auction, so take it before an `expectRevert`.
    function _toSettle(uint256 id, uint256 count) internal view returns (uint256[] memory ids) {
        LibVaipakam.RateAuction memory a = _view(id).auction;
        (RateAuctionFacet.BidRow[] memory rows,) =
            RateAuctionFacet(address(diamond)).getRateAuctionBids(id, 0, type(uint256).max);
        ids = new uint256[](count);
        uint256 n;
        for (uint256 step = a.stepCount; step > a.clearingStep && n < count; --step) {
            for (uint256 i; i < rows.length && n < count; ++i) {
                LibVaipakam.AuctionBid memory b = RateAuctionFacet(address(diamond)).getAuctionBid(rows[i].bidId);
                if (b.step != step - 1 || b.state != LibRateAuction.BID_STANDING) continue;
                if (b.step == a.clearingStep && b.fill == 0) continue;
                ids[n++] = rows[i].bidId;
            }
        }
        assembly ("memory-safe") {
            mstore(ids, n)
        }
    }

    /// Settle the next `count` filled bids, cheapest first.
    function _settleNext(uint256 id, uint256 count) internal returns (uint256 opened) {
        (opened,,) = _settle().settleRateAuction(id, _toSettle(id, count));
    }

    function _ids(uint256 a) internal pure returns (uint256[] memory ids) {
        ids = new uint256[](1);
        ids[0] = a;
    }

    function _ids(uint256 a, uint256 b) internal pure returns (uint256[] memory ids) {
        ids = new uint256[](2);
        (ids[0], ids[1]) = (a, b);
    }

    function _bidState(uint256 bidId) internal view returns (uint8) {
        return RateAuctionFacet(address(diamond)).getAuctionBid(bidId).state;
    }

    function _notToSettle(uint256 bidId) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(RateAuctionSettleFacet.AuctionBidNotToSettle.selector, bidId);
    }

    /// An open auction with a cheap bid of 6,000 and a dearer one of 4,000,
    /// closed: two loans to open.
    function _closedWithTwo(RateAuctionFacet.OpenRequest memory r)
        internal
        returns (uint256 id, uint256 cheap, uint256 dear)
    {
        id = _open(r);
        cheap = _bid(bidderA, id, 6_000 ether, 800);
        dear = _bid(bidderB, id, 4_000 ether, 900);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
    }

    function _loan(uint256 loanId) internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId);
    }

    /// Two bids at different rates fill the amount wanted; each becomes one
    /// loan at the one clearing rate, its principal lent from the bidder's
    /// vault to the borrower's, its collateral its share of the posted
    /// collateral, both loans in one borrowing (AUC-060 to AUC-062).
    function test_settle_opensOneLoanPerBidAtTheOneRate() public {
        uint256 id = _open(_req());
        uint256 cheap = _bid(bidderA, id, 6_000 ether, 800);
        uint256 dear = _bid(bidderB, id, 4_000 ether, 900);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        assertEq(_view(id).auction.loansToFill, 2, "two loans to fill");
        uint256 before = _vaultBal(taker, mockERC20);
        vm.recordLogs();
        (uint256 opened, bool done,) = _settle().settleRateAuction(id, _ids(cheap, dear));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(opened, 2, "both open");
        assertTrue(done, "every filled bid had its turn");
        // #3851: each loan names its source, a rate auction's bid (the bid's
        // id as the reference); neither side rested on the book.
        uint256 named;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != LoanFacet.LoanInitiatedDetails.selector) continue;
            LoanFacet.LoanInitDetails memory d = abi.decode(logs[i].data, (LoanFacet.LoanInitDetails));
            assertEq(uint8(d.sourceKind), uint8(LibVaipakam.LoanSource.RateAuction), "source kind");
            uint256 ref = uint256(d.sourceRef);
            assertTrue(ref == cheap || ref == dear, "the reference is the bid");
            ++named;
        }
        assertEq(named, 2, "both loans name their source");

        LibVaipakam.AuctionBid memory bc = RateAuctionFacet(address(diamond)).getAuctionBid(cheap);
        LibVaipakam.AuctionBid memory bd = RateAuctionFacet(address(diamond)).getAuctionBid(dear);
        assertEq(bc.state, LibRateAuction.BID_LOAN_OPENED);
        assertEq(bc.held, 0, "nothing left held");
        LibVaipakam.Loan memory lc = _loan(bc.loanId);
        LibVaipakam.Loan memory ld = _loan(bd.loanId);
        assertEq(lc.interestRateBps, 900, "the clearing rate, not the bid's own");
        assertEq(ld.interestRateBps, 900);
        assertEq(lc.principal, 6_000 ether);
        assertEq(lc.lender, bidderA);
        assertEq(lc.borrower, taker);
        assertEq(lc.collateralAmount, 6_000 ether * COLL / WANT, "the bid's share of the collateral");
        assertEq(ld.collateralAmount, 4_000 ether * COLL / WANT);
        uint256 got = _vaultBal(taker, mockERC20) - before;
        assertLe(got, WANT, "principal less the fee");
        assertGe(got, WANT * 99 / 100, "principal lands in the borrower's vault");
        assertEq(_held(bidderA, mockERC20) + _held(bidderB, mockERC20), 0);
        assertEq(_held(taker, mockCollateralERC20), 0, "all collateral moved to the loans");
        uint256 b = _view(id).auction.borrowingId;
        assertGt(b, 0, "the first loan opened the borrowing");
        assertEq(BorrowingFacet(address(diamond)).getBorrowingLoans(b).length, 2, "the second joined it");
        assertEq(_view(id).auction.loansOpened, 2);
    }

    /// AUC-063: a bid filled in part lends its fill and the rest of its hold
    /// is free again in the same step.
    function test_settle_partialBidReleasesItsRemainder() public {
        uint256 id = _open(_req());
        uint256 whole = _bid(bidderA, id, 7_000 ether, 800);
        uint256 part = _bid(bidderB, id, 5_000 ether, 900);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        assertEq(_view(id).auction.partialBidId, part);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit RateAuctionSettleFacet.AuctionFundsReleased(
            id, part, bidderB, mockERC20, 2_000 ether, LibRateAuction.RELEASE_REMAINDER
        );
        (uint256 opened,,) = _settle().settleRateAuction(id, _ids(whole, part));
        assertEq(opened, 2);
        assertEq(_loan(RateAuctionFacet(address(diamond)).getAuctionBid(part).loanId).principal, 3_000 ether);
        assertEq(_held(bidderB, mockERC20), 0);
        assertEq(_vaultRow(bidderB, LT.AUCTION_BID, part).class_, LT.NONE, "lent and released: no row left");
        assertEq(_vaultLiened(bidderB, mockERC20), 0);
        uint256 loanId = RateAuctionFacet(address(diamond)).getAuctionBid(part).loanId;
        assertEq(
            _vaultRow(taker, LT.COLLATERAL, loanId).amount, _loan(loanId).collateralAmount, "the loan's own row now"
        );
    }

    /// AUC-063: the rest of a bid filled in part is the bidder's own again:
    /// it can take it out of its vault at once, and no more than that.
    function test_settle_partialBidsRestCanBeWithdrawn() public {
        uint256 id = _open(_req());
        uint256 whole = _bid(bidderA, id, 7_000 ether, 800);
        uint256 part = _bid(bidderB, id, 5_000 ether, 900);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        VaultDepositoryFacet vault = VaultDepositoryFacet(address(diamond));
        uint8 kind = uint8(LibVaipakam.AssetType.ERC20);
        assertEq(vault.withdrawableNow(bidderB, kind, mockERC20, 0), 0, "all of it held for the bid");
        _settle().settleRateAuction(id, _ids(whole, part));
        uint256 rest = 2_000 ether;
        assertEq(vault.withdrawableNow(bidderB, kind, mockERC20, 0), rest);
        uint256 before = ERC20(mockERC20).balanceOf(bidderB);
        vm.prank(bidderB);
        vault.withdrawFromVault(bidderB, kind, mockERC20, 0, rest, bidderB, rest);
        assertEq(ERC20(mockERC20).balanceOf(bidderB) - before, rest, "in its wallet");
        assertEq(vault.withdrawableNow(bidderB, kind, mockERC20, 0), 0);
    }

    /// AUC-013: every loan gets the same collateral for each unit lent,
    /// whichever order its caller settles the bids in.
    function test_settle_sameCollateralPerUnitInAnyOrder() public {
        RateAuctionFacet.OpenRequest memory r = _req();
        r.collateralPosted = COLL + 7;
        uint256[3] memory amounts = [uint256(3_333 ether + 1), 2_500 ether + 13, 0];
        amounts[2] = WANT - amounts[0] - amounts[1];
        address[3] memory who = [bidderA, bidderB, bidderC];
        uint256 start = vm.snapshotState();
        for (uint256 order; order < 2; ++order) {
            uint256 id = _open(r);
            uint256[3] memory bids;
            for (uint256 i; i < 3; ++i) {
                bids[i] = _bid(who[i], id, amounts[i], 700 + 100 * i);
            }
            vm.warp(_view(id).auction.closeAt);
            _settle().closeRateAuction(id);
            if (order == 0) {
                _settle().settleRateAuction(id, _ids(bids[0], bids[1]));
                _settle().settleRateAuction(id, _ids(bids[2]));
            } else {
                _settle().settleRateAuction(id, _ids(bids[2], bids[1]));
                _settle().settleRateAuction(id, _ids(bids[0]));
            }
            for (uint256 i; i < 3; ++i) {
                LibVaipakam.Loan memory ln = _loan(RateAuctionFacet(address(diamond)).getAuctionBid(bids[i]).loanId);
                assertEq(ln.principal, amounts[i]);
                assertEq(ln.collateralAmount, amounts[i] * r.collateralPosted / WANT, "its share of what was posted");
            }
            vm.revertToState(start);
        }
    }

    /// PRC-502: a reading that changes for one transaction only, as a swap
    /// before the settle and one after it would do, opens no loan on other
    /// terms and ends no bid's turn. The suite answers the liquidity read
    /// itself, so the change is made on that answer and not on a pool.
    function test_settle_readingMovedInsideItsTransactionSpendsNoTurn() public {
        (uint256 id, uint256 cheap, uint256 dear) = _closedWithTwo(_req());
        address[2] memory assets = [mockCollateralERC20, mockERC20];
        for (uint256 a; a < 2; ++a) {
            RateAuctionSettleFacet.SettleOutcome[] memory out = this.settleWhileNotLiquid(id, _ids(cheap, dear), assets[a]);
            for (uint256 i; i < 2; ++i) {
                assertEq(out[i].outcome, LibRateAuction.SETTLE_NOT_OPENED);
                assertEq(
                    out[i].reason,
                    abi.encodeWithSelector(
                        LibOpeningAssets.AssetLiquidityNotAsAgreed.selector,
                        assets[a],
                        LibVaipakam.LiquidityStatus.Illiquid
                    ),
                    "names the asset, not a wallet"
                );
                assertEq(_bidState(out[i].bidId), LibRateAuction.BID_STANDING);
            }
        }
        assertEq(_view(id).auction.bidsSkipped, 0, "no turn spent");
        assertEq(_held(bidderA, mockERC20), 6_000 ether);
        (uint256 opened, bool done,) = _settle().settleRateAuction(id, _ids(cheap, dear));
        assertEq(opened, 2, "the same bids open");
        assertTrue(done);
    }

    /// @dev One call, so one transaction's worth of transient state.
    function settleWhileNotLiquid(uint256 id, uint256[] calldata bids, address asset)
        external
        returns (RateAuctionSettleFacet.SettleOutcome[] memory out)
    {
        mockOracleLiquidity(asset, LibVaipakam.LiquidityStatus.Illiquid);
        (,, out) = _settle().settleRateAuction(id, bids);
        mockOracleLiquidity(asset, LibVaipakam.LiquidityStatus.Liquid);
    }

    /// AUC-063a: the caller chooses the gas, so a loan that runs out of it
    /// ends no bid's turn, however little or much was given.
    function test_settle_tooLittleGasSpendsNoTurn() public {
        (uint256 id, uint256 cheap, uint256 dear) = _closedWithTwo(_req());
        uint256 start = vm.snapshotState();
        uint256 used = gasleft();
        _settle().settleRateAuction(id, _ids(cheap, dear));
        used -= gasleft();
        vm.revertToState(start);
        uint256 passedOver;
        for (uint256 part = 1; part < 40; ++part) {
            try _settle().settleRateAuction{gas: used * part / 40}(id, _ids(cheap, dear)) returns (
                uint256, bool, RateAuctionSettleFacet.SettleOutcome[] memory out
            ) {
                for (uint256 i; i < 2; ++i) {
                    assertTrue(out[i].outcome != LibRateAuction.SETTLE_SKIPPED, "no turn spent");
                    if (out[i].outcome == LibRateAuction.SETTLE_NOT_OPENED) ++passedOver;
                }
            } catch {}
            assertEq(_view(id).auction.bidsSkipped, 0);
            vm.revertToState(start);
        }
        assertGt(passedOver, 0, "some call ran out inside a loan and went on");
        (uint256 opened,,) = _settle().settleRateAuction(id, _ids(cheap, dear));
        assertEq(opened, 2, "both open with enough");
    }

    /// AUC-063a: only facts of the bidder's own wallet end its turn. Its
    /// money or its Terms do not, even in a refusal that names it.
    function test_settle_ownMoneyAndTermsEndNoTurn() public {
        (uint256 id, uint256 cheap, uint256 dear) = _closedWithTwo(_req());
        bytes[2] memory reasons = [
            abi.encodeWithSelector(LibTerms.TermsNotAccepted.selector, bidderA, uint32(1)),
            abi.encodeWithSelector(LibEncumbrance.LendingBalanceInsufficient.selector, bidderA, mockERC20, 1, 0)
        ];
        uint256 start = vm.snapshotState();
        for (uint256 i; i < 2; ++i) {
            vm.mockCallRevert(
                address(diamond), abi.encodeCall(RateAuctionSettleFacet.settleAuctionBid, (id, cheap)), reasons[i]
            );
            (,, RateAuctionSettleFacet.SettleOutcome[] memory out) = _settle().settleRateAuction(id, _ids(cheap, dear));
            assertEq(out[0].outcome, LibRateAuction.SETTLE_NOT_OPENED);
            assertEq(out[0].reason, reasons[i]);
            assertEq(out[1].outcome, LibRateAuction.SETTLE_OPENED, "the next one opens");
            assertEq(_view(id).auction.bidsSkipped, 0);
            vm.revertToState(start);
        }
    }

    /// AUC-064: what a settle leaves aside for its own loan holds for that
    /// loan only. In the same transaction the borrower's next opening asks the
    /// Terms in force now, and an offer below the smallest value is refused.
    function test_settle_leavesNothingAsideForTheNextOpening() public {
        vm.prank(owner);
        LegalFacet(address(diamond)).announceTos(1, keccak256("v1"), uint64(vm.getBlockTimestamp()));
        vm.prank(taker);
        LegalFacet(address(diamond)).acceptTerms(1, keccak256("v1"));
        vm.prank(bidderA);
        LegalFacet(address(diamond)).acceptTerms(1, keccak256("v1"));
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionSettings(10_000, 100, 7 days, 6 hours, 1_000, 2);
        uint64 v2At = uint64(vm.getBlockTimestamp() + 7 days);
        vm.prank(owner);
        LegalFacet(address(diamond)).announceTos(2, keccak256("v2"), v2At);
        RateAuctionFacet.OpenRequest memory r = _req();
        r.closeAt = v2At;
        uint256 id = _open(r);
        uint256 b = _bid(bidderA, id, WANT, 800);
        vm.warp(v2At);
        _settle().closeRateAuction(id);
        (bytes memory sameParty, bytes memory tooSmall) = this.settleThenOpenAnother(id, _ids(b));
        assertEq(_bidState(b), LibRateAuction.BID_LOAN_OPENED, "its own loan opened");
        assertEq(bytes4(sameParty), LibTerms.TermsNotAccepted.selector, "the Terms in force now");
        assertEq(bytes4(tooSmall), LibOfferAdmission.OfferBelowMinimumValue.selector, "the floor in force now");
    }

    /// @dev One call: a settle, then an opening by the borrower, then one of
    ///      a wallet current on the Terms with an amount worth nothing.
    function settleThenOpenAnother(uint256 id, uint256[] calldata bids)
        external
        returns (bytes memory sameParty, bytes memory tooSmall)
    {
        vm.prank(bidderC);
        LegalFacet(address(diamond)).acceptTerms(2, keccak256("v2"));
        LibVaipakam.CreateOfferParams memory p;
        p.offerType = LibVaipakam.OfferType.Lender;
        p.lendingAsset = mockERC20;
        p.amount = p.amountMax = WANT;
        p.interestRateBps = p.interestRateBpsMax = 800;
        p.collateralAsset = mockCollateralERC20;
        p.collateralAmount = p.collateralAmountMax = COLL;
        p.durationDays = TERM;
        p.assetType = p.collateralAssetType = LibVaipakam.AssetType.ERC20;
        p.prepayAsset = mockERC20;
        p.creatorRiskAndTermsConsent = true;
        p.maxLiqDiscountBps = 10_000;
        (uint256 opened,,) = _settle().settleRateAuction(id, bids);
        assertEq(opened, 1);
        vm.prank(address(diamond));
        try OfferCreateFacet(address(diamond)).buildOfferValue(taker, p) {}
        catch (bytes memory why) {
            sameParty = why;
        }
        p.amount = p.amountMax = 1;
        vm.prank(address(diamond));
        try OfferCreateFacet(address(diamond)).buildOfferValue(bidderC, p) {}
        catch (bytes memory why) {
            tooSmall = why;
        }
    }

    /// AUC-063: a filled bid whose loan cannot open in its turn (here the
    /// bidder was flagged after bidding) is skipped and reported, the settle
    /// goes on, the skipped bid's money is released at once, and the
    /// collateral no loan took is released once every bid has had its turn.
    function test_settle_skipsAndReportsWithoutStopping() public {
        uint256 id = _open(_req());
        uint256 cheap = _bid(bidderA, id, 6_000 ether, 800);
        uint256 dear = _bid(bidderB, id, 4_000 ether, 900);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        MockSanctionsList m = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(bidderA, true);
        bytes memory reason = abi.encodeWithSignature("SanctionedAddress(address)", bidderA);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit RateAuctionSettleFacet.RateAuctionBidSkipped(id, cheap, reason);
        (uint256 opened, bool done, RateAuctionSettleFacet.SettleOutcome[] memory out) =
            _settle().settleRateAuction(id, _ids(cheap, dear));
        assertEq(opened, 1, "the next bid still opens");
        assertTrue(done);
        assertEq(out.length, 2);
        assertEq(out[0].bidId, cheap);
        assertEq(out[0].outcome, LibRateAuction.SETTLE_SKIPPED, "the bidder's own refusal");
        assertEq(out[0].reason, reason, "the reason the event states");
        assertEq(out[1].bidId, dear);
        assertEq(out[1].outcome, LibRateAuction.SETTLE_OPENED);
        assertEq(out[1].loanId, RateAuctionFacet(address(diamond)).getAuctionBid(dear).loanId);
        assertEq(RateAuctionFacet(address(diamond)).getAuctionBid(cheap).state, LibRateAuction.BID_SKIPPED);
        assertEq(RateAuctionFacet(address(diamond)).getAuctionBid(dear).state, LibRateAuction.BID_LOAN_OPENED);
        assertEq(_view(id).auction.bidsSkipped, 1);

        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionNotSettleable.selector, id));
        _settle().settleRateAuction(id, _ids(cheap));
        assertEq(_settle().releaseAuctionBid(cheap), 6_000 ether, "skipped bid released at once");
        uint256 left = _settle().releaseRateAuctionCollateral(id);
        assertEq(left, COLL - 4_000 ether * COLL / WANT, "the collateral no loan took");
    }

    /// AUC-063a, design section 5: a bidder that locks its protected
    /// account after bidding stops only its own loan. Its bid is skipped
    /// with the lock's own refusal and the settle opens the next bid.
    function test_settle_skipsBidderWhoseProtectedAccountLocked() public {
        uint256 id = _open(_req());
        uint256 cheap = _bid(bidderA, id, 6_000 ether, 800);
        uint256 dear = _bid(bidderB, id, 4_000 ether, 900);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        LibTestProtection.enableWithNfts(address(diamond), bidderA, 2 days);
        LibTestProtection.lock(address(diamond), bidderA, bidderA);
        bytes memory reason = abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, bidderA);
        (uint256 opened, bool done, RateAuctionSettleFacet.SettleOutcome[] memory out) =
            _settle().settleRateAuction(id, _ids(cheap, dear));
        assertEq(opened, 1, "the next bid still opens");
        assertTrue(done);
        assertEq(out[0].bidId, cheap);
        assertEq(out[0].outcome, LibRateAuction.SETTLE_SKIPPED, "the bidder's own lock, not shared");
        assertEq(out[0].reason, reason);
        assertEq(out[1].bidId, dear);
        assertEq(out[1].outcome, LibRateAuction.SETTLE_OPENED);
    }

    /// AUC-063a: a refusal that is not the bid's own (here the pair's price)
    /// changes nothing for either bid named; both open once the price is
    /// back, in any order.
    function test_settle_sharedRefusalChangesNothingAndMayBeRepeated() public {
        (uint256 id, uint256 cheap, uint256 dear) = _closedWithTwo(_req());
        bytes memory fault = abi.encodeWithSignature("PriceNotOk(address)", mockCollateralERC20);
        vm.mockCallRevert(
            address(diamond), abi.encodeWithSelector(NumeraireValueFacet.getNumeraireValue.selector), fault
        );
        vm.expectEmit(true, true, false, true, address(diamond));
        emit RateAuctionSettleFacet.RateAuctionBidNotOpened(id, cheap, fault);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit RateAuctionSettleFacet.RateAuctionBidNotOpened(id, dear, fault);
        (uint256 opened, bool done, RateAuctionSettleFacet.SettleOutcome[] memory out) =
            _settle().settleRateAuction(id, _ids(cheap, dear));
        assertEq(opened, 0);
        assertFalse(done);
        assertEq(out.length, 2, "one outcome for each bid named");
        assertEq(out[0].bidId, cheap);
        assertEq(out[1].bidId, dear);
        for (uint256 i; i < 2; ++i) {
            assertEq(out[i].outcome, LibRateAuction.SETTLE_NOT_OPENED);
            assertEq(out[i].reason, fault, "the reason the event states");
            assertEq(_bidState(out[i].bidId), LibRateAuction.BID_STANDING);
            vm.expectRevert(
                abi.encodeWithSelector(RateAuctionSettleFacet.AuctionBidNotReleasable.selector, out[i].bidId)
            );
            _settle().releaseAuctionBid(out[i].bidId);
        }
        assertEq(_view(id).auction.bidsSkipped, 0, "no turn spent");
        assertFalse(_view(id).settled);
        _dropTestMocks();
        (opened, done, out) = _settle().settleRateAuction(id, _ids(dear, cheap));
        assertEq(opened, 2, "both, the dearer one first");
        assertTrue(done);
        assertEq(out[0].bidId, dear);
        assertEq(out[1].bidId, cheap);
        assertTrue(_view(id).settled);
    }

    /// AUC-063a: a refusal naming the borrower is not the bid's own: neither
    /// loan opens, no turn is spent, and at the end time every held amount
    /// comes back.
    function test_settle_borrowerRefusedUntilEndReleasesEverything() public {
        (uint256 id, uint256 cheap, uint256 dear) = _closedWithTwo(_req());
        MockSanctionsList m = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(taker, true);
        (, bool done, RateAuctionSettleFacet.SettleOutcome[] memory out) =
            _settle().settleRateAuction(id, _ids(cheap, dear));
        assertFalse(done);
        for (uint256 i; i < 2; ++i) {
            assertEq(out[i].outcome, LibRateAuction.SETTLE_NOT_OPENED, "the borrower's refusal");
            assertEq(out[i].reason, abi.encodeWithSignature("SanctionedAddress(address)", taker));
        }
        vm.warp(_view(id).endAt);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionNotSettleable.selector, id));
        _settle().settleRateAuction(id, _ids(cheap));
        assertEq(_settle().releaseAuctionBid(cheap), 6_000 ether);
        assertEq(_settle().releaseAuctionBid(dear), 4_000 ether);
        assertEq(_settle().releaseRateAuctionCollateral(id), COLL);
        assertEq(_held(bidderA, mockERC20) + _held(bidderB, mockERC20), 0);
        assertEq(_held(taker, mockCollateralERC20), 0, "nothing left held");
    }

    /// #5078: one bid that cannot open now holds back no other, whichever is
    /// named first, and it opens later in the same way.
    function test_settle_oneRefusedBidHoldsBackNoOther() public {
        (uint256 id, uint256 cheap, uint256 dear) = _closedWithTwo(_req());
        bytes memory why = "not now";
        vm.mockCallRevert(address(diamond), abi.encodeCall(RateAuctionSettleFacet.settleAuctionBid, (id, cheap)), why);
        (uint256 opened, bool done, RateAuctionSettleFacet.SettleOutcome[] memory out) =
            _settle().settleRateAuction(id, _ids(cheap, dear));
        assertEq(opened, 1);
        assertFalse(done, "one bid has not had its turn");
        assertEq(out[0].outcome, LibRateAuction.SETTLE_NOT_OPENED);
        assertEq(out[0].reason, why);
        assertEq(out[1].outcome, LibRateAuction.SETTLE_OPENED);
        assertEq(_loan(out[1].loanId).principal, 4_000 ether);
        assertEq(_held(bidderA, mockERC20), 6_000 ether, "its money is still held");
        assertEq(_held(taker, mockCollateralERC20), 6_000 ether * COLL / WANT, "and its share of the collateral");

        // The collateral stays held while a bid may still open.
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionCollateralNotReleasable.selector, id));
        _settle().releaseRateAuctionCollateral(id);

        _dropTestMocks();
        (opened, done,) = _settle().settleRateAuction(id, _ids(cheap));
        assertEq(opened, 1);
        assertTrue(done);
        assertEq(_loan(RateAuctionFacet(address(diamond)).getAuctionBid(cheap).loanId).interestRateBps, 900, "one rate");
    }

    /// A party of an auction may be a contract that answers no token receipt,
    /// answers with its own error, or uses up the gas it is given. Its code
    /// runs in no step of the settle, so its loans open like any other's.
    function test_settle_opensForPartiesThatAreContracts() public {
        bytes[4] memory codes = [
            // Stops at once: no receipt value.
            bytes(hex"00"),
            // Reverts with nothing.
            bytes(hex"60006000fd"),
            // Reverts with a made-up error selector.
            bytes(hex"63deadbeef6000526004601cfd"),
            // Loops until its gas is gone.
            bytes(hex"5b600056")
        ];
        address[3] memory parties = [bidderA, bidderB, taker];
        uint256 start = vm.snapshotState();
        for (uint256 i; i < codes.length; ++i) {
            for (uint256 p; p < parties.length; ++p) {
                (uint256 id, uint256 cheap, uint256 dear) = _closedWithTwo(_req());
                vm.etch(parties[p], codes[i]);
                (uint256 opened, bool done,) = _settle().settleRateAuction(id, _ids(cheap, dear));
                assertEq(opened, 2);
                assertTrue(done);
                vm.revertToState(start);
            }
        }
    }

    /// The token refuses to move one bidder's money: the other bid opens, and
    /// that bidder's money and its share of the collateral stay held until the
    /// end time, when both are released where they lie.
    function test_settle_tokenRefusingOneVaultHoldsBackNoOther() public {
        (uint256 id, uint256 cheap, uint256 dear) = _closedWithTwo(_req());
        address vaultA = VaultFactoryFacet(address(diamond)).getUserVaultAddress(bidderA);

        // Learn the transfers this bid's loan makes, then have the token
        // refuse exactly those.
        uint256 before = vm.snapshotState();
        vm.recordLogs();
        _settle().settleRateAuction(id, _ids(cheap));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        vm.revertToState(before);
        uint256 refused;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != mockERC20 || logs[i].topics[0] != keccak256("Transfer(address,address,uint256)")) {
                continue;
            }
            if (address(uint160(uint256(logs[i].topics[1]))) != vaultA) continue;
            address to = address(uint160(uint256(logs[i].topics[2])));
            vm.mockCallRevert(
                mockERC20, abi.encodeCall(ERC20.transfer, (to, abi.decode(logs[i].data, (uint256)))), "refused"
            );
            ++refused;
        }
        assertGt(refused, 0, "the loan moves the bidder's money");

        (uint256 opened, bool done, RateAuctionSettleFacet.SettleOutcome[] memory out) =
            _settle().settleRateAuction(id, _ids(cheap, dear));
        assertEq(opened, 1);
        assertFalse(done);
        assertEq(out[0].outcome, LibRateAuction.SETTLE_NOT_OPENED);
        assertEq(out[1].outcome, LibRateAuction.SETTLE_OPENED);
        assertEq(_held(bidderA, mockERC20), 6_000 ether);
        assertEq(_held(taker, mockCollateralERC20), 6_000 ether * COLL / WANT);

        vm.warp(_view(id).endAt);
        _settle().releaseAuctionBid(cheap);
        _settle().releaseRateAuctionCollateral(id);
        assertEq(_held(bidderA, mockERC20), 0);
        assertEq(_held(taker, mockCollateralERC20), 0);
    }

    /// AUC-060: a call that names a bid it may not is refused whole and
    /// changes nothing: one named twice, one of another auction, one already
    /// opened, one the close did not fill, one skipped.
    function test_settle_refusesWhatItMayNotName() public {
        uint256 other = _open(_req());
        uint256 foreign = _bid(bidderC, other, WANT, 800);
        uint256 id = _open(_req());
        uint256 cheap = _bid(bidderA, id, 6_000 ether, 800);
        uint256 dear = _bid(bidderB, id, 4_000 ether, 900);
        uint256 unfilled = _bid(bidderC, id, SMALL, 1_000);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(other);
        _settle().closeRateAuction(id);

        uint256[4] memory wrong = [cheap, foreign, unfilled, uint256(9_999)];
        for (uint256 i; i < wrong.length; ++i) {
            vm.expectRevert(_notToSettle(wrong[i]));
            _settle().settleRateAuction(id, _ids(cheap, wrong[i]));
        }
        assertEq(_bidState(cheap), LibRateAuction.BID_STANDING, "the refused calls opened nothing");

        _settle().settleRateAuction(id, _ids(cheap));
        vm.expectRevert(_notToSettle(cheap));
        _settle().settleRateAuction(id, _ids(cheap));

        MockSanctionsList m = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(bidderC, true);
        (, bool done,) = _settle().settleRateAuction(other, _ids(foreign));
        assertTrue(done);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionNotSettleable.selector, other));
        _settle().settleRateAuction(other, _ids(foreign));
        m.setFlagged(bidderB, true);
        (, done,) = _settle().settleRateAuction(id, _ids(dear));
        assertTrue(done);
        assertEq(_bidState(dear), LibRateAuction.BID_SKIPPED);
    }

    /// Nothing settles while the platform is paused.
    function test_settle_refusedWhilePaused() public {
        (uint256 id, uint256 cheap,) = _closedWithTwo(_req());
        vm.prank(owner);
        AdminFacet(address(diamond)).pause();
        vm.expectRevert();
        _settle().settleRateAuction(id, _ids(cheap));
        vm.prank(owner);
        AdminFacet(address(diamond)).unpause();
        assertEq(_settleNext(id, 1), 1);
    }

    /// AUC-054: the auction's loans were sized against the offer value floor
    /// at the open. A lending asset that is worth a little less by the settle
    /// leaves a bid of exactly the smallest loan openable; the same offer
    /// posted by itself is refused.
    function test_settle_smallestLoanOpensAfterThePriceFell() public {
        RateAuctionFacet.OpenRequest memory r = _req();
        uint256 floorValue = NumeraireValueFacet(address(diamond)).getNumeraireValue(mockERC20, SMALL, false);
        vm.prank(owner);
        NumeraireConfigFacet(address(diamond)).setMinOfferValueNumeraire(floorValue);
        r.smallestBid = NumeraireValueFacet(address(diamond)).getAmountForNumeraireValue(mockERC20, floorValue, true);
        uint256 id = _open(r);
        assertEq(_view(id).auction.minLoanAmount, r.smallestBid, "the smallest loan");
        uint256 last = _bid(bidderB, id, r.smallestBid, 900);
        uint256 rest = _bid(bidderA, id, WANT - r.smallestBid, 800);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        // The asset fell by 1%, which is the floor rising by the same share.
        vm.prank(owner);
        NumeraireConfigFacet(address(diamond)).setMinOfferValueNumeraire(floorValue * 101 / 100);
        (uint256 opened, bool done,) = _settle().settleRateAuction(id, _ids(last, rest));
        assertEq(opened, 2);
        assertTrue(done);
        assertEq(_loan(RateAuctionFacet(address(diamond)).getAuctionBid(last).loanId).principal, r.smallestBid);
    }

    // ─── The borrower's bound on the opening stamp (#4475) ────────────────

    /// @dev Give the collateral effective tier `tier` at opening and at
    ///      close-out, so a loan on it stamps that tier's line and discount.
    ///      The discount's tier is never above the lent asset's (PRC-535), so
    ///      the lent asset has the top tier.
    function _setTier(uint8 tier) internal returns (uint16 line, uint16 discount) {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, mockERC20),
            abi.encode(uint8(3))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, mockCollateralERC20),
            abi.encode(tier)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveCloseOutLiquidityTier.selector, mockCollateralERC20),
            abi.encode(tier)
        );
        (line, discount) = CollateralConcentrationFacet(address(diamond)).getOpeningStamp(mockCollateralERC20, mockERC20);
        assertGt(discount, 0, "the collateral has a discount");
    }

    function _stampRefusal(uint256 line, uint256 minLine, uint256 discount, uint256 maxDiscount)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encodeWithSelector(
            LibCollateralStamp.OpeningStampBelowBound.selector, line, minLine, discount, maxDiscount
        );
    }

    /// #4475: collateral with a liquidation discount settles when the
    /// borrower's bound is exactly what the loans stamp; the bound is stated
    /// by the open and kept on the auction, and each loan records the stamp.
    function test_settle_discountedCollateralOpensAtTheBound() public {
        (uint16 line, uint16 discount) = _setTier(3);
        RateAuctionFacet.OpenRequest memory r = _req();
        r.minLiquidationLtvBps = line;
        r.maxLiqDiscountBps = discount;
        uint256 smallest = NumeraireValueFacet(address(diamond)).getAmountForNumeraireValue(mockERC20, 10e18, true);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit RateAuctionFacet.RateAuctionLoanLimits(1, 16, smallest, line, discount);
        uint256 id = _open(r);
        assertEq(_view(id).auction.minLiquidationLtvBps, line, "line kept");
        assertEq(_view(id).auction.maxLiqDiscountBps, discount, "discount kept");
        uint256 cheap = _bid(bidderA, id, 6_000 ether, 800);
        uint256 dear = _bid(bidderB, id, 4_000 ether, 900);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        assertEq(_settleNext(id, 2), 2, "both loans open");
        LibVaipakam.Loan memory a = _loan(RateAuctionFacet(address(diamond)).getAuctionBid(cheap).loanId);
        LibVaipakam.Loan memory b = _loan(RateAuctionFacet(address(diamond)).getAuctionBid(dear).loanId);
        assertEq(a.liqDiscountBpsAtInit, discount);
        assertEq(b.liqDiscountBpsAtInit, discount);
        assertEq(a.liquidationLtvBpsAtInit, line);
        assertEq(b.liquidationLtvBpsAtInit, line);
    }

    /// #4475: the open and its check refuse a bound the collateral is outside
    /// now, on either figure, stating both; a zero discount bound accepts no
    /// discount, so it is refused too.
    function test_open_refusedOutsideTheStampBound() public {
        (uint16 line, uint16 discount) = _setTier(3);
        uint16[2][3] memory bounds = [[line, discount - 1], [line + 1, discount], [uint16(0), 0]];
        for (uint256 i; i < bounds.length; ++i) {
            RateAuctionFacet.OpenRequest memory r = _req();
            r.minLiquidationLtvBps = bounds[i][0];
            r.maxLiqDiscountBps = bounds[i][1];
            bytes memory why = _stampRefusal(line, bounds[i][0], discount, bounds[i][1]);
            vm.expectRevert(why);
            RateAuctionFacet(address(diamond)).checkOpenRateAuction(r, taker);
            vm.prank(taker);
            vm.expectRevert(why);
            RateAuctionFacet(address(diamond)).openRateAuction(r);
        }
        assertEq(_held(taker, mockCollateralERC20), 0, "nothing held");
    }

    /// #4475, #5078: when the collateral's discount rises above the
    /// borrower's limit after the open, a new bid and an improvement are
    /// still taken; the preview names what would keep the loan from opening
    /// now, and the settle refuses the loan with the same words without
    /// spending the turn. It opens once the discount is back inside.
    function test_settle_discountAboveTheBoundTakesBidsAndOpensLater() public {
        (uint16 line, uint16 discount) = _setTier(3);
        RateAuctionFacet.OpenRequest memory r = _req();
        r.maxLiqDiscountBps = discount;
        uint256 id = _open(r);
        uint256 bidId = _bid(bidderA, id, WANT - SMALL, 800);
        (,, bytes[] memory now_) = RateAuctionFacet(address(diamond)).checkRateAuctionBid(id, bidderB, SMALL, 900);
        assertEq(now_.length, 0, "nothing stands in the way");

        (uint16 line1, uint16 discount1) = _setTier(1);
        assertGt(discount1, discount, "a lower tier has the larger discount");
        bytes memory why = _stampRefusal(line1, 0, discount1, discount);
        (,, now_) = RateAuctionFacet(address(diamond)).checkRateAuctionBid(id, bidderB, SMALL, 900);
        assertEq(now_.length, 1);
        assertEq(now_[0], why, "the preview names it");
        uint256 late = _bid(bidderB, id, SMALL, 900);
        uint256 until = vm.getBlockTimestamp() + 1 hours;
        vm.prank(bidderA);
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(bidId, 700, 0, until, false);
        assertEq(_held(bidderB, mockERC20), SMALL, "the bid is held for");

        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        (uint256 opened, bool done, RateAuctionSettleFacet.SettleOutcome[] memory out) =
            _settle().settleRateAuction(id, _ids(bidId, late));
        assertEq(opened, 0);
        assertFalse(done);
        for (uint256 i; i < 2; ++i) {
            assertEq(out[i].outcome, LibRateAuction.SETTLE_NOT_OPENED, "no turn spent");
            assertEq(out[i].reason, why, "the reason states both figures");
        }
        assertEq(_held(bidderA, mockERC20), WANT - SMALL, "still held for the bid");
        assertEq(_held(taker, mockCollateralERC20), COLL);

        _setTier(3);
        assertEq(_settleNext(id, 2), 2, "both open inside the bound");
        LibVaipakam.Loan memory ln = _loan(RateAuctionFacet(address(diamond)).getAuctionBid(bidId).loanId);
        assertEq(ln.liqDiscountBpsAtInit, discount);
        assertEq(ln.liquidationLtvBpsAtInit, line);
    }

    /// #5078: an asset that is not liquid for a while refuses no bid either;
    /// the preview names the pair, and a new auction on it is refused.
    function test_bid_takenWhileThePairIsNotLiquid() public {
        uint256 id = _open(_req());
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Illiquid);
        bytes memory why = abi.encodeWithSelector(
            RateAuctionFacet.RateAuctionPairNotEligible.selector, mockERC20, mockCollateralERC20
        );
        (,, bytes[] memory now_) = RateAuctionFacet(address(diamond)).checkRateAuctionBid(id, bidderA, WANT, 900);
        assertEq(now_.length, 1);
        assertEq(now_[0], why);
        uint256 b = _bid(bidderA, id, WANT, 900);
        RateAuctionFacet.OpenRequest memory r = _req();
        vm.prank(taker);
        vm.expectRevert(why);
        RateAuctionFacet(address(diamond)).openRateAuction(r);

        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        (uint256 opened, bool done, RateAuctionSettleFacet.SettleOutcome[] memory out) =
            _settle().settleRateAuction(id, _ids(b));
        assertEq(opened, 0, "no loan opens on it");
        assertFalse(done);
        assertEq(out[0].outcome, LibRateAuction.SETTLE_NOT_OPENED);
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        assertEq(_settleNext(id, 1), 1, "liquid again, it opens");
    }

    // ─── Widening the borrower's limits (#5078) ───────────────────────────

    function _widen(uint256 id, uint16 line, uint16 discount) internal {
        vm.prank(taker);
        RateAuctionFacet(address(diamond)).widenRateAuctionLimits(id, line, discount, vm.getBlockTimestamp() + 1);
    }

    /// The borrower may widen its limits after the close while a loan may
    /// still open: the loans the old limits kept out open, on the figures of
    /// the moment. Nothing moves with the widening itself.
    function test_widen_letsTheRemainingLoansOpen() public {
        (uint16 line, uint16 discount) = _setTier(3);
        RateAuctionFacet.OpenRequest memory r = _req();
        r.minLiquidationLtvBps = line;
        r.maxLiqDiscountBps = discount;
        (uint256 id, uint256 cheap, uint256 dear) = _closedWithTwo(r);
        (uint16 line1, uint16 discount1) = _setTier(1);
        assertEq(_settleNext(id, 2), 0, "outside the limits");
        vm.expectEmit(true, false, false, true, address(diamond));
        emit RateAuctionFacet.RateAuctionLimitsWidened(id, line, line1, discount, discount1);
        _widen(id, line1, discount1);
        assertEq(_view(id).auction.minLiquidationLtvBps, line1);
        assertEq(_view(id).auction.maxLiqDiscountBps, discount1);
        assertEq(_held(taker, mockCollateralERC20), COLL, "no money moved");
        assertEq(_settleNext(id, 2), 2);
        assertEq(_loan(RateAuctionFacet(address(diamond)).getAuctionBid(cheap).loanId).liqDiscountBpsAtInit, discount1);
        assertEq(_bidState(dear), LibRateAuction.BID_LOAN_OPENED);

        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.RateAuctionNoLoanLeft.selector, id));
        RateAuctionFacet(address(diamond)).widenRateAuctionLimits(id, 0, 10_000, vm.getBlockTimestamp() + 1);
    }

    /// A limit is only ever widened: neither may become narrower, not even
    /// beside a widening of the other, and a call that widens neither is
    /// refused. The discount stays a share.
    function test_widen_neverNarrows() public {
        (uint16 line, uint16 discount) = _setTier(3);
        RateAuctionFacet.OpenRequest memory r = _req();
        r.minLiquidationLtvBps = line;
        r.maxLiqDiscountBps = discount;
        uint256 id = _open(r);
        uint16[2][4] memory wrong = [
            [line, discount],
            [line + 1, discount],
            [line - 1, discount - 1],
            [line + 1, discount + 1]
        ];
        bytes memory why =
            abi.encodeWithSelector(RateAuctionFacet.RateAuctionLimitsNotWider.selector, id, line, discount);
        uint256 until = vm.getBlockTimestamp() + 1;
        for (uint256 i; i < wrong.length; ++i) {
            vm.prank(taker);
            vm.expectRevert(why);
            RateAuctionFacet(address(diamond)).widenRateAuctionLimits(id, wrong[i][0], wrong[i][1], until);
        }
        vm.prank(taker);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector, bytes32("maxLiqDiscountBps"), 10_001, discount, 10_000
            )
        );
        RateAuctionFacet(address(diamond)).widenRateAuctionLimits(id, line, 10_001, until);
        _widen(id, line - 1, discount);
        _widen(id, line - 1, discount + 1);
        assertEq(_view(id).auction.minLiquidationLtvBps, line - 1);
        assertEq(_view(id).auction.maxLiqDiscountBps, discount + 1);
    }

    /// Only the borrower, never from a locked account, only until the end
    /// time, and not once the auction was cancelled.
    function test_widen_whoAndWhen() public {
        RateAuctionFacet f = RateAuctionFacet(address(diamond));
        RateAuctionFacet.OpenRequest memory r = _req();
        (, r.maxLiqDiscountBps) = _setTier(3);
        uint256 id = _open(r);
        uint256 until = vm.getBlockTimestamp() + 1;
        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.RateAuctionNotBorrower.selector, id, bidderA));
        f.widenRateAuctionLimits(id, 0, 10_000, until);
        uint256 gone = _open(r);
        vm.prank(taker);
        f.cancelRateAuction(gone);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.RateAuctionNoLoanLeft.selector, gone));
        f.widenRateAuctionLimits(gone, 0, 10_000, until);

        uint256 snap = vm.snapshotState();
        LibTestProtection.enableWithNfts(address(diamond), taker, 2 days);
        LibTestProtection.lock(address(diamond), taker, taker);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, taker));
        f.widenRateAuctionLimits(id, 0, 10_000, until);
        vm.revertToState(snap);

        _bid(bidderA, id, WANT, 800);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        uint256 end = _view(id).endAt;
        vm.warp(end);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.RateAuctionEnded.selector, id, end));
        f.widenRateAuctionLimits(id, 0, 10_000, end + 1);
    }

    /// #4475: when the figures move outside the bound after the first loan
    /// opened, that loan stands and the rest wait. If they stay outside to
    /// the end time, every unsettled bid and the rest of the collateral are
    /// released in full.
    function test_settle_outsideTheBoundUntilEndReleasesTheRest() public {
        (, uint16 discount) = _setTier(3);
        RateAuctionFacet.OpenRequest memory r = _req();
        r.maxLiqDiscountBps = discount;
        uint256 id = _open(r);
        uint256 cheap = _bid(bidderA, id, 4_000 ether, 800);
        uint256 dear = _bid(bidderB, id, 6_000 ether, 900);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        assertEq(_settleNext(id, 1), 1, "the first loan opens");
        uint256 loanId = RateAuctionFacet(address(diamond)).getAuctionBid(cheap).loanId;
        uint256 lent = 4_000 ether * COLL / WANT;

        _setTier(1);
        assertEq(_settleNext(id, 2), 0, "the rest wait");
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Active), "the open loan stands");
        assertEq(_loan(loanId).liqDiscountBpsAtInit, discount, "on the figures it recorded");
        assertEq(_view(id).auction.bidsSkipped, 0, "no bid skipped for it");
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.AuctionBidNotReleasable.selector, dear));
        _settle().releaseAuctionBid(dear);

        vm.warp(_view(id).endAt);
        assertEq(_settle().releaseAuctionBid(dear), 6_000 ether);
        assertEq(_settle().releaseRateAuctionCollateral(id), COLL - lent);
        assertEq(_held(bidderA, mockERC20) + _held(bidderB, mockERC20), 0);
        assertEq(_held(taker, mockCollateralERC20), 0, "nothing left held for the auction");
    }

    /// AUC-060, AUC-056a: one call takes at most the governed batch (1 to 2,
    /// default 2); the caller names which, in any order and any number of
    /// calls, and the settle is done exactly when every one had its turn.
    function test_settle_batchBoundAndAnyOrder() public {
        (uint8 batch, uint8 lo, uint8 hi) = _settle().getRateAuctionSettleBatch();
        assertEq(batch, 2);
        assertEq(lo, 1);
        assertEq(hi, 2);
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector, bytes32("rateAuctionSettleBatch"), 3, 1, 2
            )
        );
        _settle().setRateAuctionSettleBatch(3);
        vm.prank(bidderA);
        vm.expectRevert();
        _settle().setRateAuctionSettleBatch(2);

        uint256 id = _open(_req());
        uint256 b1 = _bid(bidderA, id, 2_500 ether, 900);
        uint256 b2 = _bid(bidderB, id, 2_500 ether, 800);
        uint256 b3 = _bid(bidderC, id, 2_500 ether, 900);
        uint256 b4 = _bid(bidderA, id, 2_500 ether, 850);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionSettleBatchTooLarge.selector, 2, 3));
        _settle().settleRateAuction(id, new uint256[](3));
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionSettleBatchTooLarge.selector, 2, 0));
        _settle().settleRateAuction(id, new uint256[](0));
        (uint256 opened, bool done,) = _settle().settleRateAuction(id, _ids(b2, b4));
        assertEq(opened, 2);
        assertFalse(done);
        // The bids the caller named, and no other.
        assertEq(RateAuctionFacet(address(diamond)).getAuctionBid(b2).state, LibRateAuction.BID_LOAN_OPENED);
        assertEq(RateAuctionFacet(address(diamond)).getAuctionBid(b4).state, LibRateAuction.BID_LOAN_OPENED);
        assertEq(RateAuctionFacet(address(diamond)).getAuctionBid(b1).state, LibRateAuction.BID_STANDING);
        // A call for fewer than the bound.
        (opened, done,) = _settle().settleRateAuction(id, _ids(b1));
        assertEq(opened, 1);
        assertFalse(done);
        assertEq(RateAuctionFacet(address(diamond)).getAuctionBid(b1).state, LibRateAuction.BID_LOAN_OPENED);
        RateAuctionSettleFacet.SettleOutcome[] memory out;
        (opened, done, out) = _settle().settleRateAuction(id, _ids(b3));
        assertEq(opened, 1);
        assertTrue(done);
        assertEq(out.length, 1, "one outcome for the one bid named");
        assertEq(RateAuctionFacet(address(diamond)).getAuctionBid(b3).state, LibRateAuction.BID_LOAN_OPENED);
    }

    /// AUC-060, AUC-066: no settle before the close or from the end time.
    function test_settle_refusedBeforeCloseAndFromEnd() public {
        uint256 id = _open(_req());
        uint256 b = _bid(bidderA, id, WANT, 800);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionNotSettleable.selector, id));
        _settle().settleRateAuction(id, _ids(b));
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        vm.warp(_view(id).endAt);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionNotSettleable.selector, id));
        _settle().settleRateAuction(id, _ids(b));
        _settle().releaseAuctionBid(b);
        assertEq(_held(bidderA, mockERC20), 0, "a filled bid not settled by the end is released");
    }

    /// AUC-066: no settle while the sequencer is down or recovering.
    function test_settle_refusedInSequencerOutage() public {
        uint256 id = _open(_req());
        uint256 b = _bid(bidderA, id, WANT, 800);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        uint256 windowEnd = vm.getBlockTimestamp() + 30 minutes;
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(LoanClockFacet.getSequencerOutageWindow.selector),
            abi.encode(vm.getBlockTimestamp() - 10 minutes, windowEnd)
        );
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionSequencerOutage.selector, windowEnd));
        _settle().settleRateAuction(id, _ids(b));
        _dropTestMocks();
        assertEq(_settleNext(id, 1), 1);
    }

    /// AUC-064: a Terms version that comes into force after the open and the
    /// bids stops no loan of the auction; a later open still asks it.
    function test_settle_laterTermsVersionStopsNothing() public {
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionSettings(10_000, 100, 7 days, 6 hours, 1_000, 2);
        vm.prank(owner);
        LegalFacet(address(diamond)).announceTos(1, keccak256("v1"), uint64(vm.getBlockTimestamp()));
        vm.prank(taker);
        LegalFacet(address(diamond)).acceptTerms(1, keccak256("v1"));
        vm.prank(bidderA);
        LegalFacet(address(diamond)).acceptTerms(1, keccak256("v1"));
        uint64 v2At = uint64(vm.getBlockTimestamp() + 7 days);
        vm.prank(owner);
        LegalFacet(address(diamond)).announceTos(2, keccak256("v2"), v2At);
        RateAuctionFacet.OpenRequest memory r = _req();
        r.closeAt = v2At;
        uint256 id = _open(r);
        uint256 b = _bid(bidderA, id, WANT, 800);
        vm.warp(v2At);
        assertFalse(LegalFacet(address(diamond)).isTermsCurrent(taker), "version 2 is in force");
        _settle().closeRateAuction(id);
        assertEq(_settleNext(id, 1), 1, "committed under version 1, the loan opens");
        vm.expectRevert();
        LegalFacet(address(diamond)).requireMayOpen(taker);
    }

    /// AUC-064, condition 5: a Terms version announced before the commit and
    /// in force BEFORE the close holds each party to the version current
    /// when it committed; the parties' ordinary steps ask the new one.
    function test_settle_termsInForceBeforeCloseHeldToCommitVersion() public {
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionSettings(10_000, 100, 7 days, 6 hours, 1_000, 2);
        vm.prank(owner);
        LegalFacet(address(diamond)).announceTos(1, keccak256("v1"), uint64(vm.getBlockTimestamp()));
        vm.prank(taker);
        LegalFacet(address(diamond)).acceptTerms(1, keccak256("v1"));
        vm.prank(bidderA);
        LegalFacet(address(diamond)).acceptTerms(1, keccak256("v1"));
        uint64 v2At = uint64(vm.getBlockTimestamp() + 7 days + 1);
        vm.prank(owner);
        LegalFacet(address(diamond)).announceTos(2, keccak256("v2"), v2At);
        // Commit after the announcement, while version 1 is still current.
        vm.warp(vm.getBlockTimestamp() + 6 days);
        RateAuctionFacet.OpenRequest memory r = _req();
        r.closeAt = uint64(vm.getBlockTimestamp() + 3 days);
        uint256 id = _open(r);
        uint256 b = _bid(bidderA, id, WANT, 800);
        vm.warp(v2At + 1);
        assertFalse(LegalFacet(address(diamond)).isTermsCurrent(taker), "version 2 in force before the close");
        assertFalse(LegalFacet(address(diamond)).isTermsCurrent(bidderA), "for both parties");
        vm.expectRevert();
        LegalFacet(address(diamond)).requireMayOpen(bidderA);
        vm.warp(r.closeAt);
        _settle().closeRateAuction(id);
        assertEq(_settleNext(id, 1), 1, "both committed under version 1, the loan opens");
        assertEq(RateAuctionFacet(address(diamond)).getAuctionBid(b).state, LibRateAuction.BID_LOAN_OPENED);
        vm.expectRevert();
        LegalFacet(address(diamond)).requireMayOpen(taker);
    }

    /// AUC-064, AUC-065: an improvement is a commitment made anew. A bidder
    /// that improves under a newer Terms version and at another risk level is
    /// held to those, not to what it had when it first bid.
    function test_improve_recordsTheStandingItWasMadeUnder() public {
        vm.prank(owner);
        LegalFacet(address(diamond)).announceTos(1, keccak256("v1"), uint64(vm.getBlockTimestamp()));
        address[2] memory who = [taker, bidderA];
        for (uint256 i; i < 2; ++i) {
            vm.prank(who[i]);
            LegalFacet(address(diamond)).acceptTerms(1, keccak256("v1"));
        }
        uint64 v2At = uint64(vm.getBlockTimestamp() + 7 days);
        vm.prank(owner);
        LegalFacet(address(diamond)).announceTos(2, keccak256("v2"), v2At);
        vm.warp(v2At - 30 minutes);
        uint256 id = _open(_req());
        uint256 b = _bid(bidderA, id, WANT, 900);
        LibVaipakam.AuctionBid memory first = RateAuctionFacet(address(diamond)).getAuctionBid(b);
        vm.warp(v2At);
        vm.prank(bidderA);
        LegalFacet(address(diamond)).acceptTerms(2, keccak256("v2"));
        vm.prank(bidderA);
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(b, 800, 0, vm.getBlockTimestamp() + 1, false);
        LibVaipakam.AuctionBid memory again = RateAuctionFacet(address(diamond)).getAuctionBid(b);
        assertEq(first.termsVersion, 1, "first bid under version 1");
        assertEq(again.termsVersion, 2, "improved under version 2");
        assertEq(again.riskStanding, first.riskStanding, "same risk level, same record");
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        assertEq(_settleNext(id, 1), 1, "it opens under the newer version");
    }

    /// Every release leaves money its owner can take out, and no more: lapse,
    /// a bid above the clearing step, a bid with no loan by the end, and what
    /// no loan took of the collateral.
    function test_releases_canAllBeWithdrawn() public {
        uint256 lapsing = _open(_req());
        uint256 lone = _bid(bidderC, lapsing, SMALL, 1_000);
        vm.warp(_view(lapsing).auction.closeAt);
        _settle().closeRateAuction(lapsing);
        _settle().releaseAuctionBid(lone);
        assertEq(_canWithdraw(bidderC, mockERC20), SMALL, "lapsed bid");
        _settle().releaseRateAuctionCollateral(lapsing);
        assertEq(_canWithdraw(taker, mockCollateralERC20), COLL, "lapsed auction's collateral");
        _withdrawAll(bidderC, mockERC20);
        _withdrawAll(taker, mockCollateralERC20);

        uint256 id = _open(_req());
        uint256 opens = _bid(bidderA, id, 6_000 ether, 800);
        uint256 waits = _bid(bidderB, id, 4_000 ether, 900);
        uint256 above = _bid(bidderC, id, SMALL, 1_000);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        _settle().releaseAuctionBid(above);
        assertEq(_canWithdraw(bidderC, mockERC20), SMALL, "above the clearing step");
        _settle().settleRateAuction(id, _ids(opens));
        assertEq(_canWithdraw(bidderA, mockERC20), 0, "lent, nothing over");
        vm.warp(_view(id).endAt);
        _settle().releaseAuctionBid(waits);
        assertEq(_canWithdraw(bidderB, mockERC20), 4_000 ether, "no loan by the end");
        _settle().releaseRateAuctionCollateral(id);
        assertEq(_canWithdraw(taker, mockCollateralERC20), 4_000 ether * COLL / WANT, "collateral no loan took");
        _withdrawAll(bidderB, mockERC20);
        _withdrawAll(taker, mockCollateralERC20);
        assertEq(_held(taker, mockCollateralERC20) + _held(bidderB, mockERC20), 0);
    }

    /// A protected account's Ready balance pays its bid, held like any other
    /// money; the release gives it back as ordinary free money, not as Ready,
    /// so the next bid needs the owner to make it Ready again.
    function test_readyBalance_throughBidAndRelease() public {
        LibTestProtection.enable(address(diamond), bidderA, 2 days);
        ReadyBalanceFacet ready = ReadyBalanceFacet(address(diamond));
        vm.prank(bidderA);
        ready.depositToReady(mockERC20, SMALL + 50 ether);
        uint256 wallet = ERC20(mockERC20).balanceOf(bidderA);
        uint256 id = _open(_req());
        uint256 b = _bid(bidderA, id, SMALL, 1_000);
        assertEq(ERC20(mockERC20).balanceOf(bidderA), wallet, "the wallet pays nothing");
        assertEq(ready.readySpendable(bidderA, mockERC20), 50 ether, "Ready paid the bid");
        assertEq(_held(bidderA, mockERC20), SMALL);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        _settle().releaseAuctionBid(b);
        assertEq(_held(bidderA, mockERC20), 0, "released");
        assertEq(ready.readySpendable(bidderA, mockERC20), 50 ether, "not Ready again by itself");
        assertEq(_vaultBal(bidderA, mockERC20), SMALL + 50 ether, "all of it still in the vault");
        assertEq(
            VaultDepositoryFacet(address(diamond)).freeHolding(bidderA, K20, mockERC20, 0),
            SMALL + 50 ether,
            "and free"
        );
    }

    /// AUC-053a: a bid improved out of the middle of a step with three bids
    /// leaves the other two in their order, and joins the back. Once the
    /// auction has closed no bid improves, a half-finished settle included.
    function test_improve_middleOfThreeAndNeverDuringTheSettle() public {
        uint256 id = _open(_req());
        uint256 one = _bid(bidderA, id, 4_000 ether, 900);
        uint256 two = _bid(bidderB, id, 4_000 ether, 900);
        uint256 three = _bid(bidderC, id, 1_250 ether, 900);
        vm.prank(bidderB);
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(two, 900, 750 ether, vm.getBlockTimestamp() + 1, false);
        assertEq(_view(id).auction.totalBid, WANT);
        address bidderD = _party("bidderD");
        uint256 dear = _bid(bidderD, id, SMALL, 1_000);
        // Four thousand, 1,250, then 4,750 at the back: all filled.
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        assertEq(_toSettle(id, 9).length, 3, "three bids to fill");
        _settle().settleRateAuction(id, _ids(three));
        address[3] memory who = [bidderA, bidderB, bidderD];
        uint256[3] memory bids = [one, two, dear];
        for (uint256 i; i < 3; ++i) {
            vm.prank(who[i]);
            vm.expectRevert();
            RateAuctionFacet(address(diamond)).improveRateAuctionBid(
                bids[i], 850, 1 ether, vm.getBlockTimestamp() + 1, false
            );
        }
        (uint256 opened, bool done,) = _settle().settleRateAuction(id, _ids(two, one));
        assertEq(opened, 2, "the other two open");
        assertTrue(done);
        assertEq(_loan(RateAuctionFacet(address(diamond)).getAuctionBid(two).loanId).principal, 4_750 ether);
    }

    /// Whatever order the steps come in, every party's vault holds exactly
    /// what is free, what auctions hold and what loans hold; the held total is
    /// the sum of the standing holds; and nothing free exceeds what the
    /// owner's own record allows out.
    /// forge-config: default.fuzz.runs = 24
    function testFuzz_books_agreeAfterEveryStep(uint256 seed) public {
        address[3] memory who = [bidderA, bidderB, bidderC];
        uint256 id = _open(_req());
        for (uint256 i; i < 14; ++i) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            _randomStep(id, who[(seed >> 8) % 3], seed);
            _assertBooks(id, who);
        }
        vm.warp(_view(id).endAt);
        (, uint256 last) = RateAuctionFacet(address(diamond)).getLastRateAuctionId();
        for (uint256 b = 1; b <= last; ++b) {
            try _settle().releaseAuctionBid(b) {} catch {}
        }
        try _settle().releaseRateAuctionCollateral(id) {} catch {}
        _assertBooks(id, who);
        assertEq(_held(taker, mockCollateralERC20), 0, "no collateral stays held after the end");
        for (uint256 i; i < 3; ++i) {
            assertEq(_held(who[i], mockERC20), 0, "no bid stays held after the end");
        }
    }

    /// One step picked by `seed`; a step the auction refuses changes nothing.
    function _randomStep(uint256 id, address who, uint256 seed) internal {
        RateAuctionFacet auctions = RateAuctionFacet(address(diamond));
        uint256 kind = seed % 8;
        uint256 rate = MAX_RATE - ((seed >> 16) % 20) * 5;
        uint256 amount = SMALL + (seed >> 24) % 3_000 ether;
        uint256 until = vm.getBlockTimestamp() + 1;
        (, uint256 last) = auctions.getLastRateAuctionId();
        uint256 bidId = last == 0 ? 1 : 1 + (seed >> 40) % last;
        if (kind < 3) {
            vm.prank(who);
            try auctions.bidRateAuction(id, amount, rate, until, true, false) {} catch {}
        } else if (kind == 3) {
            vm.prank(who);
            try auctions.improveRateAuctionBid(bidId, rate, amount % 700 ether, until, false) {} catch {}
        } else if (kind == 4) {
            vm.prank(taker);
            try auctions.addRateAuctionCollateral(id, 1 + amount % 50 ether, until) {} catch {}
        } else if (kind == 5) {
            if (last < 4) return;
            vm.warp(_view(id).auction.closeAt);
            try _settle().closeRateAuction(id) {} catch {}
        } else if (kind == 6) {
            try _settle().settleRateAuction(id, _ids(bidId)) {} catch {}
        } else {
            try _settle().releaseAuctionBid(bidId) {} catch {}
            vm.prank(taker);
            try auctions.cancelRateAuction(id) {} catch {}
        }
    }

    function _assertBooks(uint256 id, address[3] memory who) internal view {
        VaultDepositoryFacet vault = VaultDepositoryFacet(address(diamond));
        (RateAuctionFacet.BidRow[] memory rows,) =
            RateAuctionFacet(address(diamond)).getRateAuctionBids(id, 0, type(uint256).max);
        uint256[3] memory standing;
        uint256 inLoans;
        for (uint256 i; i < rows.length; ++i) {
            LibVaipakam.AuctionBid memory b = RateAuctionFacet(address(diamond)).getAuctionBid(rows[i].bidId);
            for (uint256 k; k < 3; ++k) {
                if (b.bidder == who[k]) standing[k] += b.held;
            }
            if (b.loanId != 0) inLoans += _loan(b.loanId).collateralAmount;
        }
        for (uint256 k; k < 3; ++k) {
            uint256 held = _held(who[k], mockERC20);
            uint256 free = vault.freeHolding(who[k], K20, mockERC20, 0);
            assertEq(held, standing[k], "held is the sum of the bids' holds");
            assertEq(_vaultBal(who[k], mockERC20), free + held, "a bidder's vault is what is free and what is held");
            assertLe(free, vault.getDepositoryHolding(who[k], mockERC20, 0), "nothing free the owner cannot take");
        }
        uint256 coll = _held(taker, mockCollateralERC20);
        assertEq(coll, _view(id).auction.collateralHeld, "the auction's own hold");
        uint256 freeColl = vault.freeHolding(taker, K20, mockCollateralERC20, 0);
        assertEq(
            _vaultBal(taker, mockCollateralERC20), freeColl + coll + inLoans, "free, held and pledged make the vault"
        );
        assertLe(freeColl, vault.getDepositoryHolding(taker, mockCollateralERC20, 0));
    }

    /// AUC-056b: the borrowing keeps a place for each loan still to open
    /// until the end time, and the auction's loans join under the cap
    /// recorded at its open even after the cap is lowered.
    function test_settle_borrowingKeepsPlacesUntilEnd() public {
        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(4);
        RateAuctionFacet.OpenRequest memory r = _req();
        r.smallestBid = 5_000 ether; // 2 x 10,000 / 4
        uint256 first = _open(r);
        uint256 a1 = _bid(bidderA, first, 5_000 ether, 800);
        uint256 a2 = _bid(bidderB, first, 5_000 ether, 800);
        uint256 second = _open(r);
        uint256 c1 = _bid(bidderC, second, WANT, 800);
        vm.warp(_view(first).auction.closeAt);
        _settle().closeRateAuction(first);
        _settle().closeRateAuction(second);
        _settleNext(first, 1);
        _settleNext(second, 1);
        uint256 b1 = _view(first).auction.borrowingId;
        uint256 otherLoan = RateAuctionFacet(address(diamond)).getAuctionBid(c1).loanId;

        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(2);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(LibBorrowing.BorrowingFull.selector, b1, 2));
        BorrowingFacet(address(diamond)).gather(b1, otherLoan);

        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(1);
        assertEq(_settleNext(first, 1), 1, "joins under the cap recorded at the open");
        assertEq(BorrowingFacet(address(diamond)).getBorrowingLoans(b1).length, 2);
    }

    /// AUC-056b: a cap raised while the auction settles does not let other
    /// loans take its kept places: while places are kept, other loans join
    /// under the lower of the cap in force and the cap recorded at the open,
    /// so the auction's loan still opens after the cap is lowered again.
    function test_settle_keptPlacesSurviveCapRaisedThenLowered() public {
        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(4);
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionSettings(1_000, 100, 72 hours, 6 hours, 1_000, 4);
        RateAuctionFacet.OpenRequest memory r = _req();
        r.smallestBid = 5_000 ether; // 2 x 10,000 / 4
        uint256 first = _open(r);
        _bid(bidderA, first, 5_000 ether, 800);
        uint256 a2 = _bid(bidderB, first, 5_000 ether, 800);
        uint256[3] memory others;
        uint256[3] memory otherBids;
        for (uint256 i; i < 3; ++i) {
            others[i] = _open(r);
            otherBids[i] = _bid(bidderC, others[i], WANT, 800);
        }
        vm.warp(_view(first).auction.closeAt);
        _settle().closeRateAuction(first);
        _settleNext(first, 1);
        uint256 b1 = _view(first).auction.borrowingId;
        uint256[3] memory otherLoans;
        for (uint256 i; i < 3; ++i) {
            _settle().closeRateAuction(others[i]);
            _settleNext(others[i], 1);
            otherLoans[i] = RateAuctionFacet(address(diamond)).getAuctionBid(otherBids[i]).loanId;
        }

        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(16);
        vm.startPrank(taker);
        BorrowingFacet(address(diamond)).gather(b1, otherLoans[0]);
        BorrowingFacet(address(diamond)).gather(b1, otherLoans[1]);
        // One listed, two others and one kept place fill the recorded cap.
        vm.expectRevert(abi.encodeWithSelector(LibBorrowing.BorrowingFull.selector, b1, 4));
        BorrowingFacet(address(diamond)).gather(b1, otherLoans[2]);
        vm.stopPrank();

        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(2);
        assertEq(_settleNext(first, 1), 1, "the kept place still takes the auction's loan");
        assertEq(RateAuctionFacet(address(diamond)).getAuctionBid(a2).state, LibRateAuction.BID_LOAN_OPENED);
        assertEq(BorrowingFacet(address(diamond)).getBorrowingLoans(b1).length, 4);
    }

    /// AUC-056b: a place kept for a loan that never opened is given up at the
    /// end time.
    function test_settle_placeGivenUpAtEndTime() public {
        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(4);
        RateAuctionFacet.OpenRequest memory r = _req();
        r.smallestBid = 5_000 ether;
        uint256 first = _open(r);
        uint256 a1 = _bid(bidderA, first, 5_000 ether, 800);
        _bid(bidderB, first, 5_000 ether, 800);
        uint256 second = _open(r);
        uint256 c1 = _bid(bidderC, second, WANT, 800);
        vm.warp(_view(first).auction.closeAt);
        _settle().closeRateAuction(first);
        _settle().closeRateAuction(second);
        _settleNext(first, 1);
        _settleNext(second, 1);
        uint256 b1 = _view(first).auction.borrowingId;
        uint256 otherLoan = RateAuctionFacet(address(diamond)).getAuctionBid(c1).loanId;
        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(2);
        vm.warp(_view(first).endAt);
        vm.prank(taker);
        BorrowingFacet(address(diamond)).gather(b1, otherLoan);
        assertEq(BorrowingFacet(address(diamond)).getBorrowingLoans(b1).length, 2, "the place was free again");
    }

    /// AUC-065: a party's risk level is read once, when it commits; lowering
    /// it after the bid stops no loan of the auction, while a fresh step on
    /// the same pair is refused.
    function test_settle_riskLevelRecordedAtCommit() public {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, mockCollateralERC20),
            abi.encode(uint8(1))
        );
        LibTestAccessLevel.mockForTier(address(diamond), mockCollateralERC20, 1);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, mockERC20),
            abi.encode(uint8(1))
        );
        LibTestAccessLevel.mockForTier(address(diamond), mockERC20, 1);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setRiskAccessGateEnabled(true);
        vm.prank(taker);
        RiskAccessFacet(address(diamond)).setVaultRiskTier(1);
        vm.prank(bidderA);
        RiskAccessFacet(address(diamond)).setVaultRiskTier(1);
        uint256 id = _openNaming(_req());
        uint256 b = _bidNaming(bidderA, id, WANT, 800);
        vm.prank(bidderA);
        RiskAccessFacet(address(diamond)).setVaultRiskTier(0);
        LibRiskAccess.PairId memory pair = LibRiskAccess.PairId({
            lendAsset: mockERC20,
            lendType: LibVaipakam.AssetType.ERC20,
            lendTokenId: 0,
            collAsset: mockCollateralERC20,
            collType: LibVaipakam.AssetType.ERC20,
            collTokenId: 0,
            prepayAsset: address(0)
        });
        vm.expectPartialRevert(LibRiskAccess.RiskTierTooLow.selector);
        RiskAccessFacet(address(diamond)).requireActorMayTransact(bidderA, pair);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        assertEq(_settleNext(id, 1), 1, "committed at level 1, the loan opens");
    }

    /// @dev Give both assets tier `tier` for loan figures and access levels.
    function _pairTier(uint8 tier) internal {
        address[2] memory assets = [mockCollateralERC20, mockERC20];
        for (uint256 i; i < 2; ++i) {
            vm.mockCall(
                address(diamond),
                abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, assets[i]),
                abi.encode(tier)
            );
            LibTestAccessLevel.mockForTier(address(diamond), assets[i], tier);
        }
    }

    function _raise(address who) internal {
        vm.prank(who);
        RiskAccessFacet(address(diamond)).setVaultRiskTier(1);
    }

    /// AUC-065, #5078: the strict-mode standing is recorded whatever the
    /// pair's class at the commitment. A bidder in strict mode with no
    /// acknowledgement bids on a first-level pair; the pair falls to the mid
    /// level after the close. Its loan does not open and its turn is not
    /// spent: the bid may not be released before the end time, its place is
    /// kept, the other bid opens, and it opens itself once the pair is back.
    function test_settle_pairLevelRisesThenFalls() public {
        _pairTier(3);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setRiskAccessGateEnabled(true);
        _raise(taker);
        _raise(bidderA);
        _raise(bidderB);
        vm.prank(bidderA);
        RiskAccessFacet(address(diamond)).setRiskStrictMode(true);
        uint256 id = _openNaming(_req());
        uint256 a = _bidNaming(bidderA, id, 6_000 ether, 800);
        uint256 b = _bidNaming(bidderB, id, 4_000 ether, 900);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);

        _pairTier(1);
        (uint256 opened, bool done, RateAuctionSettleFacet.SettleOutcome[] memory out) =
            _settle().settleRateAuction(id, _ids(a, b));
        assertEq(opened, 1, "the other bid opens");
        assertFalse(done);
        assertEq(out[0].outcome, LibRateAuction.SETTLE_NOT_OPENED);
        assertEq(bytes4(out[0].reason), LibRiskAccess.MidTierPairNotAcknowledged.selector);
        assertEq(out[1].outcome, LibRateAuction.SETTLE_OPENED);
        assertEq(_view(id).auction.bidsSkipped, 0);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.AuctionBidNotReleasable.selector, a));
        _settle().releaseAuctionBid(a);

        _pairTier(3);
        (opened, done,) = _settle().settleRateAuction(id, _ids(a));
        assertEq(opened, 1, "back at its level, it opens");
        assertTrue(done);
    }

    /// #5078: a bidder is asked for the level the pair asked at the open, so
    /// a pair that rose since refuses no bid (the preview names the level);
    /// a bidder below that level is refused, and taken once the pair asks for
    /// less than it did at the open.
    function test_bid_levelAskedIsTheOneAtTheOpenOrLower() public {
        _pairTier(3);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setRiskAccessGateEnabled(true);
        uint256 id = _open(_req());
        assertEq(_view(id).auction.openedLevel, uint8(LibVaipakam.RiskAccessLevel.BlueChipOnly));
        _pairTier(1);
        _raise(taker);
        uint256 mid = _openNaming(_req());
        assertEq(_view(mid).auction.openedLevel, uint8(LibVaipakam.RiskAccessLevel.BroadLiquid));

        (,, bytes[] memory now_) = RateAuctionFacet(address(diamond)).checkRateAuctionBid(id, bidderA, SMALL, 900);
        assertEq(now_.length, 2, "the borrower as it opened, and the bidder");
        assertEq(bytes4(now_[0]), LibRiskAccess.RiskTierTooLow.selector);
        assertEq(bytes4(now_[1]), LibRiskAccess.RiskTierTooLow.selector);
        _bid(bidderA, id, SMALL, 900);

        uint256 until = vm.getBlockTimestamp() + 1 hours;
        vm.prank(bidderB);
        vm.expectPartialRevert(LibRiskAccess.RiskTierTooLow.selector);
        RateAuctionFacet(address(diamond)).bidRateAuction(mid, SMALL, 900, until, true, false);
        _pairTier(3);
        _bid(bidderB, mid, SMALL, 900);
    }

    /// AUC-056a: settle gas for 1, 3 and 8 loans (8 is the largest auction
    /// the cap allows: at a cap of 16 the smallest bid is 12.5%).
    function test_gas_settleOneAndTwo() public {
        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(16);
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionSettings(1_000, 100, 72 hours, 6 hours, 1_000, 3);
        uint256[2] memory sizes = [uint256(1), 2];
        string[2] memory labels = ["settleRateAuction, 1 loan", "settleRateAuction, 2 loans"];
        for (uint256 k; k < 2; ++k) {
            uint256 n = sizes[k];
            RateAuctionFacet.OpenRequest memory r = _req();
            r.amountWanted = n * (WANT / 8);
            r.leastAmount = r.amountWanted;
            r.collateralPosted = COLL * n / 8;
            r.smallestBid = WANT / 8;
            uint256 id = _open(r);
            for (uint256 i; i < n; ++i) {
                _bid(bidderA, id, WANT / 8, 1_000 - i * 5);
            }
            vm.warp(_view(id).auction.closeAt);
            _settle().closeRateAuction(id);
            uint256[] memory ids = _toSettle(id, n);
            uint256 g = gasleft();
            (uint256 opened,,) = _settle().settleRateAuction(id, ids);
            emit log_named_uint(labels[k], g - gasleft());
            assertEq(opened, n);
        }
    }

    // ─── Named refusals and events (test-gap pass, 2026-12-06) ────────────
    //
    // Each refusal and event the rate auction declares is named here by its
    // selector. The statement ids are the draft's (AUC-0xx); they go in
    // spec tags once the auction's canonical section is approved,
    // since the tag check refuses an id the canonical folder does not hold.

    /// How many logs the Diamond emitted with `topic0` since `recordLogs`.
    function _count(Vm.Log[] memory logs, bytes32 topic0) internal view returns (uint256 n) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(diamond) && logs[i].topics[0] == topic0) ++n;
        }
    }

    /// AUC-001: an id that names no auction or no bid is refused by name, on
    /// both facets.
    function test_refusal_unknownAuctionAndBid() public {
        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.RateAuctionNotFound.selector, 999));
        RateAuctionFacet(address(diamond)).bidRateAuction(999, SMALL, 1_000, vm.getBlockTimestamp() + 1, true, false);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionNotFound.selector, 999));
        _settle().closeRateAuction(999);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionNotFound.selector, 999));
        _settle().releaseRateAuctionCollateral(999);
        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionBidNotFound.selector, 999));
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(999, 900, 0, vm.getBlockTimestamp() + 1, false);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.AuctionBidNotFound.selector, 999));
        _settle().releaseAuctionBid(999);
    }

    /// AUC-013, AUC-019: only the borrower cancels or adds collateral.
    function test_refusal_notBorrower() public {
        uint256 id = _open(_req());
        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.RateAuctionNotBorrower.selector, id, bidderA));
        RateAuctionFacet(address(diamond)).cancelRateAuction(id);
        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.RateAuctionNotBorrower.selector, id, bidderA));
        RateAuctionFacet(address(diamond)).addRateAuctionCollateral(id, 1 ether, vm.getBlockTimestamp() + 1);
    }

    /// AUC-019, AUC-050: a cancelled auction takes no cancel, collateral or
    /// close; a closed one takes no second close.
    function test_refusal_notOpen() public {
        uint256 id = _open(_req());
        vm.prank(taker);
        RateAuctionFacet(address(diamond)).cancelRateAuction(id);
        uint8 cancelled = LibRateAuction.STATUS_CANCELLED;
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.RateAuctionNotOpen.selector, id, cancelled));
        RateAuctionFacet(address(diamond)).cancelRateAuction(id);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.RateAuctionNotOpen.selector, id, cancelled));
        RateAuctionFacet(address(diamond)).addRateAuctionCollateral(id, 1 ether, vm.getBlockTimestamp() + 1);
        vm.warp(_view(id).auction.closeAt);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionNotOpen.selector, id, cancelled));
        _settle().closeRateAuction(id);

        uint256 id2 = _open(_req());
        _bid(bidderA, id2, WANT, 1_000);
        vm.warp(_view(id2).auction.closeAt);
        _settle().closeRateAuction(id2);
        vm.expectRevert(
            abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionNotOpen.selector, id2, LibRateAuction.STATUS_CLOSED)
        );
        _settle().closeRateAuction(id2);
    }

    /// AUC-007, AUC-016: one asset on both sides is not an eligible pair.
    function test_refusal_pairNotEligible() public {
        RateAuctionFacet.OpenRequest memory r = _req();
        r.collateralAsset = mockERC20;
        vm.prank(taker);
        vm.expectRevert(
            abi.encodeWithSelector(RateAuctionFacet.RateAuctionPairNotEligible.selector, mockERC20, mockERC20)
        );
        RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    /// AUC-007: a lending asset priced by an exchange rate can never be lent
    /// (#3683), so the open refuses it rather than holding collateral for
    /// loans that could never open.
    function test_refusal_ratePricedLendingAsset() public {
        RateAuctionFacet.OpenRequest memory r = _req();
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeCall(IPriceGuardConfig.isRatePriced, (r.lendingAsset)),
            abi.encode(true)
        );
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(LibPriceGuard.RatePricedLendingAsset.selector, r.lendingAsset));
        RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    /// AUC-060: the one-loan step is the Diamond's own; anyone else is refused,
    /// and a bid that is not standing to fill is refused even from the Diamond.
    function test_refusal_settleBidOnlyDiamondAndOnlyToSettle() public {
        uint256 id = _open(_req());
        uint256 b = _bid(bidderA, id, 3_000 ether, 1_000);
        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionSettleOnlyDiamond.selector, bidderA));
        _settle().settleAuctionBid(id, b);
        vm.warp(_view(id).auction.closeAt);
        assertTrue(_settle().closeRateAuction(id), "lapsed");
        _settle().releaseAuctionBid(b);
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.AuctionBidNotToSettle.selector, b));
        _settle().settleAuctionBid(id, b);
    }

    /// AUC-006, AUC-010 to AUC-015: the open states the auction, its terms,
    /// its loan limits and the collateral hold; the cancel and the added
    /// collateral are stated too.
    function test_events_openCancelAndCollateral() public {
        vm.recordLogs();
        uint256 id = _open(_req());
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(_count(logs, RateAuctionFacet.RateAuctionOpened.selector), 1, "opened");
        assertEq(_count(logs, RateAuctionFacet.RateAuctionTerms.selector), 1, "terms");
        assertEq(_count(logs, RateAuctionFacet.RateAuctionLoanLimits.selector), 1, "loan limits");
        assertEq(_count(logs, RateAuctionFacet.AuctionFundsHeld.selector), 1, "collateral held");

        vm.recordLogs();
        vm.prank(taker);
        RateAuctionFacet(address(diamond)).addRateAuctionCollateral(id, 1 ether, vm.getBlockTimestamp() + 1);
        logs = vm.getRecordedLogs();
        assertEq(_count(logs, RateAuctionFacet.RateAuctionCollateralAdded.selector), 1, "collateral added");
        assertEq(_count(logs, RateAuctionFacet.AuctionFundsHeld.selector), 1, "added part held");

        vm.recordLogs();
        vm.prank(taker);
        RateAuctionFacet(address(diamond)).cancelRateAuction(id);
        logs = vm.getRecordedLogs();
        assertEq(_count(logs, RateAuctionFacet.RateAuctionCancelled.selector), 1, "cancelled");
        assertEq(_count(logs, RateAuctionFacet.AuctionFundsReleased.selector), 1, "collateral released");
    }

    /// AUC-030, AUC-031, AUC-038, AUC-039: a bid, an improvement and a late
    /// bid that moves the closing time are each stated.
    function test_events_bidImproveAndLateBid() public {
        uint256 id = _open(_req());
        vm.expectEmit(true, true, true, true, address(diamond));
        emit RateAuctionFacet.AuctionBidPlaced(id, 1, bidderA, 1_000, SMALL);
        uint256 b = _bid(bidderA, id, SMALL, 1_000);

        vm.expectEmit(true, true, false, true, address(diamond));
        emit RateAuctionFacet.AuctionBidImproved(id, b, 900, SMALL + 100 ether, 100 ether);
        vm.prank(bidderA);
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(b, 900, 100 ether, vm.getBlockTimestamp() + 1, false);

        uint64 first = _view(id).auction.firstCloseAt;
        vm.warp(first - 5 minutes);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit RateAuctionFacet.RateAuctionClosingTimeMoved(id, first + 5 minutes);
        _bid(bidderB, id, SMALL, 1_000);
    }

    /// AUC-007, AUC-056a: the switch, the settings and the settle batch are
    /// each stated when set.
    function test_events_settingsSet() public {
        vm.expectEmit(false, false, false, true, address(diamond));
        emit RateAuctionFacet.RateAuctionEnabledSet(false);
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionEnabled(false);

        vm.expectEmit(false, false, false, true, address(diamond));
        emit RateAuctionFacet.RateAuctionSettingsSet(1_000, 50, 1 hours, 1 hours, 0, 8);
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionSettings(1_000, 50, 1 hours, 1 hours, 0, 8);

        vm.expectEmit(false, false, false, true, address(diamond));
        emit RateAuctionSettleFacet.RateAuctionSettleBatchSet(1);
        vm.prank(owner);
        _settle().setRateAuctionSettleBatch(1);
    }

    /// AUC-051: a lapse is stated with the total bid and the least amount.
    function test_events_lapse() public {
        uint256 id = _open(_req());
        _bid(bidderA, id, 3_000 ether, 1_000);
        vm.warp(_view(id).auction.closeAt);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit RateAuctionSettleFacet.RateAuctionLapsed(id, 3_000 ether, WANT);
        _settle().closeRateAuction(id);
    }

    /// AUC-057, AUC-061, AUC-062: each loan settled is stated with its bid,
    /// and the settle states when every filled bid has had its turn.
    function test_events_loanOpenedAndSettleFinished() public {
        uint256 id = _open(_req());
        uint256 b1 = _bid(bidderA, id, 6_000 ether, 800);
        uint256 b2 = _bid(bidderB, id, 4_000 ether, 900);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        vm.recordLogs();
        _settle().settleRateAuction(id, _ids(b1, b2));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 opened = RateAuctionSettleFacet.RateAuctionLoanOpened.selector;
        assertEq(_count(logs, opened), 2, "one per loan");
        uint256 seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(diamond) || logs[i].topics[0] != opened) continue;
            assertEq(uint256(logs[i].topics[1]), id, "auction");
            uint256 bidId = uint256(logs[i].topics[2]);
            assertTrue(bidId == b1 || bidId == b2, "a filled bid");
            assertEq(
                uint256(logs[i].topics[3]), RateAuctionFacet(address(diamond)).getAuctionBid(bidId).loanId, "its loan"
            );
            ++seen;
        }
        assertEq(seen, 2);
        assertEq(_count(logs, RateAuctionSettleFacet.RateAuctionSettleFinished.selector), 1, "finished once");
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != RateAuctionSettleFacet.RateAuctionSettleFinished.selector) continue;
            (uint256 loansOpened, uint256 skipped) = abi.decode(logs[i].data, (uint256, uint256));
            assertEq(loansOpened, 2);
            assertEq(skipped, 0);
        }
    }
}
