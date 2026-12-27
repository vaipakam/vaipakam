// test/OfferParallelSaleFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {OfferParallelSaleFacet} from "../src/facets/OfferParallelSaleFacet.sol";
import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {OfferMutateFacet} from "../src/facets/OfferMutateFacet.sol";
import {PrepayListingFacet} from "../src/facets/PrepayListingFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {MockListingExecutorRecorder} from "./mocks/MockListingExecutorRecorder.sol";
import {MockRentableNFT721} from "./mocks/MockRentableNFT721.sol";
import {MockSeaport} from "./mocks/MockSeaport.sol";
import {MockConduitController} from "./mocks/MockConduitController.sol";
import {FeeLeg} from "../src/seaport/PrepayTypes.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {LibTestListingExecutor} from "./helpers/LibTestListingExecutor.sol";

/**
 * @notice T-086 Round-8 (#358) §19.9 — facet-level integration tests for
 *         `OfferParallelSaleFacet` (borrow-OR-sell parallel-sale entry +
 *         non-destructive unwind).
 *
 *         Test buckets:
 *           1. postParallelSaleListing happy path — records orderHash +
 *              executor + Offer struct mirror.
 *           2. Precondition revert paths (creator gate, opt-in gate,
 *              already-listed gate, terminal-state gate, floor gate).
 *           3. releaseParallelSaleLock — clears the 5 mirror slots +
 *              idempotent on no-binding offer.
 *           4. OfferMutateFacet parallel-sale lock — blocks mutators
 *              when binding live.
 *
 *         Uses the same `MockListingExecutorRecorder` + `MockSeaport` +
 *         `MockConduitController` triad as the §18 AutoList tests so
 *         the executor↔diamond surface stays harness-consistent across
 *         the two parallel-sale facets.
 */
