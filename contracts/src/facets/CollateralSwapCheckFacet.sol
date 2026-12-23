// src/facets/CollateralSwapCheckFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibBasketSlot} from "../libraries/LibBasketSlot.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibAdvance} from "../libraries/LibAdvance.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {LibAssetKind} from "../libraries/LibAssetKind.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibFallback} from "../libraries/LibFallback.sol";
import {LibHolderStepGuard} from "../libraries/LibHolderStepGuard.sol";
import {LibIntentFill} from "../libraries/LibIntentFill.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibNewLoanRisk} from "../libraries/LibNewLoanRisk.sol";
import {LibPeriodicInterest} from "../libraries/LibPeriodicInterest.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibRefinanceRequest} from "../libraries/LibRefinanceRequest.sol";
import {LibRiskAccess} from "../libraries/LibRiskAccess.sol";
import {LibSlotAsNew} from "../libraries/LibSlotAsNew.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {CollateralSwapFacet} from "./CollateralSwapFacet.sol";
import {OfferPriceGuardFacet} from "./OfferPriceGuardFacet.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {RiskFacet} from "./RiskFacet.sol";

/**
 * @title  CollateralSwapCheckFacet
 * @author Vaipakam Developer Team
 * @notice #4191 — the rules of a collateral swap on an open loan: the slot's
 *         swap-in consent, every refusal taken before the sale
 *         ({requireSwapOpen}), the check after it ({requireSwapAdmissible})
 *         and the preview.
 * @dev    The step itself is {CollateralSwapFacet.swapCollateral}, which
 *         self-calls the two checks here, so the step and its preview read
 *         one rule. Split along the check / move seam because the step's
 *         consolidation, sale and rewrite left no EIP-170 room for the
 *         checks. Refreshed together with CollateralSwapFacet.
 *
 *         The lender's agreement is read from the CURRENT holder of the
 *         lender position: a live Auto-lend slot on (the loan's lending
 *         asset, the new asset) with the swap-in consent on, and the loan
 *         meeting that slot's terms as if it were opened now
 *         ({LibSlotAsNew}, the rule the takeover reads). No capital leaves
 *         the slot's lending balance. A loan a slot holds moves to the
 *         consenting slot with the swap, so it must fit that slot's exposure;
 *         a loan no slot holds stays held by none.
 */
