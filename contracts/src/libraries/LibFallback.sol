// src/libraries/LibFallback.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibEntitlement} from "./LibEntitlement.sol";
import {LibNumeraireValue} from "./LibNumeraireValue.sol";
import {OracleFacet} from "../facets/OracleFacet.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/**
 * @title LibFallback
 * @notice Pure oracle-based math shared by DefaultedFacet and RiskFacet for
 *         the time-based default and HF-based liquidation fallback paths.
 *         Previously duplicated verbatim across both facets — consolidated
 *         here to shrink audit surface. Oracle lookups require the diamond
 *         address since these run inside facets that share storage via
 *         LibVaipakam.storageSlot() but must invoke OracleFacet through the
 *         diamond's fallback to hit the correct facet.
 */
library LibFallback {
    /// @notice The oracle exchange rate between a loan's collateral and
    ///         principal assets, held as an exact fraction so each caller
    ///         chooses its own rounding: collateral units = principal units
    ///         × `num` / `den`, and principal units = collateral units ×
    ///         `den` / `num`. Both legs' token and feed decimals are folded
    ///         in, so the fraction converts raw token units directly.
    struct Rate {
        uint256 num;
        uint256 den;
    }

    /// @dev The rate at the current oracle, read through the ordinary price
    ///      reader: a missing, stale or divergent feed on either leg reverts
    ///      with that reader's own error. For paths that cannot proceed
    ///      without a price (a swap's expected output, the sizing of a sale).
    function oracleRate(
        address diamond,
        address collateralAsset,
        address principalAsset
    ) internal view returns (Rate memory) {
        (uint256 colPrice, uint8 colFeedDec) = OracleFacet(diamond)
            .getAssetPrice(collateralAsset);
        (uint256 prinPrice, uint8 prinFeedDec) = OracleFacet(diamond)
            .getAssetPrice(principalAsset);
        return _rate(
            colPrice,
            colFeedDec,
            LibNumeraireValue.tokenDecimals(collateralAsset),
            prinPrice,
            prinFeedDec,
            LibNumeraireValue.tokenDecimals(principalAsset)
        );
    }

    /// @notice A loan priced at opening is closed out only at a price the
    ///         guard vouches for, and its settings name no source for `asset`
    ///         now. The step moves nothing and can be sent again once the
    ///         asset has a price (PRC-016, PRC-018).
    error CloseOutPriceMissing(address asset);

    /// @dev The rate at the current oracle, one of three answers
    ///      (`OracleFacet.getAssetPriceStatus`, #666, #5020):
    ///      - a price: `priced` is true and `r` is the rate. A priced rate can
    ///        still convert a small amount to zero units, and that zero is a
    ///        real figure, never "unavailable" (#1281 item 027).
    ///      - none: `priced` is false and `r` is zero. The guard's settings
    ///        name no source for either asset. This answer comes first: a
    ///        price that has no source cannot be waited out.
    ///      - not vouched for: it REVERTS. The sources disagree, a source
    ///        could not be read, or a token's `decimals()` could not. The
    ///        refusal is that read's own error, by repeating the strict read
    ///        (`OraclePriceDivergence`, `OracleCrossCheckDivergence`,
    ///        `TokenDecimalsUnreadable`), so no caller can take a failed read
    ///        for "none".
    ///      For a close-out of a loan priced at opening use {closeOutRate},
    ///      which accepts a price only.
    function tryOracleRate(
        address diamond,
        address collateralAsset,
        address principalAsset
    ) internal view returns (bool priced, Rate memory r) {
        address missing;
        (missing, r) = _readRate(diamond, collateralAsset, principalAsset);
        priced = missing == address(0);
    }

    /// @notice The rate a close-out of a loan priced at opening is done at:
    ///         the {tryOracleRate} answer, where only a price will do. An
    ///         asset with no source is refused by name.
    function closeOutRate(address diamond, address collateralAsset, address principalAsset)
        internal
        view
        returns (Rate memory r)
    {
        address missing;
        (missing, r) = _readRate(diamond, collateralAsset, principalAsset);
        if (missing != address(0)) revert CloseOutPriceMissing(missing);
    }

    /// @dev The one read behind {tryOracleRate} and {closeOutRate}: `missing`
    ///      is the first asset with no source, 0 when both have a price.
    function _readRate(address diamond, address collateralAsset, address principalAsset)
        private
        view
        returns (address missing, Rate memory r)
    {
        (OracleFacet.PriceStatus colStatus, uint256 colPrice, uint8 colFeedDec) =
            OracleFacet(diamond).getAssetPriceStatus(collateralAsset);
        (OracleFacet.PriceStatus prinStatus, uint256 prinPrice, uint8 prinFeedDec) =
            OracleFacet(diamond).getAssetPriceStatus(principalAsset);
        if (colStatus == OracleFacet.PriceStatus.Unavailable) return (collateralAsset, r);
        if (prinStatus == OracleFacet.PriceStatus.Unavailable) return (principalAsset, r);
        if (
            colStatus == OracleFacet.PriceStatus.Divergent || prinStatus == OracleFacet.PriceStatus.Divergent
                || colPrice == 0 || prinPrice == 0
        ) {
            // The strict read of the distrusted leg repeats the read just
            // classified, in this transaction, so it raises the same error;
            // the trailing revert only keeps the refusal unconditional.
            OracleFacet(diamond).getAssetPrice(
                colStatus == OracleFacet.PriceStatus.Divergent ? collateralAsset : principalAsset
            );
            revert OracleFacet.OraclePriceDivergence();
        }
        r = _rate(
            colPrice,
            colFeedDec,
            LibNumeraireValue.tokenDecimals(collateralAsset),
            prinPrice,
            prinFeedDec,
            LibNumeraireValue.tokenDecimals(principalAsset)
        );
    }

    /// @dev Collateral units for `principalAmount` at `r`. Pass `Ceil` for the
    ///      collateral NEEDED to cover an amount owed (it never falls short of
    ///      the amount at this rate), `Floor` for the collateral an amount is
    ///      WORTH.
    ///      The product is taken at full width ({Math.mulDiv}), so the
    ///      conversion holds at any price scale whose result fits.
    function toCollateral(Rate memory r, uint256 principalAmount, Math.Rounding rounding)
        internal
        pure
        returns (uint256)
    {
        return Math.mulDiv(principalAmount, r.num, r.den, rounding);
    }

    /// @dev Principal-asset value of `collateralAmount` at `r`, rounded down,
    ///      at full width like {toCollateral}.
    function toPrincipal(Rate memory r, uint256 collateralAmount) internal pure returns (uint256) {
        return Math.mulDiv(collateralAmount, r.den, r.num);
    }

    /// @dev Oracle-derived expected swap output in principal-asset token
    ///      units. Assumes both assets are liquid (caller must verify).
    ///      Reverts on a missing or stale feed ({oracleRate}).
    function expectedSwapOutput(
        address diamond,
        address collateralAsset,
        address principalAsset,
        uint256 collateralAmount
    ) internal view returns (uint256) {
        Rate memory r = oracleRate(diamond, collateralAsset, principalAsset);
        // The ordinary reader refuses a non-positive price, so a zero principal
        // price cannot reach here on a live oracle; kept as the original guard.
        if (r.num == 0) return 0;
        return toPrincipal(r, collateralAmount);
    }

    /// @dev Collateral units for `principalAmount` at the current oracle
    ///      ({tryOracleRate}): `priced` is false when either asset has no
    ///      source, so a caller refuses by its own name. A price that is not
    ///      vouched for reverts with its read's own error (#666). `rounding` as in {toCollateral}.
    function collateralEquivalent(
        address diamond,
        uint256 principalAmount,
        address collateralAsset,
        address principalAsset,
        Math.Rounding rounding
    ) internal view returns (bool priced, uint256 collateralAmount) {
        Rate memory r;
        (priced, r) = tryOracleRate(diamond, collateralAsset, principalAsset);
        if (priced) collateralAmount = toCollateral(r, principalAmount, rounding);
    }

    /// @dev The fraction from two positive prices and both tokens' decimals:
    ///      `prinPrice·10^(colTokenDec+colFeedDec) / colPrice·10^(prinTokenDec+prinFeedDec)`,
    ///      with the power of ten the two sides share cancelled, so each side
    ///      carries only its price and the difference in scale. The ratio is
    ///      exactly the same; the terms stay small whatever precision the
    ///      feeds report.
    function _rate(
        uint256 colPrice,
        uint8 colFeedDec,
        uint8 colTokenDec,
        uint256 prinPrice,
        uint8 prinFeedDec,
        uint8 prinTokenDec
    ) private pure returns (Rate memory r) {
        uint256 colScale = uint256(colTokenDec) + uint256(colFeedDec);
        uint256 prinScale = uint256(prinTokenDec) + uint256(prinFeedDec);
        if (colScale >= prinScale) {
            r.num = prinPrice * (10 ** (colScale - prinScale));
            r.den = colPrice;
        } else {
            r.num = prinPrice;
            r.den = colPrice * (10 ** (prinScale - colScale));
        }
    }

    /// @notice #3819 — the fallback bonus the lender's due carries: the
    ///         loan's principal times the bonus snapshotted at initiation (a
    ///         zero snapshot reads the compile-time default).
    function lenderBonus(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        return (loan.principal * lenderBonusBps(loan)) / LibVaipakam.BASIS_POINTS;
    }

    /// @notice The rate of {lenderBonus}, as `loan` recorded it at initiation.
    function lenderBonusBps(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        uint16 atInit = loan.fallbackLenderBonusBpsAtInit;
        return atInit == 0 ? LibVaipakam.FALLBACK_LENDER_BONUS_BPS : uint256(atInit);
    }

    /// @dev What a loan owes in an in-kind close-out, in the lending asset:
    ///      the lender's side's due (principal, the interest accrued and not
    ///      already settled, and the fallback bonus) and the treasury's share
    ///      (the fallback treasury rate on principal), each at the rates
    ///      stamped at opening. The ONE rule for the single-asset split below
    ///      and the basket split leg by leg (#4537 C4, `BasketInKindFacet`).
    function fallbackDues(LibVaipakam.Loan storage loan)
        internal
        view
        returns (uint256 lenderPrincipalDue, uint256 treasuryPrincipalDue)
    {
        // #641 — accrue from the interest clock (post-partial origin), not the
        // immutable term start, so a previously partial-liquidated loan's
        // fallback split is computed on its true post-partial accrual.
        uint256 elapsed = block.timestamp - LibVaipakam.interestAccrualStartOf(loan);
        uint256 accrued = LibEntitlement.proRataInterestSeconds(loan.principal, loan.interestRateBps, elapsed);
        // #915 (M7 / spec-review S12) — credit interest already forwarded to the
        // lender via periodic auto-liquidation (`loan.interestSettled`) so the
        // in-kind fallback split does not over-allocate collateral to the lender
        // for interest that was already paid. The accrual clock is not reset by
        // periodic settlement, so the raw `accrued` still spans those periods.
        accrued = LibEntitlement.creditSettledInterest(loan, accrued);
        // Prospective fallback split: read from the values snapshotted at
        // `initiateLoan` so any subsequent governance change via
        // `FeeLevelsFacet.setFallbackSplit` does NOT retroactively alter the
        // dual-consent contract. A zero snapshot (pre-upgrade loan) falls
        // through to the compile-time defaults so legacy loans settle at
        // the original 3% / 2% terms they were created under.
        uint256 treasuryBps = loan.fallbackTreasuryBpsAtInit == 0
            ? LibVaipakam.FALLBACK_TREASURY_BPS
            : uint256(loan.fallbackTreasuryBpsAtInit);
        uint256 principalBonus = lenderBonus(loan);
        lenderPrincipalDue = loan.principal + accrued + principalBonus;
        treasuryPrincipalDue = (loan.principal * treasuryBps) / LibVaipakam.BASIS_POINTS;
    }

    /// @dev README §7 three-way split: lender gets collateral equivalent of
    ///      (principal + accrued interest + 3% of principal); treasury gets
    ///      2% of principal equivalent; borrower gets the remainder. Late
    ///      fees are intentionally excluded from the retry-failed branch per
    ///      README §7 (lines 168, 333, 373) — the 3% + 2% premium is the
    ///      codified compensation for the fallback path. When collateral is
    ///      insufficient to cover the lender entitlement, the lender receives
    ///      the full remaining collateral and the other two are zeroed out.
    ///
    ///      Rounding is lender first: the lender slice is the collateral
    ///      NEEDED to cover `lenderPrincipalDue`, rounded up, so at the entry
    ///      price it is never worth less than the due; the treasury slice is
    ///      rounded down, and the borrower takes the remainder.
    ///
    ///      Only a loan priced at opening reaches this split, so it is done
    ///      at a price the guard vouches for or not at all ({closeOutRate},
    ///      one reading for both slices): otherwise the fallback entry
    ///      reverts, the liquidation or default that reached it is undone,
    ///      and it can be sent again once the price reads (PRC-018). `r` is
    ///      the rate the split used.
    function computeFallbackEntitlements(
        address diamond,
        LibVaipakam.Loan storage loan,
        uint256 /* loanId */
    )
        internal
        view
        returns (
            uint256 lenderCollateral,
            uint256 treasuryCollateral,
            uint256 borrowerCollateral,
            uint256 lenderPrincipalDue,
            uint256 treasuryPrincipalDue,
            Rate memory r
        )
    {
        (lenderPrincipalDue, treasuryPrincipalDue) = fallbackDues(loan);

        r = closeOutRate(diamond, LibLoanCollateral.asset(loan), loan.principalAsset);
        uint256 lenderCol = toCollateral(r, lenderPrincipalDue, Math.Rounding.Ceil);
        uint256 treasuryCol = toCollateral(r, treasuryPrincipalDue, Math.Rounding.Floor);

        if (LibLoanCollateral.amount(loan) <= lenderCol) {
            lenderCollateral = LibLoanCollateral.amount(loan);
            treasuryCollateral = 0;
            borrowerCollateral = 0;
        } else {
            lenderCollateral = lenderCol;
            uint256 rem = LibLoanCollateral.amount(loan) - lenderCol;
            treasuryCollateral = treasuryCol <= rem ? treasuryCol : rem;
            borrowerCollateral = rem - treasuryCollateral;
        }
    }
}
