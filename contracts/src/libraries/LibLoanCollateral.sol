// src/libraries/LibLoanCollateral.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibMetricsHooks} from "./LibMetricsHooks.sol";
import {LibFallbackGate} from "./LibFallbackGate.sol";

/**
 * @title  LibLoanCollateral
 * @author Vaipakam Developer Team
 * @notice The ONE reader of a loan's or an offer's collateral (#4537), and
 *         the ONE writer of a stored loan's `collateralAmount` after
 *         origination (#3710, `PositionSaleStateGuardDesign.md` §3.2), of its
 *         `collateralAsset` after origination (#4191, the collateral swap) and
 *         of every basket leg.
 * @dev    **Reads (#4537).** A collateral is either one asset (`Single`) or a
 *         basket of two or three ERC-20 legs (`Basket`), whose single fields
 *         stay empty. A route that reads ONE collateral reads it through
 *         {single} or the field readers ({asset}, {amount}, {assetType},
 *         {tokenId}, {quantity}); each refuses a basket with
 *         {BasketNotSupported}, naming the entry (`msg.sig`) that asked. A
 *         route that is basket-aware reads {legs}, which answers for both
 *         kinds. So a route nobody made basket-aware refuses a basket by
 *         construction, and the first version's basket refusals are exactly
 *         the routes still on the single readers.
 *         `contracts/script/check-collateral-reads.mjs` (pre-deploy step 1d)
 *         refuses a read of a loan's or an offer's collateral fields anywhere
 *         else in src/, keyed on the struct type and the member, never on a
 *         variable's name.
 *
 *         **Writes.** A reduction is value leaving the loan's positions, so
 *         every reduction marks the loan here
 *         ({LibPositionNFT.markLoanValueOut}): its tokens cool down, its state
 *         number goes up and both tokens' metadata is flagged for refresh. An
 *         increase only refreshes the metadata: collateral added makes the
 *         position worth more to a buyer and does not invalidate a price
 *         agreed for it. The same holds leg by leg for a basket.
 *         `contracts/script/check-loan-collateral-writer.mjs` (pre-deploy step
 *         1d) refuses an assignment to a stored loan's collateral fields
 *         anywhere else in src/, origination aside.
 */
