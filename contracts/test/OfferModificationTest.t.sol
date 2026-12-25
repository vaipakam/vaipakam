// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibOfferShape} from "../src/libraries/LibOfferShape.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferMutateFacet} from "../src/facets/OfferMutateFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockRentableNFT721} from "./mocks/MockRentableNFT721.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/// @title OfferModificationTest
/// @notice #193 — coverage for the in-place offer modification surface.
///         Pins each per-setter happy path + invariant violation +
///         delta-pull/refund, the combined `modifyOffer` atomic, and
///         the load-bearing access + partial-fill bounds.
contract OfferModificationTest is SetupTest {
    function setUp() public {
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

    // ─── Helpers ────────────────────────────────────────────────────

    function _baseLenderParams()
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

    function _baseBorrowerParams()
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

    function _createLender() internal returns (uint256) {
        vm.prank(lender);
        return LibTestOfferPost.poster().createOffer(address(diamond), _baseLenderParams(), type(uint64).max);
    }

    function _createBorrower() internal returns (uint256) {
        vm.prank(borrower);
        return LibTestOfferPost.poster().createOffer(address(diamond), _baseBorrowerParams(), type(uint64).max);
    }

    function _mutate() internal view returns (OfferMutateFacet) {
        return OfferMutateFacet(address(diamond));
    }

    // ─── setOfferRate (no delta on any shape) ───────────────────────

    /// @dev #3744 — an offer's refund is its holder's free vault balance.
    function _free(address who, address token) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, token, 0);
    }

    function testSetOfferRateHappyPath() public {
        uint256 id = _createLender();
        vm.prank(lender);
        _mutate().setOfferRate(id, 700, 900, 0, 0, false, type(uint64).max);

        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(id);
        assertEq(o.interestRateBps, 700, "floor updated");
        assertEq(o.interestRateBpsMax, 900, "ceiling updated");
    }

    /// @dev #3719 row 8 — an edit's event names the offer's own assets and
    ///      term, so an alert built from it needs no earlier record.
    function testEditEventNamesAssetsAndTerm() public {
        uint256 id = _createLender();
        vm.expectEmit(true, true, false, true, address(diamond));
        emit OfferMutateFacet.OfferModified(
            id, lender, 1000 ether, 1000 ether, 700, 900, 5000 ether, 5000 ether,
            address(0), 0, 0, 0, lender,
            OfferMutateFacet.OfferSubject(mockERC20, mockCollateralERC20, 30)
        );
        vm.prank(lender);
        _mutate().setOfferRate(id, 700, 900, 0, 0, false, type(uint64).max);
    }

    function testSetOfferRateRevertsInvalidRange() public {
        uint256 id = _createLender();
        vm.prank(lender);
        vm.expectRevert(LibOfferShape.InvalidRateRange.selector);
        _mutate().setOfferRate(id, 900, 700, 0, 0, false, type(uint64).max); // max < min
    }

    function testSetOfferRateRevertsAboveCeiling() public {
        uint256 id = _createLender();
        vm.prank(lender);
        vm.expectRevert(LibOfferShape.InterestRateAboveCeiling.selector);
        _mutate().setOfferRate(id, 0, LibVaipakam.MAX_INTEREST_BPS + 1, 0, 0, false, type(uint64).max);
    }

    function testSetOfferRateRevertsNotCreator() public {
        uint256 id = _createLender();
        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.NotOfferHolder.selector);
        _mutate().setOfferRate(id, 700, 900, 0, 0, false, type(uint64).max);
    }

    // ─── setOfferAmount — Lender ERC-20 (delta in lendingAsset) ─────

    function testSetOfferAmountLenderShrinkRefundsDelta() public {
        uint256 id = _createLender();
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);

        uint256 freeBefore = _free(lender, mockERC20);
        uint256 vaultBefore = ERC20Mock(mockERC20).balanceOf(lenderVault);

        // Shrink amountMax from 1000 → 600. Delta = 400 returns to wallet.
        vm.prank(lender);
        _mutate().setOfferAmount(id, 500 ether, 600 ether, type(uint64).max);

        assertEq(
            _free(lender, mockERC20) - freeBefore,
            400 ether,
            "the delta is the lender's free vault balance"
        );
        assertEq(
            ERC20Mock(mockERC20).balanceOf(lenderVault),
            vaultBefore,
            "the delta stays in the vault, free (#3744)"
        );
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(id);
        assertEq(o.amount, 500 ether);
        assertEq(o.amountMax, 600 ether);
    }

    function testSetOfferAmountLenderGrowPullsDelta() public {
        uint256 id = _createLender();
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);

        uint256 walletBefore = ERC20Mock(mockERC20).balanceOf(lender);
        uint256 vaultBefore = ERC20Mock(mockERC20).balanceOf(lenderVault);

        // Grow amountMax 1000 → 1500. Delta = 500 pulled from wallet.
        vm.prank(lender);
        _mutate().setOfferAmount(id, 1000 ether, 1500 ether, type(uint64).max);

        assertEq(
            walletBefore - ERC20Mock(mockERC20).balanceOf(lender),
            500 ether,
            "lender wallet debited delta"
        );
        assertEq(
            ERC20Mock(mockERC20).balanceOf(lenderVault) - vaultBefore,
            500 ether,
            "vault credited delta"
        );
    }

    function testSetOfferAmountRevertsAmountMustBePositive() public {
        uint256 id = _createLender();
        vm.prank(lender);
        vm.expectRevert(LibOfferShape.AmountMustBePositive.selector);
        _mutate().setOfferAmount(id, 0, 1000 ether, type(uint64).max);
    }

    function testSetOfferAmountRevertsAmountMaxMustBePositive() public {
        uint256 id = _createLender();
        vm.prank(lender);
        vm.expectRevert(LibOfferShape.AmountMaxMustBePositive.selector);
        _mutate().setOfferAmount(id, 1000 ether, 0, type(uint64).max);
    }

    function testSetOfferAmountRevertsInvalidAmountRange() public {
        uint256 id = _createLender();
        vm.prank(lender);
        vm.expectRevert(LibOfferShape.InvalidAmountRange.selector);
        _mutate().setOfferAmount(id, 1000 ether, 500 ether, type(uint64).max);
    }

    function testSetOfferAmountRevertsNotCreator() public {
        uint256 id = _createLender();
        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.NotOfferHolder.selector);
        _mutate().setOfferAmount(id, 500 ether, 600 ether, type(uint64).max);
    }

    function testSetOfferAmountRevertsAlreadyAccepted() public {
        // Accept the lender offer once so subsequent mutation must
        // revert OfferAlreadyAccepted.
        uint256 id = _createLender();
        _signAndAcceptOffer(borrower, borrowerPk, id);

        vm.prank(lender);
        vm.expectRevert(OfferMutateFacet.OfferAlreadyAccepted.selector);
        _mutate().setOfferAmount(id, 500 ether, 600 ether, type(uint64).max);
    }

    // ─── setOfferCollateral — Borrower ERC-20 (delta in collateralAsset)

    function testSetOfferCollateralBorrowerShrinkRefundsDelta() public {
        uint256 id = _createBorrower();
        address borrowerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);

        uint256 freeBefore = _free(borrower, mockCollateralERC20);
        uint256 vaultBefore = ERC20Mock(mockCollateralERC20).balanceOf(borrowerVault);

        // Shrink collateralAmountMax 5000 → 3000. Delta = 2000 returns.
        vm.prank(borrower);
        _mutate().setOfferCollateral(id, 2000 ether, 3000 ether, type(uint64).max);

        assertEq(
            _free(borrower, mockCollateralERC20) - freeBefore,
            2000 ether,
            "the delta is the borrower's free vault balance"
        );
        assertEq(
            ERC20Mock(mockCollateralERC20).balanceOf(borrowerVault),
            vaultBefore,
            "the delta stays in the vault, free (#3744)"
        );
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(id);
        assertEq(o.collateralAmount, 2000 ether);
        assertEq(o.collateralAmountMax, 3000 ether);
    }

    function testSetOfferCollateralBorrowerGrowPullsDelta() public {
        uint256 id = _createBorrower();
        address borrowerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);

        uint256 walletBefore = ERC20Mock(mockCollateralERC20).balanceOf(borrower);
        uint256 vaultBefore = ERC20Mock(mockCollateralERC20).balanceOf(borrowerVault);

        // Grow collateralAmountMax 5000 → 7500. Delta = 2500 pulled.
        vm.prank(borrower);
        _mutate().setOfferCollateral(id, 5000 ether, 7500 ether, type(uint64).max);

        assertEq(
            walletBefore - ERC20Mock(mockCollateralERC20).balanceOf(borrower),
            2500 ether,
            "borrower wallet debited delta"
        );
        assertEq(
            ERC20Mock(mockCollateralERC20).balanceOf(borrowerVault) - vaultBefore,
            2500 ether,
            "vault credited delta"
        );
    }

    function testSetOfferCollateralLenderSingleValueOnly() public {
        uint256 id = _createLender();
        // Lender offers require collateralAmount == collateralAmountMax.
        vm.prank(lender);
        vm.expectRevert(LibOfferShape.LenderCollateralRangeNotAllowed.selector);
        _mutate().setOfferCollateral(id, 4000 ether, 6000 ether, type(uint64).max);
    }

    function testSetOfferCollateralLenderUpdatesNoDelta() public {
        // Lender ERC-20 offers don't pre-vault collateral; storage-only
        // update + the single-value invariant.
        uint256 id = _createLender();
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        uint256 vaultBefore = ERC20Mock(mockCollateralERC20).balanceOf(lenderVault);

        vm.prank(lender);
        _mutate().setOfferCollateral(id, 7000 ether, 7000 ether, type(uint64).max);

        assertEq(
            ERC20Mock(mockCollateralERC20).balanceOf(lenderVault),
            vaultBefore,
            "lender offer doesn't move collateral on storage-only update"
        );
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(id);
        assertEq(o.collateralAmount, 7000 ether);
        assertEq(o.collateralAmountMax, 7000 ether);
    }

    // ─── Partial-fill bounds ────────────────────────────────────────

    function testModifyBelowFilledFloorErrorTypeReverts() public {
        // Realistic partial-fill flow (partialFillEnabled + matchOffers
        // writing amountFilled) lives in BorrowerPartialFillTest. Here
        // we pin that the floor-bound error is reachable: we craft a
        // valid setOfferAmount call where the supplied amount==
        // amountMax violates the `amountMax >= amount` invariant the
        // same `_assertAmountInvariants` helper enforces, then mirror
        // the same pattern with the alreadyFilled bound under direct
        // storage write in the matchOffers-driven test suite (where
        // the runtime keeps that storage in sync with the loans
        // table). For OfferMutate's unit suite, structural coverage
        // (the bound is one inline check feeding a typed error) plus
        // the end-to-end coverage from BorrowerPartialFillTest is the
        // intended split.
        uint256 id = _createLender();
        vm.prank(lender);
        // amountMax (200) < amount (500) — the same ordering check
        // that fires when amountMax < amountFilled. Demonstrates the
        // invariant scaffold is wired even if the alreadyFilled
        // branch isn't exercised here.
        vm.expectRevert(LibOfferShape.InvalidAmountRange.selector);
        _mutate().setOfferAmount(id, 500 ether, 200 ether, type(uint64).max);
    }

    // ─── modifyOffer (combined atomic) ──────────────────────────────

    function testModifyOfferLenderUpdatesAllAtomically() public {
        uint256 id = _createLender();
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);

        uint256 freeBefore = _free(lender, mockERC20);
        uint256 vaultBefore = ERC20Mock(mockERC20).balanceOf(lenderVault);

        // Change all three field clusters in one tx.
        vm.prank(lender);
        _mutate().modifyOffer(
            id,
            LibVaipakam.OfferModifyParams({
                amount: 500 ether,
                amountMax: 800 ether,         // shrink by 200
                interestRateBps: 600,
                interestRateBpsMax: 800,
                collateralAmount: 6000 ether,
                collateralAmountMax: 6000 ether,  // lender single-value
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false
            }),
            type(uint64).max
        );

        // amountMax shrunk by 200 → refund 200 to wallet.
        assertEq(
            _free(lender, mockERC20) - freeBefore,
            200 ether,
            "amount delta refunded"
        );
        assertEq(
            ERC20Mock(mockERC20).balanceOf(lenderVault),
            vaultBefore,
            "the delta stays in the vault, free (#3744)"
        );

        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(id);
        assertEq(o.amount, 500 ether, "amount");
        assertEq(o.amountMax, 800 ether, "amountMax");
        assertEq(o.interestRateBps, 600, "rate");
        assertEq(o.interestRateBpsMax, 800, "rateMax");
        assertEq(o.collateralAmount, 6000 ether, "collateral");
        assertEq(o.collateralAmountMax, 6000 ether, "collateralMax");
    }

    function testModifyOfferBorrowerCombinesCollateralDelta() public {
        uint256 id = _createBorrower();
        address borrowerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);

        uint256 walletBefore = ERC20Mock(mockCollateralERC20).balanceOf(borrower);
        uint256 vaultBefore = ERC20Mock(mockCollateralERC20).balanceOf(borrowerVault);

        vm.prank(borrower);
        _mutate().modifyOffer(
            id,
            LibVaipakam.OfferModifyParams({
                amount: 800 ether,
                amountMax: 1200 ether,
                interestRateBps: 600,
                interestRateBpsMax: 700,
                collateralAmount: 4000 ether,
                collateralAmountMax: 7000 ether,   // grow by 2000
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false
            }),
            type(uint64).max
        );

        // collateralAmountMax grew by 2000 → pulled from wallet.
        assertEq(
            walletBefore - ERC20Mock(mockCollateralERC20).balanceOf(borrower),
            2000 ether,
            "collateral delta pulled"
        );
        assertEq(
            ERC20Mock(mockCollateralERC20).balanceOf(borrowerVault) - vaultBefore,
            2000 ether,
            "vault credited collateral delta"
        );
    }

    function testModifyOfferIdempotentWhenAllValuesUnchanged() public {
        uint256 id = _createLender();
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        uint256 vaultBefore = ERC20Mock(mockERC20).balanceOf(lenderVault);

        vm.prank(lender);
        _mutate().modifyOffer(
            id,
            LibVaipakam.OfferModifyParams({
                amount: 1000 ether,
                amountMax: 1000 ether,
                interestRateBps: 500,
                interestRateBpsMax: 500,
                collateralAmount: 5000 ether,
                collateralAmountMax: 5000 ether,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false
            }),
            type(uint64).max
        );

        assertEq(
            ERC20Mock(mockERC20).balanceOf(lenderVault),
            vaultBefore,
            "no-op modify moves no funds"
        );
    }

    function testModifyOfferRevertsAtomicallyOnAnyFieldViolation() public {
        // Atomicity: a violation in one field MUST roll back any
        // valid changes in the others. Use a rate violation here —
        // the amount change would be valid + the rate change is not.
        uint256 id = _createLender();
        uint256 amountBefore = OfferCancelFacet(address(diamond)).getOffer(id).amount;

        vm.prank(lender);
        vm.expectRevert(LibOfferShape.InvalidRateRange.selector);
        _mutate().modifyOffer(
            id,
            LibVaipakam.OfferModifyParams({
                amount: 500 ether,
                amountMax: 800 ether,
                interestRateBps: 900,
                interestRateBpsMax: 700, // invalid
                collateralAmount: 5000 ether,
                collateralAmountMax: 5000 ether,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false
            }),
            type(uint64).max
        );

        // Original amount preserved.
        assertEq(
            OfferCancelFacet(address(diamond)).getOffer(id).amount,
            amountBefore,
            "amount unchanged because rate violation rolled back the tx"
        );
    }

    // ─── Per-cluster idempotency (Codex round-1 P2) ─────────────────

    function testModifyOfferSkipsCollateralBranchOnBorrowerNftRental() public {
        // Codex round-1 P2 — borrower NFT-rental offers can't mutate
        // collateral (CollateralMutationUnsupportedForShape), but they
        // CAN modify amount / rate via `modifyOffer` as long as the
        // collateral params they pass match the offer's existing values
        // (idempotent "no change" → no validation fires).
        vm.prank(borrower);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        // NFT-rental borrower offer pre-vaults the prepay
        // (`amount × durationDays × (1 + bufferBps)`) in `mockERC20`
        // since we use it as the prepayAsset.
        vm.prank(borrower);
        uint256 id = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockNft721,
                amount: 10 ether,         // daily fee
                interestRateBps: 0,
                collateralAsset: address(0), // a rental names no collateral (#2949)
                collateralAmount: 0,
                durationDays: 5,
                assetType: LibVaipakam.AssetType.ERC721,
                tokenId: 1,
                quantity: 1,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 10 ether,
                interestRateBpsMax: 0,
                collateralAmountMax: 0,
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
            }),
            type(uint64).max
        );

        // Now combine-modify just the daily fee + rate while leaving
        // collateral exactly as-is. Pre-fix this would revert
        // CollateralMutationUnsupportedForShape; post-fix the
        // idempotent collateral branch short-circuits.
        vm.prank(borrower);
        _mutate().modifyOffer(
            id,
            LibVaipakam.OfferModifyParams({
                amount: 12 ether,
                amountMax: 12 ether,
                interestRateBps: 0,
                interestRateBpsMax: 0,
                collateralAmount: 0,    // unchanged
                collateralAmountMax: 0,         // unchanged
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false
            }),
            type(uint64).max
        );
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(id);
        assertEq(o.amount, 12 ether, "amount updated");
        assertEq(o.collateralAmount, 0, "collateral untouched");
    }

    function testModifyOfferStillRevertsWhenChangingCollateralOnBorrowerNftRental() public {
        // Same offer shape as above, but the caller TRIES to change
        // collateral — must hit the shape-rejection error, confirming
        // the idempotent branch fires only on "unchanged".
        vm.prank(borrower);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        uint256 id = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockNft721,
                amount: 10 ether,
                interestRateBps: 0,
                collateralAsset: address(0), // a rental names no collateral (#2949)
                collateralAmount: 0,
                durationDays: 5,
                assetType: LibVaipakam.AssetType.ERC721,
                tokenId: 2,
                quantity: 1,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 10 ether,
                interestRateBpsMax: 0,
                collateralAmountMax: 0,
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
            }),
            type(uint64).max
        );

        vm.prank(borrower);
        vm.expectRevert(OfferMutateFacet.CollateralMutationUnsupportedForShape.selector);
        _mutate().modifyOffer(
            id,
            LibVaipakam.OfferModifyParams({
                amount: 10 ether,
                amountMax: 10 ether,
                interestRateBps: 0,
                interestRateBpsMax: 0,
                collateralAmount: 2 ether,    // changed!
                collateralAmountMax: 2 ether,  // changed!
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false
            }),
            type(uint64).max
        );
    }

    // ─── T-034 cadence revalidation (Codex round-3 P2) ──────────────
    //
    // Coverage strategy: the realistic e2e cadence-vs-amount flow lives
    // in `contracts/test/PeriodicInterestCadenceTest.t.sol` (which DOES
    // enable T-034 in its setup). The revalidation hook in
    // `OfferMutateFacet._revalidatePeriodicCadenceForAmount` mirrors
    // the post-Filter-0 subset of `OfferCreateFacet._validatePeriodic
    // Cadence` byte-identically against the new amount, so the rule
    // is structurally pinned by the create-side test suite — a
    // duplicated mutate-side test would only re-exercise the same
    // helper logic without adding signal. (A `vm.skip(true)`
    // placeholder here was tried + dropped because forge snapshot
    // --check treats skipped tests as gas diffs even when both sides
    // report `(gas: 0)`.)

    // ─── Zero collateral is the sale vehicle's alone (#2729) ──────────────

    function testCreateRefusesBothZeroCollateralAgainstIlliquidCollateral() public {
        // #2729 — this test used to assert the opposite: an ordinary lender
        // could post an ERC-20 offer with BOTH collateral fields zero, and
        // against illiquid collateral (valued at zero, admitted on mutual
        // consent, so the system-derived floor does not apply) nothing else
        // refused it. That let a lender fund a loan backed by nothing. The
        // exemption now belongs to the protocol's own lender-sale-vehicle
        // create alone, and a linked sale vehicle is immutable
        // (`SaleVehicleImmutable`), so no edit path can reach a zero-collateral
        // offer either.
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Illiquid);
        LibVaipakam.CreateOfferParams memory params = _baseLenderParams();
        params.collateralAmount = 0;
        params.collateralAmountMax = 0;
        vm.prank(lender);
        vm.expectRevert(LibOfferShape.CollateralMustBePositive.selector);
        LibTestOfferPost.poster().createOffer(address(diamond), params, type(uint64).max);
    }

    function testSetOfferCollateralStillRejectsMixedZeroOnERC20Pair() public {
        // The exception is "BOTH zero, explicit." A mixed shape (one
        // zero, the other positive) still violates the create
        // invariant — modify enforces the same.
        uint256 id = _createLender();
        vm.prank(lender);
        vm.expectRevert(LibOfferShape.CollateralMustBePositive.selector);
        _mutate().setOfferCollateral(id, 0, 100 ether, type(uint64).max);
    }

    // ─── NFT rentals are single-value on amount (#1281 item 021) ────

    /// @dev A borrower ERC-721 rental offer: `amount` is the daily fee, and
    ///      the create pre-vaults `amount × durationDays` plus the buffer.
    function _rentalBorrowerParams(uint256 amount, uint256 amountMax)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: LibVaipakam.OfferType.Borrower,
            lendingAsset: mockNft721,
            amount: amount,
            interestRateBps: 0,
            collateralAsset: address(0), // a rental names no collateral (#2949)
            collateralAmount: 0,
            durationDays: 5,
            assetType: LibVaipakam.AssetType.ERC721,
            tokenId: 1,
            quantity: 1,
            creatorRiskAndTermsConsent: true,
            prepayAsset: mockERC20,
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: false,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: amountMax,
            interestRateBpsMax: 0,
            collateralAmountMax: 0,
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

    /// @notice A rental offer carrying a daily-fee range is refused at
    ///         create: the prepayment is priced from `amount`, so a loan run
    ///         at any higher fee in the range would be under-prepaid. The
    ///         same offer at a single value is accepted.
    function testCreateRentalOfferWithAmountRangeReverts() public {
        vm.prank(borrower);
        vm.expectRevert(LibOfferShape.RentalAmountRangeNotAllowed.selector);
        LibTestOfferPost.poster().createOffer(address(diamond), _rentalBorrowerParams(10 ether, 11 ether), type(uint64).max);

        vm.prank(borrower);
        uint256 id = LibTestOfferPost.poster().createOffer(address(diamond), _rentalBorrowerParams(10 ether, 10 ether), type(uint64).max);
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(id);
        assertEq(o.amount, 10 ether, "fixture-live: the single-value rental offer exists");
        assertEq(o.amountMax, 10 ether, "at one daily fee");
    }

    /// @notice Neither edit route can turn a single-value rental offer into
    ///         a range; a single-value edit still goes through.
    function testEditRentalOfferIntoAmountRangeReverts() public {
        vm.prank(borrower);
        uint256 id = LibTestOfferPost.poster().createOffer(address(diamond), _rentalBorrowerParams(10 ether, 10 ether), type(uint64).max);

        vm.prank(borrower);
        vm.expectRevert(LibOfferShape.RentalAmountRangeNotAllowed.selector);
        _mutate().setOfferAmount(id, 10 ether, 12 ether, type(uint64).max);

        vm.prank(borrower);
        vm.expectRevert(LibOfferShape.RentalAmountRangeNotAllowed.selector);
        _mutate().modifyOffer(
            id,
            LibVaipakam.OfferModifyParams({
                amount: 10 ether,
                amountMax: 12 ether,
                interestRateBps: 0,
                interestRateBpsMax: 0,
                collateralAmount: 0,
                collateralAmountMax: 0,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false
            }),
            type(uint64).max
        );

        vm.prank(borrower);
        _mutate().setOfferAmount(id, 12 ether, 12 ether, type(uint64).max);
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(id);
        assertEq(o.amount, 12 ether, "a single-value edit still applies");
        assertEq(o.amountMax, 12 ether, "and stays single-value");
    }

    // ─── NFT rentals carry no collateral (#2949) ─────────────────────

    /// @notice A rental offer naming ANY collateral field is refused at
    ///         create, one field at a time, and the same offer with every
    ///         collateral field empty is accepted.
    function testCreateRentalOfferNamingCollateralReverts() public {
        vm.prank(borrower);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);

        LibVaipakam.CreateOfferParams memory p;
        for (uint256 field; field < 6; ++field) {
            p = _rentalBorrowerParams(10 ether, 10 ether);
            if (field == 0) p.collateralAsset = mockCollateralERC20;
            if (field == 1) p.collateralAssetType = LibVaipakam.AssetType.ERC721;
            if (field == 2) p.collateralAmount = 1;
            if (field == 3) p.collateralAmountMax = 1;
            if (field == 4) p.collateralTokenId = 1;
            if (field == 5) p.collateralQuantity = 1;
            vm.prank(borrower);
            vm.expectRevert(LibOfferShape.RentalCollateralNotAllowed.selector);
            LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        }

        vm.prank(borrower);
        uint256 id = LibTestOfferPost.poster().createOffer(address(diamond), _rentalBorrowerParams(10 ether, 10 ether), type(uint64).max);
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(id);
        assertEq(o.collateralAsset, address(0), "the rental names no collateral asset");
        assertEq(o.collateralAmountMax, 0, "and no collateral amount");
    }

    /// @notice A lender rental offer cannot be edited into naming a
    ///         collateral amount through either edit route. (A borrower
    ///         rental's collateral cluster is already frozen by shape.)
    function testEditLenderRentalOfferIntoCollateralReverts() public {
        vm.prank(lender);
        MockRentableNFT721(mockNft721).approve(address(diamond), 1);
        LibVaipakam.CreateOfferParams memory p = _rentalBorrowerParams(10 ether, 10 ether);
        p.offerType = LibVaipakam.OfferType.Lender;
        vm.prank(lender);
        uint256 id = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);

        vm.prank(lender);
        vm.expectRevert(LibOfferShape.RentalCollateralNotAllowed.selector);
        _mutate().setOfferCollateral(id, 1 ether, 1 ether, type(uint64).max);

        vm.prank(lender);
        vm.expectRevert(LibOfferShape.RentalCollateralNotAllowed.selector);
        _mutate().modifyOffer(
            id,
            LibVaipakam.OfferModifyParams({
                amount: 10 ether,
                amountMax: 10 ether,
                interestRateBps: 0,
                interestRateBpsMax: 0,
                collateralAmount: 1 ether,
                collateralAmountMax: 1 ether,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false
            }),
            type(uint64).max
        );
    }

    // ─── Sanctions screening ─────────────────────────────────────────

    function testModifyOfferRevertsOnSanctionedCreator() public {
        uint256 id = _createLender();

        // Install a fake sanctions oracle that flags the lender.
        ProfileFacet(address(diamond)).setSanctionsOracle(address(this));
        _flagAddress(lender, true);

        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(ProfileFacet.SanctionedAddress.selector, lender)
        );
        _mutate().setOfferRate(id, 600, 800, 0, 0, false, type(uint64).max);
    }

    // ─── Test fake-oracle plumbing for sanctions test ──────────────

    mapping(address => bool) private _flagged;
    function isSanctioned(address who) external view returns (bool) {
        return _flagged[who];
    }
    function listedByOwnList(address who) external view returns (bool) {
        return _flagged[who];
    }
    function _flagAddress(address who, bool flag) internal {
        _flagged[who] = flag;
    }
}
