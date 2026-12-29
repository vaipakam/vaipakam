// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/// @notice One part of what a loan's side is owed at its claim. Each part is
///         paid by its own attempt and keeps its own record until it is.
/// @custom:member LenderRow       The lender side's final claim.
/// @custom:member LenderHeld      What the open loan held for the lender side.
/// @custom:member RentalAsset     The NFT a rental lent out.
/// @custom:member LenderSlice     A basket leg's slice, from an end in kind.
/// @custom:member BorrowerRow     The borrower side's collateral, or a
///                                rental's refund.
/// @custom:member BorrowerSurplus Lending asset held for the borrower side in
///                                the stored borrower's vault.
/// @custom:member BorrowerShare   Lending asset held for the borrower side in
///                                another vault.
/// @custom:member BorrowerRest    A basket leg's rest held for the borrower
///                                side.
enum ClaimPart {
    LenderRow,
    LenderHeld,
    RentalAsset,
    LenderSlice,
    BorrowerRow,
    BorrowerSurplus,
    BorrowerShare,
    BorrowerRest
}

/// @notice One unpaid part of a loan side, as {IClaimPartsHost.getClaimParts}
///         lists it.
/// @param part       Which part it is.
/// @param kind       The asset's kind: 0 ERC-20, 1 ERC-721, 2 ERC-1155.
/// @param asset      The asset owed.
/// @param tokenId    The NFT's id; 0 for an ERC-20.
/// @param amount     The amount or NFT count owed.
/// @param vaultOwner Whose vault it waits in.
struct ClaimPartView {
    ClaimPart part;
    uint8 kind;
    address asset;
    uint256 tokenId;
    uint256 amount;
    address vaultOwner;
}

/// @notice What one run over a side's parts did.
/// @param paid     How many parts were paid.
/// @param refused  The first asset that refused its move, or zero.
/// @param rowPaid  What of the side's final claim row was paid.
/// @param heldPaid What of the money held for the borrower side was paid.
struct ClaimRun {
    uint256 paid;
    address refused;
    uint256 rowPaid;
    uint256 heldPaid;
}

/**
 * @title  IClaimPartsHost
 * @author Vaipakam Developer Team
 * @notice The Diamond-internal entries of `ClaimPartsFacet`, and its one read:
 *         holding the borrower side's money and paying either side's claim part
 *         by part. Declared apart so a settling step reaches them without
 *         compiling the host.
 */
interface IClaimPartsHost {
    /// @notice Hold `amount` of `asset`, which the Diamond holds, for
    ///         `loanId`'s borrower side: in the stored borrower's vault, or,
    ///         when the token refuses that vault, in the stored lender's,
    ///         under a lien either way. Refuses only when both refuse.
    ///         `exact` also refuses a delivery that lands short.
    /// @return credited What the holding vault received.
    function holdBorrowerShare(uint256 loanId, address asset, uint256 amount, bool exact)
        external
        returns (uint256 credited);

    /// @notice Pay an open loan's borrower-position holder everything held for
    ///         that side, wherever it waits. `whole` refuses unless all of it
    ///         was paid; otherwise a part the token refuses stays held, and
    ///         only a call that paid nothing of what is held refuses.
    /// @return paid What the holder's vault received (0 when nothing is held).
    function payHeldBorrowerShares(uint256 loanId, bool whole) external returns (uint256 paid);

    /// @notice Pay the parts of `loanId`'s lender or borrower side into its
    ///         holder's vault, one attempt each, for `claimant`, once the
    ///         caller has screened and authorized it and settled what comes
    ///         before the holder. A basket's slices and rests are not in it:
    ///         their own host pays them. Never refuses because a part was.
    /// @return run What was paid and what was refused.
    function payClaimParts(uint256 loanId, bool lenderSide, address claimant) external returns (ClaimRun memory run);

    /// @notice Every part of `loanId`'s lender or borrower side not paid yet.
    function getClaimParts(uint256 loanId, bool lenderSide) external view returns (ClaimPartView[] memory parts);
}

/// @title  IClaimClose
/// @author Vaipakam Developer Team
/// @notice `ClaimFacet`'s Diamond-internal close of a lender position, declared
///         apart so `BasketInKindFacet` reaches it without compiling that
///         facet.
interface IClaimClose {
    /// @notice Close `loanId`'s lender position, and settle the loan, if
    ///         nothing is left to pay on it. No-op otherwise.
    function closeLenderSideIfDone(uint256 loanId) external;
}
