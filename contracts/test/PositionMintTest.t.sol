// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {EarlyWithdrawalDirectFacet} from "../src/facets/EarlyWithdrawalDirectFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestRefuse, RefusingReceiver} from "./helpers/RefusingReceiver.sol";

/**
 * @title  PositionMintTest
 * @notice A position token is minted without asking its receiver, on every
 *         route: a party that refuses ERC-721s stops nobody's step, holds its
 *         position and claims from it like any holder. The listed sale, the
 *         takeover, the slices of a sold offer, a signed offer and a slot fill
 *         are proven with their own suites' set-up (EarlyWithdrawalFacetTest,
 *         InstantTakeoverTest, OfferFillHolderTest, SignedOfferBookTest,
 *         AggregatorAdapterTest).
 */
contract PositionMintTest is SetupTest {
    uint256 internal constant PLEDGED = 5000 ether;
    uint256 internal constant PRINCIPAL = 1000 ether;

    function setUp() public {
        setupHelper();
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1_000 * 1e8, 8);
    }

    function _params(LibVaipakam.OfferType t, uint256 amountMax, uint256 rateMax)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: t,
            lendingAsset: mockERC20,
            amount: PRINCIPAL,
            interestRateBps: 500,
            collateralAsset: mockCollateralERC20,
            collateralAmount: PLEDGED,
            durationDays: 90,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            creatorRiskAndTermsConsent: true,
            prepayAsset: mockERC20,
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: true,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: amountMax,
            interestRateBpsMax: rateMax,
            collateralAmountMax: PLEDGED,
            periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
            expiresAt: 0,
            fillMode: LibVaipakam.FillMode.Partial,
            refinanceTargetLoanId: 0,
            useFullTermInterest: false,
            linkKind: 0,
            linkMarginBps: 0,
            rateFarFromAverageAcknowledged: false,
            minLiquidationLtvBps: 0,
            maxLiqDiscountBps: 10_000,
            dueBy: 0
        });
    }

    function _lenderOffer() internal returns (uint256 offerId) {
        vm.prank(lender);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Lender, PRINCIPAL, 500),
            type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), offerId);
    }

    function _positions() internal view returns (IERC721) {
        return IERC721(VaipakamNFTFacet(address(diamond)).positionNFT());
    }

    function _loan(uint256 loanId) internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId);
    }

    // ─── One refusing receiver per route ─────────────────────────────────

    function test_posting_mintsToAMakerThatRefuses() public {
        LibTestRefuse.refuse(lender);
        uint256 offerId = _lenderOffer();
        uint256 tokenId = OfferCancelFacet(address(diamond)).getOffer(offerId).positionTokenId;
        assertEq(_positions().ownerOf(tokenId), lender);
    }

    function test_accepting_mintsToATakerThatRefuses() public {
        uint256 offerId = _lenderOffer();
        LibTestRefuse.refuse(borrower);
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
        assertEq(_positions().ownerOf(_loan(loanId).borrowerTokenId), borrower);
    }

    function test_matching_mintsToMakersThatRefuse() public {
        vm.prank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        uint256 lenderOfferId = _lenderOffer();
        vm.prank(borrower);
        uint256 borrowerOfferId = LibTestOfferPost.poster().createOffer(
            address(diamond), _params(LibVaipakam.OfferType.Borrower, PRINCIPAL, 500), type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), borrowerOfferId);
        LibTestRefuse.refuse(lender);
        LibTestRefuse.refuse(borrower);
        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, borrowerOfferId);
        assertEq(_positions().ownerOf(_loan(loanId).lenderTokenId), lender);
        assertEq(_positions().ownerOf(_loan(loanId).borrowerTokenId), borrower);
    }

    function test_directSale_mintsToABuyerThatRefuses() public {
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, _lenderOffer());
        address buyer = _provisionFundedActor("mint-buyer", mockERC20, PRINCIPAL * 2);
        vm.prank(buyer);
        uint256 buyOfferId = LibTestOfferPost.poster().createOffer(
            address(diamond), _params(LibVaipakam.OfferType.Lender, PRINCIPAL, 500), type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), buyOfferId);
        LibTestRefuse.refuse(buyer);
        vm.prank(lender);
        EarlyWithdrawalDirectFacet(address(diamond)).sellLoanViaBuyOffer(
            loanId, buyOfferId, 0, type(uint256).max, type(uint64).max
        );
        assertEq(_positions().ownerOf(_loan(loanId).lenderTokenId), buyer);
    }

    function test_handover_mintsToABorrowerThatRefuses() public {
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, _lenderOffer());
        address incoming = _handOver(loanId, true);
        assertEq(_positions().ownerOf(_loan(loanId).borrowerTokenId), incoming);
    }

    /// @notice A payout frozen under the outgoing borrower's name does
    ///         not follow the loan to the borrower who takes it over, once the
    ///         outgoing one has read clean.
    function test_handover_endsTheOutgoingBorrowersFreeze() public {
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, _lenderOffer());
        MockSanctionsList list = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        TestMutatorFacet(address(diamond)).setSanctionsFrozenClaimant(loanId, false, borrower);
        _handOver(loanId, false);
        assertEq(ClaimViewFacet(address(diamond)).getFrozenClaimant(loanId, false), address(0));
    }

    /// @dev `borrower` hands the loan over to a new borrower.
    function _handOver(uint256 loanId, bool refuses) internal returns (address incoming) {
        incoming = _provisionFundedActor("mint-incoming", mockCollateralERC20, PLEDGED * 2);
        vm.prank(incoming);
        uint256 offerId = LibTestOfferPost.poster().createTakeoverOffer(
            address(diamond), loanId, _params(LibVaipakam.OfferType.Borrower, PRINCIPAL, 500), type(uint64).max
        );
        // Backdated rather than waited: the incoming offer must end by the
        // loan's maturity, so the clock must not move.
        LibTestTiming.backdateTerms(address(diamond), offerId);
        if (refuses) LibTestRefuse.refuse(incoming);
        ERC20Mock(mockERC20).mint(borrower, PRINCIPAL);
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(loanId, offerId, type(uint64).max);
    }

    // ─── What such a holder has ──────────────────────────────────────────

    /// @dev It claims with its own call and is paid into its vault; only a
    ///      transfer that asks the receiver refuses it.
    function test_aHolderThatRefuses_claimsIntoItsVault() public {
        LibTestRefuse.refuse(lender);
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, _lenderOffer());
        ERC20Mock(mockERC20).mint(borrower, PRINCIPAL);
        vm.startPrank(borrower);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        LibVaipakam.Loan memory loan = _loan(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Repaid));
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertGe(ERC20(mockERC20).balanceOf(vault), PRINCIPAL, "paid into its vault");
    }

    function test_aHoldersSafeTransfer_stillAsksTheReceiver() public {
        uint256 offerId = _lenderOffer();
        uint256 tokenId = OfferCancelFacet(address(diamond)).getOffer(offerId).positionTokenId;
        address refusing = makeAddr("refusing");
        LibTestRefuse.refuse(refusing);
        IERC721 positions = _positions();
        vm.prank(lender);
        vm.expectRevert(RefusingReceiver.Refused.selector);
        positions.safeTransferFrom(lender, refusing, tokenId);
    }
}
