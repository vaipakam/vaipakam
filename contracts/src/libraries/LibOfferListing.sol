// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibFacet} from "./LibFacet.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibPrepayCleanup} from "./LibPrepayCleanup.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";
import {LibVaipakam} from "./LibVaipakam.sol";

/// @notice The Diamond-only host of the teardown, on `OfferParallelSaleFacet`.
interface IOfferListingHost {
    function endOfferListingUnlessLive(uint96 offerId) external;
}

/**
 * @title  LibOfferListing
 * @author Vaipakam Developer Team
 * @notice The one rule for a collateral sale listing posted on an offer: it
 *         belongs to ONE position token at ONE transfer count.
 *
 *         - The token is the offer's own until a loan opens from it, and that
 *           loan's borrower token from then on ({positionOf}).
 *         - Posting ({open}) opens the token's `OfferSaleListing` route, which
 *           records the count, and records the holder's lock generation. The
 *           listing is live while that route is open, the token has not moved
 *           and its holder's account has not been locked since ({isLive}).
 *         - Its seller is the token's holder ({requireLive}): the wallet the
 *           protected-account rule and the sanctions screen are asked about,
 *           and the one the proceeds belong to.
 *         - A loan's opening moves a live listing to the loan's borrower token
 *           and ends any other ({bindToLoan}). While no loan has opened, the
 *           offer's end time binds the listing too: the listing sells the
 *           offer's collateral, so it is live no longer than the offer. A loan
 *           opened in time has its own clock, and the offer's end time says
 *           nothing about it. A handover ends it, as every
 *           closing step does.
 *         - A listing that is not live sells nothing, and anyone may end it.
 *
 *         Both fill hooks, the fill's one-transaction grant, the settlement,
 *         the marketplace's validity read and the views all ask here.
 */
library LibOfferListing {
    /// @dev The listing on `offerId` is not live: none is recorded, or the
    ///      position it was posted for moved, closed or was replaced, the
    ///      offer ended before any loan opened from it, or its holder's
    ///      account was locked since.
    error OfferListingNotLive(uint96 offerId);

    LibPositionNFT.RouteReason internal constant ROUTE = LibPositionNFT.RouteReason.OfferSaleListing;

    /// @notice The position token `offerId`'s listing stands on now, and the
    ///         loan opened from the offer (0 = none yet).
    function positionOf(uint96 offerId) internal view returns (uint256 tokenId, uint256 loanId) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        loanId = s.offerIdToLoanId[offerId];
        tokenId = loanId == 0 ? s.offers[offerId].positionTokenId : s.loans[loanId].borrowerTokenId;
    }

    /// @notice Whether `offerId` has a listing its position's holder still
    ///         stands behind.
    function isLive(uint96 offerId) internal view returns (bool) {
        if (LibVaipakam.storageSlot().offerPrepayListingOrderHash[offerId] == bytes32(0)) return false;
        (uint256 tokenId, uint256 loanId) = positionOf(offerId);
        if (loanId == 0 && LibVaipakam.isOfferExpired(LibVaipakam.storageSlot().offers[offerId])) return false;
        return tokenId != 0 && _stands(offerId, tokenId);
    }

    /// @dev Whether the listing still stands on `tokenId`: its route is open
    ///      there, the token has not moved, and its holder (so the poster) has
    ///      not been locked since. The lock is asked through the shared read.
    function _stands(uint96 offerId, uint256 tokenId) private view returns (bool) {
        if (!LibPositionNFT.isUnmoved(tokenId, ROUTE)) return false;
        return LibProtectedAccount.lockGeneration(LibPositionNFT.holderOrZero(tokenId))
            == LibVaipakam.storageSlot().offerListingLockGeneration[offerId];
    }

    /// @notice Bind a listing being posted on `offerId` to the holder of the
    ///         offer's token, and give that holder a vault if they have none:
    ///         the sale that pays it is somebody else's step, which makes no
    ///         vault for the seller (VLT-034).
    function open(uint96 offerId) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 tokenId = s.offers[offerId].positionTokenId;
        LibPositionNFT.openRoute(tokenId, ROUTE, true);
        address holder = LibPositionNFT.ownerOf(tokenId);
        LibFacet.vaultOf(holder);
        s.offerListingLockGeneration[offerId] = LibProtectedAccount.lockGeneration(holder);
    }

    /// @notice Refuse unless the listing is live; return its seller and the
    ///         loan opened from the offer (0 = none yet).
    function requireLive(uint96 offerId) internal view returns (address seller, uint256 loanId) {
        if (!isLive(offerId)) revert OfferListingNotLive(offerId);
        uint256 tokenId;
        (tokenId, loanId) = positionOf(offerId);
        seller = LibPositionNFT.ownerOf(tokenId);
    }

    /// @notice End the listing on `offerId` if one is recorded and it is not
    ///         live. Returns whether a live one stands.
    /// @dev    Asked by every step that would open another listing over the
    ///         same collateral or move the borrower side to its holder, so
    ///         nothing of the ended one is left behind (an ERC-1155 lot returns
    ///         from its locker to the vault).
    function endUnlessLive(uint96 offerId) internal returns (bool live) {
        live = isLive(offerId);
        if (!live) LibPrepayCleanup.clearOfferListing(offerId);
    }

    /// @notice {endUnlessLive}, run by its one host: the many facets that
    ///         consolidate a loan's borrower side carry the question only, not
    ///         the teardown. No call for a loan whose offer has no listing.
    function endUnlessLiveAtHost(uint96 offerId) internal {
        if (LibVaipakam.storageSlot().offerPrepayListingOrderHash[offerId] == bytes32(0)) return;
        IOfferListingHost(address(this)).endOfferListingUnlessLive(offerId);
    }

    /// @notice A loan opened from `offerId`: move a live listing to the loan's
    ///         borrower token (a match mints a new one; a direct acceptance
    ///         keeps the offer's), and end one that is not live.
    /// @dev    Runs once, after the loan's two position tokens are recorded.
    ///         The offer's own token is read here, not {positionOf}, which
    ///         already answers with the loan's.
    function bindToLoan(uint96 offerId, uint256 loanId) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 offerToken = s.offers[offerId].positionTokenId;
        uint256 loanToken = s.loans[loanId].borrowerTokenId;
        if (!_stands(offerId, offerToken)) {
            LibPrepayCleanup.clearOfferListing(offerId);
        } else if (loanToken != offerToken) {
            LibPositionNFT.closeRoute(offerToken);
            LibPositionNFT.openRoute(loanToken, ROUTE, true);
        }
    }
}
