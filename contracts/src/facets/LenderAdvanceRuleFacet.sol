// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibBasketSlot} from "../libraries/LibBasketSlot.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibAdvance} from "../libraries/LibAdvance.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibInitiationFee} from "../libraries/LibInitiationFee.sol";
import {LibIntentFill} from "../libraries/LibIntentFill.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibNewLoanRisk} from "../libraries/LibNewLoanRisk.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibRiskAccess} from "../libraries/LibRiskAccess.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {ILastSale} from "../interfaces/ILastSale.sol";
import {IPriceSilence} from "../interfaces/IPriceSilence.sol";
import {SaleExitVerdictFacet} from "./SaleExitVerdictFacet.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {OfferPriceGuardFacet} from "./OfferPriceGuardFacet.sol";
import {RateLinkFacet} from "./RateLinkFacet.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {LenderAdvanceFacet} from "./LenderAdvanceFacet.sol";

/**
 * @title  LenderAdvanceRuleFacet
 * @author Vaipakam Developer Team
 * @notice #3760 — the one admission rule of an advance against a lender
 *         position, and its reads: {advanceRefusals} (the loan, the position
 *         and the holder), {previewAdvance} (one slot and amount, with every
 *         refusal and figure) and {requireAdvanceOpen}, the read
 *         `LenderAdvanceFacet.takeAdvance` opens from. Moves nothing and
 *         writes nothing.
 * @dev    Its own facet because the rule and the opening step together do not
 *         fit under EIP-170. The errors, the events and the `AdvancePreview`
 *         figures are declared on `LenderAdvanceFacet`. The two are refreshed
 *         together: an opening step without this host reverts
 *         `FunctionDoesNotExist`, never opens unchecked.
 */
