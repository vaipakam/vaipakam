// test/Scenario1_ERC20LendingLifecycle.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestCollateralCut} from "../helpers/LibTestCollateralCut.sol";
import {LibTestLiquidationFormCut} from "../helpers/LibTestLiquidationFormCut.sol";
import {LibTestTermsCut} from "../helpers/LibTestTermsCut.sol";
import {LibTestAcceptTermsCut} from "../helpers/LibTestAcceptTermsCut.sol";
import {LibTestLoanOpenRecordCut} from "../helpers/LibTestLoanOpenRecordCut.sol"; // #3851
import {LibTestCadenceAdmissionCut} from "../helpers/LibTestCadenceAdmissionCut.sol"; // #4475
import {LibTestRateLinkCut} from "../helpers/LibTestRateLinkCut.sol";
import {ConsolidationFacet} from "../../src/facets/ConsolidationFacet.sol";
import {LibTestClaimViewCut} from "../helpers/LibTestClaimViewCut.sol";
import {LibTestProtectedCut} from "../helpers/LibTestProtectedCut.sol";
import {LibTestPositionNFT} from "../helpers/LibTestPositionNFT.sol";
import {LibTestSettlementLeg} from "../helpers/LibTestSettlementLeg.sol";
import {Test} from "forge-std/Test.sol";
import {LibTestVaultBeacon} from "../helpers/LibTestVaultBeacon.sol";
import {VaipakamDiamond} from "../../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {OfferCreateFacet} from "../../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../../src/facets/OfferAcceptFacet.sol";
import {FeeEntitlementFacet} from "../../src/facets/FeeEntitlementFacet.sol";
import {OfferAcceptFeeFacet} from "../../src/facets/OfferAcceptFeeFacet.sol";
import {OfferCancelFacet} from "../../src/facets/OfferCancelFacet.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibGraceSchedule} from "../../src/libraries/LibGraceSchedule.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {OracleFacet} from "../../src/facets/OracleFacet.sol";
import {VaipakamNFTFacet} from "../../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {LoanFacet} from "../../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../../src/facets/ProfileFacet.sol";
import {RiskFacet} from "../../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../../src/facets/RiskMatchLiquidationFacet.sol";
import {RepayFacet} from "../../src/facets/RepayFacet.sol";
import {DefaultedFacet} from "../../src/facets/DefaultedFacet.sol";
import {AdminFacet} from "../../src/facets/AdminFacet.sol";
import {ClaimFacet} from "../../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../../src/facets/ClaimViewFacet.sol";
import {AddCollateralFacet} from "../../src/facets/AddCollateralFacet.sol";
import {DiamondCutFacet} from "../../src/facets/DiamondCutFacet.sol";
import {AccessControlFacet} from "../../src/facets/AccessControlFacet.sol";
import {EncumbranceMutateFacet} from "../../src/facets/EncumbranceMutateFacet.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {FallbackCustodyFacet} from "../../src/facets/FallbackCustodyFacet.sol";
import {SwapAttemptFacet} from "../../src/facets/SwapAttemptFacet.sol";
import {TreasuryFeeFacet} from "../../src/facets/TreasuryFeeFacet.sol";
import {NumeraireValueFacet} from "../../src/facets/NumeraireValueFacet.sol";
import {OfferPreviewFacet} from "../../src/facets/OfferPreviewFacet.sol";
import {OfferBookFacet} from "../../src/facets/OfferBookFacet.sol";
import {TestOfferFloor} from "../helpers/TestOfferFloor.sol";
import {ForcedSaleFacet} from "../../src/facets/ForcedSaleFacet.sol";
import {SaleFloorFacet} from "../../src/facets/SaleFloorFacet.sol";
import {HelperTest} from "../HelperTest.sol";
import {defaultAdapterCalls} from "../helpers/AdapterCallHelpers.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {LibAcceptTestSigner} from "../helpers/LibAcceptTestSigner.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {VPFIDiscountAccumulatorFacet} from "../../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {defaultQuote} from "../helpers/ForcedSaleQuote.sol";
import {LibTestForcedSalePreview} from "../helpers/LibTestForcedSalePreview.sol";
import {LibTestPayout} from "../helpers/LibTestPayout.sol";
import {LibTestVaultBeacon as LibTestVaultBeaconPayout} from "../helpers/LibTestVaultBeacon.sol";
import {LibTestPriceGuard} from "../helpers/LibTestPriceGuard.sol";
import {LibTestOfferPost} from "../helpers/TestOfferPoster.sol";

