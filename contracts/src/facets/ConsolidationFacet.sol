// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibRevert} from "../libraries/LibRevert.sol";
import {LibLegAttempt} from "../libraries/LibLegAttempt.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibCollateralInVault} from "../libraries/LibCollateralInVault.sol";
import {IForcedPullHost} from "../interfaces/IForcedPullHost.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {IOfferListingHost} from "../libraries/LibOfferListing.sol";
import {IBasketLienHost} from "../interfaces/IBasketLienHost.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibConsolidation} from "../libraries/LibConsolidation.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

/**
 * @title ConsolidationFacet
 * @author Vaipakam Developer Team
 * @notice #594 — the **standalone** entry points for consolidating a
 *         transferred loan position into the current NFT holder's vault. Both
 *         are **holder-only** (not keeper-callable — the keeper-action mask is
 *         full, so keeper-driven consolidation rides the eager hooks under each
 *         host event's own keeper bit; design D-5). The eager (auto) hooks call
 *         {LibConsolidation.consolidateToHolder} directly from the host facets.
 * @dev    Kept in its own small facet so {VaultFactoryFacet} stays under the
 *         EIP-170 24,576-byte limit (cf. the #647 NumeraireConfigFacet split).
 *         Both wrappers **status-gate the loan BEFORE the `ownerOf`-based holder
 *         auth** — a terminal loan can have a burned position NFT, so resolving
 *         the holder first would revert in `ownerOf` instead of taking the
 *         documented no-op path. They pass `Tier1Strict`, so a sanctioned holder
 *         reverts; a `Skipped` result (excluded live state) surfaces as
 *         {ConsolidationNotAllowed}.
 */
