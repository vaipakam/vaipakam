// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {InstantMarketBase} from "./InstantMarketTest.t.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {CollateralLienFacet} from "../src/facets/CollateralLienFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {ReadyBalanceFacet} from "../src/facets/ReadyBalanceFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {SettlementLegFacet} from "../src/facets/SettlementLegFacet.sol";
import {TreasuryParkFacet} from "../src/facets/TreasuryParkFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {WeirdERC20Mock} from "./mocks/WeirdERC20Mock.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {defaultQuote} from "./helpers/ForcedSaleQuote.sol";

/**
 * @title  VaultOwedFiguresTest
 * @notice What rests in a vault for somebody else is reserved there, in every
 *         asset, until it is paid: a lender side's final claim, the payments
 *         held for the lender side while a loan runs, and a rental's prepaid
 *         rent and buffer. The vault's owner can neither withdraw nor spend
 *         any of it, and its rightful holder is always paid in full.
 */
contract VaultOwedFiguresTest is InstantMarketBase {
    address internal holder;

    function setUp() public override {
        super.setUp();
        holder = _newParty("owedHolder");
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _free(address who, address asset) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).freeHolding(who, uint8(LibVaipakam.AssetType.ERC20), asset, 0);
    }

    function _own(address who, address asset) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, asset, 0);
    }

    /// @dev `who` owns nothing in `asset`, and no step can take the vault's
    ///      balance of it: not a withdrawal, and not a spend with no wallet
    ///      money behind it.
    function _assertNothingToSpend(address who, address asset, uint256 amount) internal {
        assertEq(_free(who, asset), 0, "nothing free in the vault");
        assertEq(ReadyBalanceFacet(address(diamond)).readySpendable(who, asset), 0, "nothing to spend");
        vm.startPrank(who);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.AmountExceedsFree.selector, amount, 0));
        VaultDepositoryFacet(address(diamond)).withdrawFromVault(
            who, uint8(LibVaipakam.AssetType.ERC20), asset, 0, amount, who, amount
        );
        ERC20(asset).approve(address(diamond), 0);
        vm.stopPrank();
        try this.addToLendingBalance(who, asset, amount) {
            fail("the vault's balance was spent");
        } catch (bytes memory why) {
            // The whole amount is asked of the wallet, which approved none.
            assertEq(
                why,
                abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(diamond), 0, amount),
                "asks the wallet for all of it"
            );
        }
    }

    function addToLendingBalance(address who, address asset, uint256 amount) external {
        vm.prank(who);
        LibTestOfferPost.addLendingBalance(address(diamond), asset, amount);
    }

    function _move(address from, address to, uint256 tokenId) internal {
        LibTestPositionNFT.waitOutCooldown(address(diamond), tokenId);
        vm.prank(from);
        LibTestPositionNFT.core(address(diamond)).transferFrom(from, to, tokenId);
    }

    function _offerParams(LibVaipakam.OfferType side, bool rental, uint256 amount, uint256 coll)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory p)
    {
        p.offerType = side;
        p.lendingAsset = rental ? mockNft721 : mockERC20;
        p.amount = amount;
        p.amountMax = amount;
        p.interestRateBps = rental ? 0 : 500;
        p.interestRateBpsMax = rental ? 0 : 500;
        p.collateralAsset = rental ? address(0) : mockCollateralERC20;
        p.collateralAmount = coll;
        p.collateralAmountMax = coll;
        p.durationDays = rental ? 10 : TERM;
        p.assetType = rental ? LibVaipakam.AssetType.ERC721 : LibVaipakam.AssetType.ERC20;
        p.tokenId = rental ? 1 : 0;
        p.quantity = rental ? 1 : 0;
        p.creatorRiskAndTermsConsent = true;
        p.prepayAsset = mockERC20;
        p.collateralAssetType = LibVaipakam.AssetType.ERC20;
        p.allowsPartialRepay = !rental;
        p.fillMode = LibVaipakam.FillMode.Partial;
        p.maxLiqDiscountBps = 10_000;
    }

    function _open(bool rental) internal returns (LibVaipakam.Loan memory l) {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(
            address(diamond),
            _offerParams(LibVaipakam.OfferType.Lender, rental, rental ? 10 ether : 1000 ether, rental ? 0 : 1800 ether),
            type(uint64).max
        );
        uint256 loanId = LibAcceptTestSigner.signAndAccept(address(diamond), borrower, borrowerPk, offerId);
        l = _loan(loanId);
    }

    function _rent(uint256 loanId) internal view returns (uint256 rent) {
        (,,,,,, rent,) = CollateralLienFacet(address(diamond)).getLoanReservations(loanId);
    }

    // ─── The lender side ─────────────────────────────────────────────────

    function test_finalClaimBelongsToTheHolderOfTheMovedToken() public {
        LibVaipakam.Loan memory l = _open(false);
        vm.warp(vm.getBlockTimestamp() + 20 days);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(l.id);
        (,, uint256 owed, address asset,,,,) = CollateralLienFacet(address(diamond)).getLoanReservations(l.id);
        assertEq(asset, mockERC20);
        assertGe(owed, 1000 ether, "the final claim is reserved");
        _move(lender, holder, l.lenderTokenId);

        _assertNothingToSpend(lender, mockERC20, 100 ether);

        uint256 before = _own(holder, mockERC20);
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsLender(l.id);
        assertEq(_own(holder, mockERC20) - before, owed, "the holder is paid in full");
        (,, owed,,,,,) = CollateralLienFacet(address(diamond)).getLoanReservations(l.id);
        assertEq(owed, 0, "the reservation ends with the claim");
        assertEq(_free(lender, mockERC20), 0);
    }

    function test_heldPaymentAndCollateralClaimAreReservedApart() public {
        LibVaipakam.Loan memory l = _open(false);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(l.id, 300 ether);
        (uint256 held, address heldAsset,,,,,,) = CollateralLienFacet(address(diamond)).getLoanReservations(l.id);
        if (held != 0) assertEq(heldAsset, mockERC20);
        assertLe(_free(lender, mockERC20), _own(lender, mockERC20), "held money is not the owner's");

        // The loan ends in kind: the collateral is reserved beside what was
        // held, each in its own record.
        _collapseCollateral(l.id);
        LibVaipakam.Loan memory live = _loan(l.id);
        vm.warp(vm.getBlockTimestamp() + uint256(live.durationDays) * 1 days + 60 days);
        uint256 quote = defaultQuote(address(diamond), l.id);
        DefaultedFacet(address(diamond)).triggerDefault(l.id, quote, defaultAdapterCalls());
        (uint256 heldAfter,, uint256 finalOwed, address finalAsset,,,,) =
            CollateralLienFacet(address(diamond)).getLoanReservations(l.id);
        assertEq(heldAfter, held, "the held record is untouched");
        assertEq(finalAsset, mockCollateralERC20, "in kind");
        assertGt(finalOwed, 0);
        _move(lender, holder, l.lenderTokenId);
        assertEq(_free(lender, finalAsset), _own(lender, finalAsset), "only the owner's own is free");

        uint256 before = _own(holder, finalAsset);
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsLender(l.id);
        assertGe(_own(holder, finalAsset) - before, finalOwed);
        assertLe(_free(lender, mockERC20), _own(lender, mockERC20));
    }

    // ─── Prepaid rent ────────────────────────────────────────────────────

    function test_prepaidRentIsReservedAndFallsWithEachDay() public {
        LibVaipakam.Loan memory l = _open(true);
        uint256 pool = l.prepayAmount + l.bufferAmount;
        assertEq(_rent(l.id), pool, "reserved at the opening");
        _assertNothingToSpend(borrower, mockERC20, 1 ether);

        vm.warp(vm.getBlockTimestamp() + 1 days + 1);
        RepayPeriodicFacet(address(diamond)).autoDeductDaily(l.id);
        assertEq(_rent(l.id), pool - 10 ether, "one day's rent");
        assertEq(_free(borrower, mockERC20), 0);
    }

    /// @dev A day's rent is served in full from a listed renter's vault: the
    ///      treasury's share is delivered with the lender side's.
    function test_dailyRentFromAListedRenterIsDelivered() public {
        LibVaipakam.Loan memory l = _open(true);
        uint256 pool = l.prepayAmount + l.bufferAmount;
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);
        vm.warp(vm.getBlockTimestamp() + 1 days + 1);
        RepayPeriodicFacet(address(diamond)).autoDeductDaily(l.id);
        assertEq(_rent(l.id), pool - 10 ether, "one day's rent");
        (uint256 parked,) = TreasuryParkFacet(address(diamond)).getParkedTreasury(borrower, mockERC20);
        assertEq(parked, 0, "nothing set aside for the treasury");
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, borrower));
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
    }

    function test_defaultTakesTheRentFromTheReservation() public {
        LibVaipakam.Loan memory l = _open(true);
        vm.warp(vm.getBlockTimestamp() + 60 days);
        DefaultedFacet(address(diamond)).triggerDefault(l.id, 0, defaultAdapterCalls());
        assertEq(_rent(l.id), 0, "ended");
        (,, uint256 owed, address asset,,,,) = CollateralLienFacet(address(diamond)).getLoanReservations(l.id);
        assertEq(asset, mockERC20);
        assertGt(owed, 0, "the lender side's rent");
        _move(lender, holder, l.lenderTokenId);
        assertLe(_free(lender, mockERC20), _own(lender, mockERC20));
        assertLe(_free(borrower, mockERC20), _own(borrower, mockERC20));
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsLender(l.id);
        assertGe(_own(holder, mockERC20), owed);
    }

    function test_vaultFreeNeverPassesTheOwnersOwnMoney_openRentalOffer() public {
        vm.prank(borrower);
        LibTestOfferPost.poster().createOffer(
            address(diamond), _offerParams(LibVaipakam.OfferType.Borrower, true, 10 ether, 0), type(uint64).max
        );
        assertEq(_free(borrower, mockERC20), 0, "a posted rental's prepayment is set aside");
        _assertNothingToSpend(borrower, mockERC20, 1 ether);
    }

    /// @custom:statement VLT-148
    function test_leftoverRentWaitsForTheRentersPositionHolder_fullRepayment() public {
        LibVaipakam.Loan memory l = _open(true);
        _move(borrower, holder, l.borrowerTokenId);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        // A rental is returned by the renter on its record; the leftover is
        // still the position holder's.
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(l.id);
        _leftoverIsTheHolders(l);
    }

    /// @custom:statement VLT-148
    function test_leftoverRentWaitsForTheRentersPositionHolder_earlyClose() public {
        LibVaipakam.Loan memory l = _open(true);
        _move(borrower, holder, l.borrowerTokenId);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(holder);
        PrecloseFacet(address(diamond)).precloseDirect(l.id);
        _leftoverIsTheHolders(l);
    }

    function _leftoverIsTheHolders(LibVaipakam.Loan memory l) private {
        uint256 left = _rent(l.id);
        assertGt(left, 0, "the leftover stays reserved");
        _assertNothingToSpend(borrower, mockERC20, left);
        uint256 before = _own(holder, mockERC20);
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsBorrower(l.id);
        assertEq(_own(holder, mockERC20) - before, left, "paid to the position's holder");
        assertEq(_rent(l.id), 0);
        assertEq(_free(borrower, mockERC20), 0);
    }

    /// @custom:statement VLT-148
    function test_handoverPaysTheLeftoverRentToTheHolderAndReservesTheNewRenters() public {
        LibVaipakam.Loan memory l = _open(true);
        _move(borrower, holder, l.borrowerTokenId);
        LibVaipakam.CreateOfferParams memory p = _offerParams(LibVaipakam.OfferType.Borrower, true, 10 ether, 0);
        p.durationDays = 5;
        vm.prank(taker);
        uint256 offerId =
            LibTestOfferPost.poster().createTakeoverOffer(address(diamond), l.id, p, type(uint64).max);
        LibTestTiming.backdateTerms(address(diamond), offerId);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        uint256 before = _own(holder, mockERC20);
        vm.prank(holder);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(l.id, offerId, type(uint64).max);

        LibVaipakam.Loan memory now_ = _loan(l.id);
        assertEq(now_.borrower, taker);
        // Rent due: the 2 days used, and the 3 of the 10 paid days the new
        // renter's 5-day term does not cover. The rest and the buffer return.
        assertEq(
            _own(holder, mockERC20) - before,
            l.prepayAmount + l.bufferAmount - (2 + 3) * l.principal,
            "the leaving side's exact leftover, to its holder"
        );
        assertEq(_free(borrower, mockERC20), 0, "nothing left with the first renter");
        assertEq(_rent(l.id), now_.prepayAmount + now_.bufferAmount, "the new renter's prepayment");
        _assertNothingToSpend(taker, mockERC20, 1 ether);
    }

    /// @dev Collateral worth far less than the debt goes to the lender side
    ///      in kind at the default.
    function _collapseCollateral(uint256 loanId) private {
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId), abi.encode(uint256(12_000))
        );
    }

    /// @dev The incoming borrower's offer set aside more than the loan takes.
    function _handOver(LibVaipakam.Loan memory l) private {
        LibVaipakam.CreateOfferParams memory p =
            _offerParams(LibVaipakam.OfferType.Borrower, false, l.principal, l.collateralAmount);
        p.collateralAmountMax = l.collateralAmount + 200 ether;
        p.durationDays = 5;
        // A lower rate leaves the lender side a shortfall the leaving side pays.
        p.interestRateBps = 100;
        p.interestRateBpsMax = 100;
        vm.prank(taker);
        uint256 offerId =
            LibTestOfferPost.poster().createTakeoverOffer(address(diamond), l.id, p, type(uint64).max);
        LibTestTiming.backdateTerms(address(diamond), offerId);
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(l.id, offerId, type(uint64).max);
        assertEq(_loan(l.id).borrower, taker);
    }

    function test_handoverReturnsTheCollateralTheLoanDoesNotTake() public {
        LibVaipakam.Loan memory l = _open(false);
        uint256 before = _own(taker, mockCollateralERC20);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        _handOver(l);
        assertEq(_own(taker, mockCollateralERC20) - before, 200 ether, "the rest is the new borrower's own again");
        assertEq(_free(taker, mockCollateralERC20), _own(taker, mockCollateralERC20), "and free");
        uint256 out = _own(taker, mockCollateralERC20);
        vm.prank(taker);
        VaultDepositoryFacet(address(diamond)).withdrawFromVault(
            taker, uint8(LibVaipakam.AssetType.ERC20), mockCollateralERC20, 0, out, taker, out
        );
    }

    function test_heldAtAHandoverThenAnInKindEndAreReservedApart() public {
        LibVaipakam.Loan memory l = _open(false);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        _handOver(l);
        (uint256 held, address heldAsset,,,,,,) = CollateralLienFacet(address(diamond)).getLoanReservations(l.id);
        assertGt(held, 0, "the leaving side's payment is held for the lender side");
        assertEq(heldAsset, mockERC20);
        _assertNothingToSpend(lender, mockERC20, held);

        _collapseCollateral(l.id);
        vm.warp(vm.getBlockTimestamp() + 65 days);
        uint256 quote = defaultQuote(address(diamond), l.id);
        DefaultedFacet(address(diamond)).triggerDefault(l.id, quote, defaultAdapterCalls());
        (uint256 heldAfter,, uint256 finalOwed, address finalAsset,,,,) =
            CollateralLienFacet(address(diamond)).getLoanReservations(l.id);
        assertEq(heldAfter, held);
        assertEq(finalAsset, mockCollateralERC20);
        assertGt(finalOwed, 0);
        _move(lender, holder, l.lenderTokenId);
        _assertNothingToSpend(lender, mockERC20, held);
        assertEq(_free(lender, finalAsset), _own(lender, finalAsset), "only the owner's own is free");

        uint256 lent = _own(holder, mockERC20);
        uint256 coll = _own(holder, mockCollateralERC20);
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsLender(l.id);
        assertEq(_own(holder, mockERC20) - lent, held, "what was held");
        assertEq(_own(holder, mockCollateralERC20) - coll, finalOwed, "and the collateral");
    }

    /// @dev A default always completes: where the renter's vault holds less
    ///      than the prepayment, the lender side takes what is there.
    function test_shortPrepaymentNeverBlocksTheDefault() public {
        LibVaipakam.Loan memory l = _open(true);
        address v = _vaultOf(borrower);
        vm.prank(v);
        ERC20(mockERC20).transfer(address(0xdead), 50 ether);
        vm.warp(vm.getBlockTimestamp() + 60 days);
        DefaultedFacet(address(diamond)).triggerDefault(l.id, 0, defaultAdapterCalls());
        assertEq(uint8(_loan(l.id).status), uint8(LibVaipakam.LoanStatus.Defaulted));
        assertEq(_rent(l.id), 0);
        // The lender side's rent comes first: here it takes all that is there,
        // and the treasury's two shares bear what is missing before it does.
        (,, uint256 owed,,,,,) = CollateralLienFacet(address(diamond)).getLoanReservations(l.id);
        assertEq(owed, l.prepayAmount + l.bufferAmount - 50 ether, "all that was there");
    }

    // ─── A rental's default when the token refuses a move ────────────────

    /// @dev Turns the prepayment's token into one that can refuse moves,
    ///      keeping every balance and approval.
    function _refusable() private returns (WeirdERC20Mock w) {
        vm.etch(mockERC20, address(new WeirdERC20Mock("Weird", "WRD", 18)).code);
        w = WeirdERC20Mock(mockERC20);
    }

    function _defaultRental(LibVaipakam.Loan memory l) private {
        vm.warp(uint256(l.startTime) + 60 days);
        DefaultedFacet(address(diamond)).triggerDefault(l.id, 0, defaultAdapterCalls());
        assertEq(uint8(_loan(l.id).status), uint8(LibVaipakam.LoanStatus.Defaulted), "the default finished");
        assertEq(_rent(l.id), 0, "the rental's reservation ended");
    }

    /// @dev The lender side's rent waits in the renter's vault, reserved and
    ///      out of the renter's reach; once the token moves again the
    ///      position's holder claims all of it.
    function _assertRentWaitsThenIsClaimed(LibVaipakam.Loan memory l, WeirdERC20Mock w, address blocked) private {
        uint256 due = l.prepayAmount - l.prepayAmount / 10;
        LibVaipakam.ParkedLeg memory leg = SettlementLegFacet(address(diamond)).getParkedLenderLeg(l.id);
        assertEq(leg.payer, borrower, "it waits in the renter's vault");
        assertEq(leg.amount, due, "the whole of the lender side's rent");
        assertEq(_free(borrower, mockERC20), 0, "none of it is the renter's to use");

        w.setPaused(false);
        if (blocked != address(0)) w.setFrozen(blocked, false);
        uint256 before = _own(lender, mockERC20);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(l.id);
        assertEq(_own(lender, mockERC20) - before, due, "claimed in full");
        assertEq(SettlementLegFacet(address(diamond)).getParkedLenderLeg(l.id).amount, 0, "nothing waits");
        assertEq(_free(borrower, mockERC20), 0, "and nothing was left loose");
    }

    function test_rentalDefaultFinishesWhileTheTokenIsPaused() public {
        LibVaipakam.Loan memory l = _open(true);
        WeirdERC20Mock w = _refusable();
        w.setPaused(true);
        _defaultRental(l);
        (uint256 waiting,) = TreasuryParkFacet(address(diamond)).getParkedTreasury(borrower, mockERC20);
        assertEq(waiting, l.prepayAmount / 10 + l.bufferAmount, "the treasury's two shares wait too");
        w.setPaused(false);
        TreasuryParkFacet(address(diamond)).releaseParkedTreasury(borrower, mockERC20);
        w.setPaused(true);
        _assertRentWaitsThenIsClaimed(l, w, address(0));
    }

    function test_rentalDefaultFinishesWhileTheOwnersVaultIsBlocked() public {
        LibVaipakam.Loan memory l = _open(true);
        address v = _vaultOf(lender);
        WeirdERC20Mock w = _refusable();
        w.setFrozen(v, true);
        _defaultRental(l);
        (uint256 waiting,) = TreasuryParkFacet(address(diamond)).getParkedTreasury(borrower, mockERC20);
        assertEq(waiting, 0, "the treasury was paid");
        _assertRentWaitsThenIsClaimed(l, w, v);
    }

    function test_rentalDefaultFinishesWhileTheRentersVaultIsBlocked() public {
        LibVaipakam.Loan memory l = _open(true);
        address v = _vaultOf(borrower);
        WeirdERC20Mock w = _refusable();
        w.setFrozen(v, true);
        _defaultRental(l);
        w.setFrozen(v, false);
        TreasuryParkFacet(address(diamond)).releaseParkedTreasury(borrower, mockERC20);
        w.setFrozen(v, true);
        _assertRentWaitsThenIsClaimed(l, w, v);
    }

    function test_rentalDefaultFinishesForARenterFlaggedAfterTheStart() public {
        LibVaipakam.Loan memory l = _open(true);
        MockSanctionsList m = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);
        _defaultRental(l);
        uint256 before = _own(lender, mockERC20);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(l.id);
        assertEq(_own(lender, mockERC20) - before, l.prepayAmount - l.prepayAmount / 10, "the lender side is whole");
        assertEq(_free(borrower, mockERC20), 0);
    }

    function _vaultOf(address who) private returns (address) {
        return VaultDepositoryLike(address(diamond)).getOrCreateUserVault(who);
    }
}

interface VaultDepositoryLike {
    function getOrCreateUserVault(address user) external returns (address);
}
