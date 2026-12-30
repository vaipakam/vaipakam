// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibFeeLevels} from "../libraries/LibFeeLevels.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanFees} from "../libraries/LibLoanFees.sol";
import {LibLoanFigures} from "../libraries/LibLoanFigures.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibSaleSolvency} from "../libraries/LibSaleSolvency.sol";
import {OfferAcceptFacet} from "./OfferAcceptFacet.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";
import {LibSaleListing} from "../libraries/LibSaleListing.sol";
import {LibFallback} from "../libraries/LibFallback.sol";
import {LibRiskMath} from "../libraries/LibRiskMath.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {BasketFacet} from "./BasketFacet.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";

/**
 * @title SaleAdmissionFacet
 * @author Vaipakam Developer Team
 * @notice The sale side of the risk reads: whether a loan may admit a new
 *         lender by sale (`saleAdmission`), the seller bounds a listing would
 *         record (`quoteSellerBounds`) and the bounds a standing listing did
 *         record (`getSaleListingBounds`).
 *
 * @dev    Split off `RiskPreviewFacet` in #3843, a pure move: the selectors,
 *         return shapes and behaviour are unchanged, and only the runtime
 *         bytecode is separate. `RiskPreviewFacet` had reached the EIP-170
 *         ceiling, and these three reads are the one cluster it carried that
 *         concerns an existing loan's SALE rather than a new loan's
 *         origination. **These functions are NOT on RiskPreviewFacet any
 *         more.**
 *
 *         Every function here is `external view`: it makes no state write,
 *         emits no event and declares no local error. `LibSaleSolvency`
 *         reaches `saleAdmission` by self-call from every facet that inlines
 *         it (today this facet's own `previewListedLoan`, `SaleExitVerdictFacet`, which both early-withdrawal
 *         facets self-call, and `OfferAcceptFacet`; `OfferPreviewFacet`
 *         asks `previewListedLoan`), so
 *         this facet is refreshed together with `RiskPreviewFacet` and those
 *         sale hosts, `EarlyWithdrawalFacet` and `EarlyWithdrawalDirectFacet`
 *         among them: a caller refreshed onto a Diamond that does not route
 *         `saleAdmission` reverts `FunctionDoesNotExist` on every sale (a
 *         hard revert, never an unchecked sale). Find the callers again with
 *         a grep for `LibSaleSolvency.`, not from this list.
 */