contract ConsolidationFacet is
    IForcedPullHost,
    DiamondReentrancyGuard,
    DiamondPausable,
    IVaipakamErrors
{
    /// @dev Raised when the internal-only eager entry is called by anything
    ///      other than the Diamond itself (a cross-facet call).
    error OnlyDiamondInternal();

    /// @notice A closing step went on without moving a side to its holder: the
    ///         move failed and the side's assets are whole in `stored`'s vault,
    ///         which the step reads and the claims later pay `holder` from.
    /// @param loanId       The loan.
    /// @param isLenderSide true for the lender side, false for the borrower's.
    /// @param stored       The recorded party whose vault still holds the side.
    /// @param holder       The current holder of the side's position token.
    /// @param reason       The failure's error selector, 0 when it named none.
    /// @custom:event-category informational/settlement
    event PositionSideStayed(
        uint256 indexed loanId, bool isLenderSide, address indexed stored, address indexed holder, bytes4 reason
    );

    /// @notice #658 — internal-only consolidation of one side, for a step its
    ///         holder makes: a token that refuses the holder's vault stops the
    ///         step. A step that must go on uses {consolidateSideOrStay} or
    ///         {eagerConsolidateBothSides}. `LibConsolidation.consolidateToHolder` is an `internal`
    ///         library fn that INLINES its whole orchestrator into each caller;
    ///         size-constrained facets (RiskFacet sits ~347 bytes under EIP-170;
    ///         PrecloseFacet ~1,194) can't absorb that. They instead call this
    ///         via a few-byte `LibFacet.crossFacetCall`, so the orchestrator is
    ///         inlined ONCE here (ConsolidationFacet has ample headroom) and
    ///         every host stays under the limit.
    /// @dev    `Tier2CloseOut` (skip-not-block) — a sanctioned/excluded holder
    ///         must never block a close-out. Gated to internal callers
    ///         (`msg.sender == address(this)`); NOT `nonReentrant` (the host
    ///         already holds the Diamond's reentrancy lock when it cross-calls).
    ///         Ignores the {LibConsolidation.Result} — Skipped/NoOp/Already are
    ///         all benign for an eager hook.
    function eagerConsolidateToHolder(
        uint256 loanId,
        bool isLenderSide
    ) external {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        LibConsolidation.consolidateToHolder(
            loanId,
            isLenderSide,
            LibConsolidation.Ctx.Tier2CloseOut
        );
    }

    /// @notice Internal-only consolidation of both sides, for every step that
    ///         closes, sells from or pays a loan. A move that fails doesn't
    ///         stop the step while the side is whole where it stands: it stays
    ///         there (see {consolidateSideOrStay}).
    function eagerConsolidateBothSides(uint256 loanId) external {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        _moveOrStay(loanId, /* isLenderSide */ false);
        _moveOrStay(loanId, /* isLenderSide */ true);
    }

    /// @notice {eagerConsolidateBothSides} for one side.
    /// @dev    A side moves whole or not at all, since one lien names one
    ///         vault. When the move fails and the side's assets are whole in
    ///         the stored owner's vault, whatever the failure was, the side
    ///         stays there and the step goes on from that vault, as it does
    ///         for a holder the consolidation skips: the claims pay the holder
    ///         from there, and {PositionSideStayed} says why. The failure
    ///         surfaces when the assets are not whole there, when the attempt
    ///         was short of gas, when a route is missing, and for the refusals
    ///         {LibLegAttempt.attempt} never takes for a token's.
    function consolidateSideOrStay(uint256 loanId, bool isLenderSide) external {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        _moveOrStay(loanId, isLenderSide);
    }

    /// @dev {consolidateSideOrStay}. A side that stands with its holder has
    ///      nothing to move, so it needs no attempt and none of its gas.
    function _moveOrStay(uint256 loanId, bool isLenderSide) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address stored = isLenderSide ? loan.lender : loan.borrower;
        address holder = LibPositionNFT.holderOrZero(isLenderSide ? loan.lenderTokenId : loan.borrowerTokenId);
        if (holder == stored) {
            LibConsolidation.consolidateToHolder(loanId, isLenderSide, LibConsolidation.Ctx.Tier2CloseOut);
            return;
        }
        // A listing that sells nothing any more ends on its own, so a move
        // that fails doesn't bring it back. If ending it fails, the move
        // tries it again and that answer counts.
        if (!isLenderSide && s.offerPrepayListingOrderHash[uint96(loan.offerId)] != bytes32(0)) {
            LibLegAttempt.attempt(
                abi.encodeCall(IOfferListingHost.endOfferListingUnlessLive, (uint96(loan.offerId)))
            );
        }
        bytes memory move = abi.encodeCall(this.eagerConsolidateToHolder, (loanId, isLenderSide));
        bool ok;
        bytes memory ret;
        if (isLenderSide) {
            (ok, ret) = LibLegAttempt.attempt(move);
            if (!ok) {
                // Only held money moves here: without any, no token refused.
                uint256 held = s.heldForLender[loanId];
                if (held == 0) LibRevert.bubbleOnFailureTyped(false, ret, bytes4(0));
                LibLegAttempt.requireTokenRefused(stored, loan.principalAsset, held, ret);
            }
        } else if (LibLoanCollateral.isBasket(loan)) {
            // Each leg is its own attempt on the basket lien host, which
            // names the one that refused.
            (ok, ret) = address(this).call(move);
            // selector + (uint256 loanId, address asset)
            if (!ok && (ret.length != 68 || bytes4(ret) != IBasketLienHost.BasketLegMoveRefused.selector)) {
                LibRevert.bubbleOnFailureTyped(false, ret, bytes4(0));
            }
        } else {
            (ok, ret) = LibLegAttempt.attempt(move);
            if (!ok) LibLegAttempt.requireRefused(_borrowerSideInVault(s, loan, loanId), ret);
        }
        if (!ok) emit PositionSideStayed(loanId, isLenderSide, stored, holder, bytes4(ret));
    }

    /// @inheritdoc IForcedPullHost
    function pullForSaleOrRefused(uint256 loanId, address asset, uint256 amount, uint8 reason)
        external
        returns (bool ok, uint256 received)
    {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        bytes memory ret;
        (ok, ret) = LibLegAttempt.attempt(abi.encodeCall(this.pullForSale, (loanId, asset, amount, reason)));
        if (ok) return (true, abi.decode(ret, (uint256)));
        LibLegAttempt.requireTokenRefused(
            LibVaipakam.storageSlot().loans[loanId].borrower, asset, amount, ret
        );
    }

    /// @inheritdoc IForcedPullHost
    function pullForSale(uint256 loanId, address asset, uint256 amount, uint8 reason)
        external
        returns (uint256 received)
    {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return LibSanctionedLock.pullToDiamond(s, s.loans[loanId].borrower, asset, amount, loanId, reason);
    }

    /// @dev Whether the stored borrower's vault really holds everything a
    ///      consolidation of that side moves: the collateral, and any extra of
    ///      an earlier forced sale kept there for the claim.
    function _borrowerSideInVault(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan, uint256 loanId)
        private
        view
        returns (bool)
    {
        address vault = s.userVaipakamVaults[loan.borrower];
        if (!LibCollateralInVault.whole(vault, loan)) return false;
        LibVaipakam.ClaimInfo storage extra = s.borrowerSurplusClaims[loanId];
        if (extra.claimed || extra.amount == 0) return true;
        return IERC20(extra.asset).balanceOf(vault) >= extra.amount;
    }

    /// @notice #3760 — internal-only STRICT consolidation for an entry that
    ///         needs the position consolidated before it may go on (the loan
    ///         sale listing): `Tier1Strict` reverts on a flagged current
    ///         holder, and the caller reads the result. The orchestrator is
    ///         inlined once here instead of in the caller (the #658 pattern),
    ///         so a facet near EIP-170 pays a few bytes for it.
    /// @return result The {LibConsolidation.Result}, as a number.
    function consolidateStrictInternal(uint256 loanId, bool isLenderSide) external returns (uint8 result) {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        return uint8(LibConsolidation.consolidateToHolder(loanId, isLenderSide, LibConsolidation.Ctx.Tier1Strict));
    }

    /// @notice Consolidate the **borrower** (collateral) side of `loanId` into
    ///         the current borrower-NFT holder's vault.
    function consolidateCollateralToHolder(
        uint256 loanId
    ) external nonReentrant whenNotPaused {
        _standalone(loanId, /* isLenderSide */ false);
    }

    /// @notice Consolidate the **lender** (principal) side of `loanId` into the
    ///         current lender-NFT holder's vault.
    function consolidatePrincipalToHolder(
        uint256 loanId
    ) external nonReentrant whenNotPaused {
        _standalone(loanId, /* isLenderSide */ true);
    }

    /// @dev Shared holder-gated standalone path. Status-gate → holder auth →
    ///      Tier-1 primitive → map `Skipped` to a revert for explicit-caller
    ///      feedback.
    function _standalone(uint256 loanId, bool isLenderSide) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];

        // Status-gate BEFORE the ownerOf-based holder auth (terminal loans may
        // have a burned position NFT). A terminal loan is a benign success
        // no-op for an explicit consolidation of an already-closed loan.
        LibVaipakam.LoanStatus st = loan.status;
        if (
            st == LibVaipakam.LoanStatus.Repaid ||
            st == LibVaipakam.LoanStatus.Settled ||
            st == LibVaipakam.LoanStatus.Defaulted ||
            st == LibVaipakam.LoanStatus.InternalMatched
        ) {
            return;
        }

        // Holder auth lives ONLY here (k95): msg.sender must manage the current
        // holder of the side's position NFT (the holder itself, or its
        // replacement wallet once retired, #3526). The stored (departed) owner
        // has no claim and cannot call this. Consolidation re-anchors the side
        // to the HOLDER, whoever calls it.
        LibAuth.requirePositionManager(isLenderSide ? loan.lenderTokenId : loan.borrowerTokenId);

        LibConsolidation.Result r = LibConsolidation.consolidateToHolder(
            loanId,
            isLenderSide,
            LibConsolidation.Ctx.Tier1Strict
        );
        if (r == LibConsolidation.Result.Skipped) {
            revert ConsolidationNotAllowed();
        }
    }
}