contract OfferParallelSaleFacetTest is SetupTest {
    MockListingExecutorRecorder internal mockExecutor;
    MockRentableNFT721 internal collateralNFT;
    MockSeaport internal mockSeaport;
    MockConduitController internal mockConduitController;

    address internal borrowerHolder;
    address internal nonCreator;
    address internal conduit;
    address internal principalAsset;
    bytes32 internal conduitKey;
    address internal borrowerVaultAddr;

    uint256 internal constant OFFER_ID = 7_777;
    /// @dev #3744 — the offer's own position token; its holder acts on it.
    uint256 internal constant OFFER_TOKEN_ID = 977_777;
    uint256 internal constant COLLATERAL_TOKEN_ID = 42;
    uint256 internal constant PRINCIPAL_AMOUNT = 100 ether;
    uint256 internal constant DURATION_DAYS = 30;
    uint256 internal constant INTEREST_RATE_BPS = 1_200; // 12%
    uint16 internal constant TEST_BUFFER_BPS = 200; // 2 %

    // #2740 pre-loan floor = (principal + interest over term + grace at the
    // offer's rate + late fee at the grace boundary) × (1 + buffer). For this
    // 30-day offer (3-day grace): (100 + 1.0849 + 2.5) × 1.02 ≈ 105.657 ether.
    uint256 internal constant EXPECTED_FLOOR_LO_BOUND = 102 ether;
    uint256 internal constant SAFE_ASK = 108 ether;
    uint256 internal constant SUB_FLOOR_ASK = 101 ether;

    function setUp() public {
        setupHelper();
        mockExecutor = new MockListingExecutorRecorder();
        collateralNFT = new MockRentableNFT721();
        mockConduitController = new MockConduitController();
        mockSeaport = new MockSeaport(address(mockConduitController));
        mockExecutor.setSeaport(address(mockSeaport));

        borrowerHolder = makeAddr("borrowerHolder");
        nonCreator = makeAddr("nonCreator");
        conduit = makeAddr("seaportConduitMock");
        conduitKey = keccak256("parallel-sale-test-conduit-key");
        principalAsset = makeAddr("usdcMock");
        mockConduitController.register(conduitKey, conduit);

        borrowerVaultAddr =
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrowerHolder);

        // Codex P1 round-1 #2 fix added a vault-side
        // `setCollateralOperatorApproval` call in
        // `postParallelSaleListing` — the vault now needs to actually
        // own the NFT for the approval to succeed. Mint + transfer to
        // the vault here so the happy-path tests reach that call.
        collateralNFT.mint(borrowerHolder, COLLATERAL_TOKEN_ID);
        vm.prank(borrowerHolder);
        collateralNFT.transferFrom(borrowerHolder, borrowerVaultAddr, COLLATERAL_TOKEN_ID);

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
        // Codex round-2 P1 #3 fix added a `cfgPrepayListingEnabled`
        // gate to `postParallelSaleListing` — enable the master switch
        // here so the happy-path tests reach the floor / record steps.
        ConfigFacet(address(diamond))
            .setPrepayListingEnabled(true);
        vm.stopPrank();
    }

    // ─── Scaffolding helpers ────────────────────────────────────────────

    /// @dev Build a parallel-sale-ready Offer struct. Sets every field
    ///      the facet's validation needs; the borrower opts into parallel-
    ///      sale by default (overridden by `_scaffoldOptOut` for the
    ///      ParallelSaleNotEnabled test).
    function _baseOffer() internal view returns (LibVaipakam.Offer memory o) {
        o.id = OFFER_ID;
        o.creator = borrowerHolder;
        o.positionTokenId = OFFER_TOKEN_ID;
        o.offerType = LibVaipakam.OfferType.Borrower;
        o.assetType = LibVaipakam.AssetType.ERC20;
        o.collateralAssetType = LibVaipakam.AssetType.ERC721;
        o.lendingAsset = principalAsset;
        o.amount = PRINCIPAL_AMOUNT;
        o.interestRateBps = INTEREST_RATE_BPS;
        o.collateralAsset = address(collateralNFT);
        o.collateralTokenId = COLLATERAL_TOKEN_ID;
        o.quantity = 1; // ERC721 — principal-side qty (unused for ERC20 principal)
        // Codex round-2 P1 #2 fix routes the parallel-sale path through
        // `offer.collateralQuantity` (NOT `offer.quantity`); set both
        // to 1 for the ERC721 happy path so the new pin matches the
        // executor's expected value.
        o.collateralQuantity = 1;
        o.durationDays = DURATION_DAYS;
        o.allowsParallelSale = true;
        o.expiresAt = uint64(block.timestamp + 7 days);
        // Codex round-4 P1 #2 fix added a `fillMode != Partial` gate
        // on postParallelSaleListing. Default-initialized enum value
        // is 0 (= Partial); set to Aon (all-or-nothing) here so the
        // happy-path tests reach the floor + record steps.
        o.fillMode = LibVaipakam.FillMode.Aon;
    }

    function _scaffoldOffer(LibVaipakam.Offer memory o) internal {
        TestMutatorFacet(address(diamond)).setOffer(OFFER_ID, o);
        // #3744 — the offer's token, held by its creator, as a posted offer's is.
        // A re-scaffold finds it minted already.
        try TestMutatorFacet(address(diamond)).mintNFTRaw(o.creator, OFFER_TOKEN_ID) {} catch {}
    }

    function _scaffoldDefaultOffer() internal {
        _scaffoldOffer(_baseOffer());
    }

    function _emptyFeeLegs() internal pure returns (FeeLeg[] memory) {
        return new FeeLeg[](0);
    }

    // ─── 1. Happy path ──────────────────────────────────────────────────

    function test_postParallelSaleListing_happyPath_writesAllMirrorSlots() public {
        _scaffoldDefaultOffer();

        vm.prank(borrowerHolder);
        bytes32 orderHash = OfferParallelSaleFacet(address(diamond))
            .postParallelSaleListing(
                uint96(OFFER_ID), SAFE_ASK, conduitKey, _emptyFeeLegs()
            );

        // Sanity — orderHash is non-zero.
        assertTrue(orderHash != bytes32(0), "orderHash MUST be non-zero");

        // Mock executor recorded the post.
        assertEq(
            mockExecutor.recordOfferOrderCallCount(),
            1,
            "executor.recordOfferOrder MUST fire once"
        );
        MockListingExecutorRecorder.RecordOfferOrderCall memory call =
            mockExecutor.recordedOfferOrderAt(0);
        assertEq(call.orderHash, orderHash, "executor orderHash mismatch");
        assertEq(call.ctx.offerId, uint96(OFFER_ID), "executor offerId mismatch");
        assertEq(call.ctx.askPrice, uint192(SAFE_ASK), "executor askPrice mismatch");
        assertEq(
            call.ctx.borrowerVault, borrowerVaultAddr,
            "executor borrowerVault mismatch"
        );
        assertEq(
            call.ctx.collateralAsset, address(collateralNFT),
            "executor collateralAsset mismatch"
        );
    }

    /// #3744 — a pre-loan sale's proceeds land as FREE balance in the
    /// holder's vault: the depository ledger rises with the tracked balance,
    /// so the holder can withdraw them (the only exit).
    function test_preLoanSaleProceeds_creditTheHoldersFreeBalance() public {
        _scaffoldDefaultOffer();
        address executor = makeAddr("offerSaleExecutor");
        TestMutatorFacet(address(diamond)).setOfferPrepayListingExecutorRaw(uint96(OFFER_ID), executor);
        uint256 proceeds = 3 ether;
        ERC20Mock(mockERC20).mint(address(diamond), proceeds);
        uint256 before = VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrowerHolder, mockERC20, 0);

        vm.prank(executor);
        PrepayListingFacet(address(diamond)).recordOfferSaleProceeds(uint96(OFFER_ID), mockERC20, proceeds);

        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrowerHolder, mockERC20, 0) - before,
            proceeds,
            "proceeds are the holder's free balance"
        );
        assertEq(IERC20(mockERC20).balanceOf(borrowerVaultAddr), proceeds, "proceeds in the holder's vault");
    }

    // ─── 2. Precondition revert paths ───────────────────────────────────

    function test_postParallelSaleListing_revertsForNonCreator() public {
        _scaffoldDefaultOffer();

        vm.prank(nonCreator);
        vm.expectRevert(IVaipakamErrors.NotOfferHolder.selector);
        OfferParallelSaleFacet(address(diamond)).postParallelSaleListing(
            uint96(OFFER_ID), SAFE_ASK, conduitKey, _emptyFeeLegs()
        );
    }

    function test_postParallelSaleListing_revertsWhenOptInFalse() public {
        LibVaipakam.Offer memory o = _baseOffer();
        o.allowsParallelSale = false;
        _scaffoldOffer(o);

        vm.prank(borrowerHolder);
        vm.expectRevert(
            abi.encodeWithSelector(
                OfferParallelSaleFacet.ParallelSaleNotEnabled.selector,
                uint96(OFFER_ID)
            )
        );
        OfferParallelSaleFacet(address(diamond)).postParallelSaleListing(
            uint96(OFFER_ID), SAFE_ASK, conduitKey, _emptyFeeLegs()
        );
    }

    /// @notice #2740 — the pre-loan floor hedges what the live floor can reach
    ///         before the grace boundary: interest over term + grace plus the
    ///         late fee at the boundary, with no treasury charge on top.
    function test_2740_preLoanFloorHedgesInterestAndLateFeeNotATreasuryAddend() public {
        _scaffoldDefaultOffer();
        uint256 graceDays = 3; // the default bucket for a 30-day loan
        uint256 interest = (PRINCIPAL_AMOUNT * INTEREST_RATE_BPS * (DURATION_DAYS + graceDays)) / (365 * 10_000);
        uint256 lateFee = (PRINCIPAL_AMOUNT * (100 + 50 * graceDays)) / 10_000;
        uint256 expectedMinAsk =
            ((PRINCIPAL_AMOUNT + interest + lateFee) * (10_000 + TEST_BUFFER_BPS)) / 10_000;

        vm.prank(borrowerHolder);
        vm.expectRevert(
            abi.encodeWithSelector(
                OfferParallelSaleFacet.AskBelowPreLoanFloor.selector,
                uint96(OFFER_ID),
                expectedMinAsk - 1,
                expectedMinAsk
            )
        );
        OfferParallelSaleFacet(address(diamond)).postParallelSaleListing(
            uint96(OFFER_ID), expectedMinAsk - 1, conduitKey, _emptyFeeLegs()
        );
    }

    function test_postParallelSaleListing_revertsWhenAskBelowFloor() public {
        _scaffoldDefaultOffer();

        vm.prank(borrowerHolder);
        // Don't pin the exact minAsk; just confirm AskBelowPreLoanFloor
        // fires for a sub-floor ask. The §19.3 floor math has 4
        // multiplicative inputs (principal, rate, buffer, duration);
        // exhaustively pinning is brittle.
        vm.expectRevert(); // selector match would over-pin
        OfferParallelSaleFacet(address(diamond)).postParallelSaleListing(
            uint96(OFFER_ID), SUB_FLOOR_ASK, conduitKey, _emptyFeeLegs()
        );
    }

    function test_postParallelSaleListing_revertsOnSecondPost() public {
        _scaffoldDefaultOffer();

        vm.prank(borrowerHolder);
        OfferParallelSaleFacet(address(diamond)).postParallelSaleListing(
            uint96(OFFER_ID), SAFE_ASK, conduitKey, _emptyFeeLegs()
        );

        // Second post on the same offer must revert.
        vm.prank(borrowerHolder);
        vm.expectRevert(); // ParallelSaleListingAlreadyPosted with orderHash; selector match
        OfferParallelSaleFacet(address(diamond)).postParallelSaleListing(
            uint96(OFFER_ID), SAFE_ASK, conduitKey, _emptyFeeLegs()
        );
    }

    function test_postParallelSaleListing_revertsForAcceptedOffer() public {
        LibVaipakam.Offer memory o = _baseOffer();
        o.accepted = true;
        _scaffoldOffer(o);

        vm.prank(borrowerHolder);
        vm.expectRevert(
            abi.encodeWithSelector(
                OfferParallelSaleFacet.OfferTerminal.selector,
                uint96(OFFER_ID)
            )
        );
        OfferParallelSaleFacet(address(diamond)).postParallelSaleListing(
            uint96(OFFER_ID), SAFE_ASK, conduitKey, _emptyFeeLegs()
        );
    }

    function test_postParallelSaleListing_revertsForERC20Collateral() public {
        LibVaipakam.Offer memory o = _baseOffer();
        o.collateralAssetType = LibVaipakam.AssetType.ERC20;
        _scaffoldOffer(o);

        vm.prank(borrowerHolder);
        vm.expectRevert(
            abi.encodeWithSelector(
                OfferParallelSaleFacet.UnsupportedCollateralForParallelSale.selector,
                LibVaipakam.AssetType.ERC20
            )
        );
        OfferParallelSaleFacet(address(diamond)).postParallelSaleListing(
            uint96(OFFER_ID), SAFE_ASK, conduitKey, _emptyFeeLegs()
        );
    }

    // ─── 3. releaseParallelSaleLock ─────────────────────────────────────

    function test_releaseParallelSaleLock_clearsBindingAfterPost() public {
        _scaffoldDefaultOffer();

        vm.prank(borrowerHolder);
        bytes32 orderHash = OfferParallelSaleFacet(address(diamond))
            .postParallelSaleListing(
                uint96(OFFER_ID), SAFE_ASK, conduitKey, _emptyFeeLegs()
            );
        assertTrue(orderHash != bytes32(0), "post failed");

        // Borrower releases — non-destructive (offer survives).
        vm.prank(borrowerHolder);
        OfferParallelSaleFacet(address(diamond)).releaseParallelSaleLock(uint96(OFFER_ID));

        // Mock executor recorded the clear.
        bytes32[] memory clears;
        // The mock exposes clearOfferOrderCalls as a public array;
        // assert by length lookup.
        // (At least one clear; idempotency tested below.)
        assertEq(
            mockExecutor.clearOfferOrderCalls(0),
            orderHash,
            "executor.clearOfferOrder MUST receive the posted orderHash"
        );
        // Quiet the unused warning.
        clears;
    }

    function test_releaseParallelSaleLock_idempotentWithNoBinding() public {
        _scaffoldDefaultOffer();

        // No post — release should still be a no-op (LibPrepayCleanup
        // early-returns when orderHash mapping is zero).
        vm.prank(borrowerHolder);
        OfferParallelSaleFacet(address(diamond)).releaseParallelSaleLock(uint96(OFFER_ID));

        // Executor saw no clears.
        // (Calling .clearOfferOrderCalls(0) on an empty array would
        // revert; the absence of revert here would mean a phantom entry.
        // Test by expecting revert on the OOB read.)
        vm.expectRevert();
        mockExecutor.clearOfferOrderCalls(0);
    }

    /// @dev #2735 — a release stands even when the follow-on consolidation
    ///      of the borrower side to the holder reverts: the listing is
    ///      cleared and the failed move is reported, never rolled back with it.
    function test_releaseParallelSaleLock_standsWhenConsolidationReverts() public {
        _scaffoldDefaultOffer();
        vm.prank(borrowerHolder);
        bytes32 orderHash = OfferParallelSaleFacet(address(diamond))
            .postParallelSaleListing(
                uint96(OFFER_ID), SAFE_ASK, conduitKey, _emptyFeeLegs()
            );

        // The offer became a loan the holder still owns.
        LibVaipakam.Offer memory o = _baseOffer();
        o.accepted = true;
        _scaffoldOffer(o);
        uint256 loanId = 9_200;
        uint256 borrowerTokenId = 602;
        LibVaipakam.Loan memory loan;
        loan.status = LibVaipakam.LoanStatus.Active;
        loan.borrowerTokenId = borrowerTokenId;
        TestMutatorFacet(address(diamond)).setLoan(loanId, loan);
        TestMutatorFacet(address(diamond)).mintNFTRaw(borrowerHolder, borrowerTokenId);
        TestMutatorFacet(address(diamond)).setOfferIdToLoanId(OFFER_ID, loanId);

        // The move to the holder's vault fails (a vault withdrawal, a
        // non-standard NFT transfer).
        bytes memory reason = abi.encodeWithSignature("Error(string)", "move failed");
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(ConsolidationFacet.eagerConsolidateToHolder.selector),
            reason
        );

        vm.expectEmit(true, true, false, true, address(diamond));
        emit OfferParallelSaleFacet.ParallelSaleReleaseConsolidationDeferred(
            uint96(OFFER_ID), loanId, reason
        );
        vm.expectEmit(true, true, false, false, address(diamond));
        emit OfferParallelSaleFacet.ParallelSaleLockReleased(uint96(OFFER_ID), borrowerHolder);
        vm.prank(borrowerHolder);
        OfferParallelSaleFacet(address(diamond)).releaseParallelSaleLock(uint96(OFFER_ID));

        assertEq(
            mockExecutor.clearOfferOrderCalls(0),
            orderHash,
            "the listing MUST be cleared despite the failed move"
        );
    }

    function test_releaseParallelSaleLock_revertsForNonCreator() public {
        _scaffoldDefaultOffer();

        vm.prank(nonCreator);
        vm.expectRevert(IVaipakamErrors.NotOfferHolder.selector);
        OfferParallelSaleFacet(address(diamond)).releaseParallelSaleLock(uint96(OFFER_ID));
    }

    // ─── 4. OfferMutateFacet parallel-sale lock ─────────────────────────

    function test_offerMutate_blockedWhileParallelSaleLive() public {
        _scaffoldDefaultOffer();

        // Post the parallel-sale binding to activate the lock.
        vm.prank(borrowerHolder);
        OfferParallelSaleFacet(address(diamond)).postParallelSaleListing(
            uint96(OFFER_ID), SAFE_ASK, conduitKey, _emptyFeeLegs()
        );

        // Any mutator should now revert with OfferLockedByParallelSale.
        vm.prank(borrowerHolder);
        vm.expectRevert(OfferMutateFacet.OfferLockedByParallelSale.selector);
        OfferMutateFacet(address(diamond)).setOfferAmount(OFFER_ID, PRINCIPAL_AMOUNT + 1, PRINCIPAL_AMOUNT + 1, type(uint64).max);
    }

    function test_offerMutate_succeedsAfterReleaseParallelSaleLock() public {
        _scaffoldDefaultOffer();

        // Post + release — the lock should clear so the mutator path
        // becomes unblocked again (the mutator's other invariants may
        // still revert, e.g. asset-pause / KYC / amount validators —
        // we just want to confirm the parallel-sale gate stops blocking).
        vm.prank(borrowerHolder);
        OfferParallelSaleFacet(address(diamond)).postParallelSaleListing(
            uint96(OFFER_ID), SAFE_ASK, conduitKey, _emptyFeeLegs()
        );
        vm.prank(borrowerHolder);
        OfferParallelSaleFacet(address(diamond)).releaseParallelSaleLock(uint96(OFFER_ID));

        // Now the mutate path should NOT revert with OfferLockedByParallelSale.
        // (It may still revert with downstream validation errors — that's
        // fine; the test asserts the lock-specific error is gone.)
        vm.prank(borrowerHolder);
        try OfferMutateFacet(address(diamond)).setOfferAmount(OFFER_ID, PRINCIPAL_AMOUNT + 1, PRINCIPAL_AMOUNT + 1, type(uint64).max) {
            // success path is also acceptable
        } catch (bytes memory err) {
            bytes4 lockSel = OfferMutateFacet.OfferLockedByParallelSale.selector;
            bytes4 errSel = bytes4(err);
            assertTrue(
                errSel != lockSel,
                "lock error MUST NOT fire after release"
            );
        }
    }

    // ─── #1144 (S10 Invariant B): syncPrepaySaleOffer ───────────────────

    /// @dev Post a clean offer-keyed listing carrying one fee leg to `feeRecipient`
    ///      (clean at post time) and return its orderHash. Wires the oracle so the
    ///      sync's authoritative reads work.
    function _postOfferListingWithFee(MockSanctionsList m, address feeRecipient)
        internal
        returns (bytes32)
    {
        _scaffoldDefaultOffer();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        FeeLeg[] memory legs = new FeeLeg[](1);
        legs[0] = FeeLeg({recipient: feeRecipient, startAmount: 1, endAmount: 1});
        vm.prank(borrowerHolder);
        return OfferParallelSaleFacet(address(diamond)).postParallelSaleListing(
            uint96(OFFER_ID), SAFE_ASK, conduitKey, legs
        );
    }

    function test_syncPrepaySaleOffer_flaggedFeeLegRecipient_registersAndCancels() public {
        MockSanctionsList m = new MockSanctionsList();
        address feeRecipient = makeAddr("offerSaleFeeRecipient");
        _postOfferListingWithFee(m, feeRecipient);

        // Flag AFTER the clean post — the sign-time fee-recipient screen is fail-open.
        m.setFlagged(feeRecipient, true);

        vm.expectEmit(true, true, false, true, address(diamond));
        emit OfferParallelSaleFacet.PrepaySaleOfferSynced(uint96(OFFER_ID), nonCreator, true);
        vm.prank(nonCreator); // permissionless
        OfferParallelSaleFacet(address(diamond)).syncPrepaySaleOffer(uint96(OFFER_ID));

        assertTrue(
            ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(feeRecipient),
            "flagged fee-leg recipient MUST be committed to the registry"
        );
        // Cancelled — the listing slot is cleared, so a second sync finds nothing.
        vm.prank(nonCreator);
        vm.expectRevert(
            abi.encodeWithSelector(
                OfferParallelSaleFacet.ParallelSaleListingNotFound.selector, uint96(OFFER_ID)
            )
        );
        OfferParallelSaleFacet(address(diamond)).syncPrepaySaleOffer(uint96(OFFER_ID));
    }

    /// @dev Accept the posted offer into a loan (Scenario B): pin offerId→loanId
    ///      and mint the live lender / borrower position NFTs. Returns the lender
    ///      holder.
    function _acceptIntoScenarioB() internal returns (address lenderHolder) {
        uint256 loanId = 9_100;
        uint256 lenderTokenId = 501;
        uint256 borrowerTokenId = 502;
        lenderHolder = makeAddr("saleLoanLender");
        LibVaipakam.Loan memory loan;
        loan.status = LibVaipakam.LoanStatus.Active;
        loan.lenderTokenId = lenderTokenId;
        loan.borrowerTokenId = borrowerTokenId;
        TestMutatorFacet(address(diamond)).setLoan(loanId, loan);
        TestMutatorFacet(address(diamond)).mintNFTRaw(lenderHolder, lenderTokenId);
        TestMutatorFacet(address(diamond)).mintNFTRaw(borrowerHolder, borrowerTokenId);
        TestMutatorFacet(address(diamond)).setOfferIdToLoanId(OFFER_ID, loanId);
    }

    function test_syncPrepaySaleOffer_scenarioB_flaggedBorrowerHolder_registersAndCancels()
        public
    {
        MockSanctionsList m = new MockSanctionsList();
        _postOfferListingWithFee(m, makeAddr("cleanOfferFee"));
        _acceptIntoScenarioB();

        m.setFlagged(borrowerHolder, true); // the live borrower-position holder

        vm.prank(nonCreator);
        OfferParallelSaleFacet(address(diamond)).syncPrepaySaleOffer(uint96(OFFER_ID));

        assertTrue(
            ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(borrowerHolder),
            "flagged Scenario-B borrower holder MUST be registered"
        );
        vm.prank(nonCreator);
        vm.expectRevert(
            abi.encodeWithSelector(
                OfferParallelSaleFacet.ParallelSaleListingNotFound.selector, uint96(OFFER_ID)
            )
        );
        OfferParallelSaleFacet(address(diamond)).syncPrepaySaleOffer(uint96(OFFER_ID));
    }

    /// @dev #2876 — the sale is neutral between the sides: a flagged
    ///      lender-position holder is not a sale recipient (its share goes to a
    ///      claim row screened at the claim), so it never cancels the listing.
    function test_syncPrepaySaleOffer_scenarioB_flaggedLenderHolder_leavesListingLive()
        public
    {
        MockSanctionsList m = new MockSanctionsList();
        _postOfferListingWithFee(m, makeAddr("cleanOfferFee"));
        address lenderHolder = _acceptIntoScenarioB();

        m.setFlagged(lenderHolder, true);

        vm.expectEmit(true, true, false, true, address(diamond));
        emit OfferParallelSaleFacet.PrepaySaleOfferSynced(uint96(OFFER_ID), nonCreator, false);
        vm.prank(nonCreator);
        OfferParallelSaleFacet(address(diamond)).syncPrepaySaleOffer(uint96(OFFER_ID));

        // The listing is still there: a second sync finds it.
        vm.prank(nonCreator);
        OfferParallelSaleFacet(address(diamond)).syncPrepaySaleOffer(uint96(OFFER_ID));
    }

    function test_syncPrepaySaleOffer_flaggedScenarioASeller_registersAndCancels() public {
        // Codex #1146-r1 P1 — the pre-loan (Scenario A) sale routes proceeds to the
        // offer creator (borrower/seller); the sync MUST register that recipient too.
        MockSanctionsList m = new MockSanctionsList();
        address cleanFee = makeAddr("cleanOfferFeeA");
        _postOfferListingWithFee(m, cleanFee); // borrowerHolder is the offer creator

        m.setFlagged(borrowerHolder, true); // seller flagged AFTER the clean post

        vm.prank(nonCreator);
        OfferParallelSaleFacet(address(diamond)).syncPrepaySaleOffer(uint96(OFFER_ID));

        assertTrue(
            ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(borrowerHolder),
            "flagged Scenario-A seller (offer creator) MUST be registered"
        );
        vm.prank(nonCreator);
        vm.expectRevert(
            abi.encodeWithSelector(
                OfferParallelSaleFacet.ParallelSaleListingNotFound.selector, uint96(OFFER_ID)
            )
        );
        OfferParallelSaleFacet(address(diamond)).syncPrepaySaleOffer(uint96(OFFER_ID));
    }

    function test_syncPrepaySaleOffer_scenarioB_flaggedOriginalSeller_doesNotCancel()
        public
    {
        // Codex #1146-r2 P2 — once the offer is accepted (Scenario B), the original
        // seller (offer creator) is no longer a live recipient: the settlement pays
        // the CURRENT holders. A flagged original seller must NOT be synced and must
        // NOT cancel a listing whose live holders are clean.
        MockSanctionsList m = new MockSanctionsList();
        address cleanFee = makeAddr("cleanOfferFeeB");
        _postOfferListingWithFee(m, cleanFee); // creator = borrowerHolder

        uint256 loanId = 9_200;
        address cleanLender = makeAddr("cleanScenBLender");
        address cleanBorrower = makeAddr("cleanScenBBorrower");
        LibVaipakam.Loan memory loan;
        loan.status = LibVaipakam.LoanStatus.Active;
        loan.lenderTokenId = 601;
        loan.borrowerTokenId = 602;
        TestMutatorFacet(address(diamond)).setLoan(loanId, loan);
        TestMutatorFacet(address(diamond)).mintNFTRaw(cleanLender, 601);
        TestMutatorFacet(address(diamond)).mintNFTRaw(cleanBorrower, 602);
        TestMutatorFacet(address(diamond)).setOfferIdToLoanId(OFFER_ID, loanId);

        m.setFlagged(borrowerHolder, true); // the ORIGINAL seller, now transferred out

        vm.prank(nonCreator);
        OfferParallelSaleFacet(address(diamond)).syncPrepaySaleOffer(uint96(OFFER_ID));

        assertFalse(
            ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(borrowerHolder),
            "the original seller MUST NOT be synced in Scenario B"
        );
        // Still live — a second sync does not revert NotFound.
        vm.prank(nonCreator);
        OfferParallelSaleFacet(address(diamond)).syncPrepaySaleOffer(uint96(OFFER_ID));
    }

    /// @dev PLT-064: before a loan exists a flagged seller cannot fill; once
    ///      the offer is a loan, a flag on the earlier holder holds nobody back.
    function test_fillScreen_earlierSellerCountsOnlyBeforeTheLoan() public {
        MockSanctionsList m = new MockSanctionsList();
        _postOfferListingWithFee(m, makeAddr("cleanOfferFee"));
        m.setFlagged(borrowerHolder, true);
        vm.prank(address(mockExecutor));
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, borrowerHolder));
        PrepayListingFacet(address(diamond)).assertOfferFillNotSanctioned(uint96(OFFER_ID), borrowerHolder);
        TestMutatorFacet(address(diamond)).setOfferIdToLoanId(OFFER_ID, 9_300);
        vm.prank(address(mockExecutor));
        PrepayListingFacet(address(diamond)).assertOfferFillNotSanctioned(uint96(OFFER_ID), borrowerHolder);
    }

    function test_syncPrepaySaleOffer_cleanRecipients_leavesListingLive() public {
        MockSanctionsList m = new MockSanctionsList();
        address cleanFee = makeAddr("cleanOfferFee2");
        _postOfferListingWithFee(m, cleanFee);

        vm.expectEmit(true, true, false, true, address(diamond));
        emit OfferParallelSaleFacet.PrepaySaleOfferSynced(uint96(OFFER_ID), nonCreator, false);
        vm.prank(nonCreator);
        OfferParallelSaleFacet(address(diamond)).syncPrepaySaleOffer(uint96(OFFER_ID));

        // Still live — a second clean sync must NOT revert with NotFound.
        vm.prank(nonCreator);
        OfferParallelSaleFacet(address(diamond)).syncPrepaySaleOffer(uint96(OFFER_ID));
    }

    /// @dev #2984 — the read side names exactly the set the sync screens: the
    ///      recorded fee-leg recipients, then the offer creator before acceptance
    ///      (Scenario A) or the live borrower-position holder after it
    ///      (Scenario B), never both.
    function test_prepaySaleOfferParties_namesTheSyncsSet() public {
        _scaffoldDefaultOffer();
        (bytes32 noHash, address[] memory none) =
            OfferParallelSaleFacet(address(diamond)).prepaySaleOfferParties(uint96(OFFER_ID));
        assertEq(noHash, bytes32(0), "no listing reads as no order hash");
        assertEq(none.length, 0, "and no parties");

        MockSanctionsList m = new MockSanctionsList();
        address fee = makeAddr("partiesOfferFee");
        bytes32 orderHash = _postOfferListingWithFee(m, fee); // creator = borrowerHolder

        (bytes32 liveHash, address[] memory a) =
            OfferParallelSaleFacet(address(diamond)).prepaySaleOfferParties(uint96(OFFER_ID));
        assertEq(liveHash, orderHash, "the live listing's order hash");
        assertEq(a.length, 2, "one fee leg plus the creator");
        assertEq(a[0], fee, "the fee-leg recipient first");
        assertEq(a[1], borrowerHolder, "Scenario A: the offer creator");

        uint256 loanId = 9_300;
        address liveBorrower = makeAddr("partiesScenBBorrower");
        LibVaipakam.Loan memory loan;
        loan.status = LibVaipakam.LoanStatus.Active;
        loan.lenderTokenId = 701;
        loan.borrowerTokenId = 702;
        TestMutatorFacet(address(diamond)).setLoan(loanId, loan);
        TestMutatorFacet(address(diamond)).mintNFTRaw(makeAddr("partiesScenBLender"), 701);
        TestMutatorFacet(address(diamond)).mintNFTRaw(liveBorrower, 702);
        TestMutatorFacet(address(diamond)).setOfferIdToLoanId(OFFER_ID, loanId);

        (, address[] memory b) =
            OfferParallelSaleFacet(address(diamond)).prepaySaleOfferParties(uint96(OFFER_ID));
        assertEq(b.length, 2, "one fee leg plus the live holder");
        assertEq(b[0], fee, "the fee-leg recipient first");
        assertEq(b[1], liveBorrower, "Scenario B: the live borrower-position holder, not the creator");
    }

    /// @dev #3744 — before a loan exists the proceeds go to the holder of the
    ///      offer's token, so a holder other than the creator is a party the
    ///      sync screens: once flagged it is registered and the listing ends.
    function test_syncPrepaySaleOffer_offerTokenHolder_isAPartyBeforeTheLoan() public {
        MockSanctionsList m = new MockSanctionsList();
        address fee = makeAddr("holderPartyFee");
        _postOfferListingWithFee(m, fee);
        address holder = makeAddr("offerTokenHolder");
        LibVaipakam.Offer memory o = _baseOffer();
        o.positionTokenId = 7_801;
        TestMutatorFacet(address(diamond)).setOffer(OFFER_ID, o);
        TestMutatorFacet(address(diamond)).mintNFTRaw(holder, 7_801);

        (, address[] memory p) = OfferParallelSaleFacet(address(diamond)).prepaySaleOfferParties(uint96(OFFER_ID));
        assertEq(p.length, 3, "fee leg, creator, holder");
        assertEq(p[1], borrowerHolder, "the creator");
        assertEq(p[2], holder, "the holder of the offer's token");

        m.setFlagged(holder, true);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit OfferParallelSaleFacet.PrepaySaleOfferSynced(uint96(OFFER_ID), nonCreator, true);
        vm.prank(nonCreator);
        OfferParallelSaleFacet(address(diamond)).syncPrepaySaleOffer(uint96(OFFER_ID));
        assertTrue(ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(holder), "registered");
    }

    function test_syncPrepaySaleOffer_noListing_reverts() public {
        _scaffoldDefaultOffer(); // offer exists, no parallel-sale listing posted
        vm.prank(nonCreator);
        vm.expectRevert(
            abi.encodeWithSelector(
                OfferParallelSaleFacet.ParallelSaleListingNotFound.selector, uint96(OFFER_ID)
            )
        );
        OfferParallelSaleFacet(address(diamond)).syncPrepaySaleOffer(uint96(OFFER_ID));
    }
}
