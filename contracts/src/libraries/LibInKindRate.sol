// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibAdvance} from "./LibAdvance.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibFallback} from "./LibFallback.sol";
import {LibPriceGuard} from "./LibPriceGuard.sol";

/**
 * @title  LibInKindRate
 * @author Vaipakam Developer Team
 * @notice The one record of the rate a loan's in-kind end is divided at:
 *         collateral units per lending-asset unit, per loan and collateral
 *         asset. When a loan ends by handing collateral over, more than one
 *         party may be owed a part of the lender's side: the slot that
 *         advanced money on the position (#3760), or past lenders whose
 *         interest is still unpaid (#1209). Their parts are figured at this
 *         record, whoever claims and whenever, and no price is read again.
 *
 *         Written once per end of the loan:
 *         - at the fallback's entry, the rate its own split used
 *           (`FallbackCustodyFacet.enterFallback`);
 *         - for every other end in kind, when the collateral becomes the
 *           lender's final claim ({ensure}: a default in kind, the last
 *           collateral of a match that used the loan up);
 *         - for a basket, one per asset, when its split is recorded.
 *
 *         A record with no figures says the loan ended WITHOUT a rate: it was
 *         agreed without a price, or its last resort was reached (#3640). A
 *         price that is only out for a while never writes one: the step that
 *         would end the loan is refused instead. A cured fallback clears the
 *         record, so a later end writes its own.
 * @dev    Nothing is written while nobody but the holder is owed a part.
 */
library LibInKindRate {
    /// @notice The rate `loanId`'s end in `asset` is divided at.
    /// @param loanId  The loan.
    /// @param asset   The collateral handed over.
    /// @param rateNum Collateral units per `rateDen` lending-asset units.
    /// @param rateDen See `rateNum`; both 0 when the loan ended without a rate.
    /// @custom:event-category informational/state-snapshot
    event InKindRateRecorded(uint256 indexed loanId, address indexed asset, uint256 rateNum, uint256 rateDen);

    /// @notice Whether anyone besides the holder is owed a part of `loanId`'s
    ///         lender side, so its rate has to be kept.
    function needed(LibVaipakam.Storage storage s, uint256 loanId) internal view returns (bool) {
        return LibAdvance.owed(s, loanId) || s.sellerInterestClaims[loanId].length != 0;
    }

    /// @notice Record `r` as the rate `loanId`'s end in `asset` is divided at.
    function record(LibVaipakam.Storage storage s, uint256 loanId, address asset, LibFallback.Rate memory r)
        internal
    {
        s.inKindRates[loanId][asset] = LibVaipakam.InKindRate({num: r.num, den: r.den, recorded: true});
        emit InKindRateRecorded(loanId, asset, r.num, r.den);
    }

    /// @notice A fallback was cured: its rate no longer stands.
    function clear(LibVaipakam.Storage storage s, uint256 loanId, address asset) internal {
        delete s.inKindRates[loanId][asset];
    }

    /**
     * @notice Record the rate of an end that hands `asset` over, unless this
     *         end already has one (the fallback's own, or the one read when
     *         the claim was first written: a parked leg's later release
     *         divides at that same rate).
     * @dev    A loan priced at opening ends only at a price
     *         ({LibFallback.closeOutRate}), or by its last resort without one.
     *         For a loan agreed without a price, only the answer "no source"
     *         ({LibFallback.tryOracleRate}) is recorded as no rate. Everything
     *         else reverts the step: a distrusted price refuses the close-out
     *         (#666), and a caller that leaves too little gas for the read is
     *         refused by name ({LibPriceGuard.PriceReadOutOfGas}), so the gas
     *         limit of a permissionless step can never choose "no rate".
     */
    function ensure(LibVaipakam.Storage storage s, uint256 loanId, address asset) internal {
        if (!needed(s, loanId) || s.inKindRates[loanId][asset].recorded) return;
        LibVaipakam.Loan storage loan = s.loans[loanId];
        // Both legs are read through Diamond self-calls to the guard: refuse
        // by name, before the first one, unless it is sure of its budget.
        LibPriceGuard.requireSelfReadGas();
        LibFallback.Rate memory r;
        if (s.lastSales[loanId].endedInKind) {
            // #3640: the source of a price has ended and nobody bought. No
            // rate is read, and the record says so.
        } else if (LibVaipakam.loanPriced(loan)) {
            r = LibFallback.closeOutRate(address(this), asset, loan.principalAsset);
        } else {
            (, r) = LibFallback.tryOracleRate(address(this), asset, loan.principalAsset);
        }
        record(s, loanId, asset, r);
    }

    /// @notice The rate recorded for `loanId`'s end in `asset`.
    /// @return priced False when there is none: no figure in the lending
    ///         asset can be stated for the collateral.
    function read(LibVaipakam.Storage storage s, uint256 loanId, address asset)
        internal
        view
        returns (bool priced, LibFallback.Rate memory r)
    {
        LibVaipakam.InKindRate storage k = s.inKindRates[loanId][asset];
        r = LibFallback.Rate({num: k.num, den: k.den});
        priced = r.num != 0 && r.den != 0;
    }
}
