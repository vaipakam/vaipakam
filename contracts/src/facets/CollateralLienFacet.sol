// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibInKindRate} from "../libraries/LibInKindRate.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibListingEscrow} from "../libraries/LibListingEscrow.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibVaultArrival} from "../libraries/LibVaultArrival.sol";
import {LibPledgeRecord} from "../libraries/LibPledgeRecord.sol";
import {LibLegAttempt} from "../libraries/LibLegAttempt.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {IBasketLienHost} from "../interfaces/IBasketLienHost.sol";

/**
 * @title  CollateralLienFacet
 * @author Vaipakam Developer Team
 * @notice The cross-facet entries that change a loan's collateral lien:
 *         release, decrement, increment, re-create and the refinance carry,
 *         plus the reservation of a lender's final claim and the rent lien of
 *         a rental, and the read of all of them. Each collateral lien change also
 *         moves the platform-wide pledged total of the collateral asset
 *         (#3685), which {CollateralConcentrationFacet} reads.
 * @dev    Split off `EncumbranceMutateFacet` in #3685, along the lien /
 *         close-out seam: that facet had run out of EIP-170 room once the
 *         pledged total joined each lien change. Same storage, same Diamond,
 *         same selectors; only the runtime bytecode moved. Callers reach these
 *         entries by `LibFacet.crossFacetCall`, so the lien bookkeeping lives
 *         here and not in the caller's bytecode. Every entry is gated to
 *         `msg.sender == address(this)`. LibEncumbrance stays the ONE writer
 *         of liens and of the pledged total; this facet only hosts it.
 */