contract CollateralSwapCheckFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {
    /// @notice Why a loan is busy for a swap ({CollateralSwapLoanBusy}).
    uint8 internal constant BUSY_OFFSET_OFFER = 1;
    uint8 internal constant BUSY_COLLATERAL_SALE_LISTING = 2;
    uint8 internal constant BUSY_COMMIT = 3;
    uint8 internal constant BUSY_REFINANCE_REQUEST = 4;
    uint8 internal constant BUSY_LENDER_SALE_LISTING = 5;

    /// @notice A slot's swap-in consent was given or withdrawn.
    /// @custom:event-category state-change/offer-mutation
    event SwapInSlotSet(
        address indexed owner, address indexed lendingAsset, address indexed collateralAsset, uint8 slot, bool consent
    );

    /// @notice The loan is not an ERC-20 loan on ERC-20 collateral with both
    ///         legs liquid.
    error CollateralSwapLoanShape(uint256 loanId);
    /// @notice `asset` cannot be the new collateral: zero, the loan's own
    ///         collateral or lending asset, or not priced as liquid now.
    error CollateralSwapAssetRefused(address asset);
    /// @notice The loan is past its due date.
    error CollateralSwapPastDue(uint256 maturity);
    /// @notice A periodic-interest period is past its end with interest short.
    error CollateralSwapPeriodDue(uint256 boundary, uint256 shortfall);
    /// @notice The loan is under another open step. `reason`: 1 an offset
    ///         offer, 2 a collateral sale listing, 3 a commit, 4 a refinance
    ///         request, 5 a lender sale listing.
    error CollateralSwapLoanBusy(uint256 loanId, uint8 reason);
    /// @notice The loan counts in a borrowing; separate it first.
    error CollateralSwapInBorrowing(uint256 loanId, uint256 borrowingId);
    /// @notice The lender position's holder has not agreed to swaps onto this
    ///         asset on that slot.
    error SwapInNotOffered(address lender, address collateralAsset, uint8 slot);
    /// @notice The loan's maturity is past the slot's longest term or its
    ///         lend-until.
    error SwapInTermPastSlot(uint256 maturity);
    /// @notice The loan's rate is below the slot's floor for its term left.
    error SwapInRateBelowSlot(uint256 rateBps, uint256 floorBps);
    /// @notice After the swap, the loan-to-value is above the slot's ceiling.
    error SwapInLtvAboveSlot(uint256 ltvBps, uint256 maxInitLtvBps);

    /// @notice What {previewSwapCollateral} reports.
    /// @param expectedOut  The oracle's expected output for the whole
    ///                     collateral. The real output is known only when the
    ///                     swap runs; the route's cost comes out of it.
    /// @param minOut       The least the swap would accept, before the
    ///                     caller's own minimum.
    /// @param ltvBpsAfter  The loan-to-value at `expectedOut` on the new stamps.
    /// @param hfAfter      The health factor at `expectedOut` on the new stamps.
    /// @param capBps       The new-loan cap on the new asset, as it would read.
    /// @param hfFloor      The opening health-factor floor now.
    /// @param slotMaxLtvBps The consenting slot's loan-to-value ceiling (0 when
    ///                     the refusal came before the run).
    /// @param refusal      The first refusal, as the error the step would
    ///                     raise; empty when none. A swap is no rescue: a loan
    ///                     that would not pass the opening check afterwards is
    ///                     refused here, and the holder tops up first.
    struct SwapCollateralPreview {
        uint256 expectedOut;
        uint256 minOut;
        uint256 ltvBpsAfter;
        uint256 hfAfter;
        uint256 capBps;
        uint256 hfFloor;
        uint256 slotMaxLtvBps;
        bytes refusal;
        /// #4475 — the liquidation line and the discount the new collateral
        /// would record, for the holder's bound on {CollateralSwapFacet.swapCollateral}.
        uint256 liquidationLtvBpsAfter;
        uint256 liqDiscountBpsAfter;
    }

    // ─── The slot's consent ──────────────────────────────────────────

    /**
     * @notice Give or withdraw a slot's consent to collateral swaps onto its
     *         collateral asset, for loans whose lender position the caller
     *         holds. Cleared whenever the slot's terms are set again or the
     *         slot is cancelled.
     */
    function setSwapInSlot(address lendingAsset, address collateralAsset, uint8 slot, bool consent)
        external
        nonReentrant
        whenNotPaused
    {
        LibBasketSlot.requirePairKey(collateralAsset);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (consent) {
            // Giving the consent widens what the slot commits: strict screen.
            LibVaipakam.assertMayOpenScreen(msg.sender);
            LibProtectedAccount.requireCanOpen(msg.sender);
            if (!s.lenderIntent[msg.sender][lendingAsset][collateralAsset][slot].active) {
                revert LibIntentFill.LenderIntentInactive();
            }
        }
        s.swapInSlot[msg.sender][lendingAsset][collateralAsset][slot] =
            LibVaipakam.SwapInSlot({consent: consent, setAt: uint64(block.timestamp)});
        emit SwapInSlotSet(msg.sender, lendingAsset, collateralAsset, slot, consent);
    }

    /// @notice A slot's swap-in consent.
    function getSwapInSlot(address owner, address lendingAsset, address collateralAsset, uint8 slot)
        external
        view
        returns (LibVaipakam.SwapInSlot memory)
    {
        return LibVaipakam.storageSlot().swapInSlot[owner][lendingAsset][collateralAsset][slot];
    }

    // ─── The checks ──────────────────────────────────────────────────

    /**
     * @notice Every refusal of a swap of `loanId`'s collateral for `newAsset`
     *         by `caller` that does not need the sale, in the design's order.
     * @dev    `address(this)`-gated: the step self-calls it after it has
     *         consolidated the borrower side.
     * @return lender        The lender position's holder (the consenting one).
     * @return slotMaxLtvBps The consenting slot's loan-to-value ceiling.
     */
    function requireSwapOpen(uint256 loanId, address caller, address newAsset, uint8 slot)
        external
        view
        returns (address lender, uint256 slotMaxLtvBps)
    {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        // Who may ask: the borrower position's manager. Here, not in the
        // step, so the preview reports the same refusal for the caller it is
        // asked about.
        LibAuth.requirePositionManager(loan.borrowerTokenId, caller);
        // The caller and the side they act for. A voluntary step that changes
        // the lender's exposure: the strict opening screen (PLT-065).
        LibVaipakam.assertMayOpenScreen(caller);
        if (loan.status != LibVaipakam.LoanStatus.Active) revert InvalidLoanStatus();
        address holder = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        LibProtectedAccount.requirePositionNotHeld(holder);
        LibAuth.requireNotLenderSide(loan, caller);
        LibAuth.requireNotLenderSide(loan, holder);
        _requireShape(loan, loanId);
        _requireNewAsset(loan, newAsset);
        _requireOnTime(loan);
        _requireNotBusy(s, loanId);
        {
            uint256 b = LibBorrowing.current(s, loanId);
            if (b != 0) revert CollateralSwapInBorrowing(loanId, b);
        }
        // An advance's payer agreed to this loan's pair, and its in-kind
        // settlement reads the collateral (#3760).
        LibAdvance.requireUnlocked(s, loanId);
        lender = LibPositionNFT.ownerOf(loan.lenderTokenId);
        LibVaipakam.assertMayOpenScreen(lender);
        slotMaxLtvBps = _requireSlotAgrees(s, loan, lender, newAsset, slot);
        _requireRiskAccess(s, loan, holder, lender, newAsset);
    }

    /**
     * @notice The check after the swap: the slot's loan-to-value ceiling,
     *         then the one new-loan check on the new collateral.
     * @dev    `address(this)`-gated; the step and the preview's run both
     *         self-call it.
     */
    function requireSwapAdmissible(uint256 loanId, uint256 slotMaxLtvBps) external view {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        uint256 ltv = RiskFacet(address(this)).calculateLTV(loanId);
        if (ltv > slotMaxLtvBps) revert SwapInLtvAboveSlot(ltv, slotMaxLtvBps);
        LibNewLoanRisk.requireAdmissible(loanId, LibLoanCollateral.asset(LibVaipakam.storageSlot().loans[loanId]));
    }

    /// @notice The oracle's expected output for `amount` of `fromAsset` in
    ///         `toAsset`, and the least the swap accepts before the caller's
    ///         minimum (expected less the swap-to-repay slippage cap).
    function expectedSwapOut(address fromAsset, address toAsset, uint256 amount)
        public
        view
        returns (uint256 expected, uint256 least)
    {
        expected = LibFallback.expectedSwapOutput(address(this), fromAsset, toAsset, amount);
        least = (expected * (LibVaipakam.BASIS_POINTS - LibVaipakam.cfgMaxSwapToRepaySlippageBps()))
            / LibVaipakam.BASIS_POINTS;
    }

    // ─── The preview ─────────────────────────────────────────────────

    /**
     * @notice What a swap of `loanId`'s collateral for `newAsset` by `caller`
     *         would find now, at the oracle's expected output. Run as a call
     *         (it writes and unwinds): the step's own refusals, its own
     *         rewrite and its own checks run, so the preview cannot read a
     *         different rule from the step. Holds the Diamond guard for the
     *         run, as the step does: the run consolidates the borrower side
     *         into its holder's vault, a vault move the outflow policy
     *         accepts only under the guard.
     */
    function previewSwapCollateral(uint256 loanId, address caller, address newAsset, uint8 slot)
        external
        nonReentrant
        returns (SwapCollateralPreview memory p)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        p.hfFloor = LibVaipakam.admissionHealthFactorFloor();
        if (LibLoanCollateral.amount(loan) != 0 && newAsset != address(0) && newAsset != LibLoanCollateral.asset(loan)) {
            try this.expectedSwapOut(LibLoanCollateral.asset(loan), newAsset, LibLoanCollateral.amount(loan)) returns (
                uint256 e, uint256 l
            ) {
                (p.expectedOut, p.minOut) = (e, l);
            } catch {}
        }
        try CollateralSwapFacet(address(this)).simulateSwapCollateral(loanId, caller, newAsset, slot, p.expectedOut) {}
        catch (bytes memory r) {
            if (r.length >= 4 && bytes4(r) == CollateralSwapFacet.CollateralSwapSimulated.selector) {
                _decodeSimulated(r, p);
                // #4211 — the run moves no collateral, so it never meets the
                // vault outflow's holder-step guard, which the step meets
                // when the collateral leaves the vault (after the open
                // checks, before the check after). The guard's one rule,
                // read for the vault the step pays from: the borrower
                // token's holder, into whose vault the step consolidates.
                address holder = LibPositionNFT.holderOrZero(loan.borrowerTokenId);
                bytes memory held = LibHolderStepGuard.refusal(loanId, holder == address(0) ? loan.borrower : holder);
                if (held.length != 0) p.refusal = held;
            } else {
                p.refusal = r;
            }
        }
    }

    // ─── Internals ───────────────────────────────────────────────────

    function _requireShape(LibVaipakam.Loan storage loan, uint256 loanId) private view {
        if (
            loan.assetType != LibVaipakam.AssetType.ERC20
                || LibLoanCollateral.assetType(loan) != LibVaipakam.AssetType.ERC20
                || loan.principalLiquidity != LibVaipakam.LiquidityStatus.Liquid
                || loan.collateralLiquidity != LibVaipakam.LiquidityStatus.Liquid
        ) revert CollateralSwapLoanShape(loanId);
        LibFacet.requireAssetNotPaused(loan.principalAsset);
        LibFacet.requireAssetNotPaused(LibLoanCollateral.asset(loan));
    }

    /// @dev The new asset: a different ERC-20 from both legs (one that does
    ///      not answer as an NFT), not paused, and
    ///      priced as liquid now (the liquidity read origination takes).
    function _requireNewAsset(LibVaipakam.Loan storage loan, address newAsset) private view {
        if (newAsset == address(0) || newAsset == LibLoanCollateral.asset(loan) || newAsset == loan.principalAsset) {
            revert CollateralSwapAssetRefused(newAsset);
        }
        LibAssetKind.requireFungible(newAsset);
        LibFacet.requireAssetNotPaused(newAsset);
        (bool ok, bytes memory ret) =
            LibPriceRead.trySelfRead(abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, newAsset));
        if (!ok || abi.decode(ret, (LibVaipakam.LiquidityStatus)) != LibVaipakam.LiquidityStatus.Liquid) {
            revert CollateralSwapAssetRefused(newAsset);
        }
    }

    /// @dev Not past the due date, and no period past its end with interest
    ///      short.
    function _requireOnTime(LibVaipakam.Loan storage loan) private view {
        uint256 maturity = LibLoanClock.maturity(loan);
        if (block.timestamp > maturity) revert CollateralSwapPastDue(maturity);
        uint256 boundary = LibPeriodicInterest.periodEndAt(loan);
        if (boundary != 0 && block.timestamp >= boundary) {
            uint256 short = LibPeriodicInterest.periodShortfall(loan, boundary);
            if (short != 0) revert CollateralSwapPeriodDue(boundary, short);
        }
    }

    function _requireNotBusy(LibVaipakam.Storage storage s, uint256 loanId) private view {
        uint8 reason;
        if (s.loanToOffsetOfferId[loanId] != 0) reason = BUSY_OFFSET_OFFER;
        else if (s.prepayListingOrderHash[loanId] != bytes32(0)) reason = BUSY_COLLATERAL_SALE_LISTING;
        else if (s.intentCommits[loanId].orderHash != bytes32(0)) reason = BUSY_COMMIT;
        else if (LibRefinanceRequest.live(loanId) != 0) reason = BUSY_REFINANCE_REQUEST;
        else if (s.loanToSaleOfferId[loanId] != 0) reason = BUSY_LENDER_SALE_LISTING;
        if (reason != 0) revert CollateralSwapLoanBusy(loanId, reason);
    }

    /// @dev The lender position's holder agreed through their slot on the new
    ///      pair, and the loan meets its terms as if it were opened now (the
    ///      loan-to-value ceiling is read after the swap). Returns the ceiling.
    function _requireSlotAgrees(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        address lender,
        address newAsset,
        uint8 slot
    ) private view returns (uint256) {
        LibVaipakam.LenderIntent memory intent = s.lenderIntent[lender][loan.principalAsset][newAsset][slot];
        LibIntentFill.requireSlotLive(intent, lender);
        {
            LibVaipakam.SwapInSlot memory c = s.swapInSlot[lender][loan.principalAsset][newAsset][slot];
            if (!c.consent) revert SwapInNotOffered(lender, newAsset, slot);
            LibTiming.requireIntentAged(lender, c.setAt);
        }
        LibSlotAsNew.requireLifecycle(intent, loan);
        LibSlotAsNew.requireMinAmount(intent, loan);
        (bool termFits, uint256 maturity, uint256 floorBps) = LibSlotAsNew.termAndFloor(intent, loan);
        if (!termFits) revert SwapInTermPastSlot(maturity);
        if (loan.interestRateBps < floorBps) revert SwapInRateBelowSlot(loan.interestRateBps, floorBps);
        // A loan a slot holds joins the consenting slot on the swap, so it
        // must fit that slot's exposure, as a takeover into it would.
        if (
            s.intentOrigin[loan.id].owner != address(0)
                && s.lenderIntentLivePrincipal[lender][loan.principalAsset][newAsset][slot] + loan.principal
                    > intent.maxExposure
        ) revert LibIntentFill.LenderIntentExposureExceeded();
        // The calm-price check every fill of a slot runs (on unless the
        // slot's owner switched it off).
        OfferPriceGuardFacet(address(this)).requireIntentPairCalm(lender, loan.principalAsset, newAsset, slot);
        return intent.maxInitLtvBps;
    }

    /// @dev Both parties may transact on the new pair, while the risk-access
    ///      gate is on.
    function _requireRiskAccess(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        address holder,
        address lender,
        address newAsset
    ) private view {
        if (!LibVaipakam.cfgRiskAccessGateEnabled()) return;
        LibRiskAccess.PairId memory p = LibRiskAccess.PairId({
            lendAsset: loan.principalAsset,
            lendType: loan.assetType,
            lendTokenId: loan.tokenId,
            collAsset: newAsset,
            collType: LibVaipakam.AssetType.ERC20,
            collTokenId: 0,
            prepayAsset: loan.prepayAsset
        });
        LibRiskAccess.assertActorMayTransact(s, holder, p);
        LibRiskAccess.assertActorMayTransact(s, lender, p);
    }

    /// @dev Strip the selector and read the run's findings.
    function _decodeSimulated(bytes memory r, SwapCollateralPreview memory p) private pure {
        bytes memory body = new bytes(r.length - 4);
        for (uint256 i; i < body.length; ++i) {
            body[i] = r[i + 4];
        }
        (, p.ltvBpsAfter, p.hfAfter, p.capBps, p.slotMaxLtvBps, p.refusal, p.liquidationLtvBpsAfter, p.liqDiscountBpsAfter)
        = abi.decode(body, (uint256, uint256, uint256, uint256, uint256, bytes, uint256, uint256));
    }
}
