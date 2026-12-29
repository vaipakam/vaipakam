// src/libraries/LibCompliance.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {ProfileFacet} from "../facets/ProfileFacet.sol";
import {NumeraireValueFacet} from "../facets/NumeraireValueFacet.sol";

/// @title LibCompliance
/// @notice Shared country-sanctions + KYC gating and the one KYC value rule
///         (#3044): {offerValueNumeraire} for a loan opening from an offer,
///         {loanValueNumeraire} for a live loan.
/// @dev Calls execute against the diamond via `address diamond`, so cross-facet
///      routing goes through the EIP-2535 fallback just like direct facet code.
///      Values come from `NumeraireValueFacet` (#2419), which prices through
///      `OracleFacet.getAssetPrice`: numeraire-quoted truth (USD by
///      post-deploy default; whatever governance has rotated to otherwise),
///      see Numeraire generalization (b1).
library LibCompliance {
    /// @notice #3744 — the KYC rule for opening a loan from an offer, one
    ///         rule for the accept and every preview: the offer's creator
    ///         (the funding vault), the holder of its position token (who
    ///         owns the loan side it creates) and the counterparty all clear
    ///         the tier at `valueNumeraire`. A holder equal to the creator is
    ///         checked once. Calls the Diamond's own `meetsKYCRequirement`,
    ///         which passes every address while enforcement is off.
    function offerPartiesMeetKYC(address creator, address holder, address counterparty, uint256 valueNumeraire)
        internal
        view
        returns (bool)
    {
        ProfileFacet p = ProfileFacet(address(this));
        return p.meetsKYCRequirement(creator, valueNumeraire) && p.meetsKYCRequirement(counterparty, valueNumeraire)
            && (holder == creator || p.meetsKYCRequirement(holder, valueNumeraire));
    }

    /// @notice Refuses a party stepping into a live loan when the two
    ///         parties' countries may not trade, or when either falls short
    ///         of the KYC tier for the loan's value ({loanValueNumeraire}).
    ///         Both checks pass everyone on the retail deploy.
    function enforceCountryAndKyc(
        address diamond,
        address newParty,
        address existingParty,
        LibVaipakam.Loan storage loan
    ) internal view {
        string memory newCountry = ProfileFacet(diamond).getUserCountry(newParty);
        string memory existingCountry = ProfileFacet(diamond).getUserCountry(existingParty);
        if (
            keccak256(abi.encodePacked(newCountry)) !=
            keccak256(abi.encodePacked(existingCountry))
        ) {
            if (!LibVaipakam.canTradeBetween(newCountry, existingCountry)) {
                revert IVaipakamErrors.CountriesNotCompatible();
            }
        }

        uint256 valueNumeraire = loanValueNumeraire(diamond, loan);
        if (
            !ProfileFacet(diamond).meetsKYCRequirement(newParty, valueNumeraire) ||
            !ProfileFacet(diamond).meetsKYCRequirement(existingParty, valueNumeraire)
        ) {
            revert IVaipakamErrors.KYCRequired();
        }
    }

    /// @notice #3044 — the KYC value of a loan about to open from an offer,
    ///         the one rule the accept, the match and every preview use. For
    ///         an ERC-20 loan it is the liquid value of the principal; for an
    ///         NFT rental it is the whole term's rent, the daily rate times
    ///         the duration in the prepay asset (the specification's "total
    ///         rental value"), since the rented NFT itself is worth 0. The
    ///         liquid value of the collateral is added in both cases (a rental
    ///         carries none since #2949).
    /// @param lendingAmount The loan's principal, or a rental's daily rate.
    function offerValueNumeraire(
        address diamond,
        LibVaipakam.AssetType assetType,
        address lendingAsset,
        address prepayAsset,
        uint256 lendingAmount,
        uint256 durationDays,
        address collateralAsset,
        uint256 collateralAmount
    ) internal view returns (uint256) {
        return assetType == LibVaipakam.AssetType.ERC20
            ? calculateValueNumeraire(diamond, lendingAsset, lendingAmount, collateralAsset, collateralAmount)
            : calculateValueNumeraire(diamond, prepayAsset, lendingAmount * durationDays, collateralAsset, collateralAmount);
    }

    /// @notice #3044 — the KYC value of a live loan, the same rule as
    ///         {offerValueNumeraire} read from the loan: an ERC-20 loan's
    ///         liquid principal plus its liquid collateral as they stand now,
    ///         and an NFT rental's prepaid rent (the daily rate times the
    ///         duration, recorded at the opening) plus its liquid collateral.
    ///         Every check on a live loan uses it: a party stepping in by
    ///         sale, takeover or handover, and the time-based default.
    ///         #4537 — hosted on `NumeraireValueFacet`, which counts every leg
    ///         of a basket, so no caller carries the sum.
    function loanValueNumeraire(address diamond, LibVaipakam.Loan storage loan) internal view returns (uint256) {
        return NumeraireValueFacet(diamond).getLiquidLoanValue(loan.id);
    }

    /// @notice Whether `loan` may be closed by a time-based default as far as
    ///         the KYC tiers go: the one rule the default applies, for one
    ///         collateral asset, a basket and a rental alike, and
    ///         {DefaultedFacet.defaultKycAdmission} reports (#2083).
    /// @dev    The holder of the lender position's token, who is owed the
    ///         proceeds, must clear the tier for the loan's value
    ///         ({loanValueNumeraire}). A loan worth 0 always passes. Whoever
    ///         sends the default is not asked. Passes everyone while KYC
    ///         enforcement is off, as on the retail deploy.
    /// @param loan The live loan.
    /// @return True when the default may go ahead.
    function mayDefault(LibVaipakam.Loan storage loan) internal view returns (bool) {
        uint256 valueNumeraire = loanValueNumeraire(address(this), loan);
        return valueNumeraire == 0
            || ProfileFacet(address(this)).meetsKYCRequirement(LibPositionNFT.ownerOf(loan.lenderTokenId), valueNumeraire);
    }

    /// @notice Numeraire value, 1e18-scaled, of a principal and a collateral
    ///         amount, counting liquid legs only — the figure the KYC tiers
    ///         are compared against. Reach it through {offerValueNumeraire}
    ///         or {loanValueNumeraire}, which pick the leg a rental is valued
    ///         by.
    /// @dev    #2419 — each leg goes through the one shared valuation rule
    ///         ({NumeraireValueFacet.getLiquidNumeraireValue}): an illiquid
    ///         leg is worth 0 (an asset with no price, a zero price or an
    ///         unreadable `decimals()` is not classified liquid), and a
    ///         liquid one is valued at full precision and rounded down.
    function calculateValueNumeraire(
        address diamond,
        address principalAsset,
        uint256 principalAmount,
        address collateralAsset,
        uint256 collateralAmount
    ) private view returns (uint256 valueNumeraire) {
        valueNumeraire =
            NumeraireValueFacet(diamond).getLiquidNumeraireValue(principalAsset, principalAmount) +
            NumeraireValueFacet(diamond).getLiquidNumeraireValue(collateralAsset, collateralAmount);
    }
}
