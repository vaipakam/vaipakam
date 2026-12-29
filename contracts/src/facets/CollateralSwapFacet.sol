// src/facets/CollateralSwapFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanFees} from "../libraries/LibLoanFees.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibBasketSlot} from "../libraries/LibBasketSlot.sol";
import {LibLiveOrder} from "../libraries/LibLiveOrder.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibFallbackGate} from "../libraries/LibFallbackGate.sol";
import {LibCollateralStamp} from "../libraries/LibCollateralStamp.sol";
import {LibConsolidation} from "../libraries/LibConsolidation.sol";
import {LibVaultArrival} from "../libraries/LibVaultArrival.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibIntentFill} from "../libraries/LibIntentFill.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibSwap} from "../libraries/LibSwap.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {CollateralConcentrationFacet} from "./CollateralConcentrationFacet.sol";
import {CollateralLienFacet} from "./CollateralLienFacet.sol";
import {CollateralSwapCheckFacet} from "./CollateralSwapCheckFacet.sol";
import {LenderIntentFacet} from "./LenderIntentFacet.sol";
import {RiskFacet} from "./RiskFacet.sol";

/**
 * @title  CollateralSwapFacet
 * @author Vaipakam Developer Team
 * @notice #4191 — swap the WHOLE collateral of an open loan for another asset
 *         the lender has agreed to, in one call, and check the loan after as
 *         if it were opened now on the new collateral.
 * @dev    Design: `/mnt/project-files/cash-out/4191-swap-collateral-design.md`
 *         (option A, ruled by the design thread on 2026-12-02). The rules
 *         (the slot's consent, the refusals, the check after, the preview)
 *         are on {CollateralSwapCheckFacet}, which this facet self-calls;
 *         the two are refreshed together.
 *
 *         The step, in order: the borrower side consolidated into its
 *         holder's vault; the refusals ({CollateralSwapCheckFacet.requireSwapOpen});
 *         the loan's lien released and the whole collateral pulled to the
 *         Diamond; one sale through the swap failover (a route that sells
 *         only part is refused: one loan holds one collateral asset); the
 *         output pushed into the same vault; the collateral rewritten by its
 *         one writer ({LibLoanCollateral.replaceAsset}, which marks the
 *         position tokens and moves the pair-keyed records); the lien
 *         re-created on the new asset; the collateral stamps taken again by
 *         the origination rule ({LibCollateralStamp}); then the slot's
 *         loan-to-value ceiling and the one new-loan check
 *         ({CollateralSwapCheckFacet.requireSwapAdmissible}). Any failure
 *         reverts the whole call, the sale included.
 *
 *         Fees: none to the platform and no opening fee; the borrower bears
 *         what the route costs. The sale's minimum output is the higher of
 *         the caller's and the oracle's expected output less the
 *         swap-to-repay slippage cap.
 *
 *         Its own facet: the swap-to-repay hosts and the takeover host have no
 *         EIP-170 room.
 */
