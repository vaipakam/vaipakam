// src/libraries/LibDefaultRoute.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibFallback} from "./LibFallback.sol";
import {ILastSale} from "../interfaces/ILastSale.sol";
import {NumeraireValueFacet} from "../facets/NumeraireValueFacet.sol";
import {OracleFacet} from "../facets/OracleFacet.sol";
import {RiskFacet} from "../facets/RiskFacet.sol";

/**
 * @title  LibDefaultRoute
 * @author Vaipakam Developer Team
 * @notice #2796 — the ONE rule for which route a time-based default of an
 *         ERC-20 loan takes. `DefaultedFacet.triggerDefault` acts on it and
 *         `ForcedSaleFacet.previewForcedSale` reads it, so the published sale
 *         plan exists exactly when the default would sell: a caller is never
 *         asked to price a sale the default will not run, and a loan whose
 *         default takes no sale is not left without a quote it cannot get.
 *
 *         The rule (README §1, #1192, #2419, #666):
 *          - A loan liquid on both legs at origination is the only kind a sale
 *            applies to. It closes out only at a price the guard vouches for
 *            ({LibFallback.closeOutRate}, PRC-018), so its PAIR is read
 *            first: where either asset has no price, or none that is vouched
 *            for, the rule reverts naming why, nothing moves, and the default
 *            can be sent again once the price reads.
 *          - The one way such a loan ends without a price is its last resort
 *            (#3640): the source of one of its assets has ended and nobody
 *            bought in the last sale. Then the collateral moves whole
 *            ({Route.LastResort}); while that sale runs the rule reverts and
 *            names its end (`LastSaleFacet`).
 *          - A loan with no collateral left (a sale for a missed payment
 *            period may take all of it) ends in kind with nothing to hand
 *            over ({Route.InKind}), asked before any price is read. So does
 *            a priced pair whose collateral is worth zero.
 *          - A priced pair sells ({Route.Sale}), unless its value collapsed
 *            (LTV above the volatility threshold), which moves the whole
 *            collateral in kind ({Route.InKind}). No live depth read changes
 *            this route (#4474, PRC-525, PRC-534, PRC-622): the sale is held
 *            to its least output, and when no route can make it the
 *            failed-sale rules share the collateral by its worth.
 *          - A loan that began illiquid on either leg moves in kind when both
 *            parties consented to that ({Route.InKind}), and is refused
 *            otherwise ({Route.Refused}).
 *
 * @dev    `internal` view functions; they inline into each caller and their
 *         reads are self-calls through the Diamond (`address(this)`).
 */
library LibDefaultRoute {
    /// @notice The route a time-based default of an ERC-20 loan takes now.
    enum Route {
        Sale,
        InKind,
        Refused,
        LastResort
    }

    /// @notice {Route} for `loan`, an ERC-20 loan (`assetType == ERC20`).
    function erc20Route(LibVaipakam.Loan storage loan) internal view returns (Route) {
        bool liquidLoan =
            loan.collateralLiquidity == LibVaipakam.LiquidityStatus.Liquid &&
            loan.principalLiquidity == LibVaipakam.LiquidityStatus.Liquid;
        if (liquidLoan) {
            // Nothing left to sell, price or hand over: the loan ends as it
            // is. (A token collateral only: an NFT is never liquid.)
            if (LibLoanCollateral.amount(loan) == 0) return Route.InKind;
            // Asked only once a last sale has started, which nothing but an
            // ended price source allows.
            if (
                LibVaipakam.storageSlot().lastSales[loan.id].startedAt != 0
                    && ILastSale(address(this)).lastResortInKind(loan.id)
            ) return Route.LastResort;
            LibFallback.closeOutRate(address(this), LibLoanCollateral.asset(loan), loan.principalAsset);
            // Priced, and worth nothing: no sale of it can pay anyone, and it
            // has no loan-to-value. It is handed over as it is.
            if (
                NumeraireValueFacet(address(this)).getNumeraireValue(
                    LibLoanCollateral.asset(loan), LibLoanCollateral.amount(loan), false
                ) == 0
            ) return Route.InKind;
            // #4474: no live depth read here. Depth moves between the opening
            // and the close-out, and must never decide who is paid what; the
            // collapse test reads price alone.
            return RiskFacet(address(this)).calculateLTV(loan.id) > LibVaipakam.cfgVolatilityLtvThresholdBps()
                ? Route.InKind
                : Route.Sale;
        }
        return loan.riskAndTermsConsentFromBoth ? Route.InKind : Route.Refused;
    }

    /// @notice Whether a health-factor liquidation (full, partial or split)
    ///         of `loan` may sell its collateral now (#4474, PRC-514).
    /// @dev    Decided from the loan's recorded standing alone, never from a
    ///         live depth read. A loan liquid on both legs at opening is never
    ///         refused on depth: the sale is tried at its least output and the
    ///         fallback shares by worth when no route makes it. Its collateral
    ///         price is read, so a distrusted (or missing) price still refuses
    ///         with the price read's own error (#666). A loan illiquid on
    ///         either leg at opening is refused, whatever the live depth says
    ///         now: it settles only by its recorded default route.
    function liquidationSellable(LibVaipakam.Loan storage loan) internal view returns (bool) {
        if (
            loan.collateralLiquidity != LibVaipakam.LiquidityStatus.Liquid ||
            loan.principalLiquidity != LibVaipakam.LiquidityStatus.Liquid
        ) return false;
        OracleFacet(address(this)).getAssetPrice(LibLoanCollateral.asset(loan));
        return true;
    }
}
