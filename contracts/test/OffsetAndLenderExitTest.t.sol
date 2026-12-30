// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestAccessLevel} from "./helpers/LibTestAccessLevel.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LenderExitBase} from "./LenderExitTableTest.t.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {LenderAdvanceFacet} from "../src/facets/LenderAdvanceFacet.sol";
import {LenderCashOutFacet} from "../src/facets/LenderCashOutFacet.sol";
import {LenderSideFacet} from "../src/facets/LenderSideFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {PartialWithdrawalFacet} from "../src/facets/PartialWithdrawalFacet.sol";
import {PrecloseOffsetFacet} from "../src/facets/PrecloseOffsetFacet.sol";
import {SaleExitVerdictFacet} from "../src/facets/SaleExitVerdictFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";

/**
 * @title  OffsetAndLenderExitTest
 * @notice The borrower's open offset and the lender's own ways out stand
 *         beside each other: neither refuses the other, and the offset, when
 *         it is taken, pays whoever holds the lender position then.
 */
contract OffsetAndLenderExitTest is LenderExitBase {
    /// @dev `taker` posts an offset on `loanId`.
    function _postOffset(uint256 loanId) internal returns (uint256 offsetId) {
        LibVaipakam.Loan memory loan = _loan(loanId);
        vm.prank(taker);
        offsetId = PrecloseOffsetFacet(address(diamond)).offsetWithNewOffer(
            loanId, 500, 15, mockCollateralERC20, loan.collateralAmount, true, mockERC20, true, type(uint64).max
        );
        LibTestTiming.backdateTerms(address(diamond), offsetId);
    }

    /// @dev A new borrower takes the offset, which closes `loanId`.
    function _takeOffset(uint256 loanId, uint256 offsetId) internal {
        address incoming = _newParty("offsetTaker");
        (, uint256 pk) = makeAddrAndKey("offsetTaker");
        LibAcceptTestSigner.signAndAccept(address(diamond), incoming, pk, offsetId, true, loanId);
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid), "the loan is repaid");
        assertEq(SaleExitVerdictFacet(address(diamond)).getLoanOffsetOffer(loanId), 0, "the offset is done");
    }

    function _held(uint256 loanId) internal view returns (uint256 held) {
        (, held,,) = ClaimViewFacet(address(diamond)).getHeldForLender(loanId);
    }

    /// Every exit runs beside an open offset, leaves it open, and the offset
    /// then pays the new holder the principal and the interest since the sale.
    function test_everyExit_besideAnOffset_offsetPaysTheNewHolder() public {
        _slots(PRINCIPAL);
        uint256 loanId = _lend(lender, PRINCIPAL);
        _days(5);
        uint256 offsetId = _postOffset(loanId);
        uint256 state = vm.snapshotState();
        for (uint256 i; i < EXITS; ++i) {
            Exit e = Exit(i);
            uint256 offerId = _prepare(e, loanId, lender);
            this.runExit(e, loanId, lender, lender2, offerId);
            address holder = _isSlot(e) ? lender2 : buyer;
            assertEq(_loan(loanId).lender, holder, "the position moved");
            assertEq(
                SaleExitVerdictFacet(address(diamond)).getLoanOffsetOffer(loanId), offsetId, "the offset stays open"
            );

            _days(3);
            uint256 sellerBefore = _vaultBal(lender, mockERC20);
            uint256 holderBefore = _vaultBal(holder, mockERC20);
            _takeOffset(loanId, offsetId);
            uint256 toHolder = _vaultBal(holder, mockERC20) - holderBefore;
            uint256 toSeller = _vaultBal(lender, mockERC20) - sellerBefore;
            assertGt(toHolder, PRINCIPAL, "principal and interest reach the new holder");
            assertEq(toHolder, _held(loanId), "and wait there for the claim");
            assertGt(toSeller, 0, "the seller is paid the interest they earned");
            assertLt(toSeller, PRINCIPAL / 100, "and no principal");

            vm.prank(holder);
            ClaimFacet(address(diamond)).claimAsLender(loanId);
            vm.revertToState(state);
        }
    }

    /// An open listing does not stop an offset. Taking the offset closes the
    /// loan and pays the lister; the listing can no longer be bought, anyone
    /// clears it, and the lister claims.
    function test_offsetBesideAListing_paysTheLister() public {
        _slots(PRINCIPAL);
        uint256 loanId = _lend(lender, PRINCIPAL);
        _days(5);
        uint256 saleOfferId = _prepare(Exit.ListedSale, loanId, lender);
        uint256 offsetId = _postOffset(loanId);

        uint256 before = _vaultBal(lender, mockERC20);
        _takeOffset(loanId, offsetId);
        assertGt(_vaultBal(lender, mockERC20) - before, PRINCIPAL, "the lister is paid");

        uint256 buyerBefore = _vaultBal(buyer, mockERC20) + _walletBal(buyer);
        try this.runExit(Exit.ListedSale, loanId, lender, lender2, saleOfferId) {
            fail("a closed loan can't be bought");
        } catch {}
        assertEq(_vaultBal(buyer, mockERC20) + _walletBal(buyer), buyerBefore, "the buyer paid nothing");

        OfferCancelFacet(address(diamond)).teardownStaleSaleListing(loanId);
        assertEq(SaleExitVerdictFacet(address(diamond)).getLoanSaleOffer(loanId), 0, "the listing is cleared");
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    /// While a listing is open no collateral goes back to the borrower, with
    /// or without an offset beside it.
    function test_listingBesideAnOffset_stillHoldsTheCollateral() public {
        _slots(PRINCIPAL);
        uint256 loanId = _lend(lender, PRINCIPAL);
        _days(5);
        _postOffset(loanId);
        _prepare(Exit.ListedSale, loanId, lender);
        vm.prank(taker);
        vm.expectRevert(PartialWithdrawalFacet.SaleListingActive.selector);
        PartialWithdrawalFacet(address(diamond)).partialWithdrawCollateral(loanId, 1 ether);
    }

    /// The lender takes a part of the money now beside an open offset. When
    /// the offset is taken the advance is paid first, the holder the rest.
    function test_advanceBesideAnOffset_isPaidFirst() public {
        LibTestAccessLevel.mockFirst(address(diamond), mockERC20, mockCollateralERC20);
        vm.prank(owner);
        LenderAdvanceFacet(address(diamond)).setAdvancesEnabled(true);
        _slots(PRINCIPAL);
        vm.prank(lender2);
        LenderAdvanceFacet(address(diamond)).setAdvanceSlot(mockERC20, mockCollateralERC20, 0, true, 0);
        uint256 loanId = _lend(lender, PRINCIPAL);
        vm.roll(block.number + 1);
        _days(5);
        uint256 offsetId = _postOffset(loanId);

        uint256 tokenId = _loan(loanId).lenderTokenId;
        vm.prank(lender);
        LenderAdvanceFacet(address(diamond)).takeAdvance(
            tokenId, lender2, 0, 300 ether, 500, 0, uint64(vm.getBlockTimestamp() + 1 hours)
        );
        LenderCashOutFacet.CashOptions memory o =
            LenderCashOutFacet(address(diamond)).cashOptions(tokenId, lender, 0);
        assertEq(uint8(o.openRoute), uint8(LenderCashOutFacet.OpenRoute.Advance), "the lender's own route");
        assertEq(o.offsetOfferId, offsetId, "the offset is stated beside it");

        _days(3);
        _takeOffset(loanId, offsetId);
        (LibVaipakam.Advance memory a,) = LenderSideFacet(address(diamond)).getAdvance(loanId);
        assertEq(a.principalOwed, 0, "the advance is covered first");
        uint256 rest = _held(loanId);
        assertGt(rest, PRINCIPAL - 301 ether, "the holder has the rest");
        assertLt(rest, PRINCIPAL - 299 ether, "less what the advance was owed");
    }

    /// The reads: no refusal on either route, and the offset is named.
    function test_cashOptions_stateTheOffset() public {
        _slots(PRINCIPAL);
        uint256 loanId = _lend(lender, PRINCIPAL);
        _days(5);
        uint256 offsetId = _postOffset(loanId);
        uint256 tokenId = _loan(loanId).lenderTokenId;
        LenderCashOutFacet.CashOptions memory o =
            LenderCashOutFacet(address(diamond)).cashOptions(tokenId, lender, 0);
        assertTrue(o.sellNow.open, "sell now");
        assertTrue(o.sellAtMyPrice.open, "list");
        assertEq(uint8(o.openRoute), uint8(LenderCashOutFacet.OpenRoute.None), "no route of the lender's stands");
        assertEq(o.offsetOfferId, offsetId, "the offset is named");
    }

    function _walletBal(address who) private view returns (uint256) {
        return ERC20(mockERC20).balanceOf(who);
    }
}
