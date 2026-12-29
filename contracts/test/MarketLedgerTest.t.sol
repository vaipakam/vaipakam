// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferMatchIntentFacet} from "../src/facets/OfferMatchIntentFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {MarketLedgerFacet} from "../src/facets/MarketLedgerFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibMarketLedger} from "../src/libraries/LibMarketLedger.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title  MarketLedgerTest
 * @notice Instant market §8, on one lending balance per lender and lending
 *         asset (#3811). Set aside is the sum of lending balances, counted
 *         once; Available is the sum, over lenders, of the lesser of the
 *         balance and the open room of the lender's active slots; Lent is the
 *         open principal of every ERC-20 loan in the active set, per lending
 *         asset and per pair. Each test checks the figures against their
 *         sources after the step (LendingBalanceDesign §3.7, §12).
 */
abstract contract MarketLedgerBase is SetupTest {
    address internal solver;
    address internal otherCollateral;

    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal constant MIN_RATE_BPS = 500;
    uint16 internal constant MAX_INIT_LTV_BPS = 5000;
    uint32 internal constant MAX_DURATION = 30;
    uint256 internal constant MIN_FILL = 100 ether;

    function setUp() public {
        setupHelper();
        solver = makeAddr("ledgerSolver");
        vm.prank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        vm.prank(owner);
        LenderIntentFacet(address(diamond)).setLenderIntentEnabled(true);
        // Intent fills run the calm-price check: two hourly checkpoints.
        LibTestCalmPair.checkpoint(address(diamond), mockCollateralERC20, mockERC20);
    }

    // ─── helpers ────────────────────────────────────────────────────────────

    function _set(address coll, uint8 slot, uint256 maxExposure, bool proRata) internal {
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, coll, slot, maxExposure, MIN_RATE_BPS, MAX_INIT_LTV_BPS,
            MAX_DURATION, MIN_FILL, false, 0, proRata, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
    }

    function _fund(uint256 amount) internal {
        _fundAs(lender, amount);
    }

    function _fundAs(address who, uint256 amount) internal {
        ERC20Mock(mockERC20).mint(who, amount);
        vm.prank(who);
        ERC20(mockERC20).approve(address(diamond), amount);
        vm.prank(who);
        LibTestOfferPost.addLendingBalanceRenewing(address(diamond), mockERC20, amount);
    }

    function _newBorrower(string memory name) internal returns (address b) {
        b = makeAddr(name);
        ERC20Mock(mockERC20).mint(b, 1_000_000 ether);
        ERC20Mock(mockCollateralERC20).mint(b, 1_000_000 ether);
        vm.prank(b);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(b);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(b);
        ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(b, LibVaipakam.KYCTier.Tier2);
    }

    function _postBorrower(address creator, bool partialRepay) internal returns (uint256 offerId) {
        vm.prank(creator);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: MIN_RATE_BPS,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 2 * PRINCIPAL,
                durationDays: MAX_DURATION,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: partialRepay,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: PRINCIPAL,
                interestRateBpsMax: MIN_RATE_BPS + 100,
                collateralAmountMax: 2 * PRINCIPAL,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: !partialRepay,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), offerId);
    }

    function _fill(uint256 cp) internal returns (uint256 loanId) {
        LibTestTiming.waitOutIntentAge(address(diamond), lender, mockERC20, mockCollateralERC20);
        vm.prank(solver);
        loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    function _asset() internal view returns (uint256 setAside, uint256 lent) {
        (setAside, , lent, , ) = MarketLedgerFacet(address(diamond)).getMarketLedger(mockERC20);
    }

    function _available() internal view returns (uint256 a) {
        (, a, , , ) = MarketLedgerFacet(address(diamond)).getMarketLedger(mockERC20);
    }

    function _pairLent(address coll) internal view returns (uint256 lent) {
        (lent, , ) = MarketLedgerFacet(address(diamond)).getPairLedger(mockERC20, coll);
    }

    function _lenderShare(address who) internal view returns (uint256 a) {
        (, , , a) = MarketLedgerFacet(address(diamond)).getLenderLedger(who, mockERC20);
    }

    function _fromSlots() internal view returns (uint256 f) {
        (, , , f, ) = MarketLedgerFacet(address(diamond)).getMarketLedger(mockERC20);
    }

    function _setUntil(uint8 slot, uint256 maxExposure, uint64 lendUntil) internal {
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, slot, maxExposure, MIN_RATE_BPS, MAX_INIT_LTV_BPS,
            MAX_DURATION, MIN_FILL, false, lendUntil, false, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
    }

    /// @dev The stored total as a write would leave it, read through a roll.
    function _rollAll() internal {
        MarketLedgerFacet(address(diamond)).rollMarketLedger(mockERC20, 10_000);
    }

    function _principal(uint256 loanId) internal view returns (uint256) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId).principal;
    }
}

