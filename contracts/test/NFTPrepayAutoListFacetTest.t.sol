// test/NFTPrepayAutoListFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestListCase} from "./helpers/LibTestListCase.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";

import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibGraceSchedule} from "../src/libraries/LibGraceSchedule.sol";
import {NFTPrepayListingFacet} from "../src/facets/NFTPrepayListingFacet.sol";
import {GraceNftSaleFacet} from "../src/facets/GraceNftSaleFacet.sol";
import {LibNftSale} from "../src/libraries/LibNftSale.sol";
import {NFTPrepayAutoListFacet} from "../src/facets/NFTPrepayAutoListFacet.sol";
import {PrepayListingFacet} from "../src/facets/PrepayListingFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {MockListingExecutorRecorder} from "./mocks/MockListingExecutorRecorder.sol";
import {MockRentableNFT721} from "./mocks/MockRentableNFT721.sol";
import {MockSeaport} from "./mocks/MockSeaport.sol";
import {MockConduitController} from "./mocks/MockConduitController.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {FeeLeg, PREPAY_MODE_FIXED_PRICE, PREPAY_MODE_DUTCH} from "../src/seaport/PrepayTypes.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IVaipakamPrepayContext} from "../src/seaport/IVaipakamPrepayContext.sol";
import {LibPositionNFT} from "../src/libraries/LibPositionNFT.sol";
import {MockSequencerUptimeFeed} from "./mocks/MockSequencerUptimeFeed.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {LibTestListingExecutor} from "./helpers/LibTestListingExecutor.sol";

/**
 * @notice T-086 Round-7 (Issue #355) — facet-level integration tests
 *         for `NFTPrepayAutoListFacet.autoListAtFloorOnGrace` + the
 *         opt-out lifecycle on `NFTPrepayListingFacet`.
 *
 *         Since the falling price (#3334) the step starts the loan's sale
 *         once and then keeps its order on the price. The purchase itself is
 *         in {GraceNftSaleTest}.
 *
 *         Test buckets:
 *           1. Precondition revert paths (grace window, status,
 *              caller-eligibility, config gates).
 *           2. The sale's own order: the falling price, part by part.
 *           3. Beside a listing already there: what gives way and when.
 *           4. Opt-out lifecycle:
 *              - `cancelPrepayListing` during grace SETS the flag.
 *              - `cancelPrepayListing` OUTSIDE grace does NOT set it.
 *              - `clearAutoListOptOut` is position-holder gated.
 *              - Terminal (repay) resets BOTH the flag AND the nonce.
 *           5. Salt-collision: keeper re-post after a same-block
 *              `updatePrepayListing` uses a distinct nonce-mixed salt.
 */
