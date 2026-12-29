// src/libraries/LibOpeningAssets.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibFacet} from "./LibFacet.sol";
import {LibCarried} from "./LibCarried.sol";
import {LibLiquidityRead} from "./LibLiquidityRead.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";

/**
 * @title  LibOpeningAssets
 * @author Vaipakam Developer Team
 * @notice The ONE rule for the assets a new loan stands on: none of them is
 *         paused, and each is still what the maker of an offer agreed to,
 *         liquid or not. An asset that was liquid when a maker agreed and is
 *         not now, or the other way round, opens no loan on that agreement;
 *         an asset whose standing cannot be read now opens none either.
 * @dev    The rule runs once per loan, inside loan creation, on its one
 *         runtime host (`CadenceAdmissionFacet.requireOpeningAssets`), which
 *         also hands loan creation the two standings it records, so an asset
 *         is read once. What each maker agreed to travels in the offer value
 *         ({LibVaipakam.Offer.principalLiquidity} / `collateralLiquidity`):
 *           - a posted offer: read when it was posted;
 *           - a signed offer: the two standings the maker signed;
 *           - an Auto-lend slot: read when the slot was last set;
 *         and, for the lender side of a match, in {LibCarried.Fill}. A taker
 *         agrees in the transaction that opens the loan, through the
 *         acknowledgements loan creation asks for.
 *         A sale to a standing buyer opens no loan: there the buyer's record
 *         is compared with the loan's own ({requireRecordsMatch}).
 */