/// @notice Set aside, Available and Lent through set, cancel, fund, fill and repay.
contract MarketLedgerTest is MarketLedgerBase {
    // ─── Set aside and Available ────────────────────────────────────────────

    /// @dev §12 test 7: one balance behind several slots is set aside once and
    ///      counted in Available once, capped by the balance.
    function test_oneBalanceBehindSeveralSlots_countedOnce() public {
        _set(mockCollateralERC20, 0, 5000 ether, false);
        _set(mockCollateralERC20, 1, 5000 ether, false);
        _fund(2 * PRINCIPAL);
        (uint256 setAside, ) = _asset();
        assertEq(setAside, 2 * PRINCIPAL, "set aside counts the balance once");
        assertEq(_available(), 2 * PRINCIPAL, "available capped by the balance, not summed per slot");
        assertEq(_lenderShare(lender), 2 * PRINCIPAL, "the lender's share is the whole of it");

        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);
        (setAside, ) = _asset();
        assertEq(setAside, PRINCIPAL, "withdraw lowers set aside");
        assertEq(_available(), PRINCIPAL, "and available");
    }

    /// @dev §12 test 8: Available is the lesser of the balance and the open
    ///      room, and the room is each slot's unused exposure summed.
    function test_availableIsTheLesserOfBalanceAndRoom() public {
        _fund(10 * PRINCIPAL);
        _set(mockCollateralERC20, 0, 800 ether, false);
        assertEq(_available(), 800 ether, "room binds");
        _set(mockCollateralERC20, 1, 700 ether, false);
        assertEq(_available(), 1500 ether, "rooms add across slots");
        _set(mockCollateralERC20, 0, 300 ether, false); // re-set lower
        assertEq(_available(), 1000 ether, "re-set replaces, never adds");

        vm.prank(lender);
        LenderIntentFacet(address(diamond)).cancelLenderIntent(mockERC20, mockCollateralERC20, 1);
        assertEq(_available(), 300 ether, "cancel removes the slot's room");
        (uint256 setAside, ) = _asset();
        assertEq(setAside, 10 * PRINCIPAL, "the balance stays set aside");
        // Cancelling again is refused, so it cannot subtract twice.
        vm.prank(lender);
        vm.expectRevert();
        LenderIntentFacet(address(diamond)).cancelLenderIntent(mockERC20, mockCollateralERC20, 1);
    }

    /// @dev §12 test 9: a balance below the smallest fill of every active slot
    ///      counts for nothing; a balance with no slot counts for nothing.
    function test_belowTheFloorOrWithoutASlot_countsNothing() public {
        _fund(MIN_FILL - 1);
        (uint256 setAside, ) = _asset();
        assertEq(setAside, MIN_FILL - 1, "set aside without a slot");
        assertEq(_available(), 0, "no slot, nothing available");

        _set(mockCollateralERC20, 0, 5000 ether, false);
        assertEq(_available(), 0, "below the floor, nothing available");

        _fund(1);
        assertEq(_available(), MIN_FILL, "at the floor it counts");
    }

    /// @dev Two lenders: Available sums their shares and set aside their
    ///      balances.
    function test_twoLenders_sumTheirShares() public {
        address lender2 = makeAddr("ledgerLender2");
        _set(mockCollateralERC20, 0, 600 ether, false);
        _fund(2 * PRINCIPAL);
        vm.prank(lender2);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, 5000 ether, MIN_RATE_BPS, MAX_INIT_LTV_BPS,
            MAX_DURATION, MIN_FILL, false, 0, false, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        _fundAs(lender2, 400 ether);
        (uint256 setAside, ) = _asset();
        assertEq(setAside, 2 * PRINCIPAL + 400 ether, "both balances");
        assertEq(_available(), 600 ether + 400 ether, "room-bound plus balance-bound");
        assertEq(_lenderShare(lender) + _lenderShare(lender2), _available(), "shares sum to the total");
    }

    /// @dev The slot and balance hosts are Diamond-internal.
    function test_slotHostsAreDiamondInternal() public {
        vm.expectRevert(MarketLedgerFacet.OnlyDiamondInternal.selector);
        MarketLedgerFacet(address(diamond)).syncSlot(lender, mockERC20, mockCollateralERC20, 0);
        vm.expectRevert(MarketLedgerFacet.OnlyDiamondInternal.selector);
        MarketLedgerFacet(address(diamond)).syncBalance(lender, mockERC20);
        vm.expectRevert(MarketLedgerFacet.OnlyDiamondInternal.selector);
        MarketLedgerFacet(address(diamond)).onSlotFilled(1);
        vm.expectRevert(MarketLedgerFacet.OnlyDiamondInternal.selector);
        MarketLedgerFacet(address(diamond)).onSlotReleased(1);
        vm.expectRevert(MarketLedgerFacet.OnlyDiamondInternal.selector);
        MarketLedgerFacet(address(diamond)).onSlotLoanPrincipal(1, 0, 1);
    }

    /// @dev The library's literal selector is the facet's.
    function test_slotLoanPrincipalSelectorPinned() public pure {
        assertEq(LibMarketLedger.ON_SLOT_LOAN_PRINCIPAL, MarketLedgerFacet.onSlotLoanPrincipal.selector);
    }

    // ─── Lent ───────────────────────────────────────────────────────────────

    /// @dev A fill adds its principal to Lent and draws it from the balance;
    ///      a full repay takes it out of Lent at once, and the claim moves
    ///      nothing.
    function test_lentFollowsOpenPrincipalThroughRepayAndClaim() public {
        _set(mockCollateralERC20, 0, 5000 ether, false);
        _fund(2 * PRINCIPAL);
        address b = _newBorrower("b-full");
        uint256 loanId = _fill(_postBorrower(b, false));

        (uint256 setAside, uint256 l) = _asset();
        assertEq(l, PRINCIPAL, "fill adds principal");
        assertEq(_fromSlots(), PRINCIPAL, "a slot fill counts as lent from slots");
        assertEq(setAside, PRINCIPAL, "the fill drew the balance");
        assertEq(_available(), PRINCIPAL, "available follows the balance left");
        assertEq(_pairLent(mockCollateralERC20), PRINCIPAL, "pair lent");

        vm.prank(b);
        RepayFacet(address(diamond)).repayLoan(loanId);
        (, l) = _asset();
        assertEq(l, 0, "repaid loan no longer lent");
        assertEq(_fromSlots(), 0, "nor lent from slots");

        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        (, l) = _asset();
        assertEq(l, 0, "claim moves nothing");
    }

    /// @dev A partial repay lowers Lent by exactly the principal it cleared.
    function test_partialRepayLowersLentByTheClearedPrincipal() public {
        _set(mockCollateralERC20, 0, 5000 ether, true);
        _fund(2 * PRINCIPAL);
        address b = _newBorrower("b-part");
        uint256 loanId = _fill(_postBorrower(b, true));
        vm.warp(block.timestamp + 1 days);

        vm.prank(b);
        RepayFacet(address(diamond)).repayPartial(loanId, 400 ether);
        (, uint256 l) = _asset();
        assertEq(l, _principal(loanId), "lent equals the loan's open principal");
        assertLt(l, PRINCIPAL, "partial repay lowered it");
        assertEq(_fromSlots(), l, "the slot figure follows the same principal");
    }
}

