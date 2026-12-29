// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibCarried} from "../src/libraries/LibCarried.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferAcceptFeeFacet} from "../src/facets/OfferAcceptFeeFacet.sol";
import {OfferBookFacet} from "../src/facets/OfferBookFacet.sol";
import {CadenceAdmissionFacet} from "../src/facets/CadenceAdmissionFacet.sol";
import {RateLinkFacet} from "../src/facets/RateLinkFacet.sol";
import {FeeEntitlementFacet} from "../src/facets/FeeEntitlementFacet.sol";
import {LoanOpenRecordFacet} from "../src/facets/LoanOpenRecordFacet.sol";

/**
 * @title  CarriedEntriesDiamondOnlyTest
 * @notice #3851 — every entry point that takes a value carried while a loan
 *         is agreed (a `LibCarried` struct or the offer itself) refuses any
 *         caller but the Diamond. Each step trusts the figures it is handed,
 *         so an outside caller reaching one could open a loan, record an
 *         offer or settle a fee on figures no rule checked.
 * @dev    The pre-deploy check `check-carried-entries.mjs` holds the same
 *         rule from the syntax tree for every such entry; these tests show
 *         each refusal at run time. The figures passed are plausible, not
 *         empty, so a refusal cannot be an incidental one: each call is made
 *         by an outside wallet and by the test contract itself (a contract
 *         is not the Diamond either).
 */
contract CarriedEntriesDiamondOnlyTest is SetupTest {
    address internal outsider = makeAddr("outsider");

    function setUp() public {
        setupHelper();
    }

    function _offer() internal view returns (LibVaipakam.Offer memory o) {
        o.id = 1;
        o.creator = lender;
        o.offerType = LibVaipakam.OfferType.Lender;
        o.lendingAsset = mockERC20;
        o.collateralAsset = mockCollateralERC20;
        o.amount = 1000 ether;
        o.amountMax = 1000 ether;
        o.interestRateBps = 500;
        o.collateralAmount = 1800 ether;
        o.durationDays = 30;
        o.creatorRiskAndTermsConsent = true;
    }

    function _matchFill() internal view returns (LibCarried.Fill memory f) {
        f.isMatch = true;
        f.amount = 1000 ether;
        f.rateBps = 500;
        f.collateralAmount = 1800 ether;
        f.counterparty = lender;
        f.matcher = outsider;
    }

    function _expectRefused() internal {
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
    }

    function test_initiateLoan_refusesAnyCallerButTheDiamond() public {
        LibVaipakam.Offer memory o = _offer();
        LibCarried.Fill memory f = _matchFill();
        vm.prank(outsider);
        _expectRefused();
        LoanFacet(address(diamond)).initiateLoan(o, borrower, true, f);
        _expectRefused();
        LoanFacet(address(diamond)).initiateLoan(o, borrower, true, f);
    }

    function test_acceptOfferInternal_refusesAnyCallerButTheDiamond() public {
        LibVaipakam.Offer memory o = _offer();
        LibCarried.Fill memory f = _matchFill();
        vm.prank(outsider);
        _expectRefused();
        OfferAcceptFacet(address(diamond)).acceptOfferInternal(o, true, f);
        _expectRefused();
        OfferAcceptFacet(address(diamond)).acceptOfferInternal(o, true, f);
    }

    function test_acceptStoredInternal_refusesAnyCallerButTheDiamond() public {
        LibCarried.Fill memory f = _matchFill();
        vm.prank(outsider);
        _expectRefused();
        OfferAcceptFacet(address(diamond)).acceptStoredInternal(1, true, f);
        _expectRefused();
        OfferAcceptFacet(address(diamond)).acceptStoredInternal(1, true, f);
    }

    function test_chargeFullTariff_refusesAnyCallerButTheDiamond() public {
        LibCarried.TariffTerms memory t;
        vm.prank(outsider);
        _expectRefused();
        FeeEntitlementFacet(address(diamond)).chargeFullTariff(t, 1, borrower, lender, 1);
        _expectRefused();
        FeeEntitlementFacet(address(diamond)).chargeFullTariff(t, 1, borrower, lender, 1);
    }

    function test_recordLoanOpened_refusesAnyCallerButTheDiamond() public {
        LibCarried.OpenRecord memory r;
        vm.prank(outsider);
        _expectRefused();
        LoanOpenRecordFacet(address(diamond)).recordLoanOpened(1, r);
        _expectRefused();
        LoanOpenRecordFacet(address(diamond)).recordLoanOpened(1, r);
    }

    function test_recordOpeningFees_refusesAnyCallerButTheDiamond() public {
        vm.prank(outsider);
        _expectRefused();
        LoanOpenRecordFacet(address(diamond)).recordOpeningFees(1, true);
        _expectRefused();
        LoanOpenRecordFacet(address(diamond)).recordOpeningFees(1, true);
    }

    function test_recordOffer_refusesAnyCallerButTheDiamond() public {
        LibVaipakam.Offer memory o = _offer();
        vm.prank(outsider);
        _expectRefused();
        OfferBookFacet(address(diamond)).recordOffer(lender, o);
        _expectRefused();
        OfferBookFacet(address(diamond)).recordOffer(lender, o);
    }

    function test_chargeBorrowerLifAndDeliver_refusesAnyCallerButTheDiamond() public {
        LibCarried.FeeOfferTerms memory t = LibCarried.FeeOfferTerms({
            offerId: 1,
            isLenderOffer: true,
            creatorMaxCStar: 0,
            durationDays: 30,
            integrator: address(0),
            isRefinanceAccept: false,
            creatorFull: false,
            lenderParty: lender,
            borrowerFunder: address(0)
        });
        vm.prank(outsider);
        _expectRefused();
        OfferAcceptFeeFacet(address(diamond)).chargeBorrowerLifAndDeliver(
            t, mockERC20, lender, borrower, 1000 ether, true, outsider
        );
        _expectRefused();
        OfferAcceptFeeFacet(address(diamond)).chargeBorrowerLifAndDeliver(
            t, mockERC20, lender, borrower, 1000 ether, true, outsider
        );
    }

    function test_originationRate_refusesAnyCallerButTheDiamond() public {
        LibCarried.RateTerms memory t = LibCarried.RateTerms({
            isMatch: false,
            rateFromLink: false,
            isSaleVehicle: false,
            assetType: LibVaipakam.AssetType.ERC20,
            isLender: true,
            lendingAsset: mockERC20,
            durationDays: 30,
            linkKind: 0,
            linkMarginBps: 0,
            interestRateBps: 500,
            interestRateBpsMax: 0
        });
        vm.prank(outsider);
        _expectRefused();
        RateLinkFacet(address(diamond)).originationRate(500, t);
        _expectRefused();
        RateLinkFacet(address(diamond)).originationRate(500, t);
    }

    function test_requireOriginationCadenceAdmitted_refusesAnyCallerButTheDiamond() public {
        LibCarried.CadenceTerms memory t = LibCarried.CadenceTerms({
            lendingAsset: mockERC20,
            assetType: LibVaipakam.AssetType.ERC20,
            collateralAsset: mockCollateralERC20,
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            durationDays: 30,
            cadence: LibVaipakam.PeriodicInterestCadence.None,
            principal: 1000 ether
        });
        vm.prank(outsider);
        _expectRefused();
        CadenceAdmissionFacet(address(diamond)).requireOriginationCadenceAdmitted(t);
        _expectRefused();
        CadenceAdmissionFacet(address(diamond)).requireOriginationCadenceAdmitted(t);
    }
}