contract LenderAdvanceRuleFacet {
    uint256 private constant YEAR = 365 days;
    uint256 private constant MAX_REFUSALS = 32;

    /// @dev A fixed-capacity refusal list built in memory, trimmed on return.
    struct Refusals {
        SaleExitVerdictFacet.SaleRefusal[] items;
        uint256 count;
        bool stopAtFirst;
    }

    // ─── The one rule ─────────────────────────────────────────────────────

    /**
     * @notice Every refusal an advance on `loanId`'s lender position meets for
     *         `caller` before any slot is chosen: the loan, the position and
     *         the holder. `amount` 0 asks for "as much as the rules allow";
     *         otherwise it is held against the 85% ceiling. Read
     *         {previewAdvance} for a slot's own answer.
     */
    function advanceRefusals(uint256 loanId, address caller, uint256 amount)
        external
        view
        returns (SaleExitVerdictFacet.SaleRefusal[] memory)
    {
        Refusals memory r = _new(false);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        _position(s, r, loanId, caller);
        if (amount != 0) {
            uint256 ceiling = (s.loans[loanId].principal * LibAdvance.MAX_SHARE_BPS) / 10_000;
            if (amount > ceiling) _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceAboveCeiling.selector, amount, ceiling));
        }
        return _trim(r);
    }

    /**
     * @notice What an advance of `amount` from `slotOwner`'s slot `slot` on
     *         lender position `tokenId` would be for `caller` now, with every
     *         refusal. `amount` 0 previews the slot's largest.
     */
    function previewAdvance(uint256 tokenId, address caller, address slotOwner, uint8 slot, uint256 amount)
        external
        view
        returns (LenderAdvanceFacet.AdvancePreview memory p)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 loanId = LibPositionNFT._storage().loanIds[tokenId];
        Refusals memory r = _new(false);
        p = _classify(s, r, loanId, tokenId, caller, slotOwner, slot, amount, type(uint256).max);
        p.refusals = _trim(r);
    }

    /**
     * @notice The opening step's own read: what the advance is, or the first
     *         refusal {previewAdvance} would list, raised as its error.
     * @dev    `LenderAdvanceFacet.takeAdvance` calls it with its own caller
     *         and the highest rate the holder accepts, right before it opens.
     *         It moves nothing and writes nothing, so anyone may read it.
     */
    function requireAdvanceOpen(
        uint256 tokenId,
        address caller,
        address slotOwner,
        uint8 slot,
        uint256 amount,
        uint256 maxRateBps
    ) external view returns (LenderAdvanceFacet.AdvancePreview memory p) {
        Refusals memory r = _new(true);
        p = _classify(
            LibVaipakam.storageSlot(),
            r,
            LibPositionNFT._storage().loanIds[tokenId],
            tokenId,
            caller,
            slotOwner,
            slot,
            amount,
            maxRateBps
        );
        if (r.count != 0) {
            bytes memory reason = r.items[0].reason;
            assembly ("memory-safe") {
                revert(add(reason, 0x20), mload(reason))
            }
        }
    }

    // ─── Self-call checks (collected by the classifier) ───────────────────

    /// @notice The health test a new loan must pass, for `loanId` now. While a
    ///         record that a price source of the loan is silent stands (#3640),
    ///         that is the refusal, whatever the price reads answer.
    /// @dev    An external view so the classifier can collect its refusal.
    function requireAdvanceHealth(uint256 loanId) external view {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        (address asset, IPriceSilence.SilenceRecord memory rec) = ILastSale(address(this)).lastResortRecord(loanId);
        if (asset != address(0)) revert LenderAdvanceFacet.AdvancePriceSourceSilent(loanId, asset, rec.recordedAt);
        LibNewLoanRisk.requireAdmissible(loanId, LibLoanCollateral.asset(loan));
    }

    /// @notice A party to an advance may take on a new commitment: the Terms
    ///         in force accepted, and not locked or retired.
    function requireAdvanceParty(address who) external view {
        LibTerms.requireMayOpen(LibProtectedAccount.manager(who));
        LibProtectedAccount.requireCanOpen(who);
        // A party whose positions are held (their own holder lock, a locked or
        // retired protected account, a recovered one) is refused, with the
        // verdict the sale exit reads: requireCanOpen alone passes a holder
        // lock taken without protection on.
        LibProtectedAccount.requirePositionNotHeld(who);
    }

    /// @notice The slot is live (the fill switch, active, aged, its owner
    ///         may open) and its pair is calm.
    function requireAdvanceSlotLive(address owner, address lendingAsset, address collateralAsset, uint8 slot)
        external
        view
    {
        LibBasketSlot.requirePairKey(collateralAsset);
        LibVaipakam.LenderIntent memory intent =
            LibVaipakam.storageSlot().lenderIntent[owner][lendingAsset][collateralAsset][slot];
        LibIntentFill.requireSlotLive(intent, owner);
        OfferPriceGuardFacet(address(this)).requireIntentPairCalm(owner, lendingAsset, collateralAsset, slot);
    }

    // ─── Internals ────────────────────────────────────────────────────────

    /// @dev The checks on the loan, the position and its holder, in the
    ///      order {takeAdvance} meets them.
    function _position(LibVaipakam.Storage storage s, Refusals memory r, uint256 loanId, address caller)
        private
        view
    {
        if (LibPausable.paused()) {
            _add(r, abi.encodeWithSelector(LibPausable.EnforcedPause.selector));
            if (_full(r)) return;
        }
        if (!s.advancesEnabled) {
            _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvancesDisabled.selector));
            if (_full(r)) return;
        }
        {
            bytes memory screen = LibVaipakam.openingScreenRefusal(caller);
            if (screen.length != 0) {
                _add(r, screen);
                if (_full(r)) return;
            }
        }
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address holder = LibPositionNFT.holderOrZero(loan.lenderTokenId);
        if (loanId == 0 || loan.status != LibVaipakam.LoanStatus.Active || holder == address(0)) {
            _add(r, abi.encodeWithSelector(IVaipakamErrors.LoanNotActive.selector));
            return;
        }
        if (caller != holder) {
            _add(r, abi.encodeWithSelector(IVaipakamErrors.NotNFTOwner.selector));
            if (_full(r)) return;
        }
        // #4537 — an advance is made by a slot of one pair, so a basket loan's
        // position takes none; nothing below, which reads that pair, applies.
        if (LibLoanCollateral.isBasket(loan)) {
            _add(
                r,
                abi.encodeWithSelector(LibLoanCollateral.BasketNotSupported.selector, LenderAdvanceFacet.takeAdvance.selector)
            );
            return;
        }
        // An emergency pause of either asset stops new exposure in it, as it
        // stops a takeover drawing the same kind of slot capital.
        if (LibFacet.isAssetPaused(loan.principalAsset)) {
            _add(r, abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, loan.principalAsset));
            if (_full(r)) return;
        }
        if (LibFacet.isAssetPaused(LibLoanCollateral.asset(loan))) {
            _add(r, abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, LibLoanCollateral.asset(loan)));
            if (_full(r)) return;
        }
        if (LibVaipakam.positionMovePartyBlocked(holder) && holder != caller) {
            _add(r, abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, holder));
            if (_full(r)) return;
        }
        _try(r, abi.encodeCall(this.requireAdvanceParty, (holder)));
        if (_full(r)) return;
        if (
            loan.assetType != LibVaipakam.AssetType.ERC20
                || LibLoanCollateral.assetType(loan) != LibVaipakam.AssetType.ERC20
                || loan.principalAsset == LibLoanCollateral.asset(loan)
                || !LibRiskAccess._isFirstLevel(loan.principalAsset)
                || !LibRiskAccess._isFirstLevel(LibLoanCollateral.asset(loan))
        ) {
            _add(
                r,
                abi.encodeWithSelector(LenderAdvanceFacet.AdvancePairNotEligible.selector, loan.principalAsset, LibLoanCollateral.asset(loan))
            );
            if (_full(r)) return;
        }
        if (loan.useFullTermInterest) {
            _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceNeedsInterestByTime.selector, loanId));
            if (_full(r)) return;
        }
        {
            uint256 maturity = LibLoanClock.maturity(loan);
            if (block.timestamp >= maturity) {
                _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceLoanPastDue.selector, loanId, maturity));
                if (_full(r)) return;
            }
        }
        // A payment the asset refused still waits in its payer's vault for the
        // position's holder: it is released first, so nothing is on its way
        // while an advance opens.
        {
            bytes memory waiting = LibLenderSide.waitingRefusal(s, loanId);
            if (waiting.length != 0) {
                _add(r, waiting);
                if (_full(r)) return;
            }
        }
        if (s.heldForLender[loanId] != 0) {
            _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceHeldUnclaimed.selector, loanId, s.heldForLender[loanId]));
            if (_full(r)) return;
        }
        {
            (, uint64 valueOutBlock, uint64 readyAt) = LibPositionNFT.stateOf(loan.lenderTokenId);
            if (valueOutBlock != 0 && (block.number <= valueOutBlock || block.timestamp < readyAt)) {
                _add(
                    r,
                    abi.encodeWithSelector(
                        VaipakamNFTFacet.PositionCoolingDown.selector, loan.lenderTokenId, valueOutBlock, readyAt
                    )
                );
                if (_full(r)) return;
            }
        }
        // One route per position: an advance (or money still set aside for
        // one) or a listing. The borrower's open offset is not one: when it is
        // taken it pays the advance first and the holder the rest.
        if (LibAdvance.locked(s, loanId)) {
            _add(r, abi.encodeWithSelector(LibAdvance.AdvanceLocksPosition.selector, loanId));
            if (_full(r)) return;
            // Money waiting for a flagged slot owner: the lock has no end
            // date until the flag clears, stated as its own refusal.
            if (LibAdvance.waitsOnFlaggedPayee(s, loanId)) {
                _add(
                    r,
                    abi.encodeWithSelector(
                        LibAdvance.AdvancePayeeFlagged.selector, loanId, s.advances[loanId].slotOwner
                    )
                );
                if (_full(r)) return;
            }
        }
        if (s.loanToSaleOfferId[loanId] != 0) {
            _add(r, abi.encodeWithSelector(IVaipakamErrors.SaleOfferAlreadyExists.selector));
            if (_full(r)) return;
        }
        if (s.sellerInterestClaims[loanId].length != 0) {
            _add(
                r,
                abi.encodeWithSelector(LenderAdvanceFacet.AdvanceSellerClaimOpen.selector, loanId, s.sellerInterestClaims[loanId].length)
            );
            if (_full(r)) return;
        }
        if (s.autoExtendLenderCaps[loanId].enabled) {
            _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceNeedsFirmDueDate.selector, loanId));
            if (_full(r)) return;
        }
        _try(r, abi.encodeCall(this.requireAdvanceHealth, (loanId)));
    }

    /// @dev The slot's own terms on a loan it did not open (#4530), by the
    ///      rules of the routes that open or take one: a slot that lends for
    ///      full-term interest only funds no advance, the loan's due date lies
    ///      within the slot's longest term from now, and the loan's LTV now is
    ///      at most the slot's own limit.
    function _slotTerms(
        Refusals memory r,
        LibVaipakam.Loan storage loan,
        LibVaipakam.LenderIntent memory intent
    ) private view {
        if (!intent.acceptsProRata) {
            _add(r, abi.encodeWithSelector(LibIntentFill.LenderIntentFullTermRequired.selector));
            if (_full(r)) return;
        }
        {
            uint256 maturity = LibLoanClock.maturity(loan);
            uint256 latest = block.timestamp + uint256(intent.maxDurationDays) * 1 days;
            if (maturity > latest) {
                _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceTermPastSlot.selector, maturity, latest));
                if (_full(r)) return;
            }
        }
        (bool ok, bytes memory ret) =
            address(this).staticcall(abi.encodeCall(RiskFacet.calculateLTV, (loan.id)));
        if (!ok) {
            _add(r, ret);
            return;
        }
        uint256 ltv = abi.decode(ret, (uint256));
        if (ltv > intent.maxInitLtvBps) {
            _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceLtvAboveSlot.selector, ltv, uint256(intent.maxInitLtvBps)));
        }
    }

    /// @dev The whole rule for one slot and amount; fills the preview's
    ///      figures as it goes.
    function _classify(
        LibVaipakam.Storage storage s,
        Refusals memory r,
        uint256 loanId,
        uint256 tokenId,
        address caller,
        address slotOwner,
        uint8 slot,
        uint256 amount,
        uint256 maxRateBps
    ) private view returns (LenderAdvanceFacet.AdvancePreview memory p) {
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loanId == 0 || loan.lenderTokenId != tokenId) {
            _add(r, abi.encodeWithSelector(IVaipakamErrors.LoanNotActive.selector));
            return p;
        }
        _position(s, r, loanId, caller);
        if (_full(r) || loan.status != LibVaipakam.LoanStatus.Active || LibLoanCollateral.isBasket(loan)) return p;
        address lend = loan.principalAsset;
        address coll = LibLoanCollateral.asset(loan);
        LibVaipakam.LenderIntent memory intent = s.lenderIntent[slotOwner][lend][coll][slot];

        // The slot: consent (aged), live, its owner a fit party.
        {
            LibVaipakam.AdvanceSlot memory consent = s.advanceSlot[slotOwner][lend][coll][slot];
            if (!consent.consent || !LibTiming.termsAged(consent.setAt)) {
                _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceSlotNoConsent.selector, slotOwner, slot));
                if (_full(r)) return p;
            }
            _try(r, abi.encodeCall(this.requireAdvanceSlotLive, (slotOwner, lend, coll, slot)));
            if (_full(r)) return p;
            if (
                slotOwner == LibPositionNFT.holderOrZero(loan.lenderTokenId)
                    || slotOwner == LibPositionNFT.holderOrZero(loan.borrowerTokenId)
            ) {
                _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceSameParty.selector, slotOwner));
                if (_full(r)) return p;
            }
            {
                bytes memory screen = LibVaipakam.openingScreenRefusal(slotOwner);
                if (screen.length != 0) {
                    _add(r, screen);
                    if (_full(r)) return p;
                }
            }
            _try(r, abi.encodeCall(this.requireAdvanceParty, (slotOwner)));
            if (_full(r)) return p;
            // The slot's own terms, as if the loan were opened from it now
            // (#4530): its interest choice, its longest term, its LTV limit.
            _slotTerms(r, loan, intent);
            if (_full(r)) return p;
            uint256 graceEnd = LibLoanClock.graceEnd(loan);
            if (intent.lendUntil != 0 && graceEnd > intent.lendUntil) {
                _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvancePastLendUntil.selector, graceEnd, uint256(intent.lendUntil)));
                if (_full(r)) return p;
            }
            // The slot's rate settings apply as they do to a loan (§6.1): its
            // typed floor, or with a market link the higher of that and the
            // linked rate for the term to the grace end, refused by name while
            // the link cannot be used (the rule of `LibIntentFill.slotFloor`).
            p.rateBps = intent.minRateBps;
            if (intent.linkKind != 0) {
                uint256 left = graceEnd > block.timestamp ? graceEnd - block.timestamp : 0;
                (bool ok, bytes memory ret) = address(this).staticcall(
                    abi.encodeCall(
                        RateLinkFacet.linkedFloor,
                        (lend, (left + 1 days - 1) / 1 days, intent.linkKind, intent.linkMarginBps, p.rateBps)
                    )
                );
                if (!ok) {
                    _add(r, ret);
                    return p;
                }
                p.rateBps = abi.decode(ret, (uint256));
            }
            if (p.rateBps > type(uint16).max) {
                _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceRateOutOfRange.selector, p.rateBps));
                if (_full(r)) return p;
            }
            if (p.rateBps > maxRateBps) {
                _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceRateAboveMax.selector, p.rateBps, maxRateBps));
                if (_full(r)) return p;
            }
            // The slot's ceiling: its share of the outstanding principal holds
            // the advance AND its interest to the grace end, so principal
            // alone repays it. A ≤ cap · Y / (Y + rate · t), Y = year · 10⁴.
            uint256 share = consent.maxShareBps == 0 ? LibAdvance.DEFAULT_SHARE_BPS : consent.maxShareBps;
            uint256 cap = (loan.principal * share) / 10_000;
            uint256 t = graceEnd > block.timestamp ? graceEnd - block.timestamp : 0;
            p.slotCeiling = Math.mulDiv(cap, YEAR * 10_000, YEAR * 10_000 + p.rateBps * t);
            {
                uint256 room = s.lenderIntentLivePrincipal[slotOwner][lend][coll][slot];
                room = room >= intent.maxExposure ? 0 : intent.maxExposure - room;
                uint256 capital = s.lendingBalance[slotOwner][lend];
                if (room < p.slotCeiling) p.slotCeiling = room;
                if (capital < p.slotCeiling) p.slotCeiling = capital;
            }
            p.amount = amount == 0 ? p.slotCeiling : amount;
            p.interestToGraceEnd = _interest(p.amount, p.rateBps, t);
            if (p.amount == 0 || p.amount < intent.minFillAmount) {
                _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceBelowSlotMinimum.selector, p.amount, intent.minFillAmount));
                if (_full(r)) return p;
            }
            if (p.amount + p.interestToGraceEnd > cap) {
                _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceAboveCeiling.selector, p.amount, p.slotCeiling));
                if (_full(r)) return p;
            }
        }
        {
            uint256 live = s.lenderIntentLivePrincipal[slotOwner][lend][coll][slot];
            if (live + p.amount > intent.maxExposure) {
                _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceExposureExceeded.selector, live, p.amount, intent.maxExposure));
                if (_full(r)) return p;
            }
            uint256 capital = s.lendingBalance[slotOwner][lend];
            if (capital < p.amount) {
                _add(r, abi.encodeWithSelector(LenderAdvanceFacet.AdvanceCapitalShort.selector, capital, p.amount));
                if (_full(r)) return p;
            }
        }
        // The initiation fee of a loan of this amount for the time to the
        // loan's due date, taken from the advance.
        {
            uint256 maturity = LibLoanClock.maturity(loan);
            uint256 termDays = maturity > block.timestamp ? (maturity - block.timestamp + 1 days - 1) / 1 days : 0;
            p.fee = LibInitiationFee.feeOf(p.amount, termDays);
            if (p.fee > p.amount) p.fee = p.amount;
            p.received = p.amount - p.fee;
        }
    }

    /// @dev Interest on `amount` at `rateBps` for `t` seconds, rounded up.
    function _interest(uint256 amount, uint256 rateBps, uint256 t) private pure returns (uint256) {
        if (amount == 0 || t == 0 || rateBps == 0) return 0;
        return Math.mulDiv(amount, rateBps * t, YEAR * 10_000, Math.Rounding.Ceil);
    }

    /// @dev Run a self-call check and collect its refusal.
    function _try(Refusals memory r, bytes memory data) private view {
        (bool ok, bytes memory ret) = address(this).staticcall(data);
        if (!ok) _add(r, ret);
    }

    function _new(bool stopAtFirst) private pure returns (Refusals memory) {
        return Refusals(new SaleExitVerdictFacet.SaleRefusal[](MAX_REFUSALS), 0, stopAtFirst);
    }

    function _add(Refusals memory r, bytes memory reason) private pure {
        if (r.count == MAX_REFUSALS) return;
        r.items[r.count++] = SaleExitVerdictFacet.SaleRefusal(reason, 0);
    }

    function _full(Refusals memory r) private pure returns (bool) {
        return r.stopAtFirst && r.count != 0;
    }

    function _trim(Refusals memory r) private pure returns (SaleExitVerdictFacet.SaleRefusal[] memory out) {
        out = r.items;
        uint256 n = r.count;
        assembly ("memory-safe") {
            mstore(out, n)
        }
    }
}
