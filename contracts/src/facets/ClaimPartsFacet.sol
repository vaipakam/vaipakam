// src/facets/ClaimPartsFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibTierExclusion} from "../libraries/LibTierExclusion.sol";
import {LibLegAttempt} from "../libraries/LibLegAttempt.sol";
import {LibLienDraw} from "../libraries/LibLienDraw.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibCloseoutFreeze} from "../libraries/LibCloseoutFreeze.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IClaimPartsHost, ClaimPart, ClaimPartView, ClaimRun} from "../interfaces/IClaimPartsHost.sol";
import {CollateralLienFacet} from "./CollateralLienFacet.sol";

/**
 * @title  ClaimPartsFacet
 * @author Vaipakam Developer Team
 * @notice One rule for money owed to a loan's side: a payout a token refuses
 *         stops nothing else. It stays on record, under a lien for the side it
 *         is owed to, in a vault that can hold it, and that side's holder
 *         collects it.
 *         - Holding: what a sale or a collateral repayment leaves for the
 *           borrower side goes into the stored borrower's vault, or, when the
 *           token refuses that vault, into the stored lender's
 *           ({holdBorrowerShare}). The step refuses only when both do.
 *         - Claiming: each part of a side's claim is one attempt that releases
 *           its lien, clears its record and pays the position holder's vault,
 *           all or nothing. A refused part stays as it was and the others are
 *           paid. The position token stays, and the loan does not settle,
 *           until the last part is out; the claim can be run again, by
 *           whoever holds the token then. It refuses only when no part could
 *           be paid, naming the asset.
 *         What a claim refuses as a whole, before any part: a flagged holder, a
 *         locked or waiting position, too little gas, a delivery that lands
 *         short of what the paying vault lost.
 *         Order on the lender side: the holder's principal, past sellers, then
 *         the holder; or an advance, then the holder. What has arrived is
 *         shared by that order before a part is tried. A leg that still waits
 *         with its payer holds nothing else back: it is shared by the same
 *         order when it arrives, against what each is still owed then.
 * @dev    `ClaimFacet` runs the claim: it screens, authorizes, settles what comes
 *         before the holder, has this facet pay the parts
 *         ({payClaimParts}), and closes the position. Every settling step reaches
 *         {holdBorrowerShare} through `LibCloseoutFreeze.holdBorrowerShare`.
 *         Every entry but the read is `address(this)`-gated and runs under the
 *         caller's guard.
 */
