// src/libraries/LibPrepayListingWiring.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibHolderStepGuard} from "./LibHolderStepGuard.sol";
import {LibListingEscrow} from "./LibListingEscrow.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibOfferListing} from "./LibOfferListing.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibOfferListing} from "./LibOfferListing.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";
import {VaipakamVaultImplementation} from "../VaipakamVaultImplementation.sol";
import {FeeLeg} from "../seaport/PrepayTypes.sol";

/**
 * @title LibPrepayListingWiring
 * @author Vaipakam Developer Team
 * @notice T-086 Round-6 / Block D (#345): two `internal` entry
 *         points that wire / un-wire the borrower's vault for a
 *         prepay-collateral listing. Extracted from
 *         `NFTPrepayListingFacet`'s previously-`private`
 *         `_wireVaultForListing` body + the cleanup half of
 *         `_cancel:1111-1120` so the new sibling facet
 *         `NFTPrepayListingAtomicFacet` can share the exact same
 *         wiring without duplicating it.
 *
 *         See the Round-6 design doc §17.11 step 5 (`wire`) and
 *         step 0(f) (`unwire`) for the protocol-level walkthrough.
 *
 * @dev    Both entry points are `internal`, so consumers compile a
 *         direct jump into the call site — no external `delegatecall`
 *         surface, no new selector to wire into the diamond cut. The
 *         storage pointer is passed in (rather than re-read inside
 *         the helper) so the diamond-storage pattern stays
 *         compile-time-bound to the caller's storage slot.
 *
 *         **v1 behavior preserved byte-for-byte**. v1's
 *         `_wireVaultForListing` did exactly what `wire` does;
 *         v1's `_cancel:1111-1120` vault-cleanup half did exactly
 *         what `unwire` does. The refactor moves the bodies to the
 *         library; v1 callers + the new atomic facet both invoke
 *         the same paths.
 */