/**
 * @title Scenario1_ERC20LendingLifecycle
 * @notice End-to-end scenario tests for ERC20 lending: happy-path repay+claim and default+claim.
 *         Uses two ERC20 tokens: mockUsdc (lending, Liquid) and mockWeth (collateral, Liquid).
 */
contract Scenario1_ERC20LendingLifecycle is Test {
    VaipakamDiamond diamond;
    address owner;
    address lender;
    address borrower;
    uint256 borrowerPk;
    address mockUsdc;
    address mockWeth;

    DiamondCutFacet cutFacet;
    OfferCreateFacet offerCreateFacet;
    OfferAcceptFacet offerAcceptFacet;
    OfferCancelFacet offerCancelFacet;
    ProfileFacet profileFacet;
    OracleFacet oracleFacet;
    VaipakamNFTFacet nftFacet;
    VaultFactoryFacet vaultFacet;
    LoanFacet loanFacet;
    RiskFacet riskFacet;
    RepayFacet repayFacet;
    DefaultedFacet defaultFacet;
    AdminFacet adminFacet;
    ClaimFacet claimFacet;
    AddCollateralFacet addCollateralFacet;
    AccessControlFacet accessControlFacet;
    HelperTest helperTest;

    uint256 constant PRINCIPAL  = 1000 ether;
    // #998 S15 (#900): 2000 clears the create-time collateral floor (~1875 for
    // a 1000 principal at 80% liq-LTV / 1.5 HF admission); 1500 sat below it.
    // Every assertion references COLLATERAL, so expected values auto-scale.
    uint256 constant COLLATERAL = 2000 ether;
    uint256 constant DURATION   = 30; // days
    uint256 constant RATE_BPS   = 500; // 5%
    uint256 constant TREASURY_FEE_BPS = 1000; // 10% (#3649; loans snapshot the live default at origination)
    uint256 constant BASIS_POINTS = 10000;

    function mockLiquidity(address asset, LibVaipakam.LiquidityStatus status) internal {
        vm.mockCall(address(diamond), abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, asset), abi.encode(status));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.liquidityAnswer.selector, asset),
            abi.encode(status, address(0))
        );
    }

    function mockPrice(address asset, uint256 price, uint8 dec) internal {
        vm.mockCall(LibTestPriceGuard.guardOf(address(diamond)), abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, asset), abi.encode(price, dec));
    }

    function setUp() public {
        owner   = address(this);
        lender  = makeAddr("lender");
        (borrower, borrowerPk) = makeAddrAndKey("borrower");

        // Deploy two ERC20 tokens
        mockUsdc = address(new ERC20Mock("MockUSDC", "USDC", 18));
        mockWeth = address(new ERC20Mock("MockWETH", "WETH", 18));

        // Mint tokens
        ERC20Mock(mockUsdc).mint(lender,   100000 ether);
        ERC20Mock(mockUsdc).mint(borrower, 100000 ether);
        ERC20Mock(mockWeth).mint(lender,   100000 ether);
        ERC20Mock(mockWeth).mint(borrower, 100000 ether);

        // Deploy facets
        cutFacet          = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond           = new VaipakamDiamond(owner, address(cutFacet));
        offerCreateFacet = OfferCreateFacet(ArtifactDeploy.deploy(type(OfferCreateFacet).name));
        offerAcceptFacet = OfferAcceptFacet(ArtifactDeploy.deploy(type(OfferAcceptFacet).name));
        offerCancelFacet = OfferCancelFacet(ArtifactDeploy.deploy(type(OfferCancelFacet).name));
        profileFacet      = ProfileFacet(ArtifactDeploy.deploy(type(ProfileFacet).name));
        oracleFacet       = OracleFacet(ArtifactDeploy.deploy(type(OracleFacet).name));
        nftFacet          = VaipakamNFTFacet(ArtifactDeploy.deploy(type(VaipakamNFTFacet).name));
        vaultFacet       = VaultFactoryFacet(ArtifactDeploy.deploy(type(VaultFactoryFacet).name));
        loanFacet         = LoanFacet(ArtifactDeploy.deploy(type(LoanFacet).name));
        riskFacet         = RiskFacet(ArtifactDeploy.deploy(type(RiskFacet).name));
        repayFacet        = RepayFacet(ArtifactDeploy.deploy(type(RepayFacet).name));
        defaultFacet      = DefaultedFacet(ArtifactDeploy.deploy(type(DefaultedFacet).name));
        adminFacet        = AdminFacet(ArtifactDeploy.deploy(type(AdminFacet).name));
        claimFacet        = ClaimFacet(ArtifactDeploy.deploy(type(ClaimFacet).name));
        addCollateralFacet = AddCollateralFacet(ArtifactDeploy.deploy(type(AddCollateralFacet).name));
        accessControlFacet = AccessControlFacet(ArtifactDeploy.deploy(type(AccessControlFacet).name));
        helperTest        = new HelperTest();

        // Cut all facets into diamond
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](29);
        cuts[0]  = IDiamondCut.FacetCut({facetAddress: address(offerCreateFacet),         action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getOfferCreateFacetSelectors()});
        cuts[15] = IDiamondCut.FacetCut({
            facetAddress: address(offerAcceptFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferAcceptFacetSelectors()
        });
        // #1835 — the borrower-LIF charge `_acceptOffer` self-calls, split off
        // OfferAcceptFacet for EIP-170 headroom. Same selector, its own host:
        // cut it or every ERC-20 accept reverts FunctionDoesNotExist at the
        // self-call, with the accept facet itself looking perfectly fine.
        cuts[17] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OfferAcceptFeeFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferAcceptFeeFacetSelectors()
        });
        cuts[1]  = IDiamondCut.FacetCut({facetAddress: address(profileFacet),       action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getProfileFacetSelectors()});
        cuts[2]  = IDiamondCut.FacetCut({facetAddress: address(oracleFacet),        action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getOracleFacetSelectors()});
        cuts[3]  = IDiamondCut.FacetCut({facetAddress: address(nftFacet),           action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getVaipakamNFTFacetSelectors()});
        cuts[4]  = IDiamondCut.FacetCut({facetAddress: address(vaultFacet),        action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getVaultFactoryFacetSelectors()});
        cuts[5]  = IDiamondCut.FacetCut({facetAddress: address(loanFacet),          action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getLoanFacetSelectors()});
        cuts[6]  = IDiamondCut.FacetCut({facetAddress: address(riskFacet),          action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getRiskFacetSelectors()});
        cuts[7]  = IDiamondCut.FacetCut({facetAddress: address(repayFacet),         action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getRepayFacetSelectors()});
        cuts[8]  = IDiamondCut.FacetCut({facetAddress: address(adminFacet),         action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getAdminFacetSelectors()});
        cuts[9]  = IDiamondCut.FacetCut({facetAddress: address(defaultFacet),       action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getDefaultedFacetSelectors()});
        cuts[10] = IDiamondCut.FacetCut({facetAddress: address(claimFacet),         action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getClaimFacetSelectors()});
        cuts[11] = IDiamondCut.FacetCut({facetAddress: address(addCollateralFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getAddCollateralFacetSelectors()});
        cuts[12] = IDiamondCut.FacetCut({facetAddress: address(accessControlFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getAccessControlFacetSelectors()});
        cuts[13] = IDiamondCut.FacetCut({facetAddress: address(offerCancelFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getOfferCancelFacetSelectors()});
        cuts[14] = IDiamondCut.FacetCut({facetAddress: ArtifactDeploy.deploy(type(RiskMatchLiquidationFacet).name), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getRiskMatchLiquidationFacetSelectors()});
        // #407 PR 4 (T-407-B, 2026-06-12) — encumbrance mutate facet,
        // required so the loan-lifecycle terminals' cross-facet
        // release call (e.g. {RepayFacet.repayLoan}) resolves
        // in this scenario's minimal diamond cut.
        EncumbranceMutateFacet encumbranceMutateFacet = EncumbranceMutateFacet(ArtifactDeploy.deploy(type(EncumbranceMutateFacet).name));
        cuts[16] = IDiamondCut.FacetCut({
            facetAddress: address(encumbranceMutateFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getEncumbranceMutateFacetSelectors()
        });

        // #1566 S2a - RiskFacet, DefaultedFacet and ClaimFacet reach the
        // fallback custody flows (entry, retry swap, in-kind distribution)
        // through a Diamond self-call into FallbackCustodyFacet, the one host
        // of those flows. A hand-built Diamond that cuts any of the three must
        // cut this host too, or a failed-swap liquidation or default and the
        // fallback claim revert FunctionDoesNotExist at that self-call.
        cuts[18] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FallbackCustodyFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFallbackCustodyFacetSelectors()
        });
        // #2472 - every failover seller (Risk, Defaulted, RepayPeriodic,
        // Treasury, SwapToRepay, FallbackCustody) runs each swap attempt by a
        // self-call into SwapAttemptFacet. A hand-built Diamond that cuts any
        // of them must cut this host too, or every attempt is refused
        // SwapAttemptHostMissing.
        cuts[19] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SwapAttemptFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSwapAttemptFacetSelectors()
        });
        // #2440 - every fee-charging facet (Repay, Preclose, Refinance,
        // EarlyWithdrawal, Defaulted, RepayPeriodic, OfferAcceptFee) moves a
        // fee into the treasury by a self-call into TreasuryFeeFacet. A
        // hand-built Diamond that cuts any of them must cut this host too, or
        // the fee reverts FunctionDoesNotExist at that self-call.
        cuts[20] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(TreasuryFeeFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getTreasuryFeeFacetSelectors()
        });
        // #2419 - RiskFacet (LTV / HF) and the offer facets value every amount
        // through NumeraireValueFacet by self-call, so a hand-built Diamond
        // that cuts any of them must cut this host too.
        cuts[21] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(NumeraireValueFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getNumeraireValueFacetSelectors()
        });
        // #3009 - offer creation and mutation admit a periodic-interest
        // cadence through a self-call to OfferPreviewFacet's one copy of the
        // rule, so a hand-built Diamond that cuts OfferCreateFacet must cut it.
        cuts[23] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OfferPreviewFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferPreviewFacetSelectors()
        });
        // #3242 — every creation enters the book through OfferBookFacet.
        cuts[24] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OfferBookFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferBookFacetSelectors()
        });
        // #2795 / #2796 - every forced sale runs through a self-call into
        // ForcedSaleFacet, so a hand-built Diamond that cuts a seller must cut
        // this host too.
        cuts[22] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ForcedSaleFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getForcedSaleFacetSelectors()
        });
        // #3359 - both forced sellers read their slippage floor through a
        // self-call into SaleFloorFacet.
        cuts[25] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SaleFloorFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSaleFloorFacetSelectors()
        });

        // #3360 - every ERC-20 accept stamps the loan's fee-entitlement record
        // (its loan-side reward cap) through a self-call to FeeEntitlementFacet.
        cuts[26] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FeeEntitlementFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFeeEntitlementFacetSelectors()
        });
        // #3562 — every lender token's holder is recorded by the accumulator
        // facet, so a Diamond that mints position NFTs must route it.
        cuts[27] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(VPFIDiscountAccumulatorFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVpfiDiscountAccumulatorFacetSelectors()
        });
        // A default asks ConsolidationFacet which side can move to its holder,
        // through a self-call, so this Diamond routes it.
        cuts[28] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ConsolidationFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getConsolidationFacetSelectors()
        });
        cuts = LibTestCollateralCut.withCollateralHosts(cuts); // #3685
        cuts = LibTestLiquidationFormCut.withLiquidationForm(cuts);
        cuts = LibTestCadenceAdmissionCut.withCadenceHost(cuts); // #4475
        cuts = LibTestLoanOpenRecordCut.withLoanOpenRecordHost(LibTestAcceptTermsCut.withAcceptTermsHost(
            LibTestRateLinkCut.withRateLinkHost(LibTestTermsCut.withTermsHost(cuts))
        )); // #3734, #3635 A
        cuts = LibTestClaimViewCut.withClaimView(cuts); // the claim reads
        IDiamondCut(address(diamond)).diamondCut(LibTestProtectedCut.withProtected(cuts), address(0), "");
        LibTestSettlementLeg.install(address(diamond)); // #3669
        LibTestForcedSalePreview.install(address(diamond));
        // #3242 — wei-sized offers below the $10 floor; see {TestOfferFloor}.
        TestOfferFloor.lower(address(diamond));
        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();

        // Initialize diamond admin state
        vm.prank(owner);
        LibTestVaultBeacon.install(address(diamond), address(this));
        LibTestVaultBeaconPayout.installDepository(address(diamond));
        LibTestPositionNFT.install(address(diamond), address(this));
        LibTestVaultBeacon.setTreasury(address(diamond), address(diamond));
        AdminFacet(address(diamond)).setZeroExProxy(makeAddr("zeroEx"));
        AdminFacet(address(diamond)).setallowanceTarget(makeAddr("zeroEx"));

        // Token approvals to diamond
        vm.prank(lender);  ERC20(mockUsdc).approve(address(diamond), type(uint256).max);
        vm.prank(lender);  ERC20(mockWeth).approve(address(diamond), type(uint256).max);
        vm.prank(borrower); ERC20(mockUsdc).approve(address(diamond), type(uint256).max);
        vm.prank(borrower); ERC20(mockWeth).approve(address(diamond), type(uint256).max);

        // Country and KYC setup
        vm.prank(owner);
        ProfileFacet(address(diamond)).setTradeAllowance("US", "US", true);
        vm.prank(lender);  ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(borrower); ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier2);
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(borrower, LibVaipakam.KYCTier.Tier2);

        // Risk params for WETH collateral
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(mockWeth, 8000);
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(mockUsdc, 8000);

        // Mock oracle: both assets liquid, $1 price
        mockLiquidity(mockUsdc, LibVaipakam.LiquidityStatus.Liquid);
        mockLiquidity(mockWeth, LibVaipakam.LiquidityStatus.Liquid);
        mockPrice(mockUsdc, 1e8, 8);
        mockPrice(mockWeth, 1e8, 8);

        // Mock HF and LTV for loan initiation
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector), abi.encode(uint256(2e18)));
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector), abi.encode(uint256(5000)));

        // Create vaults and approve tokens to vaults
        address lenderVault  = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        address borrowerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);

        vm.prank(lender);  ERC20(mockUsdc).approve(lenderVault, type(uint256).max);
        vm.prank(lender);  ERC20(mockWeth).approve(lenderVault, type(uint256).max);
        vm.prank(borrower); ERC20(mockUsdc).approve(borrowerVault, type(uint256).max);
        vm.prank(borrower); ERC20(mockWeth).approve(borrowerVault, type(uint256).max);
    }

    // ─── Scenario 1a: Happy Path — Create Offer, Accept, Repay, Both Claim ───

    function test_Scenario1a_CreateOffer_Accept_Repay_Claims() public {
        // Record initial balances
        uint256 lenderUsdcBefore  = IERC20(mockUsdc).balanceOf(lender);
        uint256 borrowerUsdcBefore = IERC20(mockUsdc).balanceOf(borrower);
        uint256 borrowerWethBefore = IERC20(mockWeth).balanceOf(borrower);

        // Step 1: Lender creates offer
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockUsdc,
                amount: PRINCIPAL,
                interestRateBps: RATE_BPS,
                collateralAsset: mockWeth,
                collateralAmount: COLLATERAL,
                durationDays: DURATION,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockUsdc,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: PRINCIPAL,
                interestRateBpsMax: RATE_BPS,
                collateralAmountMax: COLLATERAL,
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

        // Step 2: Borrower accepts the offer (creates loan)
        uint256 loanId = LibAcceptTestSigner.signAndAccept(address(diamond), borrower, borrowerPk, offerId);

        // Verify loan is Active
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Active));
        assertEq(loan.principal, PRINCIPAL);
        assertEq(loan.collateralAmount, COLLATERAL);

        // Step 3: Warp 15 days into the loan
        vm.warp(block.timestamp + 15 days);

        // Step 4: Borrower repays the loan
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        // Verify loan is now Repaid
        loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Repaid));

        // Step 5: Lender claims (principal + interest - treasury fee)
        (, uint256 lenderClaimAmount,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertGt(lenderClaimAmount, 0, "Lender should have claimable amount");

        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        LibTestPayout.withdrawAllFree(address(diamond), lender);

        // Verify lender received funds
        uint256 lenderUsdcAfterClaim = IERC20(mockUsdc).balanceOf(lender);
        assertEq(lenderUsdcAfterClaim - lenderUsdcBefore, lenderClaimAmount - PRINCIPAL, "Lender net gain should equal claim minus principal spent");

        // Step 6: Borrower claims (collateral returned)
        (, uint256 borrowerClaimAmount,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);
        assertGt(borrowerClaimAmount, 0, "Borrower should have claimable collateral");

        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        LibTestPayout.withdrawAllFree(address(diamond), borrower);

        // Step 7: Verify loan is now Settled after both claims
        loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Settled));

        // Verify borrower got collateral back
        uint256 borrowerWethAfter = IERC20(mockWeth).balanceOf(borrower);
        assertEq(borrowerWethAfter, borrowerWethBefore, "Borrower should have collateral returned");
    }

    // ─── Scenario 1b: Default Path — Create Offer, Accept, Default, Lender Claims ───

    function test_Scenario1b_CreateOffer_Accept_Default_LenderClaims() public {
        // For the default test, use illiquid collateral path (simpler, no 0x swap needed).
        // Mock both assets as illiquid during offer creation to avoid MixedCollateralNotAllowed.
        mockLiquidity(mockUsdc, LibVaipakam.LiquidityStatus.Illiquid);
        mockLiquidity(mockWeth, LibVaipakam.LiquidityStatus.Illiquid);

        // Step 1: Lender creates offer with illiquid consent
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockUsdc,
                amount: PRINCIPAL,
                interestRateBps: RATE_BPS,
                collateralAsset: mockWeth,
                collateralAmount: COLLATERAL,
                durationDays: DURATION,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockUsdc,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: PRINCIPAL,
                interestRateBpsMax: RATE_BPS,
                collateralAmountMax: COLLATERAL,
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

        // Step 2: Borrower accepts with illiquid consent = true
        uint256 loanId = LibAcceptTestSigner.signAndAccept(address(diamond), borrower, borrowerPk, offerId);

        // Restore liquidity mocks after loan creation (for other operations)
        mockLiquidity(mockUsdc, LibVaipakam.LiquidityStatus.Liquid);
        // Keep WETH as illiquid for the default path
        mockLiquidity(mockWeth, LibVaipakam.LiquidityStatus.Illiquid);

        // Verify loan is Active
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Active));

        // Step 3: Warp past maturity + grace period (30 days + 3 days grace for 30-day loan + 1)
        uint256 endTime = block.timestamp + 30 days;
        uint256 grace = LibGraceSchedule.period(30, 0);
        vm.warp(endTime + grace + 1);

        // Verify loan is defaultable
        assertTrue(DefaultedFacet(address(diamond)).isLoanDefaultable(loanId), "Loan should be defaultable");

        // Step 4: Trigger default (permissionless)
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Verify loan is Defaulted
        loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));

        // Step 5: Verify lender has claimable collateral
        (address claimAsset, uint256 lenderClaimAmount, bool claimed) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertEq(claimAsset, mockWeth, "Lender claim asset should be WETH collateral");
        assertEq(lenderClaimAmount, COLLATERAL, "Lender should claim full collateral");
        assertFalse(claimed, "Should not be claimed yet");

        // Step 6: Lender claims collateral
        uint256 lenderWethBefore = IERC20(mockWeth).balanceOf(lender);

        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        LibTestPayout.withdrawAllFree(address(diamond), lender);

        uint256 lenderWethAfter = IERC20(mockWeth).balanceOf(lender);
        assertEq(lenderWethAfter - lenderWethBefore, COLLATERAL, "Lender should receive full collateral");

        // Step 7: Verify borrower has nothing to claim (illiquid default = full collateral to lender)
        (, uint256 borrowerClaimAmount,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);
        assertEq(borrowerClaimAmount, 0, "Borrower should have no claim after illiquid default");

        // Step 8: Loan should be Settled since lender claimed and borrower has no claim
        loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Settled));
    }

    // ─── Scenario 1c: Third-Party Repayment — Repayer != Borrower, collateral stays with borrower ───

    function test_Scenario1c_ThirdPartyRepays_BorrowerClaimsCollateral() public {
        address thirdParty = makeAddr("thirdParty");
        ERC20Mock(mockUsdc).mint(thirdParty, 100000 ether);

        // Step 1: Lender creates offer
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockUsdc,
                amount: PRINCIPAL,
                interestRateBps: RATE_BPS,
                collateralAsset: mockWeth,
                collateralAmount: COLLATERAL,
                durationDays: DURATION,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockUsdc,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: PRINCIPAL,
                interestRateBpsMax: RATE_BPS,
                collateralAmountMax: COLLATERAL,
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

        // Step 2: Borrower accepts the offer
        uint256 loanId = LibAcceptTestSigner.signAndAccept(address(diamond), borrower, borrowerPk, offerId);

        // Step 3: Warp 15 days
        vm.warp(block.timestamp + 15 days);

        // Step 4: Third party approves and repays on borrower's behalf
        vm.prank(thirdParty);
        ERC20(mockUsdc).approve(address(diamond), type(uint256).max);
        vm.prank(thirdParty);
        RepayFacet(address(diamond)).repayLoan(loanId);

        // Verify loan is Repaid
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Repaid));

        // Step 5: Borrower (not third party) claims collateral back
        (, uint256 borrowerClaimAmount,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);
        assertEq(borrowerClaimAmount, COLLATERAL, "Borrower should claim full collateral");

        uint256 borrowerWethBefore = IERC20(mockWeth).balanceOf(borrower);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        LibTestPayout.withdrawAllFree(address(diamond), borrower);

        uint256 borrowerWethAfter = IERC20(mockWeth).balanceOf(borrower);
        assertEq(borrowerWethAfter - borrowerWethBefore, COLLATERAL, "Borrower should receive full collateral");

        // Step 6: Verify third party has NO claim to collateral
        // (third party is not the borrower NFT holder, so claimAsBorrower would revert)
        vm.prank(thirdParty);
        vm.expectRevert();
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
    }
}
