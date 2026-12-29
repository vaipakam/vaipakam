// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibAssetKind} from "../src/libraries/LibAssetKind.sol";
import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferMatchIntentFacet} from "../src/facets/OfferMatchIntentFacet.sol";
import {IntentPreviewFacet} from "../src/facets/IntentPreviewFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {LenderIntentViewFacet} from "../src/facets/LenderIntentViewFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibOfferMatch} from "../src/libraries/LibOfferMatch.sol";
import {LibMetricsTypes} from "../src/libraries/LibMetricsTypes.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibCarried} from "../src/libraries/LibCarried.sol";
import {LibOfferMatchExecute} from "../src/libraries/LibOfferMatchExecute.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {SlotValueAsBookProbeFacet} from "./mocks/SlotValueAsBookProbeFacet.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title  LenderIntentSlotsTest
 * @notice #3626 / #3811 — several standing intents per asset pair. One owner
 *         holds up to `MAX_INTENT_SLOTS` slots on one (lendingAsset,
 *         collateralAsset) pair, each with its own exposure cap, rate floor
 *         and terms, and every slot of the owner on the lending asset draws
 *         on the owner's ONE lending balance in it: the first fill is served.
 *         A fill names the slot whose terms it takes; a roll releases that
 *         slot's exposure and returns the proceeds to the balance. Every
 *         check is made on the live fill and on `previewIntent`, which must
 *         agree.
 */
