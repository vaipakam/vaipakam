// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "../SetupTest.t.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibSwap} from "../../src/libraries/LibSwap.sol";
import {LoanFacet} from "../../src/facets/LoanFacet.sol";
import {ForcedSaleFacet} from "../../src/facets/ForcedSaleFacet.sol";
import {ForcedSalePreviewFacet} from "../../src/facets/ForcedSalePreviewFacet.sol";
import {AdminFacet} from "../../src/facets/AdminFacet.sol";
import {DiamondLoupeFacet} from "../../src/facets/DiamondLoupeFacet.sol";
import {RiskFacet} from "../../src/facets/RiskFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {MockSwapAdapter} from "../mocks/MockSwapAdapter.sol";
import {LibTestOfferPost} from "./TestOfferPoster.sol";

/// @title  ForcedSaleLoanBase
/// @notice One liquid loan with a swap route that sells at the oracle price,
///         for the suites on what a forced sale does to a loan.
abstract contract ForcedSaleLoanBase is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant ADAPTER_IDX = 1; // index 0 is SetupTest's legacy shim
    uint256 internal constant PLEDGED = 5000 ether;

    MockSwapAdapter internal adapter;
    address internal griefer = makeAddr("griefer");
    address internal keeper = makeAddr("honest-keeper");
    uint256 internal startTs;

    function setUp() public virtual {
        setupHelper();
        _price(1_000 * 1e8);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);

        adapter = new MockSwapAdapter("gate");
        ERC20Mock(mockERC20).mint(address(adapter), 1_000_000 ether);
        AdminFacet(address(diamond)).addSwapAdapter(address(adapter));
        adapter.setTokenPrice(mockERC20, 1_000 * 1e8);

        _createLoan();
        startTs = uint256(LoanFacet(address(diamond)).getLoanDetails(LOAN).startTime);
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _createLoan() internal {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: 1000 ether,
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
                amountMax: 1000 ether,
                interestRateBpsMax: 500,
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
            }),
            type(uint64).max
        );
        _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    function _price(uint256 price8) internal {
        mockOraclePrice(mockCollateralERC20, price8, 8);
        if (address(adapter) != address(0)) adapter.setTokenPrice(mockCollateralERC20, price8);
    }

    /// @dev Collateral worth 1.15x the principal, and the loan liquidatable.
    function _liquidatable() internal {
        _price((11_500 * 200 * 1e8) / 10_000);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, LOAN),
            abi.encode(uint256(0.9e18))
        );
    }

    function _calls() internal pure returns (LibSwap.AdapterCall[] memory calls) {
        calls = new LibSwap.AdapterCall[](1);
        calls[0] = LibSwap.AdapterCall({adapterIdx: ADAPTER_IDX, data: ""});
    }

    function _plan(ForcedSaleFacet.ForcedSaleKind kind) internal view returns (uint256) {
        return ForcedSalePreviewFacet(address(diamond)).previewForcedSale(LOAN, kind).sell;
    }

    function _status() internal view returns (LibVaipakam.LoanStatus) {
        return LoanFacet(address(diamond)).getLoanDetails(LOAN).status;
    }

    function _vaultCollateral() internal view returns (uint256) {
        address v = VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower);
        return _owned(v, mockCollateralERC20);
    }

    function _gate() internal view returns (uint256 fails, uint256 first, uint256 opensAt) {
        return ForcedSalePreviewFacet(address(diamond)).getFallbackGate(LOAN);
    }

    /// @dev The griefer's liquidation: the adapter fails every sale.
    function _failingLiquidation() internal {
        adapter.setShouldRevert(true);
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        vm.prank(griefer);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, _calls());
        adapter.setShouldRevert(false);
    }

    /// @dev Health is the real figure from here on: the read runs RiskFacet's
    ///      own code on the Diamond's storage, over the suite's fixed answer.
    function _realHealth() internal {
        bytes4 sel = RiskFacet.calculateHealthFactor.selector;
        vm.mockFunction(
            address(diamond),
            DiamondLoupeFacet(address(diamond)).facetAddress(sel),
            abi.encodeWithSelector(sel, LOAN)
        );
    }

    function _health() internal view returns (uint256) {
        return RiskFacet(address(diamond)).calculateHealthFactor(LOAN);
    }

    /// @dev Moves the collateral's price until the loan's real health is
    ///      `target` (health moves with that price in proportion).
    function _bringHealthTo(uint256 target) internal {
        uint256 probe = 1_000 * 1e8;
        _price(probe);
        _price((probe * target) / _health());
        assertApproxEqRel(_health(), target, 1e12, "the health asked for");
    }
}
