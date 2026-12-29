// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {InstantMarketBase} from "./InstantMarketTest.t.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {CollateralLienFacet} from "../src/facets/CollateralLienFacet.sol";
import {EarlyWithdrawalDirectFacet} from "../src/facets/EarlyWithdrawalDirectFacet.sol";
import {EarlyWithdrawalFacet} from "../src/facets/EarlyWithdrawalFacet.sol";
import {InstantFillFacet} from "../src/facets/InstantFillFacet.sol";
import {InstantMarketFacet} from "../src/facets/InstantMarketFacet.sol";
import {InstantTakeoverFacet} from "../src/facets/InstantTakeoverFacet.sol";
import {LenderCashOutFacet} from "../src/facets/LenderCashOutFacet.sol";
import {MarketLedgerFacet} from "../src/facets/MarketLedgerFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {SaleExitVerdictFacet} from "../src/facets/SaleExitVerdictFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";

/**
 * @title  LenderExitBase
 * @notice Every way a lender can leave an open loan, behind one call. A new
 *         exit adds one member to {Exit}, one branch to {_prepare} and one to
 *         {runExit}; every check below then covers it.
 */
abstract contract LenderExitBase is InstantMarketBase {
    enum Exit {
        DirectSale, // into a standing lender offer
        ListedSale, // the lender's own listing, taken by a buyer
        SlotAtFaceValue, // an Auto-lend slot takes the loan over
        SlotAtAPrice // an Auto-lend slot buys the loan
    }

    /// @dev Held to the enum by {test_theTableNamesEveryExit}.
    uint256 internal constant EXITS = 4;
    uint256 internal constant PRINCIPAL = 1000 ether;

    address internal buyer;
    uint256 internal buyerPk;

    function setUp() public virtual override {
        super.setUp();
        (buyer, buyerPk) = makeAddrAndKey("exitBuyer");
        _newParty("exitBuyer");
        // SetupTest pins the loan-to-value read at 66.66%; these loans' real
        // figure is 50%, the slots' limit.
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector), abi.encode(MAX_INIT_LTV_BPS));
    }

    /// @dev `lender` and `lender2` each have a funded slot that lends, takes
    ///      loans over and buys them.
    function _slots(uint256 exposure) internal {
        address[2] memory who = [lender, lender2];
        for (uint256 i; i < 2; ++i) {
            _slot(who[i], 500, exposure, true);
            vm.prank(who[i]);
            LenderCashOutFacet(address(diamond)).setBuyingSlot(mockERC20, mockCollateralERC20, 0, true, type(uint64).max);
        }
        _age();
    }

    /// @dev `taker` borrows `amount` from `from`'s slot; part repayments
    ///      allowed.
    function _lend(address from, uint256 amount) internal returns (uint256 loanId) {
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(from);
        InstantMarketFacet.InstantBorrowRequest memory req = _req(amount, 2 * amount, 700, amount);
        req.allowsPartialRepay = true;
        (, InstantMarketFacet.InstantFill[] memory fills) = _borrow(req, srcs);
        loanId = fills[0].loanId;
    }

    /// @dev Days pass, with the hourly price checkpoints a slot's price check
    ///      reads.
    function _days(uint256 n) internal {
        vm.warp(vm.getBlockTimestamp() + n * 1 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
    }

    function _isSlot(Exit e) internal pure returns (bool) {
        return e == Exit.SlotAtFaceValue || e == Exit.SlotAtAPrice;
    }

    /// @dev What stands before the exit itself: the buyer's offer, or the
    ///      seller's listing. Returns its offer id (0 for a slot).
    function _prepare(Exit e, uint256 loanId, address seller) internal returns (uint256 offerId) {
        if (_isSlot(e)) return 0;
        if (e == Exit.DirectSale) {
            LibVaipakam.Loan memory loan = _loan(loanId);
            uint256 end = uint256(loan.startTime) + uint256(loan.durationDays) * 1 days;
            LibVaipakam.CreateOfferParams memory p;
            p.offerType = LibVaipakam.OfferType.Lender;
            p.lendingAsset = mockERC20;
            p.amount = loan.principal;
            p.amountMax = loan.principal;
            p.interestRateBps = loan.interestRateBps;
            p.interestRateBpsMax = loan.interestRateBps;
            p.collateralAsset = mockCollateralERC20;
            p.collateralAmount = loan.collateralAmount;
            p.collateralAmountMax = loan.collateralAmount;
            // Two days more than are left: a standing offer covers the loan's
            // last day of grace, and a shorter term has a shorter grace.
            p.durationDays = (end - vm.getBlockTimestamp() + 1 days - 1) / 1 days + 2;
            p.creatorRiskAndTermsConsent = true;
            p.prepayAsset = mockERC20;
            p.allowsPartialRepay = loan.allowsPartialRepay;
            p.fillMode = LibVaipakam.FillMode.Partial;
            vm.prank(buyer);
            offerId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        } else {
            uint256 rate = _loan(loanId).interestRateBps;
            vm.prank(seller);
            EarlyWithdrawalFacet(address(diamond)).createLoanSaleOffer(
                loanId, rate, true, 2 days, 0, type(uint256).max, type(uint64).max
            );
            offerId = SaleExitVerdictFacet(address(diamond)).getLoanSaleOffer(loanId);
        }
        LibTestTiming.backdateTerms(address(diamond), offerId);
    }

    /// @dev The exit. External, so a refusal unwinds it whole and is read.
    function runExit(Exit e, uint256 loanId, address seller, address incomingSlot, uint256 offerId) external {
        require(msg.sender == address(this), "test only");
        uint64 until = uint64(vm.getBlockTimestamp() + 1 hours);
        if (e == Exit.DirectSale) {
            vm.prank(seller);
            EarlyWithdrawalDirectFacet(address(diamond)).sellLoanViaBuyOffer(
                loanId, offerId, 0, type(uint256).max, type(uint64).max
            );
        } else if (e == Exit.ListedSale) {
            LibAcceptTerms.AcceptTerms memory t =
                LibAcceptTestSigner.buildSaleTerms(address(diamond), buyer, offerId, true, loanId);
            bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, buyerPk);
            vm.prank(buyer);
            OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);
        } else if (e == Exit.SlotAtFaceValue) {
            vm.prank(seller);
            InstantTakeoverFacet(address(diamond)).takeoverInstant(loanId, incomingSlot, 0, until);
        } else {
            vm.prank(seller);
            InstantTakeoverFacet(address(diamond)).sellToSlot(loanId, incomingSlot, 0, 0, until);
        }
    }

    function _live(address who) internal view returns (uint256 live) {
        (,, live) = MarketLedgerFacet(address(diamond)).getSlotLedger(who, mockERC20, mockCollateralERC20, 0);
    }
}

