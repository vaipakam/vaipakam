// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {PlainOfferFixture} from "./helpers/PlainOfferFixture.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {LibOfferMatch} from "../src/libraries/LibOfferMatch.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {MatchPreviewFacet} from "../src/facets/MatchPreviewFacet.sol";
import {OfferAcceptTermsFacet} from "../src/facets/OfferAcceptTermsFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";

/// @title  OfferCloseInPauseTest
/// @notice PLT-129 — while the platform is paused, the holder of an open offer
///         may mark it closed. Nothing moves then; nobody can fill it any
///         more, and after the pause anyone may clear it, which returns what
///         it holds to the holder's vault.
contract OfferCloseInPauseTest is PlainOfferFixture {
    function _pause() internal {
        AdminFacet(address(diamond)).pause();
    }

    function _unpause() internal {
        AdminFacet(address(diamond)).unpause();
    }

    function _close(address by, uint256 id) internal {
        vm.prank(by);
        OfferCancelFacet(address(diamond)).closeOfferInPause(id);
    }

    function _offer(uint256 id) internal view returns (LibVaipakam.Offer memory) {
        return OfferCancelFacet(address(diamond)).getOffer(id);
    }

    function _free(address who, address token) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, token, 0);
    }

    // ─── The mark ───────────────────────────────────────────────────

    /// @notice The mark moves nothing, and names who made it and from when.
    function test_close_marksTheOfferAndMovesNothing() public {
        uint256 id = _createLender(0);
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _pause();
        uint64 at = uint64(vm.getBlockTimestamp());
        uint256 inVault = IERC20(mockERC20).balanceOf(vault);
        uint256 free = _free(lender, mockERC20);

        vm.expectEmit(true, true, true, true, address(diamond));
        emit OfferCancelFacet.OfferClosedInPause(id, lender, lender, at);
        _close(lender, id);

        assertEq(_offer(id).expiresAt, at, "ended now");
        assertEq(IERC20(mockERC20).balanceOf(vault), inVault, "no token moved");
        assertEq(_free(lender, mockERC20), free, "still set aside for the offer");
    }

    /// @notice An offer that ended before keeps its own, earlier end time.
    function test_close_neverMovesAnEndTimeForward() public {
        uint64 endsAt = uint64(vm.getBlockTimestamp() + 1 hours);
        uint256 id = _createLender(endsAt);
        vm.warp(uint256(endsAt) + 1 hours);
        _pause();
        _close(lender, id);
        assertEq(_offer(id).expiresAt, endsAt);
    }

    /// @notice An end time still to come is brought forward to now.
    function test_close_bringsALaterEndTimeToNow() public {
        uint256 id = _createLender(uint64(vm.getBlockTimestamp() + 30 days));
        _pause();
        _close(lender, id);
        assertEq(_offer(id).expiresAt, vm.getBlockTimestamp());
    }

    // ─── Who and when ───────────────────────────────────────────────

    function test_close_onlyInAPause() public {
        uint256 id = _createLender(0);
        vm.expectRevert(LibPausable.ExpectedPause.selector);
        _close(lender, id);
    }

    function test_close_onlyTheHolder() public {
        uint256 id = _createLender(0);
        _pause();
        vm.expectRevert(
            abi.encodeWithSelector(OfferCancelFacet.OnlyOfferHolderMayClose.selector, lender, borrower)
        );
        _close(borrower, id);
    }

    /// @notice The right follows the offer's position token, not its poster.
    function test_close_rightFollowsTheOffersToken() public {
        uint256 id = _createLender(0);
        uint256 tokenId = _offer(id).positionTokenId;
        address buyer = makeAddr("offerBuyer");
        vm.warp(vm.getBlockTimestamp() + 1 days);
        LibTestPositionNFT.move(address(diamond), tokenId, buyer);
        _pause();
        vm.expectRevert(
            abi.encodeWithSelector(OfferCancelFacet.OnlyOfferHolderMayClose.selector, buyer, lender)
        );
        _close(lender, id);
        _close(buyer, id);
        assertEq(_offer(id).expiresAt, vm.getBlockTimestamp());
    }

    function test_close_noSuchOffer() public {
        _pause();
        vm.expectRevert(OfferCancelFacet.InvalidOffer.selector);
        _close(lender, 999_999);
    }

    // ─── After the pause ────────────────────────────────────────────

    /// @notice Not one second in which a closed offer can be filled: refused in
    ///         the block the pause ends in, and still after the hour.
    function test_closedOffer_cannotBeAccepted() public {
        uint256 id = _createLender(0);
        uint256 at = vm.getBlockTimestamp() + 1 days;
        (LibAcceptTerms.AcceptTerms memory t, bytes memory sig) = _termsAt(id, at);
        _pause();
        _close(lender, id);
        _unpause();
        for (uint256 i; i < 2; ++i) {
            assertEq(
                uint256(OfferPreviewFacet(address(diamond)).previewAccept(id, borrower).errorCode),
                uint256(OfferAcceptFacet.AcceptError.OfferExpired)
            );
            vm.expectRevert(abi.encodeWithSelector(OfferAcceptTermsFacet.OfferExpired.selector, id, uint64(at)));
            vm.prank(borrower);
            OfferAcceptFacet(address(diamond)).acceptOffer(id, t, sig);
            vm.warp(at + 1 days);
        }
    }

    function test_closedOffer_cannotBeMatched() public {
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        uint256 lo = _createLender(0);
        uint256 bo = _createBorrower(0);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _pause();
        _close(borrower, bo);
        _unpause();
        vm.warp(vm.getBlockTimestamp() + 1 days);
        assertEq(
            uint256(
                MatchPreviewFacet(address(diamond)).previewMatch(lo, bo, address(this), address(this)).errorCode
            ),
            uint256(LibOfferMatch.MatchError.OfferExpired)
        );
        vm.expectRevert();
        OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
    }

    /// @notice Anyone may clear it once the pause ends, at once, and what it
    ///         held is the holder's free balance again.
    function test_closedOffer_anyoneClearsItAndTheHolderIsMadeWhole() public {
        uint256 free = _free(borrower, mockCollateralERC20);
        uint256 id = _createBorrower(0);
        _pause();
        _close(borrower, id);
        _unpause();
        uint256 set = 5000 ether;
        address cleaner = makeAddr("cleaner");
        vm.prank(cleaner);
        OfferCancelFacet(address(diamond)).cancelOffer(id);
        assertEq(_free(borrower, mockCollateralERC20) - free, set, "all of it, free in the holder's vault");
        assertEq(IERC20(mockCollateralERC20).balanceOf(cleaner), 0, "nothing for the caller");
    }
}
