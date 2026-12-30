// test/Scenario2b_ERC1155RentalLending.t.sol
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
import {LibTestVaultEndpoints} from "../helpers/LibTestVaultEndpoints.sol";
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
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {OracleFacet} from "../../src/facets/OracleFacet.sol";
import {VaipakamNFTFacet} from "../../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {LoanFacet} from "../../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../../src/facets/ProfileFacet.sol";
import {VaipakamVaultImplementation} from "../../src/VaipakamVaultImplementation.sol";
import {RepayFacet} from "../../src/facets/RepayFacet.sol";
import {RiskFacet} from "../../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../../src/facets/RiskMatchLiquidationFacet.sol";
import {DefaultedFacet} from "../../src/facets/DefaultedFacet.sol";
import {AdminFacet} from "../../src/facets/AdminFacet.sol";
import {ClaimFacet} from "../../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../../src/facets/ClaimViewFacet.sol";
import {AddCollateralFacet} from "../../src/facets/AddCollateralFacet.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {DiamondCutFacet} from "../../src/facets/DiamondCutFacet.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {ERC1155RentableMock} from "../mocks/ERC1155RentableMock.sol";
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
import {LibAcceptTestSigner} from "../helpers/LibAcceptTestSigner.sol";
import {AccessControlFacet} from "../../src/facets/AccessControlFacet.sol";
import {EncumbranceMutateFacet} from "../../src/facets/EncumbranceMutateFacet.sol";
import {ZeroExProxyMock} from "../mocks/ZeroExProxyMock.sol";
import {MockZeroExLegacyAdapter} from "../mocks/MockZeroExLegacyAdapter.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {VPFIDiscountAccumulatorFacet} from "../../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {defaultQuote} from "../helpers/ForcedSaleQuote.sol";
import {LibTestForcedSalePreview} from "../helpers/LibTestForcedSalePreview.sol";
import {LibTestPayout} from "../helpers/LibTestPayout.sol";
import {LibTestVaultBeacon as LibTestVaultBeaconPayout} from "../helpers/LibTestVaultBeacon.sol";
import {LibTestPriceGuard} from "../helpers/LibTestPriceGuard.sol";
import {LibTestOfferPost} from "../helpers/TestOfferPoster.sol";

/**
 * @title Scenario2b_ERC1155RentalLending
 * @notice End-to-end NFT rental lending lifecycle tests for ERC-1155.
 *         Mirrors Scenario 2a (ERC-721) but exercises the ERC-1155 quantity
 *         path: lender offers 5 of token id 1, daily fee 10e18, 7-day
 *         duration. Prepay = 7*10 + 5% buffer = 73.5e18.
 */
