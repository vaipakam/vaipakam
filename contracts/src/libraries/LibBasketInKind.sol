// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibFallback} from "./LibFallback.sol";
import {LibNumeraireValue} from "./LibNumeraireValue.sol";
import {OracleFacet} from "../facets/OracleFacet.sol";
import {IBasketSaleEvents} from "../interfaces/IBasketSaleEvents.sol";

/**
 * @title  LibBasketInKind
 * @notice #4537 part C4 — the split of a basket loan's in-kind close-out,
 *         leg by leg (design note 2026-12-14, section 3.5). One pure rule, so
 *         the close-out, its preview and the tests read the same figures.
 *
 *         - The lender's slice is taken from the PRICED legs in proportion to
 *           their value in the lending asset.
 *         - A leg with no price gives to the slice only what the priced legs
 *           could not cover, and then whole, as a single-asset loan with no
 *           price does (`LibFallback.computeFallbackEntitlements`).
 *         - The treasury's share on each leg follows the part of the lender's
 *           slice that leg gave, out of what that leg has left; a leg with no
 *           price gives the treasury nothing.
 *         - What is left of each leg is the borrower's.
 *
 *         Each leg's rate is read once by the caller, when the split is
 *         recorded, and handed in here; nothing is priced again later.
 *         Rounding favours the lender (its slice rounds up, capped at the
 *         leg), then the treasury rounds down, as the single-asset split does.
 */
library LibBasketInKind {
    /// @notice One leg's input: its amount and the rate it was priced at.
    /// @param amount The leg's collateral left, in its own units.
    /// @param priced Whether the leg has a price; `rate` is read only then.
    /// @param rate   Collateral per lending-asset unit (`LibFallback.Rate`).
    struct LegIn {
        uint256 amount;
        bool priced;
        LibFallback.Rate rate;
    }

    /// @notice One leg's split, in the leg's own units; the three sum to the
    ///         leg's amount.
    struct LegSplit {
        uint256 lender;
        uint256 treasury;
        uint256 borrower;
    }

    /**
     * @notice The rate leg `asset` is split at, read once, as a single-asset
     *         close-out reads its collateral's (#666): `priced` false when
     *         either asset has no price at all (a missing feed, a zero price,
     *         unreadable decimals), which the split's no-price rule handles.
     *         A price the guard does not vouch for (its sources disagree) is
     *         not a missing one: the whole step is refused naming the asset
     *         ({IBasketSaleEvents.BasketLegPriceDistrusted}), and nothing moves.
     *         The missing price wins where both apply, as it does for a single
     *         asset.
     */
    function legRate(uint256 loanId, address asset, address principalAsset)
        internal
        view
        returns (bool priced, LibFallback.Rate memory r)
    {
        (bool decA,) = LibNumeraireValue.tryTokenDecimals(asset);
        (bool decP,) = LibNumeraireValue.tryTokenDecimals(principalAsset);
        (OracleFacet.PriceStatus sa,,) = OracleFacet(address(this)).getAssetPriceStatus(asset);
        (OracleFacet.PriceStatus sp,,) = OracleFacet(address(this)).getAssetPriceStatus(principalAsset);
        if (decA && decP && sa != OracleFacet.PriceStatus.Unavailable && sp != OracleFacet.PriceStatus.Unavailable) {
            if (sa == OracleFacet.PriceStatus.Divergent) revert IBasketSaleEvents.BasketLegPriceDistrusted(loanId, asset);
            if (sp == OracleFacet.PriceStatus.Divergent) {
                revert IBasketSaleEvents.BasketLegPriceDistrusted(loanId, principalAsset);
            }
        }
        return LibFallback.tryOracleRate(address(this), asset, principalAsset);
    }

    /**
     * @notice Split `legs` between the lender (owed `lenderDue`), the
     *         treasury (owed `treasuryDue`) and the borrower, both dues in
     *         lending-asset units.
     * @return out One split per leg, in the order given.
     * @return covered Whether the priced legs alone covered `lenderDue`.
     */
    function split(LegIn[] memory legs, uint256 lenderDue, uint256 treasuryDue)
        internal
        pure
        returns (LegSplit[] memory out, bool covered)
    {
        uint256 n = legs.length;
        out = new LegSplit[](n);
        uint256[] memory value = new uint256[](n);
        uint256 pricedValue;
        for (uint256 i; i < n; ++i) {
            if (!legs[i].priced || legs[i].amount == 0) continue;
            value[i] = LibFallback.toPrincipal(legs[i].rate, legs[i].amount);
            pricedValue += value[i];
        }
        covered = pricedValue >= lenderDue;
        if (!covered) {
            // The priced legs cannot cover the lender: every leg goes to the
            // lender whole, priced and unpriced alike.
            for (uint256 i; i < n; ++i) out[i].lender = legs[i].amount;
            return (out, false);
        }
        for (uint256 i; i < n; ++i) {
            if (value[i] == 0) {
                out[i].borrower = legs[i].amount;
                continue;
            }
            // This leg's part of the lender's due, by its share of the priced
            // value, and the same part of the treasury's.
            uint256 lenderPart = Math.mulDiv(lenderDue, value[i], pricedValue, Math.Rounding.Ceil);
            uint256 treasuryPart = Math.mulDiv(treasuryDue, value[i], pricedValue);
            uint256 a = legs[i].amount;
            uint256 l = LibFallback.toCollateral(legs[i].rate, lenderPart, Math.Rounding.Ceil);
            if (l > a) l = a;
            uint256 t = LibFallback.toCollateral(legs[i].rate, treasuryPart, Math.Rounding.Floor);
            if (t > a - l) t = a - l;
            out[i] = LegSplit({lender: l, treasury: t, borrower: a - l - t});
        }
    }
}