contract ClaimPartsFacet is IClaimPartsHost, IVaipakamErrors {
    // ─── Events ──────────────────────────────────────────────────────────

    /// @notice The stored borrower's vault was refused by the token, so the
    ///         borrower side's money waits in another vault, under a lien.
    /// @param loanId        The loan it is owed on.
    /// @param vaultOwner    Whose vault holds it (the stored lender's).
    /// @param borrowerVault The stored borrower's vault, which was refused.
    /// @param asset         The ERC-20 held.
    /// @param amount        What the holding vault received.
    /// @param reason        The first four bytes the refusal returned.
    /// @custom:event-category state-change/claim-mutation
    event BorrowerShareHeldElsewhere(
        uint256 indexed loanId,
        address indexed vaultOwner,
        address borrowerVault,
        address asset,
        uint256 amount,
        bytes4 reason
    );

    /// @notice Money held for the borrower side in another vault reached the
    ///         borrower-position holder's.
    /// @param loanId     The loan it was owed on.
    /// @param vaultOwner Whose vault it left.
    /// @param holder     The borrower-position holder paid.
    /// @param asset      The ERC-20 paid.
    /// @param amount     What the holder's vault received.
    /// @custom:event-category state-change/claim-mutation
    event BorrowerShareReleased(
        uint256 indexed loanId, address indexed vaultOwner, address indexed holder, address asset, uint256 amount
    );

    /// @notice A claim left one part unpaid: its token refused the move. The
    ///         part stays recorded where it was, for a later claim.
    /// @param loanId     The loan claimed on.
    /// @param lenderSide Which side claimed.
    /// @param part       The part kept.
    /// @param asset      Its asset.
    /// @param amount     Its amount, or NFT count.
    /// @custom:event-category state-change/claim-mutation
    event ClaimPartKept(
        uint256 indexed loanId, bool indexed lenderSide, ClaimPart part, address asset, uint256 amount
    );

    /// @dev Declared on `ClaimFacet` and re-declared here unchanged: emitted
    ///      where the part is paid.
    /// @custom:event-category state-change/claim-mutation
    event BorrowerSurplusClaimed(uint256 indexed loanId, address indexed claimant, address asset, uint256 amount);

    // ─── Errors ──────────────────────────────────────────────────────────

    /// @notice No part of the claim could be paid: `asset` refused the move.
    error ClaimPartsRefused(uint256 loanId, address asset);
    /// @notice `asset` refuses both vaults that can hold the borrower side's
    ///         money, so the step cannot settle.
    error BorrowerShareRefused(uint256 loanId, address asset, address borrowerVault, address lenderVault);

    function _onlySelf() private view {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
    }

    // ─── Holding the borrower side's money ───────────────────────────────

    /// @inheritdoc IClaimPartsHost
    /// @dev The row it adds to registers the current holder as its fail-closed
    ///      claimant, whichever vault holds the money. The part held elsewhere
    ///      is kept out of that vault owner's fee tier.
    function holdBorrowerShare(uint256 loanId, address asset, uint256 amount, bool exact)
        external
        returns (uint256 credited)
    {
        _onlySelf();
        if (amount == 0) return 0;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address holder = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        (bool ok, bytes memory ret) = _tryHold(loan.borrower, loanId, asset, amount);
        if (ok) {
            credited = _credited(ret, asset, amount, exact);
            if (credited == 0) return 0;
            LibCloseoutFreeze.addBorrowerSurplus(s, loanId, holder, asset, credited);
            LibEncumbrance.encumberBorrowerProceeds(loanId, loan.borrower, asset, credited);
            return credited;
        }
        address borrowerVault = s.userVaipakamVaults[loan.borrower];
        address vaultOwner = loan.lender;
        bytes4 reason = bytes4(ret);
        (ok, ret) = _tryHold(vaultOwner, loanId, asset, amount);
        if (!ok) revert BorrowerShareRefused(loanId, asset, borrowerVault, s.userVaipakamVaults[vaultOwner]);
        credited = _credited(ret, asset, amount, exact);
        if (credited == 0) return 0;
        LibSanctionedLock.recordFrozenClaimant(s, loanId, false, holder);
        LibEncumbrance.encumberParkedLeg(vaultOwner, asset, credited);
        LibTierExclusion.count(vaultOwner, asset, credited);
        LibVaipakam.HeldShare[] storage rows = s.borrowerSharesElsewhere[loanId];
        (bool found, uint256 i) = _find(rows, vaultOwner);
        if (found) {
            assert(rows[i].asset == asset);
            rows[i].amount += credited;
        } else {
            rows.push(LibVaipakam.HeldShare(vaultOwner, asset, credited));
        }
        emit BorrowerShareHeldElsewhere(loanId, vaultOwner, borrowerVault, asset, credited, reason);
    }

    /// @notice One attempt of {holdBorrowerShare}: `amount` from the Diamond
    ///         into `owner`'s vault, measured. Self-call only.
    /// @return credited What that vault received.
    function moveBorrowerShare(address owner, uint256 loanId, address asset, uint256 amount)
        external
        returns (uint256 credited)
    {
        _onlySelf();
        return LibSanctionedLock.depositLocked(LibVaipakam.storageSlot(), owner, loanId, asset, amount);
    }

    /// @dev A refusal is the token's own only while the Diamond still holds
    ///      the whole amount; anything else surfaces.
    function _tryHold(address owner, uint256 loanId, address asset, uint256 amount)
        private
        returns (bool ok, bytes memory ret)
    {
        (ok, ret) = LibLegAttempt.attempt(abi.encodeCall(this.moveBorrowerShare, (owner, loanId, asset, amount)));
        if (!ok) LibLegAttempt.requireRefused(IERC20(asset).balanceOf(address(this)) >= amount, ret);
    }

    function _credited(bytes memory ret, address asset, uint256 amount, bool exact)
        private
        pure
        returns (uint256 credited)
    {
        credited = abi.decode(ret, (uint256));
        if (exact) LibDelivery.requireFull(asset, amount, credited);
    }

    // ─── Paying ──────────────────────────────────────────────────────────

    /// @inheritdoc IClaimPartsHost
    function payHeldBorrowerShares(uint256 loanId, bool whole) external returns (uint256 paid) {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        ClaimPartView[] memory parts = _borrowerParts(s, loanId, loan, false, false);
        if (parts.length == 0) return 0;
        LibSanctionedLock.requireClaimantClean(s, loanId, false);
        address holder = _holderWithVault(loan.borrowerTokenId);
        ClaimRun memory r;
        _payAll(loanId, parts, false, holder, holder, r);
        if (r.refused != address(0) && (whole || r.paid == 0)) revert ClaimPartsRefused(loanId, r.refused);
        return r.heldPaid;
    }

    /// @inheritdoc IClaimPartsHost
    function payClaimParts(uint256 loanId, bool lenderSide, address claimant)
        external
        returns (ClaimRun memory r)
    {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address holder = _holderWithVault(lenderSide ? loan.lenderTokenId : loan.borrowerTokenId);
        ClaimPartView[] memory parts = lenderSide
            ? _lenderParts(s, loanId, loan, false)
            : _borrowerParts(s, loanId, loan, true, false);
        _payAll(loanId, parts, lenderSide, claimant, holder, r);
    }

    /// @inheritdoc IClaimPartsHost
    function getClaimParts(uint256 loanId, bool lenderSide) external view returns (ClaimPartView[] memory) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        return lenderSide ? _lenderParts(s, loanId, loan, true) : _borrowerParts(s, loanId, loan, true, true);
    }

    /**
     * @notice One part's attempt: release its lien, clear its record and pay it
     *         into the position holder's vault, or leave all three as they
     *         were. Self-call only, through {LibLegAttempt.attempt}.
     * @param loanId The loan claimed on.
     * @param p      The part, as the unpaid list states it.
     * @return arrived What the holder's vault received.
     */
    function payClaimPart(uint256 loanId, ClaimPartView calldata p) external returns (uint256 arrived) {
        _onlySelf();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        uint256 token = p.part < ClaimPart.BorrowerRow ? loan.lenderTokenId : loan.borrowerTokenId;
        uint8 reason = OutflowReason.CLAIM;
        if (p.part == ClaimPart.LenderRow) {
            LibLenderSide.consumeFinal(s, loanId);
        } else if (p.part == ClaimPart.LenderHeld) {
            LibLenderSide.consumeHeld(s, loanId, loan);
        } else if (p.part == ClaimPart.RentalAsset) {
            s.rentalAssetReturned[loanId] = true;
        } else if (p.part == ClaimPart.BorrowerRow) {
            s.borrowerClaims[loanId].claimed = true;
            // The row names all the collateral the loan's lien still holds
            // for this side. A lien that backs a parked lender leg stays.
            LibFacet.crossFacetCall(
                abi.encodeCall(CollateralLienFacet.releaseCollateralLien, (loanId)), bytes4(0)
            );
        } else {
            bool open = loan.status == LibVaipakam.LoanStatus.Active;
            if (open) reason = OutflowReason.COLLATERAL_RELEASE;
            if (p.part == ClaimPart.BorrowerShare) return _payElsewhere(s, loanId, p, token, reason);
            LibEncumbrance.releaseBorrowerProceeds(loanId, loan.borrower);
            // An open loan's row can be added to again; an ended loan's closes.
            if (open) s.borrowerSurplusClaims[loanId].amount = 0;
            else s.borrowerSurplusClaims[loanId].claimed = true;
        }
        return _move(s, loanId, p, token, reason);
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev A share held in another vault: its lien is released and drawn for
    ///      this one delivery, so the holding vault's owner, whatever its own
    ///      state, never decides whether it leaves.
    function _payElsewhere(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        ClaimPartView calldata p,
        uint256 token,
        uint8 reason
    ) private returns (uint256 arrived) {
        LibVaipakam.HeldShare[] storage rows = s.borrowerSharesElsewhere[loanId];
        (bool found, uint256 i) = _find(rows, p.vaultOwner);
        assert(found);
        rows[i] = rows[rows.length - 1];
        rows.pop();
        LibEncumbrance.releaseParkedLeg(p.vaultOwner, p.asset, p.amount);
        LibTierExclusion.uncount(p.vaultOwner, p.asset, p.amount);
        uint256 before = LibLienDraw.open(p.vaultOwner, p.asset, p.amount);
        arrived = _move(s, loanId, p, token, reason);
        LibLienDraw.close(p.vaultOwner, p.asset, before);
    }

    /// @dev Out of the holding vault, behind its owner's move-out exemption
    ///      (that owner may be flagged; it is losing custody, not receiving),
    ///      into the vault of whoever holds `token` now.
    function _move(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        ClaimPartView calldata p,
        uint256 token,
        uint8 reason
    ) private returns (uint256 arrived) {
        LibSanctionedLock.beginMoveOut(s, p.vaultOwner);
        arrived = p.part == ClaimPart.BorrowerShare
            ? LibVaultOutflow.toCounterparty(p.vaultOwner, p.kind, p.asset, p.tokenId, p.amount, loanId, token, reason)
            : LibVaultOutflow.toPositionHolder(p.vaultOwner, p.kind, p.asset, p.tokenId, p.amount, loanId, token, reason);
        LibSanctionedLock.endMoveOut(s);
    }

    /// @dev Each listed part, one attempt each. A failed attempt keeps its part
    ///      only when the token refused the move: the vault still holds it.
    function _payAll(
        uint256 loanId,
        ClaimPartView[] memory parts,
        bool lenderSide,
        address claimant,
        address holder,
        ClaimRun memory r
    ) private {
        for (uint256 i; i < parts.length; ++i) {
            ClaimPartView memory p = parts[i];
            // A claim whose leg still waits with its payer is not in the
            // lender side's vault yet.
            bool waits = p.part == ClaimPart.LenderRow
                && LibVaipakam.storageSlot().parkedLenderLeg[loanId].payer != address(0);
            if (!waits) {
                (bool ok, bytes memory ret) = LibLegAttempt.attempt(abi.encodeCall(this.payClaimPart, (loanId, p)));
                if (ok) {
                    ++r.paid;
                    _stated(loanId, p, claimant, holder, abi.decode(ret, (uint256)), r);
                    continue;
                }
                LibLegAttempt.requireRefused(
                    LibLegAttempt.vaultHolds(p.vaultOwner, p.kind, p.asset, p.tokenId, p.amount, false, loanId), ret
                );
            }
            if (r.refused == address(0)) r.refused = p.asset;
            emit ClaimPartKept(loanId, lenderSide, p.part, p.asset, p.amount);
        }
    }

    /// @dev What a paid part adds to the run, and its own event where the
    ///      claim's closing event does not state it.
    function _stated(
        uint256 loanId,
        ClaimPartView memory p,
        address claimant,
        address holder,
        uint256 arrived,
        ClaimRun memory r
    ) private {
        if (p.part == ClaimPart.LenderRow || p.part == ClaimPart.BorrowerRow) {
            r.rowPaid = p.amount;
        } else if (p.part == ClaimPart.BorrowerSurplus) {
            r.heldPaid += arrived;
            if (LibVaipakam.storageSlot().loans[loanId].status == LibVaipakam.LoanStatus.Active) {
                emit LibCloseoutFreeze.BorrowerHeldExtraPaid(loanId, holder, p.asset, arrived);
            } else {
                emit BorrowerSurplusClaimed(loanId, claimant, p.asset, arrived);
            }
        } else if (p.part == ClaimPart.BorrowerShare) {
            r.heldPaid += arrived;
            emit BorrowerShareReleased(loanId, p.vaultOwner, holder, p.asset, arrived);
        }
    }

    /// @dev The side's holder, with a vault to be paid into: made here on the
    ///      holder's own claim. A claim someone else runs for a holder without
    ///      one is refused, and every part stays on record. A flagged holder
    ///      is refused here too, once, and never read as a token's refusal.
    function _holderWithVault(uint256 tokenId) private returns (address holder) {
        holder = LibPositionNFT.ownerOf(tokenId);
        LibFacet.vaultOf(holder);
    }

    function _find(LibVaipakam.HeldShare[] storage rows, address vaultOwner)
        private
        view
        returns (bool found, uint256 i)
    {
        for (; i < rows.length; ++i) {
            if (rows[i].vaultOwner == vaultOwner) return (true, i);
        }
    }

    // ─── The unpaid list: what a claim pays and what the read states ─────

    /// @dev Whether a row names an amount or an NFT.
    function _names(LibVaipakam.ClaimInfo memory c) private pure returns (bool) {
        return c.amount != 0 || c.assetType != LibVaipakam.AssetType.ERC20;
    }

    /// @dev A row's part, in the asset kind's own terms.
    function _rowPart(ClaimPart part, LibVaipakam.ClaimInfo memory c, uint256 amount, address vaultOwner)
        private
        pure
        returns (ClaimPartView memory)
    {
        if (c.assetType == LibVaipakam.AssetType.ERC721) amount = 1;
        else if (c.assetType == LibVaipakam.AssetType.ERC1155) amount = c.quantity;
        uint256 id = c.assetType == LibVaipakam.AssetType.ERC20 ? 0 : c.tokenId;
        return ClaimPartView(part, uint8(c.assetType), c.asset, id, amount, vaultOwner);
    }

    /// @dev `slices` adds a basket's slices, which their own host pays.
    function _lenderParts(LibVaipakam.Storage storage s, uint256 loanId, LibVaipakam.Loan storage loan, bool slices)
        private
        view
        returns (ClaimPartView[] memory parts)
    {
        parts = new ClaimPartView[](6);
        uint256 n;
        bool rental = loan.assetType != LibVaipakam.AssetType.ERC20;
        LibVaipakam.ClaimInfo memory c = s.lenderClaims[loanId];
        if (!c.claimed && _names(c)) {
            address payer = s.parkedLenderLeg[loanId].payer;
            uint256 amount = slices ? LibInterestLedger.holderClaimAmount(s, loanId) : c.amount;
            if (amount != 0 || c.assetType != LibVaipakam.AssetType.ERC20) {
                parts[n++] = _rowPart(ClaimPart.LenderRow, c, amount, payer == address(0) ? loan.lender : payer);
            }
        }
        uint256 held = s.heldForLender[loanId];
        if (held != 0) {
            parts[n++] = ClaimPartView(
                ClaimPart.LenderHeld, 0, rental ? loan.prepayAsset : loan.principalAsset, 0, held, loan.lender
            );
        }
        if (rental && loan.id != 0 && !s.rentalAssetReturned[loanId]) {
            parts[n++] = ClaimPartView(
                ClaimPart.RentalAsset,
                uint8(loan.assetType),
                loan.principalAsset,
                loan.tokenId,
                loan.assetType == LibVaipakam.AssetType.ERC721 ? 1 : loan.quantity,
                loan.lender
            );
        }
        if (slices && LibCloseoutFreeze.basketSlicesOpen(s, loanId)) {
            n = _basketParts(s, loanId, loan, true, parts, n);
        }
        return _trim(parts, n);
    }

    /// @dev `rowToo` adds the collateral row to the held money; `rests` adds a
    ///      basket's rests, which their own host pays.
    function _borrowerParts(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        bool rowToo,
        bool rests
    )
        private
        view
        returns (ClaimPartView[] memory parts)
    {
        LibVaipakam.HeldShare[] storage rows = s.borrowerSharesElsewhere[loanId];
        parts = new ClaimPartView[](5 + rows.length);
        uint256 n;
        if (rowToo) {
            LibVaipakam.ClaimInfo storage c = s.borrowerClaims[loanId];
            if (LibCloseoutFreeze.collateralLaneOpen(c)) {
                parts[n++] = _rowPart(ClaimPart.BorrowerRow, c, c.amount, loan.borrower);
            }
        }
        LibVaipakam.ClaimInfo storage sc = s.borrowerSurplusClaims[loanId];
        if (!sc.claimed && sc.amount != 0) {
            parts[n++] = ClaimPartView(ClaimPart.BorrowerSurplus, 0, sc.asset, 0, sc.amount, loan.borrower);
        }
        for (uint256 i; i < rows.length; ++i) {
            parts[n++] = ClaimPartView(
                ClaimPart.BorrowerShare, 0, rows[i].asset, 0, rows[i].amount, rows[i].vaultOwner
            );
        }
        if (rests && LibCloseoutFreeze.basketRestHeldOpen(s, loanId)) {
            n = _basketParts(s, loanId, loan, false, parts, n);
        }
        return _trim(parts, n);
    }

    /// @dev A basket's lender slices, or its borrower rests, still recorded.
    function _basketParts(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        bool lenderSide,
        ClaimPartView[] memory parts,
        uint256 n
    ) private view returns (uint256) {
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        for (uint256 i; i < legs.length; ++i) {
            uint256 rest = s.basketRestHeld[loanId][i];
            uint256 a = lenderSide ? legs[i].amount - rest : rest;
            if (a == 0) continue;
            parts[n++] = ClaimPartView(
                lenderSide ? ClaimPart.LenderSlice : ClaimPart.BorrowerRest, 0, legs[i].asset, 0, a, loan.borrower
            );
        }
        return n;
    }

    function _trim(ClaimPartView[] memory parts, uint256 n) private pure returns (ClaimPartView[] memory out) {
        out = new ClaimPartView[](n);
        for (uint256 i; i < n; ++i) out[i] = parts[i];
    }
}