contract NFTPrepayAutoListFacetTest is SetupTest {
    MockListingExecutorRecorder internal mockExecutor;
    MockRentableNFT721 internal collateralNFT;
    MockSeaport internal mockSeaport;
    MockConduitController internal mockConduitController;
    address internal borrowerVaultAddr;

    address internal borrowerHolder;
    address internal keeperCaller;
    address internal conduit;
    bytes32 internal conduitKey;

    uint256 internal constant LOAN_ID = 4_242;
    uint256 internal constant LENDER_TOKEN_ID = 100;
    uint256 internal constant BORROWER_TOKEN_ID = 101;
    uint256 internal constant COLLATERAL_TOKEN_ID = 1;

    uint16 internal constant TEST_BUFFER_BPS = 200; // 2 %

    function setUp() public {
        setupHelper();
        mockExecutor = new MockListingExecutorRecorder();
        collateralNFT = new MockRentableNFT721();
        mockConduitController = new MockConduitController();
        mockSeaport = new MockSeaport(address(mockConduitController));
        mockExecutor.setSeaport(address(mockSeaport));

        borrowerHolder = makeAddr("borrowerHolder");
        keeperCaller = makeAddr("keeperCaller");
        conduit = makeAddr("seaportConduitMock");
        conduitKey = keccak256("auto-list-default-conduit-key");
        mockConduitController.register(conduitKey, conduit);

        borrowerVaultAddr =
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrowerHolder);
        collateralNFT.mint(borrowerHolder, COLLATERAL_TOKEN_ID);
        vm.prank(borrowerHolder);
        collateralNFT.transferFrom(borrowerHolder, borrowerVaultAddr, COLLATERAL_TOKEN_ID);
        // The raw transfer bypasses the deposit chokepoint; seed the tracked
        // row so the collateral is movable (an untracked NFT is not).
        TestMutatorFacet(address(diamond)).setTrackedHoldingRaw(
            borrowerHolder, address(collateralNFT), COLLATERAL_TOKEN_ID, 1
        );

        mockExecutor.setApprovedConduit(conduit, true);

        LibTestListingExecutor.bindTo(address(mockExecutor), address(diamond));
        vm.startPrank(owner);
        PrepayListingFacet(address(diamond))
            .setCollateralListingExecutor(address(mockExecutor));
        // #3431 — the vault code fixes the Seaport and the conduit it signs
        // for and approves (test convenience: in place of new vault code).
        LibTestVaultBeacon.sync(address(diamond));
        LibTestVaultBeacon.setConduit(address(diamond), conduit, conduitKey);
        ConfigFacet(address(diamond))
            .setPrepayListingBufferBps(TEST_BUFFER_BPS);
        ConfigFacet(address(diamond))
            .setPrepayListingEnabled(true);
        ConfigFacet(address(diamond))
            .setPrepayListingAutoListConduitKey(conduitKey);
        ConfigFacet(address(diamond))
            .setPrepayListingDutchGraceMarginSec(3600); // 1 hour
        GraceNftSaleFacet(address(diamond)).setNftSaleEnabled(true);
        vm.stopPrank();
    }

    // ─── Scaffolding helpers ────────────────────────────────────────────

    function _baseLoan() internal returns (LibVaipakam.Loan memory loan) {
        loan.id = LOAN_ID;
        loan.lender = makeAddr("loanLender");
        loan.borrower = borrowerHolder;
        loan.principal = 100 ether;
        loan.interestRateBps = 1_200;
        loan.startTime = uint64(block.timestamp);
        loan.durationDays = 30;
        loan.lenderTokenId = LENDER_TOKEN_ID;
        loan.borrowerTokenId = BORROWER_TOKEN_ID;
        loan.status = LibVaipakam.LoanStatus.Active;
        loan.collateralAssetType = LibVaipakam.AssetType.ERC721;
        loan.collateralAsset = address(collateralNFT);
        loan.collateralTokenId = COLLATERAL_TOKEN_ID;
        loan.principalAsset = makeAddr("principalAsset");
        loan.assetType = LibVaipakam.AssetType.ERC20;
        loan.allowsPrepayListing = true;
    }

    function _scaffoldActiveLoan() internal {
        LibVaipakam.Loan memory loan = _baseLoan();
        TestMutatorFacet(address(diamond)).setLoan(LOAN_ID, loan);
        TestMutatorFacet(address(diamond)).mintNFTRaw(borrowerHolder, BORROWER_TOKEN_ID);
        TestMutatorFacet(address(diamond)).mintNFTRaw(makeAddr("loanLender"), LENDER_TOKEN_ID);
    }

    /// @dev Warp `block.timestamp` to the middle of the loan's grace
    ///      window so the auto-list path's grace-window predicate
    ///      passes.
    function _warpIntoGrace() internal {
        LibVaipakam.Loan memory loan = _baseLoan();
        uint256 loanEnd = uint256(loan.startTime) + (uint256(loan.durationDays) * 1 days);
        uint256 grace = LibGraceSchedule.period(loan.durationDays, 0);
        vm.warp(loanEnd + grace / 2);
    }

    // ─── 1. Precondition revert paths ───────────────────────────────────

    function test_autoList_revertsBeforeGraceStart() public {
        _scaffoldActiveLoan();
        // No warp — block.timestamp == loan.startTime < loanEnd.
        LibVaipakam.Loan memory loan = _baseLoan();
        uint256 loanEnd = uint256(loan.startTime) + (uint256(loan.durationDays) * 1 days);

        vm.prank(keeperCaller);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibNftSale.GraceNotStarted.selector,
                LOAN_ID,
                block.timestamp,
                loanEnd
            )
        );
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);
    }

    function test_autoList_revertsAfterGraceEnd() public {
        _scaffoldActiveLoan();
        LibVaipakam.Loan memory loan = _baseLoan();
        uint256 loanEnd = uint256(loan.startTime) + (uint256(loan.durationDays) * 1 days);
        uint256 grace = LibGraceSchedule.period(loan.durationDays, 0);
        uint256 gracePeriodEnd = loanEnd + grace;
        vm.warp(gracePeriodEnd);

        vm.prank(keeperCaller);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibNftSale.GraceExpired.selector,
                LOAN_ID,
                gracePeriodEnd,
                gracePeriodEnd
            )
        );
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);
    }

    /// @dev #3410 - while the L2 sequencer is down, or within its one-hour
    ///      recovery window, the floor auto-list is refused: a listing posted
    ///      then would be priced on a market users could not reach. The grace
    ///      end itself moves past the window, so the borrower loses no time.
    function test_autoList_revertsInsideSequencerOutageWindow() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();
        MockSequencerUptimeFeed feed = new MockSequencerUptimeFeed(1, block.timestamp);
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.SequencerFeed, address(feed));

        vm.prank(keeperCaller);
        vm.expectRevert(LibNftSale.SequencerUnhealthy.selector);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);

        // Back up: still refused for the hour of recovery, then it posts.
        feed.setStatus(0, vm.getBlockTimestamp());
        skip(30 minutes);
        vm.prank(keeperCaller);
        vm.expectRevert(LibNftSale.SequencerUnhealthy.selector);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);

        skip(30 minutes);
        vm.prank(keeperCaller);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);
        assertEq(mockExecutor.recordedCallAt(0).mode, PREPAY_MODE_DUTCH, "posts once the window ends");
    }

    /// @dev Anyone may start the sale, the borrower position's holder included.
    function test_autoList_theHolderMayStartItToo() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();
        vm.prank(borrowerHolder);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);
        assertTrue(_sale().ownOrder, "the sale runs on its own order");
    }

    function test_autoList_revertsWhileTheSwitchIsOff() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();
        vm.prank(owner);
        GraceNftSaleFacet(address(diamond)).setNftSaleEnabled(false);
        vm.prank(keeperCaller);
        vm.expectRevert(LibNftSale.NftSaleOff.selector);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);
    }

    function test_autoList_revertsWhenBorrowerOptedOut() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();
        TestMutatorFacet(address(diamond)).setPrepayListingAutoListOptedOut(LOAN_ID, true);
        vm.prank(keeperCaller);
        vm.expectRevert(abi.encodeWithSelector(LibNftSale.AutoListBorrowerOptedOut.selector, LOAN_ID));
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);
    }

    /// @notice What the marketplace needs is not what the sale needs: with no
    ///         conduit the sale starts, says why it has no order, and the
    ///         order follows once the conduit is there.
    function test_autoList_noConduit_theSaleStartsWithoutAnOrder() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();
        vm.prank(owner);
        ConfigFacet(address(diamond)).setPrepayListingAutoListConduitKey(bytes32(0));

        vm.expectEmit(true, true, true, true, address(diamond));
        emit NFTPrepayAutoListFacet.NftSaleOrderNotPosted(
            LOAN_ID, NFTPrepayAutoListFacet.AutoListConduitNotConfigured.selector
        );
        _list();
        GraceNftSaleFacet.NftSaleView memory v = _sale();
        assertTrue(v.started, "the sale runs");
        assertEq(v.orderHash, bytes32(0), "with no order");
        assertEq(v.refusal.length, 0, "and the NFT can be bought");

        vm.prank(keeperCaller);
        vm.expectRevert(NFTPrepayAutoListFacet.AutoListConduitNotConfigured.selector);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);

        vm.prank(owner);
        ConfigFacet(address(diamond)).setPrepayListingAutoListConduitKey(conduitKey);
        _list();
        assertTrue(_sale().ownOrder, "the order follows");
        assertEq(_sale().startedAt, v.startedAt, "the sale did not start again");
    }

    /// @dev The part posting the order is the Diamond's own step.
    function test_postNftSaleOrder_onlyTheDiamond() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();
        vm.prank(keeperCaller);
        vm.expectRevert(NFTPrepayAutoListFacet.OnlyDiamondInternal.selector);
        NFTPrepayAutoListFacet(address(diamond)).postNftSaleOrder(LOAN_ID, keeperCaller);
    }

    // ─── 2. The sale's own order ────────────────────────────────────────

    function test_autoList_postsAFallingOrderAtTheSalesPrice() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();
        _list();

        MockListingExecutorRecorder.RecordedCall memory rc = mockExecutor.recordedCallAt(0);
        GraceNftSaleFacet.NftSaleView memory v = _sale();
        assertEq(rc.mode, PREPAY_MODE_DUTCH, "it falls");
        assertEq(rc.askPrice, v.price, "from the sale's price now");
        assertGt(v.price, 100 ether * 1024, "far above the debt");
        assertLt(rc.endAskPrice, rc.askPrice, "to a lower one");
        assertGt(rc.endAskPrice, v.endPrice, "still above the end price at the end of the part");
        assertEq(rc.auctionEndTime, block.timestamp + v.pieceEndsAt, "until the part ends");
        assertEq(rc.feeLegs.length, 0, "with no fee of anyone's");
        assertEq(v.orderHash, rc.orderHash, "pinned as the loan's listing");
        assertTrue(v.ownOrder);

        // Nothing to do while the order is on its part of the fall.
        vm.prank(keeperCaller);
        vm.expectRevert(abi.encodeWithSelector(NFTPrepayAutoListFacet.NftSaleOrderCurrent.selector, LOAN_ID));
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);

        // The part over, the next one follows, from where the price is.
        vm.warp(rc.auctionEndTime);
        _list();
        rc = mockExecutor.recordedCallAt(1);
        assertEq(rc.askPrice, _sale().price, "the next part starts at the price");
        assertEq(mockExecutor.clearCallCount(), 1, "the ended order was cleared");
    }

    /// @notice An account whose owner wallet was replaced: its own older
    ///         listing never fills. The grace-period sale, a forced close that
    ///         anyone starts, takes the listing's place and goes on, as the
    ///         ERC-20 sale's does.
    function test_replacedAccount_itsListingNeverFills_andTheSaleGoesOn() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();
        // Below what is owed, so the sale's order replaces it at once.
        _ownListing(PREPAY_MODE_FIXED_PRICE, 1 ether, 1 ether, block.timestamp, 0, new FeeLeg[](0));
        // The grant covers only what the vault holds pledged for the loan.
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(
            LOAN_ID, borrowerHolder, address(collateralNFT), COLLATERAL_TOKEN_ID, 1, LibVaipakam.AssetType.ERC721
        );
        LibTestProtection.mockReplaced(address(diamond), borrowerHolder, makeAddr("newController"));
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrowerHolder));
        vm.prank(address(mockExecutor));
        PrepayListingFacet(address(diamond)).executorOpenListingGrant(LOAN_ID, 0, conduit);

        _list();
        assertTrue(_sale().ownOrder, "the sale runs on its own order");
        vm.prank(address(mockExecutor));
        PrepayListingFacet(address(diamond)).executorOpenListingGrant(LOAN_ID, 0, conduit);
    }

    /// @dev A listing of the borrower's own, as its post left it.
    function _ownListing(uint8 mode, uint256 ask, uint256 endAsk, uint256 from, uint256 until, FeeLeg[] memory legs)
        internal
        returns (bytes32 h)
    {
        h = keccak256("the borrower's own listing");
        TestMutatorFacet(address(diamond)).lockNFTRaw(
            BORROWER_TOKEN_ID, LibPositionNFT.RouteReason.PrepayCollateralListing
        );
        mockExecutor.recordOrder(h, LOAN_ID, conduit, conduitKey, 1, from, ask, endAsk, until, mode, legs);
        TestMutatorFacet(address(diamond)).setPrepayListingOrderHash(LOAN_ID, h);
        TestMutatorFacet(address(diamond)).setPrepayListingExecutor(LOAN_ID, address(mockExecutor));
    }

    /// @notice A cheaper listing stays for as long as the sale asks more, and
    ///         gives way when the price reaches it.
    function test_autoList_theBorrowersListingStaysUntilThePriceReachesIt() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();
        uint256 ask = 1_000 ether;
        bytes32 own = _ownListing(PREPAY_MODE_FIXED_PRICE, ask, ask, block.timestamp, 0, new FeeLeg[](0));

        vm.expectEmit(true, true, true, true, address(diamond));
        emit NFTPrepayAutoListFacet.NftSaleOrderNotPosted(
            LOAN_ID, NFTPrepayAutoListFacet.NftSaleOrderCurrent.selector
        );
        _list();
        assertEq(_sale().orderHash, own, "the borrower's listing stands");
        assertFalse(_sale().ownOrder);
        assertGt(_sale().price, ask);

        while (_sale().price > ask) skip(10 minutes);
        _list();
        assertTrue(_sale().ownOrder, "the price reached it");
        assertEq(mockExecutor.lastClearedOrderHash(), own, "and it gave way");
    }

    /// @dev A listing that no longer covers what is owed can't sell, so it
    ///      never holds the sale's order back.
    function test_autoList_replacesAListingBelowWhatIsOwed() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();
        _ownListing(PREPAY_MODE_FIXED_PRICE, 1 ether, 1 ether, block.timestamp, 0, new FeeLeg[](0));
        _list();
        assertTrue(_sale().ownOrder);
    }

    function test_autoList_replacesAnExpiredFallingListing() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();
        _ownListing(
            PREPAY_MODE_DUTCH, 900 ether, 800 ether, block.timestamp - 2 days, block.timestamp - 1 hours, new FeeLeg[](0)
        );
        _list();
        assertTrue(_sale().ownOrder);
    }

    /// @notice The fees a listing names (its collection's) follow it onto the
    ///         sale's order, in the same share of the price.
    function test_autoList_keepsTheFeesInTheirShare() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();
        // 5 of 100 on top of what the loan gets, on a listing above the price.
        FeeLeg[] memory legs = new FeeLeg[](1);
        legs[0] = FeeLeg({recipient: makeAddr("creator"), startAmount: 50_000 ether, endAmount: 50_000 ether});
        _ownListing(PREPAY_MODE_FIXED_PRICE, 1_050_000 ether, 1_050_000 ether, block.timestamp, 0, legs);
        _list();
        MockListingExecutorRecorder.RecordedCall memory rc = mockExecutor.recordedCallAt(1);
        uint256 price = _sale().price;
        assertEq(rc.feeLegs.length, 1);
        assertEq(rc.feeLegs[0].recipient, makeAddr("creator"));
        assertApproxEqAbs(rc.feeLegs[0].startAmount, price / 20, 1);
        assertEq(rc.askPrice, price + rc.feeLegs[0].startAmount, "the loan still gets the whole price");
        assertGt(rc.feeLegs[0].startAmount, rc.feeLegs[0].endAmount, "the fee falls with it");
    }

    /// @notice #3205 (#3318 Codex r3 P1): a listing whose borrower position
    ///         moved since it was posted belongs to the former holder, so it is
    ///         cancelled whole and none of its fees is kept.
    function test_autoList_movedPosition_cancelsFormerHoldersListing_keepsNoTerms() public {
        _scaffoldActiveLoan();
        FeeLeg[] memory legs = new FeeLeg[](1);
        legs[0] = FeeLeg({recipient: borrowerHolder, startAmount: 5 ether, endAmount: 5 ether});
        bytes32 old = _ownListing(PREPAY_MODE_FIXED_PRICE, 1_000 ether, 1_000 ether, block.timestamp, 0, legs);
        address transferee = makeAddr("newBorrowerHolder");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(transferee);
        LibTestPositionNFT.move(address(diamond), BORROWER_TOKEN_ID, transferee);
        _warpIntoGrace();

        vm.expectEmit(true, true, true, true, address(diamond));
        emit NFTPrepayAutoListFacet.PrepayListingCanceled(LOAN_ID, keeperCaller, old, 4);
        _list();
        assertEq(mockExecutor.clearCallCount(), 1, "the former listing was cleared");
        assertEq(mockExecutor.lastClearedOrderHash(), old);
        assertTrue(_sale().ownOrder, "the sale's order replaced it");
        assertEq(mockExecutor.recordedCallAt(1).feeLegs.length, 0, "no fee of the former holder survives");
        assertEq(LoanFacet(address(diamond)).getLoanDetails(LOAN_ID).borrower, transferee);
    }

    /// @dev A listing on an executor the platform has moved off is replaced
    ///      by an order on the current one.
    function test_autoList_replacesAListingOnAnOlderExecutor() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();
        _ownListing(PREPAY_MODE_FIXED_PRICE, 1_000 ether, 1_000 ether, block.timestamp, 0, new FeeLeg[](0));
        MockListingExecutorRecorder fresh = new MockListingExecutorRecorder();
        fresh.setSeaport(address(mockSeaport));
        fresh.setApprovedConduit(conduit, true);
        LibTestListingExecutor.bindTo(address(fresh), address(diamond));
        vm.prank(owner);
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(address(fresh));
        LibTestVaultBeacon.sync(address(diamond));
        LibTestVaultBeacon.setConduit(address(diamond), conduit, conduitKey);
        _list();
        assertEq(mockExecutor.clearCallCount(), 1, "cleared on the old one");
        assertEq(fresh.recordCallCount(), 1, "posted on the new one");
        assertTrue(_sale().ownOrder);
    }

    /// @notice Opting out ends the sale's own order and stops the sale; back
    ///         in, the price is where it would have been.
    function test_optOut_duringTheSale_andBack() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();
        _list();
        GraceNftSaleFacet.NftSaleView memory before = _sale();
        vm.prank(borrowerHolder);
        NFTPrepayListingFacet(address(diamond)).optOutOfAutoList(LOAN_ID);
        assertEq(_sale().orderHash, bytes32(0), "its order is gone");
        assertEq(
            _sale().refusal, abi.encodeWithSelector(LibNftSale.AutoListBorrowerOptedOut.selector, LOAN_ID), "stopped"
        );
        skip(3 hours);
        vm.prank(borrowerHolder);
        NFTPrepayListingFacet(address(diamond)).clearAutoListOptOut(LOAN_ID);
        _list();
        assertEq(_sale().startedAt, before.startedAt, "the same sale");
        assertEq(_sale().ran, 3 hours, "at the price for this second");
    }

    // ─── Helpers of the sale ────────────────────────────────────────────

    function _list() internal {
        vm.prank(keeperCaller);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);
    }

    function _sale() internal view returns (GraceNftSaleFacet.NftSaleView memory) {
        return GraceNftSaleFacet(address(diamond)).nftSale(LOAN_ID);
    }

    // ─── 4. Opt-out lifecycle ───────────────────────────────────────────

    function test_cancelPrepayListing_setsOptOutFlagOnlyDuringGrace() public {
        _scaffoldActiveLoan();
        // Post via borrower so there's a live listing to cancel.
        // (Skipped here for brevity — we directly set the orderHash
        // via the mutator since the post path itself is covered by
        // NFTPrepayListingFacetTest.)
        TestMutatorFacet(address(diamond))
            .setPrepayListingOrderHash(LOAN_ID, keccak256("borrower-posted-hash"));
        TestMutatorFacet(address(diamond))
            .setPrepayListingExecutor(LOAN_ID, address(mockExecutor));

        // Cancel OUTSIDE grace (during active loan) → flag stays OFF.
        vm.prank(borrowerHolder);
        NFTPrepayListingFacet(address(diamond)).cancelPrepayListing(LOAN_ID);
        assertFalse(
            NFTPrepayListingFacet(address(diamond))
                .getPrepayListingAutoListOptedOut(LOAN_ID),
            "outside grace: cancel does NOT set opt-out"
        );

        // Re-stage a listing + warp into grace + cancel → flag SET.
        TestMutatorFacet(address(diamond))
            .setPrepayListingOrderHash(LOAN_ID, keccak256("re-posted-hash"));
        TestMutatorFacet(address(diamond))
            .setPrepayListingExecutor(LOAN_ID, address(mockExecutor));
        _warpIntoGrace();
        vm.prank(borrowerHolder);
        NFTPrepayListingFacet(address(diamond)).cancelPrepayListing(LOAN_ID);
        assertTrue(
            NFTPrepayListingFacet(address(diamond))
                .getPrepayListingAutoListOptedOut(LOAN_ID),
            "in grace: cancel SETS the sticky opt-out flag"
        );
    }

    function test_clearAutoListOptOut_revertsForNonHolder() public {
        _scaffoldActiveLoan();
        TestMutatorFacet(address(diamond))
            .setPrepayListingAutoListOptedOut(LOAN_ID, true);

        vm.prank(keeperCaller);
        vm.expectRevert(
            abi.encodeWithSelector(
                NFTPrepayListingFacet.NotPositionHolder.selector,
                LOAN_ID,
                keeperCaller,
                borrowerHolder
            )
        );
        NFTPrepayListingFacet(address(diamond)).clearAutoListOptOut(LOAN_ID);
    }

    function test_clearAutoListOptOut_borrowerClearsFlag() public {
        _scaffoldActiveLoan();
        TestMutatorFacet(address(diamond))
            .setPrepayListingAutoListOptedOut(LOAN_ID, true);

        vm.prank(borrowerHolder);
        NFTPrepayListingFacet(address(diamond)).clearAutoListOptOut(LOAN_ID);
        assertFalse(
            NFTPrepayListingFacet(address(diamond))
                .getPrepayListingAutoListOptedOut(LOAN_ID),
            "clear sets flag to false"
        );
    }

    /// #3182 — the holder may opt out before any listing exists, and the
    /// opt-out is stated by an event.
    function test_optOutOfAutoList_holderSetsFlagAndEmits() public {
        _scaffoldActiveLoan();
        vm.expectEmit(true, true, false, false, address(diamond));
        emit NFTPrepayListingFacet.AutoListOptedOut(LOAN_ID, borrowerHolder);
        vm.prank(borrowerHolder);
        NFTPrepayListingFacet(address(diamond)).optOutOfAutoList(LOAN_ID);
        assertTrue(
            NFTPrepayListingFacet(address(diamond)).getPrepayListingAutoListOptedOut(LOAN_ID),
            "opted out"
        );
    }

    function test_optOutOfAutoList_revertsForNonHolder() public {
        _scaffoldActiveLoan();
        vm.prank(keeperCaller);
        vm.expectRevert(
            abi.encodeWithSelector(
                NFTPrepayListingFacet.NotPositionHolder.selector, LOAN_ID, keeperCaller, borrowerHolder
            )
        );
        NFTPrepayListingFacet(address(diamond)).optOutOfAutoList(LOAN_ID);
    }

    /// #3185 — the Dutch grace margin and the auto-list conduit are readable,
    /// with the margin actually in force and whether the conduit can be used.
    function test_autoListSettings_readable() public {
        (uint256 configured, uint256 effective) =
            NFTPrepayListingFacet(address(diamond)).getPrepayListingDutchGraceMargin();
        assertEq(configured, 3600);
        assertEq(effective, 3600);
        (bytes32 key, bool ready) = NFTPrepayListingFacet(address(diamond)).getPrepayListingAutoListConduit();
        assertEq(key, conduitKey);
        assertTrue(ready, "approved conduit");

        vm.startPrank(owner);
        ConfigFacet(address(diamond)).setPrepayListingDutchGraceMarginSec(0);
        ConfigFacet(address(diamond)).setPrepayListingAutoListConduitKey(bytes32(0));
        vm.stopPrank();
        (configured, effective) = NFTPrepayListingFacet(address(diamond)).getPrepayListingDutchGraceMargin();
        assertEq(configured, 0);
        assertEq(effective, 3600, "unset reads as the protocol default");
        (key, ready) = NFTPrepayListingFacet(address(diamond)).getPrepayListingAutoListConduit();
        assertEq(key, bytes32(0));
        assertFalse(ready, "no key, not ready");
    }

    // ─── 6. Sanctions Tier-1 ────────────────────────────────────────────

    /// @notice §18.10 — caller-sanctioned must revert before any
    ///         loan-shape work runs. Uses the diamond's
    ///         `LibVaipakam.assertRecipientNotBarred(msg.sender)` gate at
    ///         the top of `autoListAtFloorOnGrace`. SetupTest leaves
    ///         no sanctions oracle wired by default; we attach one,
    ///         flag the caller, and assert revert.
    function test_autoList_revertsCallerSanctioned() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();

        // Wire an empty sanctions oracle then flag the caller.
        // MockSanctionsList implements the Chainalysis-style
        // `isSanctioned(address)` shape `LibVaipakam.isSanctionedAddress`
        // reads through.
        address sanctions = address(new MockSanctionsList());
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(sanctions);
        MockSanctionsList(sanctions).setFlagged(keeperCaller, true);

        vm.prank(keeperCaller);
        vm.expectRevert(
            abi.encodeWithSignature("SanctionedAddress(address)", keeperCaller)
        );
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);
    }

    /// @notice A listed borrower side does not stop a sale anyone may start:
    ///         the lender is still to be paid. Its own rest waits at the claim.
    function test_autoList_aListedBorrowerSideDoesNotStopIt() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();
        address sanctions = address(new MockSanctionsList());
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(sanctions);
        MockSanctionsList(sanctions).setFlagged(borrowerHolder, true);
        _list();
        assertTrue(_sale().ownOrder);
    }

    // ─── A confirmed flag is remembered ───────────────────────────────────

    /// @notice The auto-list refuses a sender confirmed listed while the list
    ///         cannot be read, and lists for any other sender.
    /// @custom:spec PLT-065 functional
    function test_autoList_senderConfirmedFlagRemembered() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();
        for (uint8 c; c < LibTestListCase.COUNT; ++c) {
            uint256 snap = vm.snapshotState();
            bool barred = LibTestListCase.put(address(diamond), keeperCaller, LibTestListCase.Case(c));
            if (barred) vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, keeperCaller));
            vm.prank(keeperCaller);
            NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);
            bytes32 posted = NFTPrepayListingFacet(address(diamond)).getPrepayListingOrderHash(LOAN_ID);
            assertEq(posted != bytes32(0), !barred, "listed only when not barred");
            vm.revertToState(snap);
        }
    }
}