contract CollateralSwapFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {
    /// @notice The loan's whole collateral was swapped for another asset.
    /// @param loanId          The loan.
    /// @param actor           The wallet that called (the borrower position's
    ///                        holder or its manager).
    /// @param consentingLender The lender position's holder, whose slot agreed.
    /// @param vaultOwner      The owner of the vault the collateral sits in
    ///                        before and after (the loan's stored borrower).
    /// @param oldAsset        The collateral asset sold.
    /// @param oldAmount       The amount sold (the whole collateral).
    /// @param newAsset        The collateral asset bought.
    /// @param newAmount       What reached the vault, now the loan's collateral.
    /// @param slot            The consenting slot.
    /// @param adapterUsed     The swap route that sold it.
    /// @custom:event-category state-change/loan-mutation
    event CollateralSwapped(
        uint256 indexed loanId,
        address indexed actor,
        address indexed consentingLender,
        address vaultOwner,
        address oldAsset,
        uint256 oldAmount,
        address newAsset,
        uint256 newAmount,
        uint8 slot,
        uint256 adapterUsed
    );

    /// @notice Every route in the caller's list failed, was refused, or sold
    ///         only part of the collateral.
    error CollateralSwapAllRoutesFailed();
    /// @notice The preview's run, unwound with what it found. Never raised by
    ///         {swapCollateral}.
    ///         `liquidationLtvBps` and `liqDiscountBps` are the stamps the new
    ///         collateral would record (#4475), for the caller's bound.
    error CollateralSwapSimulated(
        uint256 newAmount,
        uint256 ltvBps,
        uint256 healthFactor,
        uint256 capBps,
        uint256 slotMaxLtvBps,
        bytes refusal,
        uint256 liquidationLtvBps,
        uint256 liqDiscountBps
    );

    /**
     * @notice Swap the whole collateral of `loanId` for `newAsset`.
     * @param loanId       The loan.
     * @param newAsset     The new collateral asset.
     * @param slot         The lender position holder's slot on (the loan's
     *                     lending asset, `newAsset`) that agreed.
     * @param minOut       The caller's least acceptable output.
     * @param bound        #4475 — the holder's bound on the stamps the new
     *                     collateral records (the lowest liquidation line and
     *                     the largest discount accepted); a stamp outside it
     *                     reverts {LibCollateralStamp.OpeningStampBelowBound}.
     * @param adapterCalls The routes to try, in order.
     * @param validUntil   The caller's deadline (a swap is price-exposed).
     */
    function swapCollateral(
        uint256 loanId,
        address newAsset,
        uint8 slot,
        uint256 minOut,
        LibCollateralStamp.Bound calldata bound,
        LibSwap.AdapterCall[] calldata adapterCalls,
        uint64 validUntil
    ) external nonReentrant whenNotPaused {
        // #4537 — the new asset names a pair slot; a basket key is refused.
        LibBasketSlot.requirePairKey(newAsset);
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        // Who may swap is the first of the shared checks
        // ({CollateralSwapCheckFacet.requireSwapOpen}), which the preview runs too.
        (address lender, uint256 slotMaxLtvBps) = _openFor(loanId, msg.sender, newAsset, slot);

        address oldAsset = LibLoanCollateral.asset(loan);
        uint256 oldAmount = LibLoanCollateral.amount(loan);
        (, uint256 floor) = CollateralSwapCheckFacet(address(this)).expectedSwapOut(oldAsset, newAsset, oldAmount);
        if (minOut > floor) floor = minOut;

        _releaseLien(loanId);
        // #4211 — the holder's own choice to sell the collateral, so it moves
        // under the holder-sale reason the holder-step guard judges: it waits
        // while the borrower side is newly held and is refused under a lock.
        LibVaultOutflow.toDiamondExact(loan.borrower, oldAsset, oldAmount, loanId, OutflowReason.HOLDER_SALE);
        // A loan holds one collateral asset, so the whole of the old one has to
        // sell. A route that sells only part is a failed route, and the next
        // one is tried.
        (bool success, uint256 out, uint256 adapterUsed) = LibSwap.swapWithFailover(
            loanId, oldAsset, newAsset, oldAmount, floor, address(this), adapterCalls
        );
        if (!success) revert CollateralSwapAllRoutesFailed();
        LibVaultArrival.heldExact(loan.borrower, LibFacet.vaultOf(loan.borrower), newAsset, out);

        _rebase(loan, loanId, newAsset, out, lender, slot, bound);
        CollateralSwapCheckFacet(address(this)).requireSwapAdmissible(loanId, slotMaxLtvBps);
        // #3538 — a record of failed sales is about the collateral that was
        // offered. It ends here when the loan is well on the new asset, by the
        // one rule every step that raises health asks.
        LibFallbackGate.endIfRecovered(loanId);

        emit CollateralSwapped(
            loanId, msg.sender, lender, loan.borrower, oldAsset, oldAmount, newAsset, out, slot, adapterUsed
        );
    }

    /**
     * @notice The preview's run: the step without the sale, at `amountOut`.
     * @dev    `address(this)`-gated, and always reverts: with
     *         {CollateralSwapSimulated} carrying what it found, or with the
     *         step's own refusal. {CollateralSwapCheckFacet.previewSwapCollateral}
     *         reaches it.
     */
    function simulateSwapCollateral(
        uint256 loanId,
        address caller,
        address newAsset,
        uint8 slot,
        uint256 amountOut
    ) external {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        (address lender, uint256 slotMaxLtvBps) = _openFor(loanId, caller, newAsset, slot);
        _releaseLien(loanId);
        // #4475 — the preview stamps against the bound of none and reports
        // what the stamp recorded, so the caller can set their bound.
        _rebase(loan, loanId, newAsset, amountOut, lender, slot, LibCollateralStamp.none());
        uint256 ltv = RiskFacet(address(this)).calculateLTV(loanId);
        uint256 hf = RiskFacet(address(this)).calculateHealthFactor(loanId);
        uint256 cap =
            CollateralConcentrationFacet(address(this)).newLoanFigures(newAsset, loan.principalAsset).capBps;
        bytes memory refusal;
        try CollateralSwapCheckFacet(address(this)).requireSwapAdmissible(loanId, slotMaxLtvBps) {}
        catch (bytes memory r) {
            refusal = r;
        }
        revert CollateralSwapSimulated(
            amountOut, ltv, hf, cap, slotMaxLtvBps, refusal, loan.liquidationLtvBpsAtInit, loan.liqDiscountBpsAtInit
        );
    }

    /// @dev Consolidate the borrower side into its holder's vault (the
    ///      collateral then lives in the vault of the wallet acting for it),
    ///      then every refusal that does not need the sale.
    function _openFor(uint256 loanId, address caller, address newAsset, uint8 slot)
        private
        returns (address lender, uint256 slotMaxLtvBps)
    {
        // An order past its last moment comes down first, so the collateral can
        // follow the position; a live one is refused by the checks below.
        if (!LibLiveOrder.stops(loanId, LibLiveOrder.OrderEnd.CollateralSwapped, caller)) {
            LibLiveOrder.makeWay(loanId, LibLiveOrder.OrderEnd.CollateralSwapped, caller);
        }
        LibConsolidation.consolidateToHolder(loanId, false, LibConsolidation.Ctx.Tier1Strict);
        return CollateralSwapCheckFacet(address(this)).requireSwapOpen(loanId, caller, newAsset, slot);
    }

    /// @dev The loan now holds `amount` of `newAsset`: the one collateral
    ///      writer, the lien on the new asset, the stamps again, and, for a
    ///      loan a slot holds, the slot: the loan leaves the slot on the old
    ///      pair and joins the consenting slot on the new pair, so that
    ///      slot's live principal, room and exposure count it (the takeover's
    ///      release-then-record, with no capital moving).
    function _rebase(
        LibVaipakam.Loan storage loan,
        uint256 loanId,
        address newAsset,
        uint256 amount,
        address lender,
        uint8 slot,
        LibCollateralStamp.Bound memory bound
    ) private {
        // #4164 (PRC-540, PRC-541) — the swap is new exposure in the new
        // asset and counts there in full: its exposure limit is asked here,
        // after the sale, on the amount measured in the vault and before the
        // new lien is written, in the same transaction, so a refusal undoes
        // the sale. The old pledge was in another asset, so its release frees
        // room only there. #4399 (PRC-636) — a short new asset refuses; a
        // short old asset does not, since on that side this is a release.
        CollateralConcentrationFacet(address(this)).requireExposureRoom(newAsset, amount);
        LibLoanCollateral.replaceAsset(loan, newAsset, amount);
        LibLoanFees.replaceAssetLimit(loan, newAsset);
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(CollateralLienFacet.recreateCollateralLien.selector, loanId), bytes4(0)
        );
        // The new collateral's stamp first: the vault's row records the
        // loan-to-value limit it carries.
        LibCollateralStamp.stamp(loan, LibVaipakam.LiquidityStatus.Liquid, false, bound);
        // #3379 B3 part 2c-3c — state the loan to the borrower's vault on the
        // new row, with the interest already owed on it.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(CollateralLienFacet.stateCollateralTerms.selector, loanId), bytes4(0)
        );
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.intentOrigin[loanId].owner != address(0)) {
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(LenderIntentFacet.releaseIntentExposure.selector, loanId), bytes4(0)
            );
            LibIntentFill.joinSlot(s, loanId, lender, loan.principalAsset, newAsset, slot, loan.principal);
        }
    }

    function _releaseLien(uint256 loanId) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(CollateralLienFacet.releaseCollateralLien.selector, loanId), bytes4(0)
        );
    }
}