library LibLoanCollateral {
    /// @notice #4537 — `route` reads one collateral and the loan or offer
    ///         holds a basket. `route` is the selector of the entry that read
    ///         it (`msg.sig`), so the refusal names the route.
    error BasketNotSupported(bytes4 route);

    /// @notice A step on a named leg was asked of loan `loanId`, which holds
    ///         no basket.
    error NotABasketLoan(uint256 loanId);

    /// @notice `asset` is not one of basket loan `loanId`'s legs.
    error BasketLegNotFound(uint256 loanId, address asset);

    /// @notice #4537 — a basket's legs are malformed: fewer than two or more
    ///         than three, a zero asset, an asset twice, or the lending asset.
    error BasketLegsInvalid();

    /// @notice #4537 — the leg index is past the basket's last leg.
    error BasketLegOutOfRange(uint256 index);

    /// @notice Offer `offerId`'s collateral does not cover the pledge that
    ///         secures loan `loanId`, so it cannot take that loan over
    ///         ({requireTakeoverCovers}).
    error TakeoverPledgeNotCovered(uint256 loanId, uint256 offerId);

    /// @notice #4537 — the one collateral of a single loan or offer.
    struct Single {
        address asset;
        uint256 amount;
        LibVaipakam.AssetType assetType;
        uint256 tokenId;
        uint256 quantity;
    }

    // ─── One pledge against another ──────────────────────────────────────

    /// @notice A handover keeps the loan's pledge: refuses an `offer` whose
    ///         collateral does not cover what secures `loan`. The one rule,
    ///         asked when a takeover offer is posted and again when the
    ///         handover consumes it, against both as they stand then.
    /// @dev    Each kind is measured by its own figure. ERC-20: the same
    ///         asset, and an amount not lower. ERC-1155: the same token id, and
    ///         units not fewer. ERC-721: the same token, which nobody else can
    ///         bring, so a loan secured by one can't be handed over. The amount
    ///         is never read for an NFT, which it does not measure. A rental's
    ///         two sides hold no collateral, so they compare as an amount of
    ///         nothing and pass. Refuses a basket on either side.
    function requireTakeoverCovers(LibVaipakam.Loan storage loan, LibVaipakam.Offer storage offer) internal view {
        _requireSingleLoan(loan.id);
        _requireSingleOffer(offer.id);
        LibVaipakam.AssetType kind = loan.collateralAssetType;
        bool covered = offer.collateralAsset == loan.collateralAsset && offer.collateralAssetType == kind;
        if (kind == LibVaipakam.AssetType.ERC20) {
            covered = covered && offer.collateralAmount >= loan.collateralAmount;
        } else {
            covered = covered && offer.collateralTokenId == loan.collateralTokenId
                && offer.collateralQuantity >= loan.collateralQuantity;
        }
        if (!covered) revert TakeoverPledgeNotCovered(loan.id, offer.id);
    }

    // ─── Reads: a loan ───────────────────────────────────────────────────

    /// @notice Whether `loan` holds a basket.
    function isBasket(LibVaipakam.Loan storage loan) internal view returns (bool) {
        return _loanIsBasket(loan.id);
    }

    /// @notice Whether `loan` holds a basket (a loan read into memory).
    function isBasketMem(LibVaipakam.Loan memory loan) internal view returns (bool) {
        return _loanIsBasket(loan.id);
    }

    /// @notice As {isBasketMem}, for a loan passed as calldata.
    function isBasketCd(LibVaipakam.Loan calldata loan) internal view returns (bool) {
        return _loanIsBasket(loan.id);
    }

    /// @notice `loan`'s one collateral. Refuses a basket.
    function single(LibVaipakam.Loan storage loan) internal view returns (Single memory c) {
        _requireSingleLoan(loan.id);
        c = Single(
            loan.collateralAsset,
            loan.collateralAmount,
            loan.collateralAssetType,
            loan.collateralTokenId,
            loan.collateralQuantity
        );
    }

    /// @notice `loan`'s one collateral asset. Refuses a basket.
    function asset(LibVaipakam.Loan storage loan) internal view returns (address) {
        _requireSingleLoan(loan.id);
        return loan.collateralAsset;
    }

    /// @notice `loan`'s one collateral asset (a loan read into memory). Refuses a basket.
    function assetMem(LibVaipakam.Loan memory loan) internal view returns (address) {
        _requireSingleLoan(loan.id);
        return loan.collateralAsset;
    }

    /// @notice As {assetMem}, for a loan passed as calldata.
    function assetCd(LibVaipakam.Loan calldata loan) internal view returns (address) {
        _requireSingleLoan(loan.id);
        return loan.collateralAsset;
    }

    /// @notice `loan`'s one collateral amount. Refuses a basket.
    function amount(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        _requireSingleLoan(loan.id);
        return loan.collateralAmount;
    }

    /// @notice `loan`'s one collateral amount (a loan read into memory). Refuses a basket.
    function amountMem(LibVaipakam.Loan memory loan) internal view returns (uint256) {
        _requireSingleLoan(loan.id);
        return loan.collateralAmount;
    }

    /// @notice As {amountMem}, for a loan passed as calldata.
    function amountCd(LibVaipakam.Loan calldata loan) internal view returns (uint256) {
        _requireSingleLoan(loan.id);
        return loan.collateralAmount;
    }

    /// @notice `loan`'s one collateral's asset type. Refuses a basket.
    function assetType(LibVaipakam.Loan storage loan) internal view returns (LibVaipakam.AssetType) {
        _requireSingleLoan(loan.id);
        return loan.collateralAssetType;
    }

    /// @notice `loan`'s one collateral's asset type (a loan read into memory). Refuses a basket.
    function assetTypeMem(LibVaipakam.Loan memory loan) internal view returns (LibVaipakam.AssetType) {
        _requireSingleLoan(loan.id);
        return loan.collateralAssetType;
    }

    /// @notice As {assetTypeMem}, for a loan passed as calldata.
    function assetTypeCd(LibVaipakam.Loan calldata loan) internal view returns (LibVaipakam.AssetType) {
        _requireSingleLoan(loan.id);
        return loan.collateralAssetType;
    }

    /// @notice `loan`'s one collateral's token id. Refuses a basket.
    function tokenId(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        _requireSingleLoan(loan.id);
        return loan.collateralTokenId;
    }

    /// @notice `loan`'s one collateral's token id (a loan read into memory). Refuses a basket.
    function tokenIdMem(LibVaipakam.Loan memory loan) internal view returns (uint256) {
        _requireSingleLoan(loan.id);
        return loan.collateralTokenId;
    }

    /// @notice As {tokenIdMem}, for a loan passed as calldata.
    function tokenIdCd(LibVaipakam.Loan calldata loan) internal view returns (uint256) {
        _requireSingleLoan(loan.id);
        return loan.collateralTokenId;
    }

    /// @notice `loan`'s one collateral's ERC-1155 quantity. Refuses a basket.
    function quantity(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        _requireSingleLoan(loan.id);
        return loan.collateralQuantity;
    }

    /// @notice `loan`'s one collateral asset and its type together,
    ///         refusing a basket once.
    function assetAndType(LibVaipakam.Loan storage loan)
        internal
        view
        returns (address asset_, LibVaipakam.AssetType assetType_)
    {
        _requireSingleLoan(loan.id);
        return (loan.collateralAsset, loan.collateralAssetType);
    }

    /// @notice `loan`'s one collateral's amount, token id and ERC-1155
    ///         quantity together, refusing a basket once: the identity a
    ///         carried-over collateral must match exactly.
    function amountTokenQuantity(LibVaipakam.Loan storage loan)
        internal
        view
        returns (uint256 amount_, uint256 tokenId_, uint256 quantity_)
    {
        _requireSingleLoan(loan.id);
        return (loan.collateralAmount, loan.collateralTokenId, loan.collateralQuantity);
    }

    /// @notice `loan`'s one collateral's ERC-1155 quantity (a loan read into memory). Refuses a basket.
    function quantityMem(LibVaipakam.Loan memory loan) internal view returns (uint256) {
        _requireSingleLoan(loan.id);
        return loan.collateralQuantity;
    }

    /// @notice As {quantityMem}, for a loan passed as calldata.
    function quantityCd(LibVaipakam.Loan calldata loan) internal view returns (uint256) {
        _requireSingleLoan(loan.id);
        return loan.collateralQuantity;
    }

    /// @notice Every leg of `loan`'s collateral: a basket's legs, one leg for
    ///         a single ERC-20 collateral (its asset and amount, no caps), and
    ///         none for an NFT collateral (read {single} for the token) or for
    ///         an id no loan has.
    function legs(LibVaipakam.Loan storage loan) internal view returns (LibVaipakam.BasketLeg[] memory out) {
        LibVaipakam.BasketLeg[] storage rec = LibVaipakam.storageSlot().loanBasketLegs[loan.id];
        if (rec.length != 0) return rec;
        // A single ERC-20 collateral is one leg; an NFT collateral is a token,
        // not an amount of an asset, so it is no leg (read {single}).
        // No record (an id nothing holds) has no collateral asset: no leg.
        if (loan.collateralAssetType != LibVaipakam.AssetType.ERC20 || loan.collateralAsset == address(0)) return out;
        out = new LibVaipakam.BasketLeg[](1);
        out[0] = LibVaipakam.BasketLeg(loan.collateralAsset, loan.collateralAmount, 0, 0, 0);
    }

    /// @notice Loan `loanId`'s basket legs as recorded (asset, amount and
    ///         caps), or none for a loan that holds no basket. The read for a
    ///         basket host that needs the record itself, not {legs}' single
    ///         collateral view; it is a copy, so a leg can be changed only
    ///         through this library.
    function basketLegs(uint256 loanId) internal view returns (LibVaipakam.BasketLeg[] memory) {
        return LibVaipakam.storageSlot().loanBasketLegs[loanId];
    }

    /// @notice Offer `offerId`'s basket legs as recorded, or none for an
    ///         offer that names no basket: {basketLegs}' read for an offer.
    ///         A copy, so a leg can be changed only through this library.
    function offerBasketLegs(uint256 offerId) internal view returns (LibVaipakam.BasketLeg[] memory) {
        return LibVaipakam.storageSlot().offerBasketLegs[offerId];
    }

    // ─── Reads: an offer ─────────────────────────────────────────────────

    /// @notice Whether `offer` holds a basket.
    function isBasket(LibVaipakam.Offer storage offer) internal view returns (bool) {
        return _offerIsBasket(offer.id);
    }

    /// @notice Whether `offer` holds a basket (an offer read into memory).
    function isBasketMem(LibVaipakam.Offer memory offer) internal view returns (bool) {
        return _offerIsBasket(offer.id);
    }

    /// @notice As {isBasketMem}, for an offer passed as calldata.
    function isBasketCd(LibVaipakam.Offer calldata offer) internal view returns (bool) {
        return _offerIsBasket(offer.id);
    }

    /// @notice `offer`'s one collateral. Refuses a basket.
    function single(LibVaipakam.Offer storage offer) internal view returns (Single memory c) {
        _requireSingleOffer(offer.id);
        c = Single(
            offer.collateralAsset,
            offer.collateralAmount,
            offer.collateralAssetType,
            offer.collateralTokenId,
            offer.collateralQuantity
        );
    }

    /// @notice `offer`'s one collateral (an offer read into memory). Refuses a basket.
    function singleMem(LibVaipakam.Offer memory offer) internal view returns (Single memory c) {
        _requireSingleOffer(offer.id);
        c = Single(
            offer.collateralAsset,
            offer.collateralAmount,
            offer.collateralAssetType,
            offer.collateralTokenId,
            offer.collateralQuantity
        );
    }

    /// @notice As {singleMem}, for an offer passed as calldata.
    function singleCd(LibVaipakam.Offer calldata offer) internal view returns (Single memory c) {
        _requireSingleOffer(offer.id);
        c = Single(
            offer.collateralAsset,
            offer.collateralAmount,
            offer.collateralAssetType,
            offer.collateralTokenId,
            offer.collateralQuantity
        );
    }

    /// @notice #4537 — `offer`'s single collateral fields as they stand, for
    ///         the one step that copies them onto a new loan record
    ///         ({LoanFacet.initiateLoan}). It does not refuse a basket: a
    ///         basket offer's single fields are empty ({openOfferBasket}
    ///         refuses one whose field is set), so the copy leaves the basket
    ///         loan's single collateral empty, which {openBasket} requires.
    ///         Every other read uses {singleCd} and its siblings.
    function openingFieldsCd(LibVaipakam.Offer calldata offer) internal pure returns (Single memory c) {
        c = Single(
            offer.collateralAsset,
            offer.collateralAmount,
            offer.collateralAssetType,
            offer.collateralTokenId,
            offer.collateralQuantity
        );
    }

    /// @notice `offer`'s one collateral asset. Refuses a basket.
    function asset(LibVaipakam.Offer storage offer) internal view returns (address) {
        _requireSingleOffer(offer.id);
        return offer.collateralAsset;
    }

    /// @notice `offer`'s one collateral asset (an offer read into memory). Refuses a basket.
    function assetMem(LibVaipakam.Offer memory offer) internal view returns (address) {
        _requireSingleOffer(offer.id);
        return offer.collateralAsset;
    }

    /// @notice As {assetMem}, for an offer passed as calldata.
    function assetCd(LibVaipakam.Offer calldata offer) internal view returns (address) {
        _requireSingleOffer(offer.id);
        return offer.collateralAsset;
    }

    /// @notice `offer`'s one collateral amount. Refuses a basket.
    function amount(LibVaipakam.Offer storage offer) internal view returns (uint256) {
        _requireSingleOffer(offer.id);
        return offer.collateralAmount;
    }

    /// @notice `offer`'s one collateral amount (an offer read into memory). Refuses a basket.
    function amountMem(LibVaipakam.Offer memory offer) internal view returns (uint256) {
        _requireSingleOffer(offer.id);
        return offer.collateralAmount;
    }

    /// @notice As {amountMem}, for an offer passed as calldata.
    function amountCd(LibVaipakam.Offer calldata offer) internal view returns (uint256) {
        _requireSingleOffer(offer.id);
        return offer.collateralAmount;
    }

    /// @notice `offer`'s one collateral's asset type. Refuses a basket.
    function assetType(LibVaipakam.Offer storage offer) internal view returns (LibVaipakam.AssetType) {
        _requireSingleOffer(offer.id);
        return offer.collateralAssetType;
    }

    /// @notice `offer`'s one collateral's asset type (an offer read into memory). Refuses a basket.
    function assetTypeMem(LibVaipakam.Offer memory offer) internal view returns (LibVaipakam.AssetType) {
        _requireSingleOffer(offer.id);
        return offer.collateralAssetType;
    }

    /// @notice As {assetTypeMem}, for an offer passed as calldata.
    function assetTypeCd(LibVaipakam.Offer calldata offer) internal view returns (LibVaipakam.AssetType) {
        _requireSingleOffer(offer.id);
        return offer.collateralAssetType;
    }

    /// @notice `offer`'s one collateral's token id. Refuses a basket.
    function tokenId(LibVaipakam.Offer storage offer) internal view returns (uint256) {
        _requireSingleOffer(offer.id);
        return offer.collateralTokenId;
    }

    /// @notice `offer`'s one collateral's token id (an offer read into memory). Refuses a basket.
    function tokenIdMem(LibVaipakam.Offer memory offer) internal view returns (uint256) {
        _requireSingleOffer(offer.id);
        return offer.collateralTokenId;
    }

    /// @notice As {tokenIdMem}, for an offer passed as calldata.
    function tokenIdCd(LibVaipakam.Offer calldata offer) internal view returns (uint256) {
        _requireSingleOffer(offer.id);
        return offer.collateralTokenId;
    }

    /// @notice `offer`'s one collateral's ERC-1155 quantity. Refuses a basket.
    function quantity(LibVaipakam.Offer storage offer) internal view returns (uint256) {
        _requireSingleOffer(offer.id);
        return offer.collateralQuantity;
    }

    /// @notice `offer`'s one collateral's ERC-1155 quantity (an offer read into memory). Refuses a basket.
    function quantityMem(LibVaipakam.Offer memory offer) internal view returns (uint256) {
        _requireSingleOffer(offer.id);
        return offer.collateralQuantity;
    }

    /// @notice As {quantityMem}, for an offer passed as calldata.
    function quantityCd(LibVaipakam.Offer calldata offer) internal view returns (uint256) {
        _requireSingleOffer(offer.id);
        return offer.collateralQuantity;
    }

    /// @notice Every leg of `offer`'s collateral: a basket's legs (a
    ///         borrower's legs or a lender's accepted assets), one leg for a
    ///         single ERC-20 collateral, and none for an NFT collateral or for
    ///         an id no offer has.
    function legs(LibVaipakam.Offer storage offer) internal view returns (LibVaipakam.BasketLeg[] memory out) {
        LibVaipakam.BasketLeg[] storage rec = LibVaipakam.storageSlot().offerBasketLegs[offer.id];
        if (rec.length != 0) return rec;
        // A single ERC-20 collateral is one leg; an NFT collateral is a token,
        // not an amount of an asset, so it is no leg (read {single}).
        // No record (an id nothing holds) has no collateral asset: no leg.
        if (offer.collateralAssetType != LibVaipakam.AssetType.ERC20 || offer.collateralAsset == address(0)) return out;
        out = new LibVaipakam.BasketLeg[](1);
        out[0] = LibVaipakam.BasketLeg(offer.collateralAsset, offer.collateralAmount, 0, 0, 0);
    }

    // ─── Reads: the pair index key ───────────────────────────────────────

    /// @notice #4537 — the collateral asset a loan is listed under in the
    ///         per-pair indexes: its one collateral asset, or the zero
    ///         address for a basket, so every basket loan of a lending asset
    ///         is listed together. Only the pair indexes read this; a value
    ///         read refuses a basket ({asset}). The field is the key as it
    ///         stands: {openBasket} and {openOfferBasket} refuse a record
    ///         whose single collateral field is set, so a basket's is empty.
    function pairKeyAsset(LibVaipakam.Loan storage loan) internal view returns (address) {
        return loan.collateralAsset;
    }

    /// @notice As {pairKeyAsset}, for an offer.
    function pairKeyAsset(LibVaipakam.Offer storage offer) internal view returns (address) {
        return offer.collateralAsset;
    }

    // ─── Writes: a single loan ───────────────────────────────────────────

    /// @notice Lower `loan`'s collateral by `amount_` and mark the loan.
    ///         Refuses a basket (use {reduceLeg}).
    function reduce(LibVaipakam.Loan storage loan, uint256 amount_) internal {
        _requireSingleLoan(loan.id);
        loan.collateralAmount -= amount_;
        LibPositionNFT.markLoanValueOut(loan.id);
    }

    /// @notice Raise `loan`'s collateral by `amount_` and refresh its tokens'
    ///         metadata. No mark: nothing left the position. A failed-sale
    ///         record ends here when this makes the loan well again (#3538,
    ///         `LibFallbackGate.endIfRecovered`). Refuses a basket (use
    ///         {addToLeg}).
    function add(LibVaipakam.Loan storage loan, uint256 amount_) internal {
        _requireSingleLoan(loan.id);
        loan.collateralAmount += amount_;
        LibPositionNFT.refreshLoan(loan.id);
        LibFallbackGate.endIfRecovered(loan.id);
    }

    /// @notice Set `loan`'s collateral to `amount_`: marked when that is lower
    ///         than it was, refreshed otherwise. Refuses a basket.
    function set(LibVaipakam.Loan storage loan, uint256 amount_) internal {
        _requireSingleLoan(loan.id);
        uint256 old = loan.collateralAmount;
        loan.collateralAmount = amount_;
        if (amount_ < old) LibPositionNFT.markLoanValueOut(loan.id);
        else if (amount_ != old) LibPositionNFT.refreshLoan(loan.id);
    }

    /// @notice #4191 — replace `loan`'s collateral with `amount_` of
    ///         `newAsset` (a whole collateral swap) and mark the loan: the
    ///         collateral it was priced on left the position. The pair-keyed
    ///         records move to the new pair in the same step. Refuses a basket.
    /// @return oldAsset The collateral asset the loan held before.
    function replaceAsset(LibVaipakam.Loan storage loan, address newAsset, uint256 amount_)
        internal
        returns (address oldAsset)
    {
        _requireSingleLoan(loan.id);
        oldAsset = loan.collateralAsset;
        loan.collateralAsset = newAsset;
        loan.collateralAmount = amount_;
        LibPositionNFT.markLoanValueOut(loan.id);
        LibMetricsHooks.onCollateralAssetChanged(loan, oldAsset);
    }

    // ─── Writes: a basket ────────────────────────────────────────────────

    /// @notice #4537 — record `legs_` as `loan`'s basket at origination. The
    ///         single fields stay empty. Only loan creation calls it, before
    ///         the loan's position tokens exist, so nothing is marked.
    function openBasket(
        LibVaipakam.Loan storage loan,
        LibVaipakam.BasketLeg[] memory legs_,
        address lendingAsset
    ) internal {
        requireBasketShape(legs_, lendingAsset);
        // The single collateral field stays empty on a basket, so
        // {pairKeyAsset} reads it with no leg-record lookup.
        if (loan.collateralAsset != address(0)) revert BasketLegsInvalid();
        LibVaipakam.BasketLeg[] storage rec = LibVaipakam.storageSlot().loanBasketLegs[loan.id];
        if (rec.length != 0) revert BasketLegsInvalid();
        for (uint256 i; i < legs_.length; ++i) rec.push(legs_[i]);
    }

    /// @notice #4537 — record `legs_` as `offer`'s basket at creation (a
    ///         borrower's legs or a lender's accepted assets).
    function openOfferBasket(
        LibVaipakam.Offer storage offer,
        LibVaipakam.BasketLeg[] memory legs_,
        address lendingAsset
    ) internal {
        requireBasketShape(legs_, lendingAsset);
        if (offer.collateralAsset != address(0)) revert BasketLegsInvalid();
        LibVaipakam.BasketLeg[] storage rec = LibVaipakam.storageSlot().offerBasketLegs[offer.id];
        if (rec.length != 0) revert BasketLegsInvalid();
        for (uint256 i; i < legs_.length; ++i) rec.push(legs_[i]);
    }

    /// @notice #4537 — lower leg `index` of `loan`'s basket by `amount_` and
    ///         mark the loan, as {reduce} does for a single loan.
    function reduceLeg(LibVaipakam.Loan storage loan, uint256 index, uint256 amount_) internal {
        _leg(loan, index).amount -= amount_;
        LibPositionNFT.markLoanValueOut(loan.id);
    }

    /// @notice #4537 — raise leg `index` of `loan`'s basket by `amount_` and
    ///         refresh its tokens' metadata, as {add} does for a single loan.
    function addToLeg(LibVaipakam.Loan storage loan, uint256 index, uint256 amount_) internal {
        _leg(loan, index).amount += amount_;
        LibPositionNFT.refreshLoan(loan.id);
        LibFallbackGate.endIfRecovered(loan.id);
    }

    /// @notice #4537 A4 — the index of `asset` among `loan`'s basket legs;
    ///         `found` false when no leg holds it (and on a single-asset loan).
    function legIndexOf(LibVaipakam.Loan storage loan, address asset_)
        internal
        view
        returns (bool found, uint256 index)
    {
        LibVaipakam.BasketLeg[] storage rec = LibVaipakam.storageSlot().loanBasketLegs[loan.id];
        for (uint256 i; i < rec.length; ++i) {
            if (rec[i].asset == asset_) return (true, i);
        }
    }

    /// @notice Every asset `loan`'s collateral is made of, in leg order: one
    ///         for a single collateral of any kind (an NFT included), each leg
    ///         for a basket. For a rule that asks the same question of every
    ///         collateral asset (a pause, a party's risk access).
    function assets(LibVaipakam.Loan storage loan) internal view returns (address[] memory out) {
        LibVaipakam.BasketLeg[] storage rec = LibVaipakam.storageSlot().loanBasketLegs[loan.id];
        uint256 n = rec.length;
        if (n == 0) {
            out = new address[](1);
            out[0] = loan.collateralAsset;
            return out;
        }
        out = new address[](n);
        for (uint256 i; i < n; ++i) out[i] = rec[i].asset;
    }

    /// @notice #4537 — the index of `asset_` among basket loan `loan`'s legs;
    ///         refuses a loan that holds no basket and an asset that is not
    ///         one of its legs. The check every step on a named leg opens with.
    function requireLeg(LibVaipakam.Loan storage loan, address asset_) internal view returns (uint256 index) {
        if (!isBasket(loan)) revert NotABasketLoan(loan.id);
        bool found;
        (found, index) = legIndexOf(loan, asset_);
        if (!found) revert BasketLegNotFound(loan.id, asset_);
    }

    /// @notice #4537 — the structural rule for a basket's legs: two or three,
    ///         each a non-zero asset, no asset twice, none the lending asset.
    ///         Pricing, tier and asset-pause checks are the opening's.
    function requireBasketShape(LibVaipakam.BasketLeg[] memory legs_, address lendingAsset) internal pure {
        uint256 n = legs_.length;
        if (n < LibVaipakam.BASKET_MIN_LEGS || n > LibVaipakam.BASKET_MAX_LEGS) revert BasketLegsInvalid();
        for (uint256 i; i < n; ++i) {
            address a = legs_[i].asset;
            if (a == address(0) || a == lendingAsset) revert BasketLegsInvalid();
            for (uint256 j; j < i; ++j) {
                if (legs_[j].asset == a) revert BasketLegsInvalid();
            }
        }
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev A loan or offer holds a basket exactly when its leg record is
    ///      not empty: the record IS the kind, so no separate field can
    ///      disagree with it. Id 0 (an offer built in the call) has none.
    function _loanIsBasket(uint256 loanId) private view returns (bool) {
        return LibVaipakam.storageSlot().loanBasketLegs[loanId].length != 0;
    }

    function _offerIsBasket(uint256 offerId) private view returns (bool) {
        return LibVaipakam.storageSlot().offerBasketLegs[offerId].length != 0;
    }

    function _requireSingleLoan(uint256 loanId) private view {
        if (_loanIsBasket(loanId)) revert BasketNotSupported(msg.sig);
    }

    function _requireSingleOffer(uint256 offerId) private view {
        if (_offerIsBasket(offerId)) revert BasketNotSupported(msg.sig);
    }

    function _leg(LibVaipakam.Loan storage loan, uint256 index)
        private
        view
        returns (LibVaipakam.BasketLeg storage)
    {
        LibVaipakam.BasketLeg[] storage rec = LibVaipakam.storageSlot().loanBasketLegs[loan.id];
        if (rec.length == 0) revert BasketNotSupported(msg.sig);
        if (index >= rec.length) revert BasketLegOutOfRange(index);
        return rec[index];
    }
}
