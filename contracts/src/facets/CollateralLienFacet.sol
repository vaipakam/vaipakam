// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibVaultArrival} from "../libraries/LibVaultArrival.sol";
import {LibPledgeRecord} from "../libraries/LibPledgeRecord.sol";

/**
 * @title  CollateralLienFacet
 * @author Vaipakam Developer Team
 * @notice The cross-facet entries that change a loan's collateral lien:
 *         release, decrement, increment, re-create and the refinance carry,
 *         plus the lender-proceeds reservation RefinanceFacet makes. Each lien change also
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
contract CollateralLienFacet {
    /// @notice A caller other than the Diamond itself.
    error OnlyDiamondInternal();

    modifier onlyDiamondInternal() {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        _;
    }

    /// @notice Release a loan's collateral lien in full. Idempotent
    ///         (already-released or empty rows are no-ops). See
    ///         {LibEncumbrance.releaseCollateralLien}.
    function releaseCollateralLien(uint256 loanId) external onlyDiamondInternal {
        LibEncumbrance.releaseCollateralLien(loanId);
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
        address vault = LibFacet.getOrCreateVault(borrower);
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
    ///         {LibEncumbrance.rekeyCollateralLienOnRefinance}.
    /// @dev    #3379 B3 — hosted here so RefinanceFacet, at the EIP-170
    ///         ceiling once lien changes became vault calls, carries a
    ///         self-call instead of the lien code.
    function rekeyCollateralLienOnRefinance(uint256 oldLoanId, uint256 newLoanId)
        external
        onlyDiamondInternal
        returns (bool)
    {
        return LibEncumbrance.rekeyCollateralLienOnRefinance(
            oldLoanId, newLoanId, LibVaipakam.storageSlot().loans[newLoanId]
        );
    }

    /// @notice Reserve a terminal loan's lender proceeds under a lien until the
    ///         holder claims. See {LibEncumbrance.encumberLenderProceeds}.
    /// @dev    #3379 B3 — hosted here for the same reason as
    ///         {rekeyCollateralLienOnRefinance}.
    function encumberLenderProceeds(uint256 loanId, address lender, address asset, uint256 amount)
        external
        onlyDiamondInternal
    {
        LibEncumbrance.encumberLenderProceeds(loanId, lender, asset, amount);
    }
}
