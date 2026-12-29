// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {RealListingBase} from "./helpers/RealListingBase.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";

/// @title  HandoverPledgeTest
/// @notice A handover keeps the loan's pledge, for NFT collateral: the same
///         ERC-1155 token and no fewer units, and never another ERC-721. Asked
///         when the takeover offer is posted and again at the handover. The
///         ERC-20 cases are in TakeoverOfferTest.
contract HandoverPledgeTest is RealListingBase {
    function _refused(uint256 loanId, address coll, uint256 tokenId, uint256 units) private {
        LibVaipakam.CreateOfferParams memory p = _takeoverParams(coll, tokenId, units);
        vm.expectPartialRevert(LibLoanCollateral.TakeoverPledgeNotCovered.selector);
        vm.prank(incoming);
        LibTestOfferPost.poster().createTakeoverOffer(address(diamond), loanId, p, type(uint64).max);
    }

    function _handOver(uint256 loanId, uint256 offerId) private {
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(loanId, offerId, type(uint64).max);
    }

    function _handOverRefused(uint256 loanId, uint256 offerId) private {
        vm.expectRevert(
            abi.encodeWithSelector(LibLoanCollateral.TakeoverPledgeNotCovered.selector, loanId, offerId)
        );
        _handOver(loanId, offerId);
        assertEq(_loan(loanId).borrower, borrower, "the loan did not move");
    }

    function test_post_refusesAnotherErc721() public {
        uint256 loanId = _open(address(nft));
        nft.mint(incoming, NFT_B);
        _refused(loanId, address(nft), NFT_B, 1);
    }

    function test_post_refusesAnotherErc1155Token() public {
        uint256 loanId = _open(address(multi));
        multi.mint(incoming, NFT_B, 50);
        _refused(loanId, address(multi), NFT_B, 50);
    }

    function test_post_refusesFewerUnits() public {
        _refused(_open(address(multi)), address(multi), NFT_A, 4);
    }

    /// @dev The loan as it stands at the handover decides, not as it stood
    ///      when the offer was posted.
    function test_handover_refusesFewerUnitsThanTheLoanHoldsNow() public {
        uint256 loanId = _open(address(multi));
        uint256 offerId = _takeover(loanId, 5);
        LibVaipakam.Loan memory l = _loan(loanId);
        l.collateralQuantity = 6;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        _handOverRefused(loanId, offerId);
    }

    function test_handover_refusesAnotherErc1155Token() public {
        uint256 loanId = _open(address(multi));
        uint256 offerId = _takeover(loanId, 5);
        LibVaipakam.Loan memory l = _loan(loanId);
        l.collateralTokenId = NFT_B;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        _handOverRefused(loanId, offerId);
    }

    /// @dev Even with as many units, another ERC-721 is another pledge.
    function test_handover_refusesAnotherErc721() public {
        uint256 loanId = _open(address(nft));
        LibVaipakam.Loan memory l = _loan(loanId);
        nft.mint(incoming, NFT_B);
        l.collateralTokenId = NFT_B;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        LibVaipakam.CreateOfferParams memory p = _takeoverParams(address(nft), NFT_B, 1);
        vm.prank(incoming);
        uint256 offerId = LibTestOfferPost.poster().createTakeoverOffer(address(diamond), loanId, p, type(uint64).max);
        skip(1 days);
        l.collateralTokenId = NFT_A;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        _handOverRefused(loanId, offerId);
    }

    function test_handover_takesTheSameUnits() public {
        _handedOverThenDefaulted(5);
    }

    /// @dev More units than the loan held secure it in full after the handover.
    function test_handover_takesMoreUnits() public {
        multi.mint(incoming, NFT_A, 2);
        _handedOverThenDefaulted(7);
    }

    function _handedOverThenDefaulted(uint256 units) private {
        uint256 loanId = _open(address(multi));
        _handOver(loanId, _takeover(loanId, units));
        LibVaipakam.Loan memory l = _loan(loanId);
        assertEq(l.borrower, incoming, "the debt moved");
        assertEq(l.collateralTokenId, NFT_A, "against the same token");
        assertEq(l.collateralQuantity, units, "and every unit brought");
        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 5, "the leaving borrower has their own units");
        vm.warp(vm.getBlockTimestamp() + 40 days);
        _default(loanId);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(multi.balanceOf(_vault(lender), NFT_A), units, "the lender has the whole pledge");
    }
}