contract CollateralLienFacet is IBasketLienHost {
    /// @notice A caller other than the Diamond itself.
    error OnlyDiamondInternal();

    /// @notice #4537 part B — a basket step on a loan that is not a basket.
    ///         Byte-identical to `BasketSaleFacet`'s.
    error NotABasketLoan(uint256 loanId);

    /// @notice #4537 part B — a basket's legs may follow the borrower
    ///         position only while the loan is open (Active or
    ///         FallbackPending); `status` is the loan's.
    error BasketLoanNotOpen(uint256 loanId, uint8 status);

    /// @notice #4537 part B — the vault named to receive a basket's legs is
    ///         not the borrower position holder's, to whose vault the vault
    ///         outflow policy pays them.
    error BasketHolderMismatch(uint256 loanId, address to, address holder);

    /// @notice #4537 part B — one leg of a basket loan moved between vaults:
    ///         `from` is the vault owner it left, `to` the one it reached,
    ///         `asked` what was sent and `arrived` what `to`'s vault received
    ///         (measured by the move). `reason` is the movement's
    ///         `OutflowReason`: CONSOLIDATION, the legs following the
    ///         borrower position to its holder on an open loan, still under
    ///         the lien. (What is left after a close goes out through the
    ///         in-kind close-out's own release, `BasketInKindFacet`.)
    event BasketLegMoved(
        uint256 indexed loanId,
        uint256 legIndex,
        address asset,
        address indexed from,
        address indexed to,
        uint256 asked,
        uint256 arrived,
        uint8 reason
    );

    modifier onlyDiamondInternal() {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        _;
    }

    /// @notice Release a loan's collateral lien in full, or a rental's lien on
    ///         its prepaid rent. Idempotent
    ///         (already-released or empty rows are no-ops). See
    ///         {LibEncumbrance.releaseCollateralLien}.
    function releaseCollateralLien(uint256 loanId) external onlyDiamondInternal {
        LibEncumbrance.releaseCollateralLien(loanId);
        // A rental's lien is on its prepaid rent: it ends where a loan's
        // collateral lien does (a default, a handover, the borrower's claim).
        LibVaipakam.RentLien storage r = LibVaipakam.storageSlot().rentLien[loanId];
        if (r.amount != 0) LibEncumbrance.setRentLien(loanId, r.user, r.asset, 0);
    }

    /// @notice Decrement an active lien by `consumed` (a partial liquidation
    ///         slice, a periodic shortfall sale, a rental deduction, a partial
    ///         withdrawal). See {LibEncumbrance.decrementCollateralLien}.
    function decrementCollateralLien(uint256 loanId, uint256 consumed) external onlyDiamondInternal {
        LibEncumbrance.decrementCollateralLien(loanId, consumed);
    }

    /// @notice Increment the lien by `added` (a collateral top-up, or fallback
    ///         entry re-liening the custody). See
    ///         {LibEncumbrance.incrementCollateralLien}.
    function incrementCollateralLien(uint256 loanId, uint256 added) external onlyDiamondInternal {
        LibEncumbrance.incrementCollateralLien(loanId, added);
    }

    /// @notice Return `amount` of a loan's collateral, which the Diamond holds
    ///         unspent after a swap-to-repay's partial fill, to the borrower's
    ///         vault, and put it back under the loan's collateral lien. Both
    ///         swap-to-repay routes self-call it (#2624).
    /// @dev    The borrower's vault is resolved under the narrow move-out
    ///         window (the stored borrower may have been flagged since the
    ///         loan began, and this returns their own collateral; their vault
    ///         already exists, so none is created for a flagged wallet), never
    ///         spanning the token transfer. The arrival is refused unless all
    ///         of `amount` reached the vault, so the re-lien and the loan's
    ///         collateral match what the vault holds. Lives here because both
    ///         swap-to-repay facets sit at the EIP-170 ceiling.
    function returnCollateralAndRelien(uint256 loanId, uint256 amount) external onlyDiamondInternal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address borrower = loan.borrower;
        LibSanctionedLock.beginMoveOut(s, borrower);
        address vault = LibFacet.vaultOf(borrower);
        LibSanctionedLock.endMoveOut(s);
        LibVaultArrival.heldExact(borrower, vault, LibLoanCollateral.asset(loan), amount);
        LibEncumbrance.incrementCollateralLien(loanId, amount);
    }

    /// @notice Re-create the lien from the loan row's current borrower and
    ///         collateral: the create leg of an obligation handover. No-op on
    ///         NFT-rental loans. See {LibEncumbrance.recreateCollateralLien}.
    function recreateCollateralLien(uint256 loanId) external onlyDiamondInternal {
        LibEncumbrance.recreateCollateralLien(loanId, LibVaipakam.storageSlot().loans[loanId]);
    }

    /// @notice #3379 B3 part 2c-3c — state the loan behind `loanId`'s new
    ///         collateral lien to the borrower's vault, once, at its opening.
    ///         The one host every lien opening self-calls. See
    ///         {LibEncumbrance.stateTerms}.
    function stateCollateralTerms(uint256 loanId) external onlyDiamondInternal {
        LibEncumbrance.stateTerms(loanId, LibVaipakam.storageSlot().loans[loanId]);
    }

    /// @notice The open loan `loanId` runs on new terms (an extension, or a
    ///         change both sides agreed): state them on its standing lien.
    ///         See {LibEncumbrance.restateTerms}.
    function restateCollateralTerms(uint256 loanId) external onlyDiamondInternal {
        LibEncumbrance.restateTerms(loanId);
    }

    /// @notice Keep the vault's record of `loanId`'s collateral lien on its
    ///         loan: the principal still owed and the lender side's position
    ///         token. The one host `LibLoanLien` self-calls. See
    ///         {LibEncumbrance.followLoan}.
    function followLoan(uint256 loanId) external onlyDiamondInternal {
        LibEncumbrance.followLoan(loanId);
    }

    /// @notice Move loan `loanId`'s collateral lien, whole, to `newUser`'s
    ///         vault, ahead of the collateral (a consolidation to the borrower
    ///         position's holder). The one host that carries a lien between
    ///         two vaults. See {LibEncumbrance.moveCollateralLien}.
    function moveCollateralLien(uint256 loanId, address newUser) external onlyDiamondInternal {
        LibEncumbrance.moveCollateralLien(loanId, newUser);
    }

    /// @notice #4399 — the rare part of a change to an asset's pledged total:
    ///         a lien change while a count runs, and a release larger than the
    ///         total (PRC-635, PRC-637). See {LibPledgeRecord.step}.
    /// @dev    The one host {LibPledgeRecord} self-calls, so the facets that
    ///         change liens carry one call site instead of the step's code.
    function pledgeRecordStep(uint8 kind, uint256 loanId, uint256 toId, address asset, uint256 amount)
        external
        onlyDiamondInternal
    {
        LibPledgeRecord.step(kind, loanId, toId, asset, amount);
    }

    /// @notice Carry the old loan's collateral lien to the loan a carry-over
    ///         refinance opened, when the key is unchanged. Returns false,
    ///         changing nothing, when it differs. See
    ///         {LibEncumbrance.rekeyCollateralLienOnRefinance}. Refuses while a
    ///         listed lot of the old loan is away: the new loan would not find it.
    /// @dev    #3379 B3 — hosted here so RefinanceFacet, at the EIP-170
    ///         ceiling once lien changes became vault calls, carries a
    ///         self-call instead of the lien code.
    function rekeyCollateralLienOnRefinance(uint256 oldLoanId, uint256 newLoanId)
        external
        onlyDiamondInternal
        returns (bool)
    {
        LibListingEscrow.requireLoanLotsHome(oldLoanId);
        return LibEncumbrance.rekeyCollateralLienOnRefinance(
            oldLoanId, newLoanId, LibVaipakam.storageSlot().loans[newLoanId]
        );
    }

    /// @notice Set the lien on rental `loanId`'s prepaid rent and buffer to
    ///         `amount`, in the stored borrower's vault. The one host
    ///         `LibRentLien` self-calls. See {LibEncumbrance.setRentLien}.
    function setRentLien(uint256 loanId, uint256 amount) external onlyDiamondInternal {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        LibEncumbrance.setRentLien(loanId, loan.borrower, loan.prepayAsset, amount);
    }

    /// @notice What loan `loanId` holds under a lien for its two sides, each
    ///         with the asset it is in. Zero where nothing is held.
    ///         The lender side's sits in the stored lender's vault and the
    ///         borrower side's in the stored borrower's: neither vault's owner
    ///         can spend it. The borrower's pledged collateral is not here: it
    ///         has its own lien record.
    /// @return heldForLender     Paid while the loan is open, waiting for the
    ///                           lender position's holder.
    /// @return heldAsset         Its asset.
    /// @return finalClaim        The lender side's final claim, once its money
    ///                           is in the lender's vault.
    /// @return finalAsset        Its asset.
    /// @return borrowerProceeds  A close-out's surplus, waiting for the
    ///                           borrower position's holder.
    /// @return borrowerAsset     Its asset.
    /// @return rent              A rental's unspent prepaid rent and buffer.
    /// @return rentAsset         Its asset.
    function getLoanReservations(uint256 loanId)
        external
        view
        returns (
            uint256 heldForLender,
            address heldAsset,
            uint256 finalClaim,
            address finalAsset,
            uint256 borrowerProceeds,
            address borrowerAsset,
            uint256 rent,
            address rentAsset
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        heldForLender = s.heldForLenderEncumbered[loanId];
        heldAsset = s.heldForLenderEncumberedAsset[loanId];
        finalClaim = s.lenderProceedsEncumbered[loanId];
        finalAsset = s.lenderProceedsEncumberedAsset[loanId];
        borrowerProceeds = s.borrowerProceedsEncumbered[loanId];
        borrowerAsset = s.borrowerProceedsEncumberedAsset[loanId];
        rent = s.rentLien[loanId].amount;
        rentAsset = s.rentLien[loanId].asset;
    }

    /// @notice Set the reservation on a loan's final lender claim to what the
    ///         claim row now names, when that money is in the stored lender's
    ///         vault. The one host `LibLenderSide` self-calls each time it
    ///         writes the row. See {LibLenderSide.applyFinalReservation}.
    function reserveFinalClaim(uint256 loanId, uint256 kept, bool settled) external onlyDiamondInternal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibLenderSide.applyFinalReservation(s, loanId, kept, settled);
        // A claim in collateral fixes the rate this end is divided at, in the
        // step that writes it (an advance's own booking has done so already).
        LibVaipakam.ClaimInfo memory row = s.lenderClaims[loanId];
        if (row.assetType == LibVaipakam.AssetType.ERC20 && row.asset != s.loans[loanId].principalAsset) {
            LibInKindRate.ensure(s, loanId, row.asset);
        }
    }

    // ─── #4537 part B: a basket loan's lien ─────────────────────────────

    /// @inheritdoc IBasketLienHost
    /// @dev See {LibEncumbrance.decrementBasketLegLien}: the leg's lien and
    ///      its asset's pledged total fall by `amount`; a lowering larger than
    ///      the leg's lien holds reverts `BasketLienUnderflow`.
    function decrementBasketLegLien(uint256 loanId, uint256 legIndex, uint256 amount)
        external
        override
        onlyDiamondInternal
    {
        LibEncumbrance.decrementBasketLegLien(loanId, legIndex, amount);
    }

    /// @notice Basket loan `loanId`'s lien as the Diamond records it: the
    ///         vault owner whose legs it holds, whether it has ended, whether
    ///         the close-out has split it, and what it holds of each leg in
    ///         the basket's leg order (unused slots zero). Once split, what
    ///         it holds is never the borrower's collateral: it is what the
    ///         split recorded, "owed to the lender's side, waiting for their
    ///         claim" and "held for the borrower's side until their claim"
    ///         (the close-out's own record says which part is which).
    function getBasketLien(uint256 loanId)
        external
        view
        returns (address user, bool released, bool split, uint256[3] memory amounts)
    {
        LibVaipakam.BasketLien storage b = LibVaipakam.storageSlot().loanBasketLien[loanId];
        return (b.user, b.released, b.split, b.amounts);
    }

    /// @inheritdoc IBasketLienHost
    /// @dev See {LibEncumbrance.incrementBasketLegLien}: the leg's lien and
    ///      its asset's pledged total rise by `amount`, only as far as the
    ///      lien holder's vault holds that asset free; the caller returns the
    ///      tokens to that vault first and states that movement itself.
    function incrementBasketLegLien(uint256 loanId, uint256 legIndex, uint256 amount)
        external
        override
        onlyDiamondInternal
    {
        if (!LibLoanCollateral.isBasket(LibVaipakam.storageSlot().loans[loanId])) revert NotABasketLoan(loanId);
        LibEncumbrance.incrementBasketLegLien(loanId, legIndex, amount);
    }

    /// @notice Move an open basket loan's legs, under their lien, from the
    ///         stored borrower's vault to `to`'s, the borrower position
    ///         holder's: the basket's part of a consolidation.
    /// @dev    The consolidation self-calls it inside its move window
    ///         (`consolidationMoveFromUser` set to the stored borrower), before
    ///         it re-anchors `loan.borrower`, so the stored borrower is still
    ///         `loan.borrower` here. In order:
    ///         1. refuses a loan that is not a basket, or not Active or
    ///            FallbackPending, and a `to` that is not the holder;
    ///         2. moves nothing when `to` is the stored borrower;
    ///         3. moves the lien, whole, to `to`'s vault FIRST
    ///            ({LibEncumbrance.moveBasketCollateralLien}), so each leg
    ///            leaves `from`'s vault free and arrives under the lien;
    ///         4. moves each leg through the vault outflow policy's
    ///            consolidation class only (`toConsolidatedHolder`), measuring
    ///            what arrived. A token that refuses the move reverts
    ///            `BasketLegMoveRefused`, so no leg and no lien moves;
    ///         5. on a short arrival, lowers that leg's lien and its leg
    ///            record by the shortfall, so the lien and the loan state what
    ///            the holder's vault holds (the calling flow's checks then run
    ///            on that figure, as for a single collateral);
    ///         6. emits one `BasketLegMoved` per leg moved.
    ///         The pledged totals follow only a shortfall: the same loan
    ///         pledges the same legs.
    /// @param loanId The basket loan.
    /// @param to The borrower position's holder.
    function consolidateBasketLegs(uint256 loanId, address to) external override onlyDiamondInternal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        LibVaipakam.LoanStatus st = loan.status;
        if (st != LibVaipakam.LoanStatus.Active && st != LibVaipakam.LoanStatus.FallbackPending) {
            revert BasketLoanNotOpen(loanId, uint8(st));
        }
        // A split lien holds only what the split recorded, each item
        // waiting for its own side's claim: it never moves with the
        // borrower position.
        if (s.loanBasketLien[loanId].split) revert LibEncumbrance.BasketLienSplit(loanId);
        address from = loan.borrower;
        if (to == from) return;
        _requireHolder(loanId, loan, to);
        LibEncumbrance.moveBasketCollateralLien(loanId, to);
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        for (uint256 i; i < legs.length; ++i) {
            uint256 amount = legs[i].amount;
            if (amount == 0) continue;
            // One attempt, so a token that refuses the move is named; any
            // refusal reverts, and every leg stays with its lien.
            (bool ok, bytes memory ret) =
                LibLegAttempt.attempt(abi.encodeCall(this.moveBasketLeg, (loanId, legs[i].asset, amount)));
            if (!ok) {
                LibLegAttempt.requireTokenRefused(from, legs[i].asset, amount, ret);
                revert BasketLegMoveRefused(loanId, legs[i].asset);
            }
            uint256 arrived = abi.decode(ret, (uint256));
            if (arrived < amount) {
                LibEncumbrance.decrementBasketLegLien(loanId, i, amount - arrived);
                LibLoanCollateral.reduceLeg(loan, i, amount - arrived);
            }
            emit BasketLegMoved(loanId, i, legs[i].asset, from, to, amount, arrived, OutflowReason.CONSOLIDATION);
        }
    }

    /// @notice One leg of {consolidateBasketLegs}: `amount` of `asset` from the
    ///         stored borrower's vault to the borrower position holder's.
    /// @dev    A self-call of its own so the consolidation can tell a token's
    ///         refusal from any other failure; runs inside its move window.
    /// @return arrived What the holder's vault received, measured.
    function moveBasketLeg(uint256 loanId, address asset, uint256 amount)
        external
        override
        onlyDiamondInternal
        returns (uint256 arrived)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        return LibVaultOutflow.toConsolidatedHolder(
            loan.borrower, LibVaultOutflow.ERC20, asset, 0, amount, loanId, loan.borrowerTokenId
        );
    }

    /// @dev The outflow policy pays the position token's holder, so the vault
    ///      the lien names must be that holder's.
    function _requireHolder(uint256 loanId, LibVaipakam.Loan storage loan, address to) private view {
        address holder = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        if (to != holder) revert BasketHolderMismatch(loanId, to, holder);
    }
}
