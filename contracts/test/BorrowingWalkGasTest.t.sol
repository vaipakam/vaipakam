// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {console2} from "forge-std/console2.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {StandingInstructionPlanFacet} from "../src/facets/StandingInstructionPlanFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title BorrowingWalkGasTest
/// @notice #4132, AUC-056a: the gas of every action that walks a borrowing's
///         loans, measured on a borrowing of 16 loans (the cap's upper
///         bound), each walk doing its full work on every loan. The rate
///         auction's smallest bid is twice the amount wanted divided by the
///         borrowing cap, and the cap's default goes from 8 to 16 only once
///         these walks fit inside the budget on the network with the smallest
///         block. The budget here is {WALK_BUDGET}: a third of a 30 million
///         gas block (Polygon PoS, the smallest block of the mainnet set), so
///         a walk fits beside other traffic. Run with -vv to see the figures.
contract BorrowingWalkGasTest is SetupTest {
    uint256 internal constant LOANS = 16;
    uint256 internal constant WALK_BUDGET = 10_000_000;
    uint8 internal constant PAYMENT = 0;
    uint8 internal constant COLLATERAL_KIND = 1;

    address internal runner = makeAddr("anyone");
    uint256[] internal loans;
    uint256 internal b;

    function setUp() public {
        setupHelper();
        vm.prank(owner);
        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(true);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setMaxOfferDurationDays(2 * 365);
        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(uint8(LOANS));
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1_000 * 1e8, 8);
        for (uint256 i; i < LOANS; ++i) {
            loans.push(_openLoan());
        }
        vm.prank(borrower);
        b = BorrowingFacet(address(diamond)).openBorrowing(loans[0]);
        for (uint256 i = 1; i < LOANS; ++i) {
            vm.prank(borrower);
            BorrowingFacet(address(diamond)).gather(b, loans[i]);
        }
        assertEq(BorrowingFacet(address(diamond)).getBorrowingLoans(b).length, LOANS, "a full borrowing");
    }

    function _si() internal view returns (StandingInstructionFacet) {
        return StandingInstructionFacet(address(diamond));
    }

    function _openLoan() internal returns (uint256 loanId) {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond),
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: 100 ether,
                interestRateBps: 1200,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 500 ether,
                durationDays: 90,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 100 ether,
                interestRateBpsMax: 1200,
                collateralAmountMax: 500 ether,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.Monthly,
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
        loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    function _fund(address asset, uint8 kind, uint256 amount) internal {
        ERC20Mock(asset).mint(borrower, amount);
        vm.startPrank(borrower);
        IERC20(asset).approve(address(diamond), amount);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), b, 0, kind, amount);
        vm.stopPrank();
    }

    function _report(string memory what, uint256 used) internal pure {
        console2.log(what, used);
    }

    /// @dev The one payment step pays all 16 loans' interest in one walk.
    function test_gas_paymentWalk16() public {
        vm.prank(borrower);
        _si().setStandingInstructions(b, 0, StandingInstructionFacet.InstructionInput(0, 0, true, false, 0));
        vm.warp(LoanFacet(address(diamond)).getLoanDetails(loans[LOANS - 1]).startTime + 30 days);
        _fund(mockERC20, PAYMENT, 1_000 ether);

        uint256 g = gasleft();
        (StandingInstructionPlanFacet.PaymentItem[] memory items,) =
            StandingInstructionPlanFacet(address(diamond)).previewPayments(b);
        uint256 previewGas = g - gasleft();
        assertEq(items.length, LOANS, "every loan's interest is due and covered");

        vm.prank(runner);
        g = gasleft();
        _si().runPayments(b);
        uint256 used = g - gasleft();
        _report("previewPayments, 16 loans", previewGas);
        _report("runPayments, 16 payments", used);
        assertLt(used, WALK_BUDGET, "payment walk within budget");
        assertGt(LoanFacet(address(diamond)).getLoanDetails(loans[LOANS - 1]).interestSettled, 0, "last loan paid");
    }

    /// @dev The top-up walk moves collateral to all 16 loans in one run.
    function test_gas_topUpWalk16() public {
        vm.prank(borrower);
        _si().setStandingInstructions(b, 0, StandingInstructionFacet.InstructionInput(1.3e18, 1.6e18, false, false, 0));
        _fund(mockCollateralERC20, COLLATERAL_KIND, 10_000 ether);
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector), abi.encode(1.2e18)
        );
        vm.prank(runner);
        uint256 g = gasleft();
        _si().runCollateralTopUp(b);
        uint256 used = g - gasleft();
        _report("runCollateralTopUp, 16 top-ups", used);
        assertLt(used, WALK_BUDGET, "top-up walk within budget");
        assertGt(LoanFacet(address(diamond)).getLoanDetails(loans[LOANS - 1]).collateralAmount, 500 ether, "last topped up");
    }

    /// @dev Setting the instructions and the prune read the whole list.
    function test_gas_settingsAndPrune16() public {
        vm.prank(borrower);
        uint256 g = gasleft();
        _si().setStandingInstructions(b, 0, StandingInstructionFacet.InstructionInput(1.3e18, 1.6e18, true, false, 0));
        uint256 setGas = g - gasleft();
        g = gasleft();
        BorrowingFacet(address(diamond)).prune(b);
        uint256 pruneGas = g - gasleft();
        _report("setStandingInstructions, 16 loans", setGas);
        _report("prune, 16 loans", pruneGas);
        assertLt(setGas, WALK_BUDGET);
        assertLt(pruneGas, WALK_BUDGET);
    }
}
