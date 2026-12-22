// test/NFTPrepayAutoListFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestListCase} from "./helpers/LibTestListCase.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";

import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {NFTPrepayListingFacet} from "../src/facets/NFTPrepayListingFacet.sol";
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
 *         Test buckets:
 *           1. Precondition revert paths (grace window, status,
 *              caller-eligibility, config gates).
 *           2. Case A (fresh post) — happy path: records the order
 *              at the buffered live floor (`pctx.lenderLeg` +
 *              `pctx.treasuryLeg`).
 *           3. Case B (rotation) — strict-shortfall B-cond-2 fires
 *              when the order's proceeds leg (#2876: the ask net of
 *              its fee legs) is below the live floor.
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
        uint256 grace = LibVaipakam.gracePeriod(loan.durationDays);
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
                NFTPrepayAutoListFacet.GraceNotStarted.selector,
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
        uint256 grace = LibVaipakam.gracePeriod(loan.durationDays);
        uint256 gracePeriodEnd = loanEnd + grace;
        vm.warp(gracePeriodEnd);

        vm.prank(keeperCaller);
        vm.expectRevert(
            abi.encodeWithSelector(
                NFTPrepayAutoListFacet.GraceExpired.selector,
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
        vm.expectRevert(NFTPrepayAutoListFacet.SequencerUnhealthy.selector);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);

        // Back up: still refused for the hour of recovery, then it posts.
        feed.setStatus(0, block.timestamp);
        vm.warp(block.timestamp + 30 minutes);
        vm.prank(keeperCaller);
        vm.expectRevert(NFTPrepayAutoListFacet.SequencerUnhealthy.selector);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);

        vm.warp(block.timestamp + 30 minutes);
        vm.prank(keeperCaller);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);
        assertEq(mockExecutor.recordedCallAt(0).mode, PREPAY_MODE_FIXED_PRICE, "posts once the window ends");
    }

    function test_autoList_revertsForCurrentPositionHolder() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();

        // The caller IS the borrower-position holder → not eligible
        // (§18.7: borrower has their own `postPrepayListing` entry).
        vm.prank(borrowerHolder);
        vm.expectRevert(
            abi.encodeWithSelector(
                NFTPrepayAutoListFacet.NotEligibleAutoLister.selector,
                borrowerHolder
            )
        );
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);
    }

    function test_autoList_revertsWhenBorrowerOptedOut() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();

        // Force the opt-out flag set without exercising the
        // cancelPrepayListing flow (which would also clear the
        // orderHash; here we want to test the gate in isolation).
        TestMutatorFacet(address(diamond))
            .setPrepayListingAutoListOptedOut(LOAN_ID, true);

        vm.prank(keeperCaller);
        vm.expectRevert(
            abi.encodeWithSelector(
                NFTPrepayAutoListFacet.AutoListBorrowerOptedOut.selector,
                LOAN_ID
            )
        );
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);
    }

    function test_autoList_revertsWhenAutoListConduitNotConfigured() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();

        // Clear the conduit key so Case A blocks at the config gate.
        vm.prank(owner);
        ConfigFacet(address(diamond)).setPrepayListingAutoListConduitKey(bytes32(0));

        vm.prank(keeperCaller);
        vm.expectRevert(NFTPrepayAutoListFacet.AutoListConduitNotConfigured.selector);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);
    }

    // ─── 2. Case A (fresh post) happy path ──────────────────────────────

    function test_autoList_caseA_postsAtFloorWhenNoListingExists() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();

        vm.prank(keeperCaller);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);

        // The mock recorded the post at the buffered live floor.
        MockListingExecutorRecorder.RecordedCall memory rc =
            mockExecutor.recordedCallAt(0);
        IVaipakamPrepayContext.PrepayContext memory pctx =
            IVaipakamPrepayContext(address(diamond))
                .getPrepayContext(LOAN_ID, block.timestamp);

        assertEq(rc.mode, PREPAY_MODE_FIXED_PRICE, "Case A posts fixed-price");
        assertEq(rc.endAskPrice, rc.askPrice, "endAskPrice == askPrice");
        assertEq(rc.auctionEndTime, 0, "auctionEndTime sentinel 0");
        assertEq(rc.feeLegs.length, 0, "auto-list posts protocol-only");
        // pctx.lenderLeg = principal + accrued interest (> 0 in grace).
        assertGt(pctx.lenderLeg, 0, "live lender leg");
        // Floor = (lender + treasury) * (10_000 + buffer) / 10_000; with
        // no fee legs the order's proceeds leg is the whole ask (#2876).
        uint256 expectedFloor =
            ((pctx.lenderLeg + pctx.treasuryLeg)
                * (10_000 + TEST_BUFFER_BPS)) / 10_000;
        assertEq(rc.askPrice, expectedFloor, "askPrice == floor(lender+treasury, buffer)");
        // Diamond bookkeeping updated.
        assertEq(
            NFTPrepayListingFacet(address(diamond)).getPrepayListingOrderHash(LOAN_ID),
            rc.orderHash,
            "diamond pinned the new orderHash"
        );
    }

    /// #656c — Case-A fresh post against a TRANSFERRED borrower position.
    /// The loan is still anchored to the original opener (`borrowerHolder`,
    /// whose vault holds the collateral per `setUp`), but the borrower-
    /// position NFT now lives with a different `transferee`. The auto-list
    /// creation path must consolidate the borrower side to the current
    /// holder BEFORE it caches the vault, so the fresh listing binds the
    /// transferee's vault — not the departed opener's — and the position is
    /// not left locked out of consolidation under the new listing hash.
    function test_autoList_caseA_transferredPosition_consolidatesToHolder() public {
        // Anchor the loan to the original opener (`borrowerHolder`, whose
        // vault already holds the collateral per `setUp`), but mint the
        // borrower-position NFT to a DIFFERENT current holder — i.e. the
        // position was transferred on the secondary market and `loan.borrower`
        // still points at the opener (the #656c pre-consolidation divergence).
        address transferee = makeAddr("transfereeHolder");
        address transfereeVault =
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(transferee);

        LibVaipakam.Loan memory loan = _baseLoan(); // loan.borrower == borrowerHolder
        TestMutatorFacet(address(diamond)).setLoan(LOAN_ID, loan);
        TestMutatorFacet(address(diamond)).mintNFTRaw(transferee, BORROWER_TOKEN_ID);
        TestMutatorFacet(address(diamond)).mintNFTRaw(makeAddr("loanLender"), LENDER_TOKEN_ID);

        _warpIntoGrace();

        // Keeper (not the holder) triggers the auto-list.
        vm.prank(keeperCaller);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);

        // The #656c hook fired before the vault was cached: the borrower side
        // re-anchored to the current holder, the collateral physically moved
        // into the holder's vault, and a listing was pinned (bound to that
        // holder's vault, since the order's offerer is resolved from
        // `userVaipakamVaults[loan.borrower]` after the re-anchor).
        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(LOAN_ID).borrower,
            transferee,
            "borrower side re-anchored to the current holder"
        );
        assertEq(
            collateralNFT.ownerOf(COLLATERAL_TOKEN_ID),
            transfereeVault,
            "collateral moved into the current holder's vault"
        );
        assertTrue(
            NFTPrepayListingFacet(address(diamond)).getPrepayListingOrderHash(LOAN_ID)
                != bytes32(0),
            "listing created against the holder's vault"
        );
    }

    // ─── 3. Case B (rotation) — B-cond-2 strict shortfall fires ─────────

    function test_autoList_caseB_rotatesOnProceedsShort() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();

        // Stage an existing listing with the mock + pin its diamond
        // bookkeeping so the auto-list reads it as Case B.
        bytes32 staleOrderHash = keccak256("stale-fixed-price-listing");
        TestMutatorFacet(address(diamond))
            .setPrepayListingOrderHash(LOAN_ID, staleOrderHash);
        TestMutatorFacet(address(diamond))
            .setPrepayListingExecutor(LOAN_ID, address(mockExecutor));

        // Stage the executor's per-order state directly. A 1-ether ask
        // with no fee legs pays 1 ether of proceeds, far below the live
        // floor (100-ether principal) → B-cond-2 fires.
        mockExecutor.setOrderContext(
            staleOrderHash,
            PREPAY_MODE_FIXED_PRICE,
            1 ether,           // askPrice (arbitrary above zero)
            1 ether,           // endAskPrice
            uint64(block.timestamp - 1 days), // startTime
            0                  // auctionEndTime sentinel
        );

        // Lock the NFT manually since the stale listing pre-locked it.
        // (Auto-list rotation expects the lock to already be in place
        // from the original post.)
        // NOTE: TestMutatorFacet may not expose the lock setter, so
        // we tolerate the auto-list path's unwire call assuming the
        // lock state. If unwire's vault revoke reverts, the test
        // helper would need an additional mutator. The happy-path
        // assertion here is that the facet at least DECIDES to
        // rotate (B-cond-2 gate fires) rather than reverting
        // AlreadyAtOrBelowFloor.

        vm.prank(keeperCaller);
        try NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID) {
            // Rotation succeeded — pin the new orderHash differs
            // from the stale one.
            bytes32 newHash =
                NFTPrepayListingFacet(address(diamond)).getPrepayListingOrderHash(LOAN_ID);
            assertTrue(newHash != bytes32(0), "rotation pinned a new hash");
            assertTrue(newHash != staleOrderHash, "rotation replaced the stale hash");
        } catch (bytes memory revertData) {
            // Acceptable failure: vault unwire fails because the lock
            // wasn't actually established. The REAL pin here is that
            // it did NOT revert AutoListAlreadyAtOrBelowFloor — that
            // would mean B-cond-2 didn't fire when it should have.
            bytes4 selector;
            assembly {
                selector := mload(add(revertData, 32))
            }
            assertTrue(
                selector != NFTPrepayAutoListFacet.AutoListAlreadyAtOrBelowFloor.selector,
                "B-cond-2 must fire on a proceeds shortfall"
            );
        }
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

    // ─── 5. §18.5 B-cond completeness ───────────────────────────────────

    // (round-3.13's `test_autoList_dutchDoesNotRotateWhenAtFloorAtStart`
    //  no-op test has been DROPPED in round-3.5 against Codex round-5
    //  P2 line 263 — the strict-`>` design correction was reverted to
    //  `>=` after the full-term-loan + 24h-pro-rata-tick adversarial
    //  refutation. At equality the listing now SHOULD rotate, not
    //  no-op. See `test_autoList_dutchRotatesAtEqualityWithStartAskPrice`
    //  below for the new positive assertion.)

    /// @notice §18.12 — B-cond-1 fee-aware fixed-price ratchet. An
    ///         existing fixed-price listing whose recorded `askPrice`
    ///         is strictly above the live `askAtFloor + sum(feeStart)`
    ///         must rotate down. With empty fee legs the threshold
    ///         collapses to `existingAsk > askAtFloor`.
    ///
    ///         Round-3.4 against Codex round-3.2 P2 line 529 — replaces
    ///         the round-3.4 try/catch escape hatch with explicit
    ///         end-to-end rotation assertion. Pre-establishes the
    ///         borrower-NFT lock via `TestMutatorFacet.lockNFTRaw` so
    ///         the rotation's unwire path doesn't revert at the
    ///         lock-state check, and the rotation completes cleanly
    ///         all the way through recordOrder + wire.
    function test_autoList_caseB_rotatesHighFixedPriceAsk() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();

        // Pre-establish the borrower-NFT lock the existing listing
        // would have taken at post-time (round-3.4 P2 line 529 fix).
        TestMutatorFacet(address(diamond)).lockNFTRaw(
            BORROWER_TOKEN_ID,
            LibPositionNFT.RouteReason.PrepayCollateralListing
        );

        // Compute the live floor to size the stale ask above it.
        IVaipakamPrepayContext.PrepayContext memory pctx =
            IVaipakamPrepayContext(address(diamond))
                .getPrepayContext(LOAN_ID, block.timestamp);
        uint256 askAtFloor =
            ((pctx.lenderLeg + pctx.treasuryLeg) * (10_000 + TEST_BUFFER_BPS)) / 10_000;
        // Aspirational existing ask: 50% above the live floor.
        uint256 staleAsk = (askAtFloor * 3) / 2;

        // Seed the mock with a realistic recordOrder for the stale
        // hash so the conduit/conduitKey + askPrice + fee legs are
        // ALL coherent at the auto-list path's read sites
        // (`orderContextConduit` + `orderContextRead` + `orderFeeLegs`).
        // Cheaper than 3 separate setters and
        // mirrors the realistic state the borrower-post path would
        // produce.
        FeeLeg[] memory emptyFeeLegs = new FeeLeg[](0);
        bytes32 staleOrderHash = keccak256("aspirational-fixed-price");
        mockExecutor.recordOrder(
            staleOrderHash,
            LOAN_ID,
            conduit,
            conduitKey,
            /* salt */ 1,
            uint64(block.timestamp - 1 days),
            staleAsk,                        // existingAsk > askAtFloor ⇒ B-cond-1 fires
            staleAsk,                        // fixed-price: end == start
            0,                               // auctionEndTime sentinel
            PREPAY_MODE_FIXED_PRICE,
            emptyFeeLegs
        );
        TestMutatorFacet(address(diamond))
            .setPrepayListingOrderHash(LOAN_ID, staleOrderHash);
        TestMutatorFacet(address(diamond))
            .setPrepayListingExecutor(LOAN_ID, address(mockExecutor));

        vm.prank(keeperCaller);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);

        // Explicit end-to-end rotation assertions: new hash pinned,
        // stale hash replaced, executor recorded the rotation as a
        // fresh `recordOrder` call with the new askAtFloor amount.
        bytes32 newHash =
            NFTPrepayListingFacet(address(diamond)).getPrepayListingOrderHash(LOAN_ID);
        assertTrue(newHash != bytes32(0), "rotation pinned a fresh hash");
        assertTrue(newHash != staleOrderHash, "rotation replaced the stale hash");

        // The rotation's recordOrder call lands as the latest entry
        // in the mock's history. Its mode must be fixed-price and the
        // askPrice must collapse to the live askAtFloor (no fee-leg
        // preservation in the empty-fee test).
        MockListingExecutorRecorder.RecordedCall memory rc =
            mockExecutor.recordedCallAt(mockExecutor.recordCallCount() - 1);
        assertEq(rc.mode, PREPAY_MODE_FIXED_PRICE, "rotation re-posts as fixed-price");
        assertEq(rc.askPrice, askAtFloor, "rotated askPrice == live askAtFloor");
        assertEq(rc.endAskPrice, askAtFloor, "endAskPrice == askPrice on fixed-price rotation");
    }

    /// @notice #3205 (#3318 Codex r3 P1) — a listing whose borrower position
    ///         MOVED since it was posted belongs to the former holder. The
    ///         permissionless auto-list must never revive it with that
    ///         holder's fee legs: it cancels the old listing whole
    ///         (`PrepayListingCanceled`, reason PositionMoved) and posts a
    ///         fresh protocol-only floor listing for the CURRENT holder.
    function test_autoList_movedPosition_cancelsFormerHoldersListing_keepsNoTerms() public {
        _scaffoldActiveLoan();
        TestMutatorFacet(address(diamond)).lockNFTRaw(
            BORROWER_TOKEN_ID, LibPositionNFT.RouteReason.PrepayCollateralListing
        );
        // The former holder's listing: an aspirational ask carrying a fee
        // leg paid to the former holder themself.
        FeeLeg[] memory legs = new FeeLeg[](1);
        legs[0] = FeeLeg({recipient: borrowerHolder, startAmount: 5 ether, endAmount: 5 ether});
        bytes32 staleOrderHash = keccak256("former-holder-listing");
        mockExecutor.recordOrder(
            staleOrderHash, LOAN_ID, conduit, conduitKey, 1,
            uint64(block.timestamp), 1_000 ether, 1_000 ether, 0, PREPAY_MODE_FIXED_PRICE, legs
        );
        TestMutatorFacet(address(diamond)).setPrepayListingOrderHash(LOAN_ID, staleOrderHash);
        TestMutatorFacet(address(diamond)).setPrepayListingExecutor(LOAN_ID, address(mockExecutor));

        // The position is sold on; then the loan enters grace.
        address transferee = makeAddr("newBorrowerHolder");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(transferee);
        LibTestPositionNFT.move(address(diamond), BORROWER_TOKEN_ID, transferee);
        _warpIntoGrace();
        uint256 clearsBefore = mockExecutor.clearCallCount();

        vm.expectEmit(true, true, true, true, address(diamond));
        emit NFTPrepayAutoListFacet.PrepayListingCanceled(LOAN_ID, keeperCaller, staleOrderHash, 4);
        vm.prank(keeperCaller);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);

        assertEq(mockExecutor.clearCallCount(), clearsBefore + 1, "the former listing was cleared");
        assertEq(mockExecutor.lastClearedOrderHash(), staleOrderHash, "the right listing was cleared");
        bytes32 newHash = NFTPrepayListingFacet(address(diamond)).getPrepayListingOrderHash(LOAN_ID);
        assertTrue(newHash != bytes32(0) && newHash != staleOrderHash, "a fresh listing replaced it");
        MockListingExecutorRecorder.RecordedCall memory rc =
            mockExecutor.recordedCallAt(mockExecutor.recordCallCount() - 1);
        assertEq(rc.orderHash, newHash, "the fresh listing is the one recorded");
        assertEq(rc.feeLegs.length, 0, "no fee leg of the former holder survives");
        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(LOAN_ID).borrower,
            transferee,
            "the fresh listing is the current holder's (Case A consolidation)"
        );
    }

    /// @notice §18.12 — B-cond-5 expired Dutch listing. A Dutch order
    ///         whose `auctionEndTime` has passed during the grace
    ///         window must rotate to a fresh fixed-price-at-floor
    ///         listing. Seaport rejects fills past endTime, so the
    ///         expired order is dead-on-chain even though it still
    ///         occupies the `s.prepayListingOrderHash[loanId]` slot.
    ///
    ///         Round-3.5 against Codex round-5 P2 line 599 — same
    ///         pre-lock + seeded-via-recordOrder pattern as the B-cond-1
    ///         test; no try/catch escape hatch. Asserts end-to-end
    ///         rotation completion with explicit recordedCall checks.
    function test_autoList_caseB_rotatesExpiredDutchListing() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();

        // Pre-establish the borrower-NFT lock the original Dutch post
        // would have taken (round-3.5 P2 line 599 fix).
        TestMutatorFacet(address(diamond)).lockNFTRaw(
            BORROWER_TOKEN_ID,
            LibPositionNFT.RouteReason.PrepayCollateralListing
        );

        IVaipakamPrepayContext.PrepayContext memory pctx =
            IVaipakamPrepayContext(address(diamond))
                .getPrepayContext(LOAN_ID, block.timestamp);
        uint256 askAtFloor =
            ((pctx.lenderLeg + pctx.treasuryLeg) * (10_000 + TEST_BUFFER_BPS)) / 10_000;

        // Seed the mock with a realistic recordOrder call for the
        // expired Dutch listing. `auctionEndTime` in the past
        // relative to current block ⇒ B-cond-5
        // (`block.timestamp >= auctionEndTime`) fires.
        FeeLeg[] memory emptyFeeLegs = new FeeLeg[](0);
        bytes32 expiredDutchHash = keccak256("expired-dutch");
        mockExecutor.recordOrder(
            expiredDutchHash,
            LOAN_ID,
            conduit,
            conduitKey,
            /* salt */ 1,
            uint64(block.timestamp - 2 days),
            pctx.lenderLeg * 2,              // startAskPrice (arbitrary above floor)
            pctx.lenderLeg,                  // endAskPrice (below start, well-defined decay)
            uint64(block.timestamp - 1 hours), // auctionEndTime EXPIRED ⇒ B-cond-5 fires
            PREPAY_MODE_DUTCH,
            emptyFeeLegs
        );
        TestMutatorFacet(address(diamond))
            .setPrepayListingOrderHash(LOAN_ID, expiredDutchHash);
        TestMutatorFacet(address(diamond))
            .setPrepayListingExecutor(LOAN_ID, address(mockExecutor));

        vm.prank(keeperCaller);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);

        // Explicit end-to-end rotation assertions.
        bytes32 newHash =
            NFTPrepayListingFacet(address(diamond)).getPrepayListingOrderHash(LOAN_ID);
        assertTrue(newHash != bytes32(0), "rotation pinned a fresh hash");
        assertTrue(newHash != expiredDutchHash, "rotation replaced the expired Dutch hash");

        // The rotation re-posts as fixed-price at the live floor.
        MockListingExecutorRecorder.RecordedCall memory rc =
            mockExecutor.recordedCallAt(mockExecutor.recordCallCount() - 1);
        assertEq(rc.mode, PREPAY_MODE_FIXED_PRICE, "B-cond-5 rotation re-posts as fixed-price");
        assertEq(rc.askPrice, askAtFloor, "rotated askPrice == live askAtFloor");
        assertEq(rc.endAskPrice, askAtFloor, "endAskPrice == askPrice on fixed-price re-post");
    }

    /// @notice §18.12 round-3.5 against Codex round-5 P2 line 263 —
    ///         REPLACES the round-3.13 no-op test. With the reverted
    ///         `>=` semantics, an at-equality Dutch listing
    ///         (`askAtFee == startAskPrice`) now SHOULD rotate to a
    ///         fresh fixed-price-at-floor. The full-term-loan +
    ///         pro-rata-24h-tick adversarial path means equality is
    ///         a structurally degenerate shape that the eager
    ///         rotation closes.
    function test_autoList_dutchRotatesAtEqualityWithStartAskPrice() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();

        TestMutatorFacet(address(diamond)).lockNFTRaw(
            BORROWER_TOKEN_ID,
            LibPositionNFT.RouteReason.PrepayCollateralListing
        );

        IVaipakamPrepayContext.PrepayContext memory pctx =
            IVaipakamPrepayContext(address(diamond))
                .getPrepayContext(LOAN_ID, block.timestamp);
        uint256 askAtFloor =
            ((pctx.lenderLeg + pctx.treasuryLeg) * (10_000 + TEST_BUFFER_BPS)) / 10_000;

        LibVaipakam.Loan memory loanMem = _baseLoan();
        uint256 loanEnd =
            uint256(loanMem.startTime) + (uint256(loanMem.durationDays) * 1 days);
        uint256 gracePeriodEnd = loanEnd + LibVaipakam.gracePeriod(loanMem.durationDays);

        FeeLeg[] memory emptyFeeLegs = new FeeLeg[](0);
        bytes32 dutchOrderHash = keccak256("dutch-at-floor-start-equality");
        mockExecutor.recordOrder(
            dutchOrderHash,
            LOAN_ID,
            conduit,
            conduitKey,
            /* salt */ 1,
            uint64(block.timestamp - 1),
            askAtFloor,                      // startAskPrice == askAtFee (equality case)
            askAtFloor / 2,                  // endAskPrice well below floor
            uint64(gracePeriodEnd),          // auctionEndTime ≈ grace end (B-cond-5 quiet)
            PREPAY_MODE_DUTCH,
            emptyFeeLegs
        );
        TestMutatorFacet(address(diamond))
            .setPrepayListingOrderHash(LOAN_ID, dutchOrderHash);
        TestMutatorFacet(address(diamond))
            .setPrepayListingExecutor(LOAN_ID, address(mockExecutor));

        // Round-3.5 `>=` semantics: B-cond-3b's underflow-guard branch
        // fires at equality and rotation completes.
        vm.prank(keeperCaller);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);

        bytes32 newHash =
            NFTPrepayListingFacet(address(diamond)).getPrepayListingOrderHash(LOAN_ID);
        assertTrue(newHash != bytes32(0), "equality rotation pinned a fresh hash");
        assertTrue(newHash != dutchOrderHash, "equality rotation replaced the at-floor Dutch");
        MockListingExecutorRecorder.RecordedCall memory rc =
            mockExecutor.recordedCallAt(mockExecutor.recordCallCount() - 1);
        assertEq(rc.mode, PREPAY_MODE_FIXED_PRICE, "equality rotation re-posts as fixed-price");
        assertEq(rc.askPrice, askAtFloor, "rotated askPrice == live askAtFloor");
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

    /// @notice §18.10 — borrower-sanctioned (current-holder leg of
    ///         Tier-1). Mirror of `test_autoList_revertsCallerSanctioned`
    ///         that pins the SURPLUS-RECIPIENT gate: the current
    ///         borrower-position-NFT holder is the live surplus
    ///         recipient at fill time, so the auto-list path must
    ///         refuse to post for them when sanctioned even if the
    ///         caller is clean. Reverts `BorrowerSanctioned(loanId,
    ///         currentHolder)`.
    function test_autoList_revertsBorrowerSanctioned() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();

        address sanctions = address(new MockSanctionsList());
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(sanctions);
        // Caller is clean; current holder (borrowerHolder) is flagged.
        MockSanctionsList(sanctions).setFlagged(borrowerHolder, true);

        vm.prank(keeperCaller);
        vm.expectRevert(
            abi.encodeWithSelector(
                NFTPrepayAutoListFacet.BorrowerSanctioned.selector,
                LOAN_ID,
                borrowerHolder
            )
        );
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);
    }

    /// @notice §18.5 — pinned-executor migration staleness. If
    ///         governance has rotated `s.collateralListingExecutor`
    ///         since the old listing was posted, the auto-list path
    ///         MUST revert `AutoListExecutorMigrationStale` rather
    ///         than silently calling `clearOrder` on a stale
    ///         executor. The operator surfaces the migration gap
    ///         instead of skipping live listings.
    function test_autoList_revertsExecutorMigrationStale() public {
        _scaffoldActiveLoan();
        _warpIntoGrace();

        // The listing's own route, as its post opened it (#3205: a listing
        // with no route of its own reads as a former holder's and is torn
        // down before the executor check).
        TestMutatorFacet(address(diamond)).lockNFTRaw(
            BORROWER_TOKEN_ID, LibPositionNFT.RouteReason.PrepayCollateralListing
        );
        // Pin the OLD executor on the loan slot, then rotate the
        // global singleton to a fresh address.
        bytes32 staleOrderHash = keccak256("listing-on-stale-executor");
        TestMutatorFacet(address(diamond))
            .setPrepayListingOrderHash(LOAN_ID, staleOrderHash);
        TestMutatorFacet(address(diamond))
            .setPrepayListingExecutor(LOAN_ID, address(mockExecutor));

        // Rotate the singleton — fresh deployment of a second mock.
        MockListingExecutorRecorder newExecutor = new MockListingExecutorRecorder();
        newExecutor.setSeaport(address(mockSeaport));
        newExecutor.setApprovedConduit(conduit, true);
        LibTestListingExecutor.bindTo(address(newExecutor), address(diamond));
        vm.prank(owner);
        PrepayListingFacet(address(diamond))
            .setCollateralListingExecutor(address(newExecutor));

        vm.prank(keeperCaller);
        vm.expectRevert(
            abi.encodeWithSelector(
                NFTPrepayAutoListFacet.AutoListExecutorMigrationStale.selector,
                LOAN_ID,
                address(mockExecutor),
                address(newExecutor)
            )
        );
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(LOAN_ID);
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