library LibOpeningAssets {
    /// @notice `asset`'s standing now (`standing`) is not the one a party of
    ///         the loan agreed to.
    error AssetLiquidityNotAsAgreed(address asset, LibVaipakam.LiquidityStatus standing);

    /// @notice The assets of one opening and what its makers agreed to.
    struct Opening {
        /// The lent asset (the NFT of a rental).
        address lendingAsset;
        /// The collateral; zero where there is none to compare: a rental, or
        /// a basket, whose legs the basket opening checks one by one.
        address collateralAsset;
        /// The asset a rental is paid in; zero for a loan, which lends it.
        address prepayAsset;
        /// What the accepted offer's maker agreed to.
        LibVaipakam.LiquidityStatus lendingAgreed;
        LibVaipakam.LiquidityStatus collateralAgreed;
        /// A match: the lender side's own record is compared too.
        bool matched;
        LibVaipakam.LiquidityStatus lenderLendingAgreed;
        LibVaipakam.LiquidityStatus lenderCollateralAgreed;
        /// False only for a lender-sale vehicle, which opens no loan: the
        /// standings are read for its record and nothing is refused.
        bool opensLoan;
    }

    /// @notice The opening of `offer`, as loan creation is handed it.
    function ofCall(LibVaipakam.Offer calldata offer, LibCarried.Fill memory fill, bool basket, bool opensLoan)
        internal
        view
        returns (Opening memory o)
    {
        bool compared = _assets(o, offer.lendingAsset, offer.prepayAsset, offer.assetType, basket);
        if (compared) o.collateralAsset = LibLoanCollateral.assetCd(offer);
        o.lendingAgreed = offer.principalLiquidity;
        o.collateralAgreed = offer.collateralLiquidity;
        o.matched = fill.isMatch;
        o.lenderLendingAgreed = fill.lenderLendingLiquidity;
        o.lenderCollateralAgreed = fill.lenderCollateralLiquidity;
        o.opensLoan = opensLoan;
    }

    /// @notice {ofCall} for a direct accept's preview, from the loan's figures
    ///         (the offer may not be stored). The preview refuses a basket
    ///         offer before it asks.
    function ofFigures(
        LibCarried.CadenceTerms calldata loan,
        address prepayAsset,
        LibVaipakam.LiquidityStatus lendingAgreed,
        LibVaipakam.LiquidityStatus collateralAgreed
    ) internal pure returns (Opening memory o) {
        if (_assets(o, loan.lendingAsset, prepayAsset, loan.assetType, false)) o.collateralAsset = loan.collateralAsset;
        o.lendingAgreed = lendingAgreed;
        o.collateralAgreed = collateralAgreed;
        o.opensLoan = true;
    }

    /// @notice {ofCall} for the preview of an origination from the posted
    ///         `offer`, matched with the posted `lender` offer when `matched`.
    function ofStored(LibVaipakam.Offer storage offer, LibVaipakam.Offer storage lender, bool matched)
        internal
        view
        returns (Opening memory o)
    {
        bool compared =
            _assets(o, offer.lendingAsset, offer.prepayAsset, offer.assetType, LibLoanCollateral.isBasket(offer));
        if (compared) o.collateralAsset = LibLoanCollateral.asset(offer);
        o.lendingAgreed = offer.principalLiquidity;
        o.collateralAgreed = offer.collateralLiquidity;
        if (matched) {
            o.matched = true;
            o.lenderLendingAgreed = lender.principalLiquidity;
            o.lenderCollateralAgreed = lender.collateralLiquidity;
        }
        o.opensLoan = true;
    }

    /// @notice The rule, and the two standings the loan records. The
    ///         collateral reads Illiquid where there is none to compare.
    function check(Opening memory o)
        internal
        view
        returns (LibVaipakam.LiquidityStatus lending, LibVaipakam.LiquidityStatus collateral)
    {
        if (o.opensLoan) {
            LibFacet.requireAssetNotPaused(o.lendingAsset);
            LibFacet.requireAssetNotPaused(o.collateralAsset);
            LibFacet.requireAssetNotPaused(o.prepayAsset);
        }
        lending = LibLiquidityRead.classOf(o.lendingAsset, o.opensLoan);
        collateral = o.collateralAsset == address(0)
            ? LibVaipakam.LiquidityStatus.Illiquid
            : LibLiquidityRead.classOf(o.collateralAsset, o.opensLoan);
        if (!o.opensLoan) return (lending, collateral);

        requireAgreed(o.lendingAsset, o.lendingAgreed, lending);
        if (o.matched) requireAgreed(o.lendingAsset, o.lenderLendingAgreed, lending);
        if (o.collateralAsset != address(0)) {
            requireAgreed(o.collateralAsset, o.collateralAgreed, collateral);
            if (o.matched) requireAgreed(o.collateralAsset, o.lenderCollateralAgreed, collateral);
        }
    }

    /// @notice Refuse unless `asset`'s `standing` is the `agreed` one.
    function requireAgreed(
        address asset,
        LibVaipakam.LiquidityStatus agreed,
        LibVaipakam.LiquidityStatus standing
    ) internal pure {
        if (agreed != standing) revert AssetLiquidityNotAsAgreed(asset, standing);
    }

    /// @notice Record that `side`'s maker agreed to two liquid assets: a rate
    ///         auction opens on no other pair and its bids take it as opened,
    ///         so its loans open only while both are liquid.
    function agreeBothLiquid(LibVaipakam.Offer memory side) internal pure {
        side.principalLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        side.collateralLiquidity = LibVaipakam.LiquidityStatus.Liquid;
    }

    /// @notice A party that takes over an open loan by a standing agreement
    ///         (a posted offer, an Auto-lend slot) agreed to the same
    ///         standings the loan records: the loan's terms were set by them.
    function requireRecordsMatch(
        LibVaipakam.Loan storage loan,
        LibVaipakam.LiquidityStatus lendingAgreed,
        LibVaipakam.LiquidityStatus collateralAgreed
    ) internal view {
        requireAgreed(loan.principalAsset, lendingAgreed, loan.principalLiquidity);
        if (loan.assetType == LibVaipakam.AssetType.ERC20 && !LibLoanCollateral.isBasket(loan)) {
            requireAgreed(LibLoanCollateral.asset(loan), collateralAgreed, loan.collateralLiquidity);
        }
    }

    /// @dev The assets this opening stands on besides its collateral, and
    ///      whether it has a single collateral to compare (a rental has none,
    ///      a basket has its legs).
    function _assets(
        Opening memory o,
        address lendingAsset,
        address prepayAsset,
        LibVaipakam.AssetType assetType,
        bool basket
    ) private pure returns (bool compared) {
        o.lendingAsset = lendingAsset;
        if (assetType != LibVaipakam.AssetType.ERC20) o.prepayAsset = prepayAsset;
        else compared = !basket;
    }
}