contract SaleAdmissionFacet {
    /**
     * @notice What a standing sale listing's loan answers for a buyer now.
     * @param loanId           The listed loan; 0 = the offer lists none, and
     *                         every other field is empty.
     * @param principal        The live principal the buyer pays for.
     * @param collateralAmount The live collateral of a single-collateral loan;
     *                         0 for a basket, whose assets
     *                         `BasketLoanFacet.previewBasketAccept` states.
     * @param basket           Whether the loan holds a basket.
     * @param standing         The first of the loan's own refusals: it is not
     *                         Active, it is past maturity, it is below its
     *                         health floor, or no new lender is admitted for
     *                         another reason. `None` = it may be sold.
     * @param assetPaused      Whether any asset of the loan is paused.
     * @param termsStale       Whether the listing's stated terms no longer
     *                         match the loan's.
     * @param borrowerHolder   Who holds the borrower position now; that wallet
     *                         cannot buy the lender side.
     * @param dueAt            The loan's due date by its clock: what the buyer
     *                         signs in `AcceptTerms.dueBy`.
     * @param completion       Why the sale could not complete in the accept,
     *                         as the ABI-encoded error it would raise: the
     *                         lender position moved since the listing, the
     *                         seller's own limits, or a rate difference the
     *                         price does not cover
     *                         ({LibSaleListing.completionRefusal}). Empty
     *                         when it can, and for a loan `standing` refuses.
     */
    struct ListedLoan {
        uint256 loanId;
        uint256 principal;
        uint256 collateralAmount;
        bool basket;
        OfferAcceptFacet.AcceptError standing;
        bool assetPaused;
        bool termsStale;
        address borrowerHolder;
        uint256 dueAt;
        bytes completion;
    }

    /**
     * @notice Everything the accept preview asks about the loan behind sale
     *         listing `offerId`, in one read.
     * @dev    The one host of the listing half of
     *         `OfferPreviewFacet.previewAccept`, which reports each answer at
     *         the accept's own place in its order (#4537 moved it here: the
     *         preview had no EIP-170 room left, and the solvency classifier it
     *         asks lives here). The two are refreshed together. A loan that is
     *         not Active, or is past maturity, is not measured.
     * @param offerId The listing.
     * @return l The answers; empty when `offerId` lists no loan.
     */
    function previewListedLoan(uint256 offerId) external view returns (ListedLoan memory l) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        l.loanId = s.saleOfferToLoanId[offerId];
        if (l.loanId == 0) return l;
        LibVaipakam.Loan storage loan = s.loans[l.loanId];
        LibVaipakam.Offer storage vehicle = s.offers[offerId];
        l.principal = loan.principal;
        l.dueAt = LibLoanClock.maturity(loan);
        l.basket = LibLoanCollateral.isBasket(loan);
        if (!l.basket) l.collateralAmount = LibLoanCollateral.amount(loan);
        l.assetPaused = LibFacet.isLoanAssetPaused(loan);
        l.termsStale = vehicle.allowsPartialRepay != loan.allowsPartialRepay
            || vehicle.allowsPrepayListing != loan.allowsPrepayListing
            || vehicle.useFullTermInterest != loan.useFullTermInterest
            || vehicle.periodicInterestCadence != loan.periodicInterestCadence;
        l.borrowerHolder = LibPositionNFT.core().holderOf(loan.borrowerTokenId);
        if (loan.status != LibVaipakam.LoanStatus.Active) {
            l.standing = OfferAcceptFacet.AcceptError.SaleLoanNotActive;
        } else if (block.timestamp >= l.dueAt) {
            l.standing = OfferAcceptFacet.AcceptError.SaleLoanPastMaturity;
        } else if (s.parkedHeldCount[l.loanId] != 0) {
            // A payment waits for the lender side: the sale completes only
            // once it is released ({LibLenderSide.requireNothingWaiting}).
            l.standing = OfferAcceptFacet.AcceptError.SaleAdmissionBlocked;
        } else {
            // Code 1 is a measured health shortfall. Every other code, the
            // "could not be measured" sentinel included, is the neutral block:
            // a health failure would tell the buyer something not known.
            (uint8 code,,) = LibSaleSolvency.saleSolvency(l.loanId);
            if (code == 1) l.standing = OfferAcceptFacet.AcceptError.SalePositionBelowSolvencyFloor;
            else if (code != 0) l.standing = OfferAcceptFacet.AcceptError.SaleAdmissionBlocked;
            else l.completion = LibSaleListing.completionRefusal(s, l.loanId, offerId, loan.principal);
        }
    }

    /**
     * @notice #1503 item 4 — the two bounds a listing made right now WOULD
     *         record, so the seller can be shown what they are agreeing to
     *         before they agree to it.
     *
     * @dev    Literally the same call the listing makes:
     *         {LibSaleListing.projectSellerBounds} is what
     *         {LibSaleListing.recordSellerBounds} stores, so the quote cannot
     *         disagree with the bound — not "agrees today", but one computation
     *         with two callers. That is the #1801 lesson applied ahead of time
     *         rather than after: a client that mirrors the rule drifts from it
     *         the moment the rule changes, and this rule has changed under
     *         review more than once. There is nothing on-chain to read at
     *         listing time — the listing does not exist yet — so the projection
     *         has to be offered as a view or the client is forced to re-derive
     *         it, which is the drift by a longer road.
     *
     *         `expiresAt` is passed rather than derived because the seller is
     *         still choosing it: the whole point of the quote is to answer
     *         "what would I be agreeing to if I listed for THIS long".
     *
     * @param loanId      The loan the seller is considering listing.
     * @param saleRateBps The rate they would list at.
     * @param expiresAt   The expiry the listing would carry.
     * @return minSellerNet The floor that listing would record — the least the
     *                      seller receives if it fills at any point before it
     *                      expires.
     * @return maxHeld      The ceiling it would record: money already set aside
     *                      for the lender, which transfers with the position.
     */
    function quoteSellerBounds(
        uint256 loanId,
        uint256 saleRateBps,
        uint256 expiresAt
    ) external view returns (uint256 minSellerNet, uint256 maxHeld) {
        return LibSaleListing.projectSellerBounds(
            LibVaipakam.storageSlot(), loanId, saleRateBps, expiresAt
        );
    }

    /**
     * @notice #2672 — the figures a standing sale listing on `loanId`
     *         recorded for the seller, so the app can state them (and the
     *         buyer side can see a listing that has stopped being buyable)
     *         instead of leaving the seller to find out from a refused fill.
     * @dev    A read of what {LibSaleListing.recordSellerBounds} stored, plus
     *         the live held balance the ceiling is compared with. Settlement
     *         (`EarlyWithdrawalSettleFacet.completeLoanSaleInternal`) refuses a fill
     *         while `recorded` and the time is at or before `expiry` if the
     *         seller would net less than `minSellerNet` (`SaleBelowSellerFloor`)
     *         or `heldNow` exceeds `maxHeld` (`SaleAboveHeldCeiling`). The
     *         ceiling half can be judged from these outputs alone; the floor
     *         half depends on the fill's own proceeds and accrual, so it is not
     *         predicted here.
     * @return recorded     Whether the listing recorded bounds (false: none,
     *                      or the listing is gone).
     * @return minSellerNet The least the seller agreed to come out with.
     * @return maxHeld      The most of the lender's held funds that may move
     *                      with the position.
     * @return expiry       The listing expiry the floor was computed for; past
     *                      it the bounds are not enforced.
     * @return heldNow      Funds held for the lender on this loan right now.
     */
    function getSaleListingBounds(uint256 loanId)
        external
        view
        returns (bool recorded, uint256 minSellerNet, uint256 maxHeld, uint256 expiry, uint256 heldNow)
    {
        LibVaipakam.Storage storage st = LibVaipakam.storageSlot();
        return (
            st.saleListingBoundsRecorded[loanId],
            st.saleListingMinSellerNet[loanId],
            st.saleListingMaxHeldTransfer[loanId],
            st.saleListingBoundsExpiry[loanId],
            st.heldForLender[loanId]
        );
    }

    /**
     * @notice #1503 PR-E (design item 11) — whether `loanId` may admit a NEW
     *         lender by sale, as a single classification.
     *
     * @dev    Lives HERE rather than inlined into the sale facets: both
     *         `EarlyWithdrawalFacet` and `OfferAcceptFacet` were already at
     *         the EIP-170 ceiling and the guard pushed each ~650 bytes over
     *         it, and `RiskFacet` had too little headroom to take it. This
     *         facet already hosts the risk-domain assert/classify surface the
     *         mutating paths consult (`assertMatchAllowed`,
     *         `assertObligationTransferAllowed`), so it is the consistent
     *         home rather than merely the one with room.
     *
     *         Classifies rather than reverts so ONE selector serves both the
     *         reverting guard and the read-only preview; `LibSaleSolvency`
     *         maps the code onto the caller-side errors. An oracle that
     *         cannot price a position REVERTS out of here, which the guard
     *         treats as fail-closed and the preview as not-admissible.
     *
     * @return code 0 admissible;
     *         1 live health factor below the loan's own admission floor;
     *         2/3/4 inherited risk terms weaker than current — admission
     *         health floor, liquidation LTV, init-LTV cap respectively;
     *         5 live LTV above the cap a fresh admission would allow;
     *         6 a leg is not priceable today, so nothing below can be measured
     *         (#1655) — note this REFUSES, where the superseded
     *         snapshot-based carve-out returned 0 for the same shape, and that
     *         it refuses UNCONDITIONALLY: the progressive-risk-access consent
     *         ladder classifies assets by identity and depth, never by live
     *         priceability, so it cannot be deferred to here (Codex r8);
     *         8 the lender's extra in a close-out in kind, as recorded, is
     *         lower than today's. 7, 9 and 10 are retired and never reused:
     *         no sale is refused for the fees a sale lowers ({saleFees}).
     * @return a The position's figure for the failing check (0 when code 0),
     *         except code 6, where it names the unpriceable leg — 0 collateral,
     *         1 principal — because a refusal for want of a measurement has no
     *         figure to report.
     * @return b The figure it is required to meet (0 when code 0, and 0 for
     *         code 6 for the same reason).
     */
    function saleAdmission(uint256 loanId)
        external
        view
        returns (uint8 code, uint256 a, uint256 b)
    {
        LibVaipakam.Storage storage st = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = st.loans[loanId];
        if (LibLoanCollateral.isBasket(loan)) return _basketAdmission(loan);

        // Liquidity is judged RIGHT NOW, the same way origination judges it —
        // `OracleFacet.checkLiquidity`, the live fail-closed classifier
        // `LoanFacet` calls before stamping a loan, and the one
        // `AddCollateralFacet` already consults rather than the snapshot when
        // admitting new value into a live loan.
        //
        // Deliberately NOT `loan.collateralLiquidity` / `loan.principalLiquidity`:
        // those are written once at origination and never refreshed, so they
        // describe the market as it was, not as it is. A snapshot saying
        // `Liquid` on a market that has since degraded would pass every check
        // below against prices the protocol no longer considers usable, and
        // never reach the illiquid branch at all (#1655). The same reasoning
        // `FeeEntitlementFacet` records for the offer-creation snapshot, one
        // level further out: the snapshot is right for the question it was
        // taken to answer, and this is a different question.
        //
        // The snapshots remain right for what they are FOR: the existing loan's
        // own lifecycle (`RiskFacet`, `RepayFacet`, the default and liquidation
        // routing) is governed by the bargain struck at origination, and a
        // market moving underneath it must not rewrite that. Sale admission is
        // the one question asked about today rather than about origination.
        // A leg is measurable only if BOTH sources say so, and that is not a
        // redundant belt: they answer different questions and each can block on
        // its own.
        //
        //   * The LIVE reading is whether the market can be priced today. Only
        //     it can catch a snapshot that has gone stale in the dangerous
        //     direction — still `Liquid` for a market that has degraded.
        //   * The SNAPSHOT is whether risk math is available for this loan AT
        //     ALL: `RiskFacet.calculateHealthFactor` gates on
        //     `loan.collateralLiquidity` / `loan.principalLiquidity` and reverts
        //     `IlliquidLoanNoRiskMath` when either is not `Liquid`. So a loan
        //     carrying an illiquid snapshot has no health factor to compare,
        //     whatever the market has since done.
        //
        // Requiring both is therefore the accurate statement of "the protocol
        // can produce a figure for this position", not an arbitrary ratchet.
        // Reading only the live value would send a stale-`Illiquid` loan into
        // the health read and surface an opaque `IlliquidLoanNoRiskMath` where
        // the honest answer is that the position is unpriceable.
        LibVaipakam.LiquidityStatus collLiq = _measurable(
            LibLoanCollateral.asset(loan),
            loan.collateralLiquidity
        );
        LibVaipakam.LiquidityStatus prinLiq = _measurable(
            loan.principalAsset,
            loan.principalLiquidity
        );
        if (
            collLiq != LibVaipakam.LiquidityStatus.Liquid ||
            prinLiq != LibVaipakam.LiquidityStatus.Liquid
        ) {
            // An unpriceable leg cannot be measured: health factor is a ratio
            // of oracle-priced values and REVERTS here rather than returning a
            // conservative number, so none of the checks below can run. This is
            // the design doc's Phase-1 exclusion for these positions
            // (`LenderEarlyWithdrawalUXDesign.md` 717-736), and the refusal is
            // UNCONDITIONAL — it does not consult the progressive-risk-access
            // switch.
            //
            // An earlier revision of this branch DID consult it, admitting
            // unpriceable positions when the gate was on so the buyer-consent
            // gate could decide. That was wrong, and the reason generalises
            // (Codex #1635 r8): **the consent ladder classifies assets, not
            // measurements.** The level an asset needs says how risky its kind
            // is, and an unpriced leg reads the third level, which a buyer may
            // have consented to: the gate would then wave the position through
            // at a health nothing measured.
            //
            // So the ladder cannot stand in for this check. It answers "how
            // risky is this class of asset", which is a property of the asset;
            // measurability is a property of the oracle's state right now, and
            // there is nothing for a buyer to consent to when the protocol
            // cannot say what the position is worth. Deferring to a gate on the
            // assumption that it recognises a condition it never reads is the
            // failure mode, not the switch itself.
            //
            // Refusing is not the "silent blocking" the design doc rules out:
            // that objection is to a guard that reverts without saying why.
            // This names the condition and the leg.
            return (
                6,
                collLiq != LibVaipakam.LiquidityStatus.Liquid ? 0 : 1,
                0
            );
        }

        uint256 hf = RiskFacet(address(this)).calculateHealthFactor(loanId);
        uint256 floor = LibVaipakam.effectiveLoanMinHealthFactor(
            loan.minHealthFactorAtInit
        );
        if (hf < floor) return (1, hf, floor);

        // Inherited snapshots must be no WEAKER than a fresh loan's today.
        // Migrating the position changes the lender, not the loan's terms, so
        // without this the buyer can inherit a looser collateral-withdrawal
        // floor and a later liquidation point than they could be sold today.
        // One-directional on purpose: STRICTER than current is fine to sell.
        // Every "today" figure is what a loan on this pair would open at now
        // ({LibLoanFigures}): the floor by the loan's tier (none in either
        // regime keeps the tunable floor; the depth-tiered regime admits a
        // tier at 1e18), the line and the cap by its figure tier.
        (uint8 tier, uint8 figureTier) = _tiersNow(LibLoanCollateral.asset(loan), loan.principalAsset);
        uint256 currentHf = LibVaipakam.admissionHealthFactorFloor(tier);
        if (floor < currentHf) return (2, floor, currentHf);

        uint256 curLiqLtv = LibVaipakam.cfgTierLiquidationLtvBps(figureTier);
        if (uint256(loan.liquidationLtvBpsAtInit) > curLiqLtv) {
            return (3, uint256(loan.liquidationLtvBpsAtInit), curLiqLtv);
        }

        uint256 curCap = _currentCap(LibLoanCollateral.asset(loan), figureTier);
        uint256 inheritedCap = LibVaipakam.effectiveLoanInitLtvCapBps(
            loan.initLtvCapBpsAtInit,
            curCap
        );
        if (inheritedCap > curCap) return (4, inheritedCap, curCap);

        // PLT-133: a sale lowers the platform's share of interest, its handling
        // fee and the caller's reward to today's figures where those are
        // lower ({LibLoanFees.lowerAtSale}), so none of them refuses a sale.
        // The lender's extra in a close-out in kind is the borrower's cost and
        // stays as recorded; a buyer must not get less of it than a loan
        // opened today would give, so that one still refuses.
        (code, a, b) = _recordedRates(loan);
        if (code != 0) return (code, a, b);

        // The LIVE LTV, not just the cap snapshots. Equal caps say nothing
        // about where the position actually sits: accrued interest or
        // principal appreciation can carry a loan above its init cap while
        // the health factor stays above the floor. The tiered regime makes
        // that stark — floor 1e18, Tier-3 init cap 73%, liquidation
        // threshold 90% — so a position near 90% LTV would otherwise be
        // assignable even though `LibNewLoanRisk.requireAdmissible` would
        // reject the same collateralisation as a fresh admission, which is
        // the standard a sale is meant to meet.
        //
        // Bound by `inheritedCap`, which the gate above has already proven
        // is the stricter of the two, so this satisfies both the loan's own
        // terms and today's.
        uint256 liveLtv = RiskFacet(address(this)).calculateLTV(loanId);
        if (liveLtv > inheritedCap) return (5, liveLtv, inheritedCap);

        return (0, 0, 0);
    }

    /**
     * @notice The fees loan `loanId` carries now and the ones a sale would
     *         leave on it, for a buyer to read before signing. The same for
     *         every way a loan is sold: a listing, a direct sale into an
     *         offer, a sale to an Auto-lend slot and a takeover at face value.
     * @dev    One rule with the sale's own write ({LibLoanFees}), so the read
     *         and the sale cannot disagree while the fees in force stay.
     * @return own          What the loan has recorded.
     * @return afterSale    What it would record if it were sold now: each the
     *                      lower of its own figure and the one in force.
     * @return mostShareBps The most the platform's share of interest can be
     *                      if the sale happens later. More than
     *                      `afterSale.interestShareBps` only while a rise of
     *                      that share is announced, and never more than
     *                      `own.interestShareBps`.
     */
    function saleFees(uint256 loanId)
        external
        view
        returns (LibLoanFees.Figures memory own, LibLoanFees.Figures memory afterSale, uint256 mostShareBps)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        own = LibLoanFees.figuresOf(loan);
        (afterSale, mostShareBps) = LibLoanFees.atSale(loan);
    }

    /// @dev Code 8: the lender's extra in a close-out in kind, as the loan
    ///      recorded it, is below what a loan opened today would record. A
    ///      higher one stays sellable. Codes 7, 9 and 10 are retired and their
    ///      numbers are not used again (PLT-133: a sale lowers those figures
    ///      instead of refusing).
    function _recordedRates(LibVaipakam.Loan storage loan)
        private
        view
        returns (uint8 code, uint256 a, uint256 b)
    {
        a = LibFallback.lenderBonusBps(loan);
        (b,) = LibFeeLevels.fallbackSplit();
        if (a < b) return (8, a, b);
        return (0, 0, 0);
    }

    /// @dev #4537 — {saleAdmission} for a basket loan: the same codes in the
    ///      same order, each asked of the whole basket or of every leg. A leg
    ///      that holds nothing is not asked. The figures of code 5 are the
    ///      debt and the borrowing power, both over the value of the whole
    ///      basket, in basis points: the loan's live loan-to-value and the most
    ///      its own recorded caps and the weakest-leg limit allow. For codes 3
    ///      and 4 the figures are the first leg's that fails.
    function _basketAdmission(LibVaipakam.Loan storage loan)
        private
        view
        returns (uint8 code, uint256 a, uint256 b)
    {
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.basketLegs(loan.id);
        uint256 n = legs.length;
        uint256[] memory amounts = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            amounts[i] = legs[i].amount;
            if (amounts[i] != 0 && _liveLiquidity(legs[i].asset) != LibVaipakam.LiquidityStatus.Liquid) {
                return (6, 0, 0);
            }
        }
        if (_measurable(loan.principalAsset, loan.principalLiquidity) != LibVaipakam.LiquidityStatus.Liquid) {
            return (6, 1, 0);
        }

        (uint256 hf,, uint256 debtValue) = IBasketHealth(address(this)).basketHealthFactor(loan.id);
        uint256 floor = LibVaipakam.effectiveLoanMinHealthFactor(loan.minHealthFactorAtInit);
        if (hf < floor) return (1, hf, floor);
        (uint8 lowest, uint8 legCode, uint256 x, uint256 y) = _legTerms(loan, legs);
        uint256 currentHf = LibVaipakam.admissionHealthFactorFloor(lowest);
        if (floor < currentHf) return (2, floor, currentHf);
        if (legCode != 0) return (legCode, x, y);

        (code, a, b) = _recordedRates(loan);
        if (code != 0) return (code, a, b);

        (uint256 power,) = BasketFacet(address(this)).basketBorrowingPowerOf(loan.id, amounts);
        if (power < debtValue) {
            (uint256 value,) = IBasketHealth(address(this)).basketValueOf(loan.id, amounts, 0);
            return (5, LibRiskMath.ltvBps(debtValue, value), value == 0 ? 0 : power * LibVaipakam.BASIS_POINTS / value);
        }
    }

    /// @dev Codes 3 and 4, leg by leg: the liquidation line and the opening
    ///      cap recorded on the leg against what it would be given now beside
    ///      the lent asset. Also the lowest tier of the legs that hold
    ///      something, which the health floor is read at.
    function _legTerms(LibVaipakam.Loan storage loan, LibVaipakam.BasketLeg[] memory legs)
        private
        view
        returns (uint8 lowest, uint8 code, uint256 a, uint256 b)
    {
        LibVaipakam.BasketLegStamp[] memory stamps = BasketFacet(address(this)).getBasketLegStamps(loan.id);
        uint8 lendingTier = LibLoanFigures.effectiveTier(loan.principalAsset);
        lowest = type(uint8).max;
        for (uint256 i; i < legs.length; ++i) {
            if (legs[i].amount == 0) continue;
            (uint8 tier, uint8 figureTier) = LibLoanFigures.tiersOf(
                legs[i].asset, LibLoanFigures.effectiveTier(legs[i].asset), loan.principalAsset, lendingTier
            );
            if (tier < lowest) lowest = tier;
            if (code != 0) continue;
            uint256 line = LibVaipakam.cfgTierLiquidationLtvBps(figureTier);
            uint256 cap = _currentCap(legs[i].asset, figureTier);
            if (stamps[i].liquidationLineBps > line) (code, a, b) = (3, stamps[i].liquidationLineBps, line);
            else if (legs[i].openingCapBps > cap) (code, a, b) = (4, legs[i].openingCapBps, cap);
        }
        if (lowest == type(uint8).max) lowest = 0;
    }

    /// @dev The opening loan-to-value cap `asset` would be given now at figure
    ///      tier `tier`. The concentration response is left out on purpose: a
    ///      sale adds nothing to it.
    function _currentCap(address asset, uint8 tier) private view returns (uint256 cap) {
        cap = LibVaipakam.assetInitLtvCeilingBps(asset);
        if (LibVaipakam.cfgDepthTieredLtvEnabled()) {
            uint256 tierCap = uint256(LibVaipakam.effectiveTierMaxInitLtvBps(tier));
            if (tierCap < cap) cap = tierCap;
        }
    }

    /// @dev Whether one leg is measurable for sale admission: `Liquid` only
    ///      when the live classification AND the loan's own snapshot both say
    ///      so. See the note in `saleAdmission` for why both are load-bearing.
    ///      Collapses to `Illiquid` — the refusing value — rather than
    ///      reporting which source objected, since the caller's answer is the
    ///      same either way and the leg index is what a consumer needs.
    function _measurable(
        address asset,
        LibVaipakam.LiquidityStatus snapshot
    ) private view returns (LibVaipakam.LiquidityStatus) {
        if (snapshot != LibVaipakam.LiquidityStatus.Liquid) {
            return LibVaipakam.LiquidityStatus.Illiquid;
        }
        return _liveLiquidity(asset);
    }

    /// @dev The live liquidity classification for one leg, read through the
    ///      same entry point `LoanFacet` uses at origination so the two agree
    ///      by construction rather than by inspection.
    ///
    ///      Degrades to `Illiquid` — the REFUSING value — when the call fails,
    ///      rather than bubbling. `checkLiquidity` reverts `InvalidAsset` only
    ///      for `address(0)`, which a live loan cannot carry (origination calls
    ///      this on both legs and would itself have reverted), so this is a
    ///      belt-and-braces path; if it is ever reached, an unanswerable
    ///      liquidity question must refuse the sale, never pass it. Note the
    ///      asymmetry with the health and LTV reads below, which are left to
    ///      revert: those are measurements of a position we have already
    ///      established is priceable, and a guard that cannot obtain one must
    ///      stop the sale loudly rather than convert it into a classification.
    function _liveLiquidity(address asset)
        private
        view
        returns (LibVaipakam.LiquidityStatus)
    {
        (bool ok, bytes memory ret) = LibPriceRead.trySelfRead(
            abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, asset)
        );
        if (!ok || ret.length < 32) return LibVaipakam.LiquidityStatus.Illiquid;
        return abi.decode(ret, (LibVaipakam.LiquidityStatus));
    }

    /// @dev The tier a loan of `lendingAsset` on `collateral` would record
    ///      now, and the tier its line and cap would be read at.
    function _tiersNow(address collateral, address lendingAsset) private view returns (uint8, uint8) {
        return LibLoanFigures.tiersOf(
            collateral,
            LibLoanFigures.effectiveTier(collateral),
            lendingAsset,
            LibLoanFigures.effectiveTier(lendingAsset)
        );
    }
}