contract Scenario2b_ERC1155RentalLending is Test {
    VaipakamDiamond diamond;
    address owner;
    address lender;
    address borrower;
    uint256 borrowerPk;
    address mockUsdc;
    address mockNft1155;
    address mockZeroExProxy;

    uint256 constant BASIS_POINTS = 10000;
    uint256 constant TREASURY_FEE_BPS = 1000; // 10% (#3649; loans snapshot the live default at origination)
    uint256 constant RENTAL_BUFFER_BPS = 500; // 5%

    uint256 constant DAILY_FEE = 10 ether; // daily fee for the 5-token bundle
    uint256 constant DURATION_DAYS = 7;
    uint256 constant QUANTITY = 5;
    uint256 constant TOKEN_ID = 1;
    uint256 constant TOTAL_RENTAL = DAILY_FEE * DURATION_DAYS; // 70 ether
    uint256 constant BUFFER = (TOTAL_RENTAL * RENTAL_BUFFER_BPS) / BASIS_POINTS; // 3.5 ether
    uint256 constant TOTAL_PREPAY = TOTAL_RENTAL + BUFFER; // 73.5 ether

    DiamondCutFacet cutFacet;
    OfferCreateFacet offerCreateFacet;
    OfferAcceptFacet offerAcceptFacet;
    OfferCancelFacet offerCancelFacet;
    ProfileFacet profileFacet;
    OracleFacet oracleFacet;
    VaipakamNFTFacet nftFacet;
    VaultFactoryFacet vaultFacet;
    LoanFacet loanFacet;
    DefaultedFacet defaultFacet;
    RiskFacet riskFacet;
    RepayFacet repayFacet;
    AdminFacet adminFacet;
    ClaimFacet claimFacet;
    AddCollateralFacet addCollateralFacet;
    AccessControlFacet accessControlFacet;
    HelperTest helperTest;
    VaipakamVaultImplementation vaultImpl;

    address lenderVault;
    address borrowerVault;

    function mockOracleLiquidity(address asset, LibVaipakam.LiquidityStatus status) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, asset),
            abi.encode(status)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.liquidityAnswer.selector, asset),
            abi.encode(status, address(0))
        );
    }

    function mockOraclePrice(address asset, uint256 price, uint8 decimals) internal {
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, asset),
            abi.encode(price, decimals)
        );
    }

    function setUp() public {
        owner = address(this);
        lender = makeAddr("lender");
        (borrower, borrowerPk) = makeAddrAndKey("borrower");

        mockUsdc = address(new ERC20Mock("MockUSDC", "USDC", 18));
        mockNft1155 = address(new ERC1155RentableMock());
        mockZeroExProxy = address(new ZeroExProxyMock());

        ERC20Mock(mockUsdc).mint(borrower, 100_000 ether);
        ERC1155RentableMock(mockNft1155).mint(lender, TOKEN_ID, 10);

        ERC20Mock(mockUsdc).mint(address(mockZeroExProxy), 1_000_000 ether);
        ZeroExProxyMock(mockZeroExProxy).setRate(11, 10);

        cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(owner, address(cutFacet));
        offerCreateFacet = OfferCreateFacet(ArtifactDeploy.deploy(type(OfferCreateFacet).name));
        offerAcceptFacet = OfferAcceptFacet(ArtifactDeploy.deploy(type(OfferAcceptFacet).name));
        offerCancelFacet = OfferCancelFacet(ArtifactDeploy.deploy(type(OfferCancelFacet).name));
        profileFacet = ProfileFacet(ArtifactDeploy.deploy(type(ProfileFacet).name));
        oracleFacet = OracleFacet(ArtifactDeploy.deploy(type(OracleFacet).name));
        nftFacet = VaipakamNFTFacet(ArtifactDeploy.deploy(type(VaipakamNFTFacet).name));
        vaultFacet = VaultFactoryFacet(ArtifactDeploy.deploy(type(VaultFactoryFacet).name));
        loanFacet = LoanFacet(ArtifactDeploy.deploy(type(LoanFacet).name));
        defaultFacet = DefaultedFacet(ArtifactDeploy.deploy(type(DefaultedFacet).name));
        riskFacet = RiskFacet(ArtifactDeploy.deploy(type(RiskFacet).name));
        repayFacet = RepayFacet(ArtifactDeploy.deploy(type(RepayFacet).name));
        adminFacet = AdminFacet(ArtifactDeploy.deploy(type(AdminFacet).name));
        claimFacet = ClaimFacet(ArtifactDeploy.deploy(type(ClaimFacet).name));
        addCollateralFacet = AddCollateralFacet(ArtifactDeploy.deploy(type(AddCollateralFacet).name));
        accessControlFacet = AccessControlFacet(ArtifactDeploy.deploy(type(AccessControlFacet).name));
        helperTest = new HelperTest();
        vaultImpl = new VaipakamVaultImplementation(address(0), LibTestVaultEndpoints.treasuryOnly(), LibTestVaultEndpoints.codeSet());

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](29);
        cuts[0] = IDiamondCut.FacetCut({facetAddress: address(offerCreateFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getOfferCreateFacetSelectors()});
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
        cuts[1] = IDiamondCut.FacetCut({facetAddress: address(profileFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getProfileFacetSelectors()});
        cuts[2] = IDiamondCut.FacetCut({facetAddress: address(oracleFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getOracleFacetSelectors()});
        cuts[3] = IDiamondCut.FacetCut({facetAddress: address(nftFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getVaipakamNFTFacetSelectors()});
        cuts[4] = IDiamondCut.FacetCut({facetAddress: address(vaultFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getVaultFactoryFacetSelectors()});
        cuts[5] = IDiamondCut.FacetCut({facetAddress: address(loanFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getLoanFacetSelectors()});
        cuts[6] = IDiamondCut.FacetCut({facetAddress: address(riskFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getRiskFacetSelectors()});
        cuts[7] = IDiamondCut.FacetCut({facetAddress: address(repayFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getRepayFacetSelectors()});
        cuts[8] = IDiamondCut.FacetCut({facetAddress: address(adminFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getAdminFacetSelectors()});
        cuts[9] = IDiamondCut.FacetCut({facetAddress: address(defaultFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getDefaultedFacetSelectors()});
        cuts[10] = IDiamondCut.FacetCut({facetAddress: address(claimFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getClaimFacetSelectors()});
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

        LibTestVaultBeacon.install(address(diamond), address(this));
        LibTestVaultBeaconPayout.installDepository(address(diamond));
        LibTestPositionNFT.install(address(diamond), address(this));
        LibTestVaultBeacon.setTreasury(address(diamond), address(diamond));
        AdminFacet(address(diamond)).setZeroExProxy(mockZeroExProxy);
        AdminFacet(address(diamond)).setallowanceTarget(mockZeroExProxy);

        // Phase 7a: register the legacy ZeroEx shim as adapter slot 0
        // so triggerLiquidation / triggerDefault / claimAsLenderWithRetry
        // route through LibSwap into the existing ZeroExProxyMock.
        AdminFacet(address(diamond)).addSwapAdapter(
            address(new MockZeroExLegacyAdapter(address(mockZeroExProxy)))
        );

        vm.prank(borrower);
        ERC20(mockUsdc).approve(address(diamond), type(uint256).max);

        mockOracleLiquidity(mockUsdc, LibVaipakam.LiquidityStatus.Liquid);
        mockOracleLiquidity(mockNft1155, LibVaipakam.LiquidityStatus.Illiquid);
        mockOraclePrice(mockUsdc, 1e8, 8);
        mockOraclePrice(mockNft1155, 1e8, 8);
        vm.mockCall(
            mockNft1155,
            abi.encodeWithSelector(IERC20Metadata.decimals.selector),
            abi.encode(uint8(18))
        );

        vm.prank(owner);
        ProfileFacet(address(diamond)).setTradeAllowance("US", "US", true);
        vm.prank(lender);
        ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(borrower);
        ProfileFacet(address(diamond)).setUserCountry("US");

        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier2);
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(borrower, LibVaipakam.KYCTier.Tier2);

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(2e18)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector),
            abi.encode(5000)
        );

        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(mockUsdc, 8000);

        lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        borrowerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);

        vm.prank(borrower);
        ERC20(mockUsdc).approve(borrowerVault, type(uint256).max);
        vm.prank(lender);
        ERC20(mockUsdc).approve(lenderVault, type(uint256).max);
        vm.prank(lender);
        IERC1155(mockNft1155).setApprovalForAll(address(diamond), true);
        vm.prank(lender);
        IERC1155(mockNft1155).setApprovalForAll(lenderVault, true);
    }

    /// @dev Creates the lender's ERC1155 rental offer and has the borrower accept.
    function _createAndAcceptNftRental() internal returns (uint256 loanId) {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: address(mockNft1155),
                amount: DAILY_FEE,
                interestRateBps: 0,
                collateralAsset: address(0),
                collateralAmount: 0,
                durationDays: DURATION_DAYS,
                assetType: LibVaipakam.AssetType.ERC1155,
                tokenId: TOKEN_ID,
                quantity: QUANTITY,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockUsdc,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: DAILY_FEE,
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

        LibAcceptTestSigner.signAndAccept(address(diamond), borrower, borrowerPk, offerId);
        loanId = 1;
    }

    /**
     * @notice Scenario 2b — ERC1155 Rental Full Lifecycle (Happy Path)
     *         1. Lender creates offer (5 of id 1) → vault holds the tokens
     *         2. Borrower accepts → prepay locked, user rights set
     *         3. Warp 7 days, borrower repays
     *         4. Lender claims → rental fees minus treasury, ERC1155 returned
     *         5. Borrower claims → buffer refund
     *         6. Loan Settled
     */
    function test_Scenario2b_ERC1155Rental_FullLifecycle() public {
        uint256 borrowerUsdcBefore = IERC20(mockUsdc).balanceOf(borrower);

        // Precondition: full 10-unit bundle in lender's wallet.
        assertEq(
            IERC1155(mockNft1155).balanceOf(lender, TOKEN_ID),
            10,
            "Lender starts with the full 10 bundle"
        );

        uint256 loanId = _createAndAcceptNftRental();

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.principal, DAILY_FEE, "principal should be the daily fee");
        assertEq(loan.durationDays, DURATION_DAYS, "duration 7 days");
        assertEq(loan.prepayAsset, mockUsdc, "prepay asset should be USDC");
        assertEq(uint8(loan.assetType), uint8(LibVaipakam.AssetType.ERC1155), "ERC1155 asset type");
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Active), "loan Active");
        assertEq(loan.lender, lender, "lender mismatch");
        assertEq(loan.borrower, borrower, "borrower mismatch");
        assertEq(loan.tokenId, TOKEN_ID, "token id should be 1");
        assertEq(loan.quantity, QUANTITY, "quantity should be 5");
        assertEq(loan.principalAsset, address(mockNft1155), "principal asset should be the ERC1155");

        // Bundle still sits in lender's vault while the rental is live.
        assertEq(
            IERC1155(mockNft1155).balanceOf(lenderVault, TOKEN_ID),
            QUANTITY,
            "Vault retains ERC1155 while rental is live"
        );
        assertEq(
            IERC1155(mockNft1155).balanceOf(borrower, TOKEN_ID),
            0,
            "Borrower never physically holds the ERC1155 (user rights only)"
        );

        vm.warp(block.timestamp + DURATION_DAYS * 1 days);

        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Repaid), "loan Repaid");

        (address lenderClaimAsset, uint256 lenderClaimAmount, bool lenderClaimed) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertEq(lenderClaimAsset, mockUsdc, "lender claim asset USDC");
        assertFalse(lenderClaimed, "lender not yet claimed");

        uint256 treasuryShare = (TOTAL_RENTAL * TREASURY_FEE_BPS) / BASIS_POINTS;
        uint256 expectedLenderShare = TOTAL_RENTAL - treasuryShare;
        assertEq(lenderClaimAmount, expectedLenderShare, "lender claim amount mismatch");

        uint256 lenderUsdcBefore = IERC20(mockUsdc).balanceOf(lender);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        LibTestPayout.withdrawAllFree(address(diamond), lender);

        assertEq(
            IERC20(mockUsdc).balanceOf(lender),
            lenderUsdcBefore + expectedLenderShare,
            "lender USDC balance mismatch after claim"
        );
        // ERC1155 returned from vault to lender
        assertEq(
            IERC1155(mockNft1155).balanceOf(lender, TOKEN_ID)
                + IERC1155(mockNft1155).balanceOf(VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender), TOKEN_ID),
            10, // back to full bundle: the lent units return to the lender's vault (#3205 part 2)
            "ERC1155 bundle returned to lender on claim"
        );
        assertEq(
            IERC1155(mockNft1155).balanceOf(lenderVault, TOKEN_ID),
            5,
            "the lent units are back in the lender's vault after the claim (#3205 part 2)"
        );

        (address borrowerClaimAsset, uint256 borrowerClaimAmount, bool borrowerClaimed) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);
        assertEq(borrowerClaimAsset, mockUsdc, "borrower claim asset USDC");
        assertFalse(borrowerClaimed, "borrower not yet claimed");
        assertEq(borrowerClaimAmount, BUFFER, "borrower refund should be the buffer");

        uint256 borrowerUsdcBeforeClaim = IERC20(mockUsdc).balanceOf(borrower);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        LibTestPayout.withdrawAllFree(address(diamond), borrower);

        assertEq(
            IERC20(mockUsdc).balanceOf(borrower),
            borrowerUsdcBeforeClaim + BUFFER,
            "borrower USDC balance mismatch after claim"
        );

        loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Settled), "loan Settled");

        uint256 borrowerUsdcAfter = IERC20(mockUsdc).balanceOf(borrower);
        uint256 borrowerSpent = borrowerUsdcBefore - borrowerUsdcAfter;
        assertEq(borrowerSpent, TOTAL_RENTAL, "net cost should equal total rental");
    }

    /**
     * @notice Scenario 2b — ERC1155 Rental Default Path
     *         Warps past duration + grace, permissionless defaultOrLiquidate,
     *         lender gets full prepay (minus treasury) + bundle; borrower claim = 0.
     */
    function test_Scenario2b_ERC1155Rental_Default() public {
        uint256 loanId = _createAndAcceptNftRental();

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Active), "loan Active");

        // Bundle parked in lender's vault while rental is live.
        assertEq(
            IERC1155(mockNft1155).balanceOf(lenderVault, TOKEN_ID),
            QUANTITY,
            "vault holds rental bundle"
        );

        uint256 endTime = loan.startTime + DURATION_DAYS * 1 days;
        uint256 gracePeriod = 1 days;
        vm.warp(endTime + gracePeriod + 1);

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted), "loan Defaulted");

        (address lenderClaimAsset, uint256 lenderClaimAmount, bool lenderClaimed) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertEq(lenderClaimAsset, mockUsdc, "lender claim asset USDC");
        assertFalse(lenderClaimed, "lender not yet claimed");

        uint256 defaultTreasuryFee = (TOTAL_RENTAL * TREASURY_FEE_BPS) / BASIS_POINTS;
        uint256 expectedLenderDefault = TOTAL_RENTAL - defaultTreasuryFee;
        assertEq(
            lenderClaimAmount,
            expectedLenderDefault,
            "lender should get prepay minus treasury on default"
        );

        uint256 lenderUsdcBefore = IERC20(mockUsdc).balanceOf(lender);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        LibTestPayout.withdrawAllFree(address(diamond), lender);

        assertEq(
            IERC20(mockUsdc).balanceOf(lender),
            lenderUsdcBefore + expectedLenderDefault,
            "lender USDC mismatch after default claim"
        );
        // ERC1155 returned to lender on default (rental bundle reverts to owner)
        assertEq(
            IERC1155(mockNft1155).balanceOf(lender, TOKEN_ID)
                + IERC1155(mockNft1155).balanceOf(VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender), TOKEN_ID),
            10, // the lent units return to the lender's vault (#3205 part 2)
            "ERC1155 bundle returned to lender on default"
        );

        (, uint256 borrowerClaimAmount,) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);
        assertEq(borrowerClaimAmount, 0, "borrower has no claim on default");
    }
}