/**
 * @title  LenderExitTableTest
 * @notice One table over every lender exit ({LenderExitBase.Exit}): after each
 *         one, every record that follows the lender position is where the
 *         position is.
 */
contract LenderExitTableTest is LenderExitBase {
    struct Records {
        uint256 outLive; // live principal of the slot that leaves
        uint256 inLive; // live principal of the slot that comes in
        uint256 held; // paid while the loan is open, waiting for the holder
        uint256 reserved; // the held money's reservation
        address reservedIn;
        uint256 lent; // the pair's figures
        uint256 fromSlots;
        uint256 instant;
        uint256 lentAll; // the asset's figures
        uint256 fromSlotsAll;
    }

    function _records(uint256 loanId) internal view returns (Records memory r) {
        r.outLive = _live(lender);
        r.inLive = _live(lender2);
        (, r.held,,) = ClaimViewFacet(address(diamond)).getHeldForLender(loanId);
        (r.reserved, r.reservedIn,,,,,,) = CollateralLienFacet(address(diamond)).getLoanReservations(loanId);
        (r.lent, r.fromSlots, r.instant) =
            MarketLedgerFacet(address(diamond)).getPairLedger(mockERC20, mockCollateralERC20);
        (,, r.lentAll, r.fromSlotsAll,) = MarketLedgerFacet(address(diamond)).getMarketLedger(mockERC20);
    }

    /// @dev Every record, after `e` moved loan `loanId` away from `lender`.
    function _assertFollowed(Exit e, uint256 loanId, Records memory b) internal view {
        Records memory a = _records(loanId);
        uint256 principal = _loan(loanId).principal;
        address holder = _isSlot(e) ? lender2 : buyer;
        assertEq(_loan(loanId).lender, holder, "the position moved");

        assertEq(b.outLive, principal, "before: the outgoing slot holds it");
        assertEq(a.outLive, 0, "the outgoing slot holds nothing");
        assertEq(a.inLive, _isSlot(e) ? principal : 0, "the incoming slot holds it, if a slot took it");
        assertEq(MarketLedgerFacet(address(diamond)).getLoanLentRecord(loanId).fromSlot, _isSlot(e), "held by a slot");

        assertEq(a.lent, b.lent, "lent on the pair");
        assertEq(a.instant, b.instant, "how the loan was opened");
        assertEq(a.fromSlots, a.outLive + a.inLive, "lent from slots is what the slots hold");
        assertEq(a.lentAll, b.lentAll, "lent in the asset");
        assertEq(a.fromSlotsAll, a.fromSlots, "the asset's figure is the pair's");

        assertEq(a.reserved, a.held, "all held money is reserved");
        if (a.held != 0) {
            assertEq(a.reservedIn, mockERC20, "in the loan's asset");
            assertGe(_vaultBal(holder, mockERC20), a.held, "in the new holder's vault");
        }
    }

    /// @dev Nothing an exit records has moved.
    function _assertUntouched(uint256 loanId, Records memory b) internal view {
        assertEq(keccak256(abi.encode(_records(loanId))), keccak256(abi.encode(b)), "no record moved");
        assertEq(_loan(loanId).lender, lender, "the position stays");
    }

    /// @dev Half the principal is repaid while the holder can't be paid, so it
    ///      is held for the lender position.
    function _repayHalfHeld(uint256 loanId) internal {
        MockSanctionsList list = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        list.setFlagged(lender, true);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayPartial(loanId, PRINCIPAL / 2);
        list.setFlagged(lender, false);
        (, uint256 held,,) = ClaimViewFacet(address(diamond)).getHeldForLender(loanId);
        assertGe(held, PRINCIPAL / 2, "held for the lender position");
    }

    function test_theTableNamesEveryExit() public pure {
        assertEq(uint256(type(Exit).max) + 1, EXITS);
    }

    function test_everyExit_everyRecordFollowsThePosition() public {
        _slots(PRINCIPAL);
        uint256 loanId = _lend(lender, PRINCIPAL);
        _days(5);
        uint256 state = vm.snapshotState();
        for (uint256 i; i < EXITS; ++i) {
            Exit e = Exit(i);
            uint256 offerId = _prepare(e, loanId, lender);
            Records memory before = _records(loanId);
            this.runExit(e, loanId, lender, lender2, offerId);
            _assertFollowed(e, loanId, before);
            vm.revertToState(state);
        }
    }

    /// With money held for the position: a sale moves it, with its
    /// reservation, to the buyer; a slot waits until the holder has claimed it.
    function test_everyExit_withHeldMoney() public {
        _slots(PRINCIPAL);
        uint256 loanId = _lend(lender, PRINCIPAL);
        _days(5);
        _repayHalfHeld(loanId);
        uint256 state = vm.snapshotState();
        for (uint256 i; i < EXITS; ++i) {
            Exit e = Exit(i);
            uint256 offerId = _prepare(e, loanId, lender);
            Records memory before = _records(loanId);
            if (_isSlot(e)) {
                vm.expectRevert(
                    abi.encodeWithSelector(InstantTakeoverFacet.InstantTakeoverHeld.selector, loanId, before.held)
                );
                this.runExit(e, loanId, lender, lender2, offerId);
                _assertUntouched(loanId, before);
                vm.prank(lender);
                ClaimFacet(address(diamond)).claimHeldForLender(loanId);
                before = _records(loanId);
                assertEq(before.held, 0, "claimed");
            }
            this.runExit(e, loanId, lender, lender2, offerId);
            _assertFollowed(e, loanId, before);
            if (!_isSlot(e)) {
                assertGe(_records(loanId).held, PRINCIPAL / 2, "the held principal went with the position");
            }
            vm.revertToState(state);
        }
    }

    /// A payment frozen for the seller carries the seller's name. Once
    /// the seller has read clean and sold, the money is the buyer's: the
    /// seller being listed again, or the list falling silent, stops nothing.
    function test_everySale_aFreezeEndsWithTheSeller() public {
        _slots(PRINCIPAL);
        uint256 loanId = _lend(lender, PRINCIPAL);
        _days(5);
        _repayHalfHeld(loanId);
        ClaimViewFacet views = ClaimViewFacet(address(diamond));
        assertEq(views.getFrozenClaimant(loanId, true), lender, "frozen for the seller");
        MockSanctionsList list = MockSanctionsList(ProfileFacet(address(diamond)).getSanctionsOracle());
        uint256 state = vm.snapshotState();
        for (uint256 i; i < 2 * EXITS; ++i) {
            Exit e = Exit(i / 2);
            if (_isSlot(e)) continue; // held money is claimed before a slot takes a loan
            uint256 offerId = _prepare(e, loanId, lender);
            this.runExit(e, loanId, lender, lender2, offerId);
            assertEq(views.getFrozenClaimant(loanId, true), address(0), "ended with the sale");
            uint256 held = _records(loanId).held;
            if (i % 2 == 0) list.setFlagged(lender, true);
            else list.setRevertOnRead(true);
            vm.prank(buyer);
            ClaimFacet(address(diamond)).claimHeldForLender(loanId);
            assertGe(held, PRINCIPAL / 2);
            assertEq(_records(loanId).held, 0, "the buyer collects");
            vm.revertToState(state);
        }
    }

    /// The loan's token starts to charge on transfers. An exit whose payment,
    /// or whose move of the held money, would arrive short is refused whole;
    /// the same exit runs once the token delivers in full again.
    function test_everyExit_withATokenThatCharges() public {
        _slots(PRINCIPAL);
        uint256 loanId = _lend(lender, PRINCIPAL);
        _days(5);
        uint256 plain = vm.snapshotState();
        for (uint256 i; i < EXITS; ++i) {
            _refusedWhileCharging(Exit(i), loanId, address(0));
            vm.revertToState(plain);
        }
        _repayHalfHeld(loanId);
        address sellerVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        uint256 withHeld = vm.snapshotState();
        for (uint256 i; i < EXITS; ++i) {
            if (_isSlot(Exit(i))) continue; // refused while money is held, above
            _refusedWhileCharging(Exit(i), loanId, sellerVault);
            vm.revertToState(withHeld);
        }
    }

    /// @dev `payer` zero: every transfer is charged; otherwise only its own.
    function _refusedWhileCharging(Exit e, uint256 loanId, address payer) private {
        uint256 offerId = _prepare(e, loanId, lender);
        Records memory before = _records(loanId);
        vm.etch(mockERC20, address(new FeeOnTransferERC20Mock("", "", 18)).code);
        FeeOnTransferERC20Mock(mockERC20).setChargedSender(payer);
        FeeOnTransferERC20Mock(mockERC20).setFeeBps(100);
        try this.runExit(e, loanId, lender, lender2, offerId) {
            fail("refused while the token charges");
        } catch {}
        _assertUntouched(loanId, before);
        FeeOnTransferERC20Mock(mockERC20).setFeeBps(0);
        this.runExit(e, loanId, lender, lender2, offerId);
        _assertFollowed(e, loanId, before);
    }
}