library LibPrepayListingWiring {
    /// @dev Bubbled by `wire` when the borrower's vault hasn't been
    ///      deployed for the loan's owner. Mirrors v1's
    ///      `_wireVaultForListing` revert at the same precondition.
    error VaultNotDeployed(address borrower);
    /// @notice A loan's collateral listing was asked for while a live listing
    ///         posted on the loan's offer sells the same lot. Its seller ends
    ///         that one first (`OfferParallelSaleFacet.releaseParallelSaleLock`).
    error SiblingParallelSaleListingLive(uint256 loanId, uint96 offerId);

    /**
     * @notice Arm a collateral listing's route: open the borrower-position
     *         route for the listing and, for an ERC-1155 lot, open the
     *         vault's escrow for this listing (the order's offerer and the
     *         only holder of the conduit approval) and move the lot in.
     * @dev    #3431 — the order itself was registered on the vault from its
     *         terms when `LibPrepayOrder` built it, so nothing about the
     *         order hash is pinned here. An ERC-721 is approved to the
     *         conduit only inside its fill.
     *
     *         Reverts {VaultNotDeployed} if the borrower has no
     *         deployed vault for the loan's owner, and
     *         {SiblingParallelSaleListingLive} while the loan's offer has a
     *         live listing.
     */
    function wire(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        address conduit,
        bool holderAuthenticated
    ) internal {
        // One listing at a time over the loan's collateral, asked here for
        // every step that opens one: refused while a live listing posted on
        // the loan's offer stands, as an open offset is by the route it
        // holds on the same position (`openRoute`). One whose position moved
        // was ended by the consolidation that each of those steps runs first.
        if (LibOfferListing.isLive(uint96(loan.offerId))) {
            revert SiblingParallelSaleListingLive(loan.id, uint96(loan.offerId));
        }
        // A listing the holder posts is a sale somebody else completes, so
        // nobody acts for the holder in its fill: one the fill's own rule could
        // not let through is refused here, before anything is signed for. An
        // ERC-1155 lot asks the same when it moves into its escrow. The
        // grace-period sale's own order asks nothing here: it is a forced
        // close, and its fill stops for no lock ({LibHolderStepGuard}).
        if (holderAuthenticated) {
            LibHolderStepGuard.requireNotHeld(LibPositionNFT.ownerOf(loan.borrowerTokenId), address(0));
        }
        // #3205 — the ONE place a collateral listing arms its route.
        // `holderAuthenticated` is explicit at every caller: true only for a
        // post or update the CURRENT borrower-position holder authenticated
        // with fresh terms, which may rebind a dead listing route as theirs.
        // The permissionless auto-list paths pass false: they never revive a
        // former holder's listing (#3318 Codex r3); `openRoute` refuses that.
        LibPositionNFT.openRoute(loan.borrowerTokenId, LibPositionNFT.RouteReason.PrepayCollateralListing, holderAuthenticated);
        address vaultAddr = s.userVaipakamVaults[loan.borrower];
        if (vaultAddr == address(0)) revert VaultNotDeployed(loan.borrower);
        // #3205 part 2 — an ERC-721 is approved only inside its fill; an
        // ERC-1155 lot moves into the vault's escrow for this listing, which
        // is the order's offerer and the only holder of the conduit approval.
        if (LibLoanCollateral.assetType(loan) == LibVaipakam.AssetType.ERC1155) {
            // The lot a listing of the loan's offer left behind counts as this
            // loan's: it comes home first, or no new listing opens.
            LibListingEscrow.requireHome(vaultAddr, LibListingEscrow.key(true, loan.offerId));
            LibListingEscrow.open(
                loan.borrower,
                vaultAddr,
                LibLoanCollateral.asset(loan),
                LibLoanCollateral.tokenId(loan),
                LibLoanCollateral.quantity(loan),
                conduit,
                LibListingEscrow.key(false, loan.id),
                loan.id
            );
        }
    }

    /**
     * @notice Reverse `wire`: the vault stops answering for `orderHash`, and
     *         an ERC-1155 lot comes back from its locker. An ERC-721 holds no
     *         approval between fills, so there is none to revoke.
     *
     *         This is not what refuses a later fill: an order somebody
     *         validated on Seaport before is never asked about again. The
     *         executor's record is, and every caller clears that too.
     *
     * @dev    If the borrower's vault hasn't been deployed (e.g.,
     *         a defensive call on a never-wired loan) the function
     *         silently no-ops. v1's `_cancel:1111-1120` runs the
     *         same `vaultAddr != address(0)` guard.
     */
    function unwire(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        bytes32 orderHash
    ) internal {
        address vaultAddr = s.userVaipakamVaults[loan.borrower];
        if (vaultAddr == address(0)) return;
        VaipakamVaultImplementation vault = VaipakamVaultImplementation(vaultAddr);
        // First what no token can refuse, then the lot. #3205 part 2 — an
        // ERC-721 listing holds no approval between transactions; an ERC-1155
        // lot comes back from its locker.
        vault.revokeListingOrderHash(orderHash);
        if (LibLoanCollateral.assetType(loan) == LibVaipakam.AssetType.ERC1155) {
            LibListingEscrow.close(vaultAddr, LibListingEscrow.key(false, loan.id));
        }
    }

    /// @dev The listing-author rule, run before a prepay or parallel-sale
    ///      listing is built or recorded. Two screens, one per concern:
    ///      - #818 / #825-r2 (P1) sanctions: every fee-leg recipient is Tier-1
    ///        screened. `LibPrepayOrder` appends each leg as a Seaport
    ///        consideration item payable to `feeLegs[i].recipient`, and the
    ///        fee-leg validators only reject a ZERO recipient, so without this
    ///        a clean holder could route proceeds to a flagged wallet on fill.
    ///      - Protected account mode: a fee leg is a payment the marketplace
    ///        makes straight from the sale, outside the payout queue, so a
    ///        protected seller may not open a listing while locked or retired
    ///        ({LibProtectedAccount.requireCanOpen}), and may name only its
    ///        own wallet or an allowlisted destination as a fee recipient
    ///        ({LibProtectedAccount.listingLegAllowed}). The executor applies
    ///        the same rule again at fill.
    ///      (The atomic / auto-list paths take no caller-supplied fee legs —
    ///      atomic passes empty, auto-list reuses the recorded ones — so the
    ///      manual entry points are the only surface; the fill-time check
    ///      covers every path.)
    function assertListingAuthorized(address seller, FeeLeg[] calldata feeLegs)
        internal
        view
    {
        LibProtectedAccount.requireCanOpen(seller);
        for (uint256 i; i < feeLegs.length; i++) {
            address recipient = feeLegs[i].recipient;
            LibVaipakam._assertNotSanctioned(recipient);
            if (!LibProtectedAccount.listingLegAllowed(seller, recipient)) {
                revert LibProtectedAccount.RecipientNotAllowlisted(seller, recipient);
            }
        }
    }
}
