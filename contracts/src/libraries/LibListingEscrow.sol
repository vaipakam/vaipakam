// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibVaultOutflow} from "./LibVaultOutflow.sol";
import {IListedLotHome} from "../interfaces/IListedLotHome.sol";
import {IVaultListingLockers} from "../interfaces/IVaultListingLockers.sol";

/**
 * @title  LibListingEscrow
 * @author Vaipakam Developer Team
 * @notice The one rule for who offers an NFT collateral listing on Seaport
 *         (#3205 part 2, `VaultOutflowPolicyDesign.md` §3.5 rule 3): an
 *         ERC-721 is offered by its vault, under a per-fill grant; an ERC-1155
 *         by the vault's escrow for that listing, which holds the lot and the
 *         only conduit approval, so the vault never grants an operator-wide
 *         approval.
 * @dev    Every order builder, every listing context and the executor's
 *         offerer checks read the offerer through {offerer}, so the order
 *         hash, the counter and the fill-time check agree.
 */
library LibListingEscrow {
    /// @notice This loan or offer still has a lot in `locker`: its listing is
    ///         open, or its last one ended and the token kept the lot.
    error ListingLockerBusy(bytes32 key, address locker);

    /// @notice A lot's lien ended while its token keeps `units` of it in
    ///         `vault`'s ended listing locker. They are the vault owner's own and
    ///         become free balance when they come home, by whichever step.
    event ReleasedLotAway(
        address indexed vault, bytes32 indexed key, address indexed asset, uint256 tokenId, uint256 units
    );

    /// @notice The listing key: one per loan-keyed listing and one per
    ///         offer-keyed listing (a loan and an offer may share a number).
    function key(bool offerKeyed, uint256 ref) internal pure returns (bytes32) {
        return keccak256(abi.encode(offerKeyed ? uint8(2) : uint8(1), ref));
    }

    /// @notice The Seaport offerer of a listing of `assetType` collateral held
    ///         in `vault`.
    function offerer(address vault, LibVaipakam.AssetType assetType, bytes32 listingKey)
        internal
        view
        returns (address)
    {
        // No vault yet means no offerer (a read never reverts for it).
        if (assetType != LibVaipakam.AssetType.ERC1155 || vault == address(0)) return vault;
        return IVaultListingLockers(vault).listingEscrowAddress(listingKey);
    }

    /// @notice Arm an ERC-1155 listing: create the vault's locker for it,
    ///         approve `conduit` on it, and move the lot in. A lot the subject's
    ///         last listing left behind comes back first, or the step refuses.
    function open(
        address owner,
        address vault,
        address asset,
        uint256 tokenId,
        uint256 quantity,
        address conduit,
        bytes32 listingKey,
        uint256 ref
    ) internal {
        requireHome(vault, listingKey);
        IVaultListingLockers(vault).openListingEscrow(listingKey, asset, tokenId, conduit);
        LibVaultOutflow.toListingEscrow(owner, asset, tokenId, quantity, listingKey, ref);
    }

    /// @notice End an ERC-1155 listing: its remaining lot comes back to its
    ///         vault and the locker's approval goes. What the token refuses to
    ///         return stays in the ended locker and still counts as the vault's
    ///         ({heldFor}); it never stops the step that ended the listing.
    function close(address vault, bytes32 listingKey) internal returns (uint256 returned, uint256 kept) {
        if (vault == address(0)) return (0, 0);
        return IVaultListingLockers(vault).closeListingEscrow(listingKey);
    }

    /// @notice Refuse unless `listingKey` has no lot outside the vault, after
    ///         bringing back one its token held.
    /// @dev    Reaches the vault only through the Diamond's one step for it,
    ///         which also settles what the vault's owner is owed of the lot,
    ///         before the caller moves anything.
    ///         The lot of a new listing leaves the vault's own balance. With a
    ///         lot of the same loan still away, it would take another loan's
    ///         units of the same id.
    function requireHome(address vault, bytes32 listingKey) internal {
        IListedLotHome(address(this)).bringListedLotHome(vault, listingKey);
        (address locker,,,,) = IVaultListingLockers(vault).listingLot(listingKey);
        if (locker != address(0)) revert ListingLockerBusy(listingKey, locker);
    }

    /// @notice Refuse unless every listed lot of loan `loanId` is in the stored
    ///         borrower's vault. Asked, once its listings are ended, before the
    ///         loan's collateral changes owner or the loan its number.
    /// @dev    A lot away is known by its listing alone: by the vault, and the
    ///         loan's or the offer's number. After either changes, the loan would
    ///         look for it in another vault or under another number, and pay its
    ///         collateral out of another loan's units of the same id. Those steps
    ///         are somebody's choice, so they wait until the token gives the lot
    ///         back; repaying and defaulting the loan never do.
    function requireLoanLotsHome(uint256 loanId) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (LibLoanCollateral.assetType(loan) != LibVaipakam.AssetType.ERC1155) return;
        address vault = s.userVaipakamVaults[loan.borrower];
        requireHome(vault, key(false, loanId));
        requireHome(vault, key(true, loan.offerId));
    }

    /// @notice {requireLoanLotsHome} for the pledge of offer `offerId`, before a
    ///         loan that did not open from it takes the pledge over.
    function requireOfferLotHome(uint256 offerId) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = s.offers[offerId];
        if (LibLoanCollateral.assetType(offer) != LibVaipakam.AssetType.ERC1155) return;
        requireHome(s.userVaipakamVaults[offer.creator], key(true, offerId));
    }

    /// @notice Bring back what an ended listing of loan `ref` (or offer `ref`)
    ///         left behind of `asset` #`tokenId`, so a step can pay it out of
    ///         the vault. Reverts with the token's reason while it still
    ///         refuses.
    function bringBack(address vault, bool offerKeyed, uint256 ref, address asset, uint256 tokenId) internal {
        (bytes32 a, bytes32 b) = _keys(offerKeyed, ref);
        if (IVaultListingLockers(vault).lotHeld(a, asset, tokenId) != 0) requireHome(vault, a);
        if (b != bytes32(0) && IVaultListingLockers(vault).lotHeld(b, asset, tokenId) != 0) requireHome(vault, b);
    }

    /// @notice {bringBack} for a step that pays nothing out of the vault: the
    ///         lot's owner keeps it where it is, only its lien ended. What the
    ///         token still refuses is recorded as away and returned, so the step
    ///         credits only what the owner could take.
    /// @param  freed The units whose lien the step ended. No more than these are
    ///         recorded: the rest of a lot stays under its lien.
    function bringBackOrNote(
        address vault,
        bool offerKeyed,
        uint256 ref,
        address asset,
        uint256 tokenId,
        uint256 freed
    ) internal returns (uint256 away) {
        (bytes32 a, bytes32 b) = _keys(offerKeyed, ref);
        away = _tryOrNote(vault, a, asset, tokenId, freed);
        if (b != bytes32(0)) away += _tryOrNote(vault, b, asset, tokenId, freed - away);
    }

    function _tryOrNote(address vault, bytes32 listingKey, address asset, uint256 tokenId, uint256 freed)
        private
        returns (uint256 away)
    {
        IVaultListingLockers v = IVaultListingLockers(vault);
        if (v.lotHeld(listingKey, asset, tokenId) == 0) return 0;
        try IListedLotHome(address(this)).bringListedLotHome(vault, listingKey) {} catch {}
        away = v.lotHeld(listingKey, asset, tokenId);
        if (away > freed) away = freed;
        if (away == 0) return 0;
        LibVaipakam.storageSlot().releasedLotAway[vault][listingKey] += away;
        emit ReleasedLotAway(vault, listingKey, asset, tokenId, away);
    }

    /// @notice The units of `asset` #`tokenId` in the lockers of loan `ref`'s
    ///         (or offer `ref`'s) own listings.
    function heldFor(address vault, bool offerKeyed, uint256 ref, address asset, uint256 tokenId)
        internal
        view
        returns (uint256 units)
    {
        (bytes32 a, bytes32 b) = _keys(offerKeyed, ref);
        units = IVaultListingLockers(vault).lotHeld(a, asset, tokenId);
        if (b != bytes32(0)) units += IVaultListingLockers(vault).lotHeld(b, asset, tokenId);
    }

    /// @dev The listings that can hold a lot of one loan or offer. A loan's
    ///      collateral may have been listed on the loan or, before and after it
    ///      opened, on the offer it came from.
    function _keys(bool offerKeyed, uint256 ref) private view returns (bytes32 a, bytes32 b) {
        a = key(offerKeyed, ref);
        if (!offerKeyed) b = key(true, LibVaipakam.storageSlot().loans[ref].offerId);
    }
}