/// @notice Available after a slot's fill window closes, without a transaction.
contract MarketLedgerExpiryTest is MarketLedgerBase {
    /// @dev §12 test 10: a slot's room counts through the UTC day its fill
    ///      window closes and leaves the next day with no transaction.
    ///      Cancelling it afterwards takes nothing out again.
    function test_expiredSlotLeavesAvailableWithoutATransaction() public {
        _fund(100 * PRINCIPAL);
        uint64 until = uint64(vm.getBlockTimestamp() + 10 days);
        _setUntil(0, 4000 ether, until);
        _set(mockCollateralERC20, 1, 1000 ether, false); // no lend-until
        assertEq(_available(), 5000 ether, "both slots");

        uint256 closes = until - 1 days; // the window closes a day early
        vm.warp((closes / 1 days) * 1 days + 1 days - 1); // last second of that day
        assertEq(_available(), 5000 ether, "counts through its closing day");

        vm.warp((closes / 1 days) * 1 days + 1 days); // the next day starts
        assertEq(_available(), 1000 ether, "gone the next day, read with no write");
        assertEq(_lenderShare(lender), 1000 ether, "and from the lender's share");

        vm.prank(lender);
        LenderIntentFacet(address(diamond)).cancelLenderIntent(mockERC20, mockCollateralERC20, 0);
        assertEq(_available(), 1000 ether, "cancelling an expired slot subtracts nothing");
        _rollAll();
        assertEq(_available(), 1000 ether, "rolling agrees with the read");
    }

    /// @dev r24 — two slots with no exposure limit closing on the same day:
    ///      each adds the capped room once, the day's sum is exact, so when
    ///      the day passes the open room and Available fall to the undated
    ///      slot alone (a saturated sum used to leave the full room behind).
    ///      Taking one of them out before the day leaves exactly the other.
    function test_twoUnlimitedSlotsClosingTheSameDay_leaveExactly() public {
        _fund(100 * PRINCIPAL);
        uint64 until = uint64(vm.getBlockTimestamp() + 10 days);
        _setUntil(0, type(uint256).max, until);
        _setUntil(1, type(uint256).max, until);
        _set(mockCollateralERC20, 2, 1000 ether, false); // no lend-until
        uint256 cap = LibMarketLedger.SLOT_ROOM_CAP;
        (uint256 room0,,) = MarketLedgerFacet(address(diamond)).getSlotLedger(lender, mockERC20, mockCollateralERC20, 0);
        assertEq(room0, cap, "an unlimited slot reads as the cap");
        (, uint256 openRoom,,) = MarketLedgerFacet(address(diamond)).getLenderLedger(lender, mockERC20);
        assertEq(openRoom, 2 * cap + 1000 ether, "the open room is the exact sum");
        assertEq(_available(), 100 * PRINCIPAL, "the balance binds");

        // Take one unlimited slot out before its day: exactly the other stays.
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).cancelLenderIntent(mockERC20, mockCollateralERC20, 1);
        (, openRoom,,) = MarketLedgerFacet(address(diamond)).getLenderLedger(lender, mockERC20);
        assertEq(openRoom, cap + 1000 ether, "cancelling one leaves the other's share");
        _setUntil(1, type(uint256).max, until);

        vm.warp(vm.getBlockTimestamp() + 30 days);
        uint256 share;
        (, openRoom,, share) = MarketLedgerFacet(address(diamond)).getLenderLedger(lender, mockERC20);
        assertEq(openRoom, 1000 ether, "both unlimited slots leave on their day");
        assertEq(share, 1000 ether, "the lender's share is the undated room");
        assertEq(_available(), 1000 ether, "Available follows with no write");
        _rollAll();
        assertEq(_available(), 1000 ether, "rolled total agrees");
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).cancelLenderIntent(mockERC20, mockCollateralERC20, 2);
        assertEq(_available(), 0, "nothing is left behind once the last slot goes");
    }

    /// @dev A balance smaller than the room: the dated slot's closing lowers
    ///      Available only by what the balance loses.
    function test_expiryLowersOnlyWhatTheBalanceLoses() public {
        _fund(2000 ether);
        uint64 until = uint64(vm.getBlockTimestamp() + 10 days);
        _setUntil(0, 4000 ether, until);
        _set(mockCollateralERC20, 1, 1500 ether, false);
        assertEq(_available(), 2000 ether, "balance binds");
        vm.warp(vm.getBlockTimestamp() + 30 days);
        assertEq(_available(), 1500 ether, "the undated room binds after the closing day");
        _rollAll();
        assertEq(_available(), 1500 ether, "rolled total agrees");
    }

    /// @dev Cancelling a slot before its closing day takes it out of both the
    ///      total and its day's bucket, so the bucket does not subtract it a
    ///      second time when that day passes.
    function test_cancelBeforeExpiryLeavesTheBucket() public {
        _fund(100 * PRINCIPAL);
        uint64 until = uint64(vm.getBlockTimestamp() + 10 days);
        _setUntil(0, 4000 ether, until);
        _set(mockCollateralERC20, 1, 1000 ether, false);
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).cancelLenderIntent(mockERC20, mockCollateralERC20, 0);
        vm.warp(vm.getBlockTimestamp() + 30 days);
        assertEq(_available(), 1000 ether, "no second subtraction at the closing day");
        _rollAll();
        assertEq(_available(), 1000 ether, "rolled total agrees");
    }

    /// @dev After a quiet gap longer than one write rolls, a write and the
    ///      roll entry both leave the total exact.
    function test_longGapStaysExact() public {
        _fund(100 * PRINCIPAL);
        _setUntil(0, 4000 ether, uint64(vm.getBlockTimestamp() + 10 days));
        _setUntil(1, 3000 ether, uint64(vm.getBlockTimestamp() + 60 days));
        _set(mockCollateralERC20, 2, 1000 ether, false);
        vm.warp(vm.getBlockTimestamp() + 200 days);
        assertEq(_available(), 1000 ether, "both dated slots expired");
        // A write rolls at most 31 days; the rest stays for later writes.
        _set(mockCollateralERC20, 3, 500 ether, false);
        assertEq(_available(), 1500 ether, "write after a long gap is exact");
        // Re-setting an expired slot whose day is still unrolled.
        _setUntil(1, 2000 ether, uint64(vm.getBlockTimestamp() + 10 days));
        assertEq(_available(), 3500 ether, "re-set expired slot counts once, at its new size");
        _rollAll();
        assertEq(_available(), 3500 ether, "rolled total agrees");
    }
}
