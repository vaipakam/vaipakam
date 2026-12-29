// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "../SetupTest.t.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibTiming} from "../../src/libraries/LibTiming.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {LibAcceptTerms} from "../../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "./LibAcceptTestSigner.sol";
import {LibTestOfferPost} from "./TestOfferPoster.sol";

/// @title  PlainOfferFixture
/// @notice One plain lender offer and one plain borrower request that fit
///         each other, and signed terms for the first, for the suites about
///         WHEN an offer can be filled.
abstract contract PlainOfferFixture is SetupTest {
    uint256 internal constant AGE = LibTiming.DEFAULT_MIN_TERMS_AGE_SEC;

    function setUp() public virtual {
        setupHelper();
        deal(mockERC20, lender, 1_000_000 ether);
        deal(mockERC20, borrower, 1_000_000 ether);
        deal(mockCollateralERC20, lender, 1_000_000 ether);
        deal(mockCollateralERC20, borrower, 1_000_000 ether);
        vm.prank(lender);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(lender);
        ERC20Mock(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        ERC20Mock(mockCollateralERC20).approve(address(diamond), type(uint256).max);
    }

    /// Build a minimal lender ERC-20 offer with the supplied expiresAt.
    /// All other fields stay at conservative defaults so the legacy
    /// HF >= 1.5e18 admission rule passes (single-value, 1000 principal
    /// against 5000 collateral).
    function _buildLenderParams(uint64 expiresAt)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: LibVaipakam.OfferType.Lender,
            lendingAsset: mockERC20,
            amount: 1000 ether,
            interestRateBps: 500,
            collateralAsset: mockCollateralERC20,
            collateralAmount: 5000 ether,
            durationDays: 30,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            creatorRiskAndTermsConsent: true,
            prepayAsset: address(0),
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: false,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: 1000 ether,
            interestRateBpsMax: 500,
            collateralAmountMax: 5000 ether,
            periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
            expiresAt: expiresAt,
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

    /// Mirror of `_buildLenderParams` for the borrower side. Uses
    /// distinct lender/borrower addresses so previewMatch's #194
    /// self-trade short-circuit does not pre-empt the expiry classifier.
    function _buildBorrowerParams(uint64 expiresAt)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: LibVaipakam.OfferType.Borrower,
            lendingAsset: mockERC20,
            amount: 1000 ether,
            interestRateBps: 500,
            collateralAsset: mockCollateralERC20,
            collateralAmount: 5000 ether,
            durationDays: 30,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            creatorRiskAndTermsConsent: true,
            prepayAsset: address(0),
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: false,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: 1000 ether,
            interestRateBpsMax: 500,
            collateralAmountMax: 5000 ether,
            periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
            expiresAt: expiresAt,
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

    function _createLender(uint64 expiresAt) internal returns (uint256) {
        vm.prank(lender);
        return LibTestOfferPost.poster().createOffer(address(diamond), 
            _buildLenderParams(expiresAt),
            type(uint64).max
        );
    }

    function _createBorrower(uint64 expiresAt) internal returns (uint256) {
        vm.prank(borrower);
        return LibTestOfferPost.poster().createOffer(address(diamond), 
            _buildBorrowerParams(expiresAt),
            type(uint64).max
        );
    }

    /// Terms for `id` signed by the borrower, good for two days after `at`, then the clock set to `at`.
    /// The signer helper waits out the age itself, so a test of a fresh
    /// offer builds first and moves the clock back afterwards.
    function _termsAt(uint256 id, uint256 at)
        internal
        returns (LibAcceptTerms.AcceptTerms memory t, bytes memory sig)
    {
        t = LibAcceptTestSigner.buildTerms(address(diamond), borrower, id, true, 0);
        t.deadline = at + 2 days;
        sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
        vm.warp(at);
    }
}