contract LenderIntentSlotsTest is SetupTest {
    address internal solver;

    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal constant MAX_EXPOSURE = 10_000 ether;
    uint16 internal constant MAX_INIT_LTV_BPS = 5000;
    uint32 internal constant MAX_DURATION = 60;
    uint256 internal constant MIN_FILL = 100 ether;
    uint256 internal constant LOW_FLOOR = 500;
    uint256 internal constant HIGH_FLOOR = 700;

    function setUp() public {
        setupHelper();
        solver = makeAddr("intentSolver");
        vm.prank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        vm.prank(owner);
        LenderIntentFacet(address(diamond)).setLenderIntentEnabled(true);
        // Intent fills run the calm-price check: two hourly checkpoints.
        LibTestCalmPair.checkpoint(address(diamond), mockCollateralERC20, mockERC20);
    }

    // ─── helpers ────────────────────────────────────────────────────────

    function _intents() internal view returns (LenderIntentFacet) {
        return LenderIntentFacet(address(diamond));
    }

    /// @dev The standing-intent reads (LenderIntentViewFacet).
    function _intentsReads() internal view returns (LenderIntentViewFacet) {
        return LenderIntentViewFacet(address(diamond));
    }

    function _setSlot(uint8 slot, uint256 floorBps) internal {
        vm.prank(lender);
        _intents().setLenderIntent(
            mockERC20, mockCollateralERC20, slot, MAX_EXPOSURE, floorBps, MAX_INIT_LTV_BPS, MAX_DURATION, MIN_FILL,
            false, 0, false, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
    }

    /// @dev #3719 row 8 — a slot edit's rate-terms event names both assets
    ///      and the slot's longest term beside the warnings.
    function test_slotEditEvent_namesAssetsAndTerm() public {
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LenderIntentFacet.LenderIntentRateTermsSet(lender, mockERC20, mockCollateralERC20, 0, 0, 0, 0, MAX_DURATION);
        _setSlot(0, LOW_FLOOR);
    }

    /// @dev PLT-110: a slot names no asset that answers as an NFT, lent or
    ///      accepted as collateral.
    function test_slotRefusesAnNftOnEitherSide() public {
        address[2] memory sides = [mockERC20, mockCollateralERC20];
        for (uint256 i; i < 2; ++i) {
            vm.mockCall(sides[i], abi.encodeWithSignature("supportsInterface(bytes4)", bytes4(0x80ac58cd)), abi.encode(true));
            vm.expectRevert(abi.encodeWithSelector(LibAssetKind.AssetNotOfStatedKind.selector, sides[i], uint8(0)));
            _setSlot(0, LOW_FLOOR);
            vm.mockCall(sides[i], abi.encodeWithSignature("supportsInterface(bytes4)", bytes4(0x80ac58cd)), abi.encode(false));
        }
        _setSlot(0, LOW_FLOOR);
    }

    /// @dev Add `amount` to the lender's one lending balance in the asset.
    function _addBalance(uint256 amount) internal {
        ERC20Mock(mockERC20).mint(lender, amount);
        vm.prank(lender);
        ERC20(mockERC20).approve(address(diamond), amount);
        vm.prank(lender);
        LibTestOfferPost.addLendingBalanceRenewing(address(diamond), mockERC20, amount);
    }

    function _waitOut(uint8 slot) internal {
        LibTestTiming.waitOutIntentAge(address(diamond), lender, mockERC20, mockCollateralERC20, slot);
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

    /// @dev A full-term borrower request asking `rateMin … rateMax`.
    function _post(string memory name, uint256 rateMin, uint256 rateMax) internal returns (address b, uint256 id) {
        b = _newBorrower(name);
        vm.prank(b);
        id = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: rateMin,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 2 * PRINCIPAL,
                durationDays: 30,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: PRINCIPAL,
                interestRateBpsMax: rateMax,
                collateralAmountMax: 2 * PRINCIPAL,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: true,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), id);
    }

    function _preview(uint8 slot, uint256 cp) internal view returns (LibOfferMatch.IntentPreviewResult memory) {
        return IntentPreviewFacet(address(diamond)).previewIntent(
            solver, solver, lender, mockERC20, mockCollateralERC20, slot, cp, PRINCIPAL
        );
    }

    function _fill(uint8 slot, uint256 cp) internal returns (uint256) {
        assertTrue(_preview(slot, cp).ok, "preview admits the fill");
        vm.prank(solver);
        return OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, slot, cp, PRINCIPAL
        );
    }

    function _balance() internal view returns (uint256) {
        return LendingBalanceFacet(address(diamond)).getLendingBalance(lender, mockERC20);
    }

    function _live(uint8 slot) internal view returns (uint256) {
        return _intentsReads().getLenderIntentLivePrincipal(lender, mockERC20, mockCollateralERC20, slot);
    }

    /// @dev A low-floor slot 0 and a high-floor slot 1 over one balance of
    ///      three loans.
    function _ladder() internal {
        _setSlot(0, LOW_FLOOR);
        _setSlot(1, HIGH_FLOOR);
        _waitOut(1);
        _addBalance(3 * PRINCIPAL);
    }

    // ─── tests ──────────────────────────────────────────────────────────

    /// @dev Each slot fills only the requests its own bounds admit, the
    ///      preview agrees, and exposure and live principal never cross
    ///      between slots, while both draw on the one balance.
    /// @dev #3851 stage 2 — the counterparty of a slot fill is a stored
    ///      offer named by the caller. Id zero names none (it marks a side
    ///      built in the call), so it is refused by name before its empty row
    ///      is read.
    function test_matchIntent_refusesCounterpartyIdZero() public {
        _ladder();
        vm.prank(solver);
        vm.expectRevert(LibCarried.StoredOfferIdZero.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(lender, mockERC20, mockCollateralERC20, 0, 0, PRINCIPAL);
    }

    /// @dev #3851 stage 2 — a lender side built in the call is a slot's, and
    ///      the match core draws its principal from the owner's lending
    ///      balance. Handed to the core under any other source kind it is
    ///      refused, before anything moves. No production entry can do this;
    ///      a test-only facet builds the slot's value and names it a book
    ///      match.
    function test_matchCore_refusesBuiltLenderUnderAnotherSource() public {
        (, uint256 cp) = _post("b-probe", 500, 600);
        _ladder();
        assertTrue(_preview(0, cp).ok, "the slot admits the request");

        SlotValueAsBookProbeFacet probe = new SlotValueAsBookProbeFacet();
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = SlotValueAsBookProbeFacet.matchSlotValueAsBook.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(probe), action: IDiamondCut.FacetCutAction.Add, functionSelectors: sel
        });
        vm.prank(owner);
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");

        uint256 balanceBefore = _balance();
        vm.expectRevert(
            abi.encodeWithSelector(
                LibOfferMatchExecute.ValueLenderSourceUnsupported.selector, LibVaipakam.LoanSource.BookMatch
            )
        );
        SlotValueAsBookProbeFacet(address(diamond)).matchSlotValueAsBook(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
        assertEq(_balance(), balanceBefore, "the lending balance is untouched");
    }

    function test_twoSlots_independentBounds_sharedBalance() public {
        (, uint256 low) = _post("b-low", 500, 600);
        (, uint256 high) = _post("b-high", 700, 900);
        _ladder();

        assertFalse(_preview(1, low).ok, "the high floor refuses a 5-6% request");
        vm.prank(solver);
        vm.expectRevert();
        OfferMatchIntentFacet(address(diamond)).matchIntent(lender, mockERC20, mockCollateralERC20, 1, low, PRINCIPAL);

        uint256 loanLow = _fill(0, low);
        assertEq(_balance(), 2 * PRINCIPAL, "slot 0 drew on the balance");
        assertEq(_live(0), PRINCIPAL, "slot 0 exposure");
        assertEq(_live(1), 0, "slot 1 exposure untouched");

        uint256 loanHigh = _fill(1, high);
        assertEq(_balance(), PRINCIPAL, "slot 1 drew on the same balance");
        assertEq(_live(1), PRINCIPAL, "slot 1 exposure");
        assertEq(_live(0), PRINCIPAL, "slot 0 exposure unchanged");

        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanLow).interestRateBps, 550, "midpoint of 5-6%");
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanHigh).interestRateBps, 800, "midpoint of 7-9%");

        // The first fill is served: slot 0 takes the last of the balance,
        // and then neither slot has anything to draw on.
        (, uint256 again) = _post("b-again", 500, 600);
        (, uint256 last) = _post("b-last", 700, 900);
        _fill(0, again);
        assertEq(_balance(), 0, "the balance is spent");
        assertEq(
            uint8(_preview(1, last).intentError),
            uint8(LibOfferMatch.IntentError.CapitalInsufficient),
            "an empty balance refuses every slot"
        );
    }

    /// @dev A repaid loan's roll releases the exposure of the slot it was
    ///      filled from and returns principal and interest to the balance;
    ///      the other slot's exposure is unchanged.
    function test_rollReturnsToTheBalance() public {
        (address b, uint256 high) = _post("b-roll", 700, 900);
        _ladder();
        uint256 loanId = _fill(1, high);
        vm.warp(vm.getBlockTimestamp() + 30 days);
        vm.prank(b);
        RepayFacet(address(diamond)).repayLoan(loanId);

        (LibMetricsTypes.RollableIntentLoan[] memory rows,) = _intentsReads().getRollableIntentLoans(0, 10);
        assertEq(rows.length, 1, "one roll candidate");
        assertEq(rows[0].slot, 1, "the feed names the slot the loan came from");

        uint256 before = _balance();
        vm.prank(lender);
        _intents().rollIntentLoan(loanId);
        assertGt(_balance(), before + PRINCIPAL, "principal and interest back in the balance");
        assertEq(_live(1), 0, "slot 1 exposure released");
        assertEq(_live(0), 0, "slot 0 exposure unchanged");
    }

    /// @dev Cancelling one slot leaves the other active: the keeper feed
    ///      keeps the balance with one active slot, and the owner view lists
    ///      only the active slot. The balance is untouched.
    function test_cancelOneSlot_otherStaysListed() public {
        _ladder();
        (LibMetricsTypes.FundedBalance[] memory feed, uint256 total) = _intentsReads().getFundedBalances(0, 10);
        assertEq(total, 1, "one balance in the feed");
        assertEq(feed[0].activeSlots, 2, "behind two slots");
        LibMetricsTypes.LenderIntentSummary[] memory slots = _intentsReads().getOwnerAssetSlots(lender, mockERC20);
        assertEq(slots.length, 2, "both slots listed on the asset");
        assertTrue(slots[0].slot != slots[1].slot, "one row per slot");

        vm.prank(lender);
        _intents().cancelLenderIntent(mockERC20, mockCollateralERC20, 0);
        (feed, total) = _intentsReads().getFundedBalances(0, 10);
        assertEq(total, 1, "the balance stays in the feed");
        assertEq(feed[0].activeSlots, 1, "behind slot 1 only");
        slots = _intentsReads().getOwnerAssetSlots(lender, mockERC20);
        assertEq(slots.length, 1, "only slot 1 on the asset");
        assertEq(slots[0].slot, 1, "slot 1 still listed");
        assertEq(slots[0].minRateBps, HIGH_FLOOR, "with its own floor");

        (LibMetricsTypes.OwnerLenderIntentSummary[] memory mine, uint256 count) =
            _intentsReads().getLenderIntentsByOwner(lender, 0, 10);
        assertEq(count, 1, "a switched-off slot holds no money, so it leaves the owner view");
        assertEq(mine[0].intent.slot, 1, "slot 1 stays");
        assertTrue(mine[0].active, "and is active");
        assertEq(_balance(), 3 * PRINCIPAL, "the balance is untouched");

        vm.prank(lender);
        _intents().cancelLenderIntent(mockERC20, mockCollateralERC20, 1);
        (, total) = _intentsReads().getFundedBalances(0, 10);
        assertEq(total, 0, "no active slot: out of the feed");
        assertEq(_balance(), 3 * PRINCIPAL, "the balance stays set aside, withdrawable");
    }

    /// @dev Slots run 0 … MAX_INTENT_SLOTS − 1; the next one is refused by name.
    function test_slotOutOfRange() public {
        uint8 top = LibVaipakam.MAX_INTENT_SLOTS - 1;
        _setSlot(top, LOW_FLOOR);
        assertTrue(_intentsReads().getLenderIntent(lender, mockERC20, mockCollateralERC20, top).active, "the last slot");

        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(LenderIntentFacet.LenderIntentSlotOutOfRange.selector, top + 1)
        );
        _intents().setLenderIntent(
            mockERC20, mockCollateralERC20, top + 1, MAX_EXPOSURE, LOW_FLOOR, MAX_INIT_LTV_BPS, MAX_DURATION, MIN_FILL,
            false, 0, false, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
    }

    /// @dev Re-setting one slot leaves the other's terms and the balance
    ///      alone, every slot event states the slot, and adding to the
    ///      balance states the asset only.
    function test_resetOneSlot_eventsStateTheSlot() public {
        _ladder();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LenderIntentFacet.LenderIntentSet(
            lender, mockERC20, mockCollateralERC20, 1, MAX_EXPOSURE, 900, MAX_INIT_LTV_BPS, MAX_DURATION, MIN_FILL,
            false, 0, false
        );
        _setSlot(1, 900);
        assertEq(_intentsReads().getLenderIntent(lender, mockERC20, mockCollateralERC20, 0).minRateBps, LOW_FLOOR, "slot 0 kept");
        assertEq(_balance(), 3 * PRINCIPAL, "a re-set keeps the balance");

        ERC20Mock(mockERC20).mint(lender, 1 ether);
        vm.prank(lender);
        ERC20(mockERC20).approve(address(diamond), 1 ether);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LendingBalanceFacet.LendingBalanceAdded(lender, mockERC20, 1 ether, 1 ether, 3 * PRINCIPAL + 1 ether);
        vm.prank(lender);
        LibTestOfferPost.addLendingBalanceRenewing(address(diamond), mockERC20, 1 ether);
    }
}
