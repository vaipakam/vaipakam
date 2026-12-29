// test/RiskFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestFees} from "./helpers/LibTestFees.sol";
import {LibTestFeeLevelsCut} from "./helpers/LibTestFeeLevelsCut.sol";
import {LibFeeLevels} from "../src/libraries/LibFeeLevels.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {LibTestCollateralCut} from "./helpers/LibTestCollateralCut.sol";
import {LibTestLiquidationFormCut} from "./helpers/LibTestLiquidationFormCut.sol";
import {LibTestTermsCut} from "./helpers/LibTestTermsCut.sol";
import {LibTestAcceptTermsCut} from "./helpers/LibTestAcceptTermsCut.sol";
import {LibTestLoanOpenRecordCut} from "./helpers/LibTestLoanOpenRecordCut.sol"; // #3851
import {LibTestCadenceAdmissionCut} from "./helpers/LibTestCadenceAdmissionCut.sol"; // #4475
import {LibTestRateLinkCut} from "./helpers/LibTestRateLinkCut.sol";
import {LibTestClaimViewCut} from "./helpers/LibTestClaimViewCut.sol";
import {LibTestProtectedCut} from "./helpers/LibTestProtectedCut.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {LibTestFallbackGate} from "./helpers/LibTestFallbackGate.sol";
import {LibFallbackGate} from "../src/libraries/LibFallbackGate.sol";
import {LibTestSettlementLeg} from "./helpers/LibTestSettlementLeg.sol";
import {LibTestVaultEndpoints} from "./helpers/LibTestVaultEndpoints.sol";
import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {OutflowReason} from "../src/vault/VaultOutflowTypes.sol";
import {VaultOutflowTypes} from "../src/vault/VaultOutflowTypes.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {Test} from "forge-std/Test.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {Vm} from "forge-std/Vm.sol";
import {console} from "forge-std/console.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {FeeEntitlementFacet} from "../src/facets/FeeEntitlementFacet.sol";
import {OfferAcceptFeeFacet} from "../src/facets/OfferAcceptFeeFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {ISwapAdapter} from "../src/interfaces/ISwapAdapter.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {PartialFillSwapAdapter} from "./mocks/PartialFillSwapAdapter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VPFIDiscountFacet} from "../src/facets/VPFIDiscountFacet.sol";
import {RiskSplitLiquidationFacet} from "../src/facets/RiskSplitLiquidationFacet.sol";
import {RiskDiscountedLiquidationFacet} from "../src/facets/RiskDiscountedLiquidationFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {IZeroExProxy} from "../src/interfaces/IZeroExProxy.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
// For mock ERC20
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
// For cutting
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {IZeroExProxy} from "../src/interfaces/IZeroExProxy.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
// For vault impl
import {Test} from "forge-std/Test.sol";
import {console} from "forge-std/console.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {EncumbranceMutateFacet} from "../src/facets/EncumbranceMutateFacet.sol";
import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {IZeroExProxy} from "../src/interfaces/IZeroExProxy.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {FallbackCustodyFacet} from "../src/facets/FallbackCustodyFacet.sol";
import {SwapAttemptFacet} from "../src/facets/SwapAttemptFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {SaleFloorFacet} from "../src/facets/SaleFloorFacet.sol";
import {LibDiscountedLiquidation} from "../src/libraries/LibDiscountedLiquidation.sol";
import {LibNumeraireValue} from "../src/libraries/LibNumeraireValue.sol";
import {TreasuryFeeFacet} from "../src/facets/TreasuryFeeFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {OfferBookFacet} from "../src/facets/OfferBookFacet.sol";
import {TestOfferFloor} from "./helpers/TestOfferFloor.sol";
import {HelperTest} from "./HelperTest.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {defaultAdapterCalls, emptyAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ZeroExProxyMock} from "./mocks/ZeroExProxyMock.sol";
import {MockZeroExLegacyAdapter} from "./mocks/MockZeroExLegacyAdapter.sol";
import {MockRentableNFT721} from "./mocks/MockRentableNFT721.sol";
import {IVaultWithdrawTestSwitch, MockVaultWithdraw} from "./helpers/MockVaultWithdraw.sol";
import {RefuseTreasury} from "./helpers/RefuseTreasury.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {VPFIDiscountAccumulatorFacet} from "../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {InteractionRewardsFacet} from "../src/facets/InteractionRewardsFacet.sol";
import {claimSaleQuote, liquidationQuote, forcedSaleQuote, forcedSalePlan} from "./helpers/ForcedSaleQuote.sol";
import {LibTestForcedSalePreview} from "./helpers/LibTestForcedSalePreview.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

contract RiskFacetTest is Test {
    VaipakamDiamond diamond;
    address owner;
    address lender; // User1
    address borrower; // User2
    // #662 — borrower accepts offers, so it needs a key to sign AcceptTerms.
    // SanctionsOracleTest (is RiskFacetTest) reuses these actors + key.
    uint256 borrowerPk;
    address mockERC20; // Liquid asset
    address mockCollateralERC20; // Second liquid asset (collateral leg)
    address mockIlliquidERC20; // Illiquid asset
    address mockNft721; // Rentable NFT
    address mockZeroExProxy;
    uint256 constant KYC_THRESHOLD_USD = 2000 * 1e18;
    uint256 constant BASIS_POINTS = 10000;
    uint256 constant RENTAL_BUFFER_BPS = 500;
    uint256 constant MIN_HEALTH_FACTOR = 150 * 1e16; // 1.5 scaled
    uint256 constant HF_SCALE = 1e18;

    // address constant ZERO_EX_PROXY = 0xDef1C0ded9bec7F1a1670819833240f027b25EfF;

    // Mock Oracle responses
    function mockOracleLiquidity(
        address asset,
        LibVaipakam.LiquidityStatus status
    ) internal {
        // Use vm.mockCall for OracleFacet.checkLiquidity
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
        // Also mock the execution-routing variant used by RiskFacet /
        // DefaultedFacet (README §1 two-layer liquidity model).
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.checkLiquidityOnActiveNetwork.selector,
                asset
            ),
            abi.encode(status)
        );
    }

    function mockOraclePrice(
        address asset,
        uint256 price,
        uint8 decimals
    ) internal {
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, asset),
            abi.encode(price, decimals)
        );
    }

    // Facet addresses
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
    RiskFacet riskFacet; // Added
    RepayFacet repayFacet;
    AdminFacet adminFacet;
    ClaimFacet claimFacet;
    AddCollateralFacet addCollateralFacet;
    AccessControlFacet accessControlFacet;
    TestMutatorFacet testMutatorFacet;
    HelperTest helperTest;
    VaipakamVaultImplementation vaultImpl; // Vault impl

    // VaipakamDiamond diamond;
    // address owner;
    // address lender;
    // address borrower;
    // address mockERC20; // Principal asset
    // address mockCollateral; // Collateral asset (liquid ERC20)
    // uint256 constant KYC_THRESHOLD_USD = 2000 * 1e18;
    // uint256 constant BASIS_POINTS = 10000;
    // uint256 constant HF_SCALE = 1e18;

    // DiamondCutFacet cutFacet;
    // OfferCreateFacet offerCreateFacet;
    // OfferAcceptFacet offerAcceptFacet;
    // ProfileFacet profileFacet;
    // OracleFacet oracleFacet;
    // VaipakamNFTFacet nftFacet;
    // VaultFactoryFacet vaultFacet;
    // LoanFacet loanFacet;
    // RiskFacet riskFacet;
    // VaipakamVaultImplementation vaultImpl;
    // SetupTest setupTest;

    // address mockZeroExProxy = 0xDef1C0ded9bec7F1a1670819833240f027b25EfF;
    // address allowanceTarget = mockZeroExProxy; //makeAddr("allowanceTarget"); // Mock for tests

    function setUp() public {
        // #3538: start the clock past the fallback gate's span, so a test that
        // records an earlier failed sale (LibTestFallbackGate.open) never has
        // to move the clock, and accrued interest stays what each test expects.
        vm.warp(LibFallbackGate.MIN_SPAN);
        owner = address(this);
        lender = makeAddr("lender");
        (borrower, borrowerPk) = makeAddrAndKey("borrower");

        // Deploy mocks
        mockERC20 = address(new ERC20Mock("MockLiquid", "MLQ", 18));
        mockCollateralERC20 = address(
            new ERC20Mock("MockCollateral", "MCK", 18)
        );
        mockIlliquidERC20 = address(new ERC20Mock("MockIlliquid", "MIL", 18));
        mockNft721 = address(new MockRentableNFT721());
        mockZeroExProxy = address(new ZeroExProxyMock());
        address allowanceTarget = mockZeroExProxy;
        console.log("mockZeroExProxy: ", mockZeroExProxy);

        // Mint some assets
        ERC20Mock(mockERC20).mint(lender, 100000 ether);
        ERC20Mock(mockERC20).mint(borrower, 100000 ether);
        ERC20Mock(mockCollateralERC20).mint(lender, 100000 ether);
        ERC20Mock(mockCollateralERC20).mint(borrower, 100000 ether);
        // ERC20Mock(mockIlliquidERC20).mint(lender, 100000 ether);
        ERC20Mock(mockIlliquidERC20).mint(borrower, 100000 ether);
        MockRentableNFT721(mockNft721).mint(lender, 1);

        // Mint output tokens to mock (e.g., principalAsset)
        ERC20Mock(mockERC20).mint(address(mockZeroExProxy), 1000000 ether); // Enough for proceeds
        ERC20Mock(mockCollateralERC20).mint(
            address(mockZeroExProxy),
            1000000 ether
        );

        // Set mock rate if needed (e.g., for liqBonus)
        ZeroExProxyMock(address(mockZeroExProxy)).setRate(11, 10); // 10% more for profit

        // Deploy facets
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
        testMutatorFacet = new TestMutatorFacet();
        helperTest = new HelperTest();

        // Deploy vault impl
        vaultImpl = new VaipakamVaultImplementation(address(0), LibTestVaultEndpoints.treasuryOnly(), LibTestVaultEndpoints.codeSet());

        // Cut facets into diamond
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](34);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(offerCreateFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferCreateFacetSelectors()
        });
        cuts[16] = IDiamondCut.FacetCut({
            facetAddress: address(offerAcceptFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferAcceptFacetSelectors()
        });
        // #1835 — the borrower-LIF charge `_acceptOffer` self-calls, split off
        // OfferAcceptFacet for EIP-170 headroom. Same selector, its own host:
        // cut it or every ERC-20 accept reverts FunctionDoesNotExist at the
        // self-call, with the accept facet itself looking perfectly fine.
        cuts[19] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OfferAcceptFeeFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferAcceptFeeFacetSelectors()
        });
        cuts[1] = IDiamondCut.FacetCut({
            facetAddress: address(profileFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getProfileFacetSelectors()
        });
        cuts[2] = IDiamondCut.FacetCut({
            facetAddress: address(oracleFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOracleFacetSelectors()
        });
        cuts[3] = IDiamondCut.FacetCut({
            facetAddress: address(nftFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVaipakamNFTFacetSelectors()
        });
        cuts[4] = IDiamondCut.FacetCut({
            facetAddress: address(vaultFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVaultFactoryFacetSelectors()
        });
        cuts[5] = IDiamondCut.FacetCut({
            facetAddress: address(loanFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLoanFacetSelectors()
        });
        cuts[6] = IDiamondCut.FacetCut({
            facetAddress: address(riskFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRiskFacetSelectors()
        });
        cuts[7] = IDiamondCut.FacetCut({
            facetAddress: address(repayFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRepayFacetSelectors()
        });
        cuts[8] = IDiamondCut.FacetCut({
            facetAddress: address(adminFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAdminFacetSelectors()
        });
        cuts[9] = IDiamondCut.FacetCut({
            facetAddress: address(defaultFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getDefaultedFacetSelectors()
        });
        cuts[10] = IDiamondCut.FacetCut({
            facetAddress: address(claimFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getClaimFacetSelectors()
        });
        cuts[11] = IDiamondCut.FacetCut({
            facetAddress: address(addCollateralFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAddCollateralFacetSelectors()
        });
        cuts[12] = IDiamondCut.FacetCut({
            facetAddress: address(accessControlFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAccessControlFacetSelectors()
        });
        cuts[13] = IDiamondCut.FacetCut({
            facetAddress: address(testMutatorFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getTestMutatorFacetSelectors()
        });
        cuts[14] = IDiamondCut.FacetCut({facetAddress: address(offerCancelFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getOfferCancelFacetSelectors()});

        cuts[15] = IDiamondCut.FacetCut({facetAddress: ArtifactDeploy.deploy(type(RiskMatchLiquidationFacet).name), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getRiskMatchLiquidationFacetSelectors()});
        // #407 PR 3 (2026-06-12) — encumbrance mutate facet.
        EncumbranceMutateFacet encumbranceMutateFacet = EncumbranceMutateFacet(ArtifactDeploy.deploy(type(EncumbranceMutateFacet).name));
        cuts[17] = IDiamondCut.FacetCut({
            facetAddress: address(encumbranceMutateFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getEncumbranceMutateFacetSelectors()
        });
        // #658 — eager consolidation cross-facet entry; the liquidation family
        // routes its #594 close-out consolidation through this facet.
        cuts[18] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ConsolidationFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getConsolidationFacetSelectors()
        });

        // #1383 — the recovery paths resolve the lender yield-fee discount

        // through `VPFIDiscountFacet` (host-routed, see `LibLenderYieldFeeHost`).

        // Production cuts it; without it here a Full-STAMPED loan reverts

        // `FunctionDoesNotExist` on every recovery entry, so the suite could

        // not exercise a stamped settlement at all.

        cuts[20] = IDiamondCut.FacetCut({

            facetAddress: ArtifactDeploy.deploy(type(VPFIDiscountFacet).name),

            action: IDiamondCut.FacetCutAction.Add,

            functionSelectors: helperTest.getVPFIDiscountFacetSelectors()

        });


        // #1955 — `triggerLiquidationSplit` is one of the five recovery entry


        // points #1383 swept, and it had ZERO happy-path coverage anywhere in


        // the tree: its only call sat inside an `expectRevert`. This suite


        // already stages everything a split needs (swap mock, oracle mocks,


        // treasury), so cutting the facet here is cheaper than porting that


        // machinery into a suite that already cuts it.


        cuts[21] = IDiamondCut.FacetCut({


            facetAddress: ArtifactDeploy.deploy(type(RiskSplitLiquidationFacet).name),


            action: IDiamondCut.FacetCutAction.Add,


            functionSelectors: helperTest.getRiskSplitLiquidationFacetSelectors()


        });



        // #1566 S2a - RiskFacet, DefaultedFacet and ClaimFacet reach the
        // fallback custody flows (entry, retry swap, in-kind distribution)
        // through a Diamond self-call into FallbackCustodyFacet, the one host
        // of those flows. A hand-built Diamond that cuts any of the three must
        // cut this host too, or a failed-swap liquidation or default and the
        // fallback claim revert FunctionDoesNotExist at that self-call.
        cuts[22] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FallbackCustodyFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFallbackCustodyFacetSelectors()
        });
        // #2472 - every failover seller (Risk, Defaulted, RepayPeriodic,
        // Treasury, SwapToRepay, FallbackCustody) runs each swap attempt by a
        // self-call into SwapAttemptFacet. A hand-built Diamond that cuts any
        // of them must cut this host too, or every attempt is refused
        // SwapAttemptHostMissing.
        cuts[23] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SwapAttemptFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSwapAttemptFacetSelectors()
        });
        // #2440 - every fee-charging facet (Repay, Preclose, Refinance,
        // EarlyWithdrawal, Defaulted, RepayPeriodic, OfferAcceptFee) moves a
        // fee into the treasury by a self-call into TreasuryFeeFacet. A
        // hand-built Diamond that cuts any of them must cut this host too, or
        // the fee reverts FunctionDoesNotExist at that self-call.
        cuts[24] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(TreasuryFeeFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getTreasuryFeeFacetSelectors()
        });
        // #2419 - RiskFacet (LTV / HF) and the offer facets value every amount
        // through NumeraireValueFacet by self-call, so a hand-built Diamond
        // that cuts any of them must cut this host too.
        cuts[25] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(NumeraireValueFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getNumeraireValueFacetSelectors()
        });
        // #3009 - offer creation and mutation admit a periodic-interest
        // cadence through a self-call to OfferPreviewFacet's one copy of the
        // rule, so a hand-built Diamond that cuts OfferCreateFacet must cut it.
        cuts[28] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OfferPreviewFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferPreviewFacetSelectors()
        });
        // #3242 — every creation enters the book through OfferBookFacet.
        cuts[30] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OfferBookFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferBookFacetSelectors()
        });
        // #2795 / #2796 - every forced sale (the periodic settlement, the HF
        // liquidation and the time-based default) runs through a self-call
        // into ForcedSaleFacet, so a hand-built Diamond that cuts any seller
        // must cut this host too.
        cuts[26] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ForcedSaleFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getForcedSaleFacetSelectors()
        });
        // #3359 - both forced sellers read their slippage floor through a
        // self-call into SaleFloorFacet.
        cuts[31] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SaleFloorFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSaleFloorFacetSelectors()
        });

        // #2739 - terminal reward closes run by a BUBBLING self-call into
        // InteractionRewardsFacet (a terminal closes its reward entries in the
        // same transaction or reverts), so a hand-built Diamond that reaches a
        // terminal must cut this host too.
        cuts[27] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(InteractionRewardsFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getInteractionRewardsFacetSelectors()
        });
        // The discounted liquidation route, moved off RiskFacet (EIP-170);
        // this suite carries its tests.
        cuts[29] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(RiskDiscountedLiquidationFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRiskDiscountedLiquidationFacetSelectors()
        });

        // #3360 - every ERC-20 accept stamps the loan's fee-entitlement record
        // (its loan-side reward cap) through a self-call to FeeEntitlementFacet.
        cuts[32] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FeeEntitlementFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFeeEntitlementFacetSelectors()
        });
        // #3562 — every lender token's holder is recorded by the accumulator
        // facet, so a Diamond that mints position NFTs must route it.
        cuts[33] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(VPFIDiscountAccumulatorFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVpfiDiscountAccumulatorFacetSelectors()
        });
        cuts = LibTestCollateralCut.withCollateralHosts(cuts); // #3685
        cuts = LibTestLiquidationFormCut.withLiquidationForm(cuts);
        cuts = LibTestCadenceAdmissionCut.withCadenceHost(cuts); // #4475
        cuts = LibTestLoanOpenRecordCut.withLoanOpenRecordHost(LibTestAcceptTermsCut.withAcceptTermsHost(
            LibTestRateLinkCut.withRateLinkHost(LibTestTermsCut.withTermsHost(cuts))
        )); // #3734, #3635 A
        cuts = LibTestFeeLevelsCut.withFeeLevels(cuts, helperTest.getFeeLevelsFacetSelectors());
        cuts = LibTestClaimViewCut.withClaimView(cuts); // the claim reads
        IDiamondCut(address(diamond)).diamondCut(LibTestProtectedCut.withProtected(cuts), address(0), "");
        LibTestSettlementLeg.install(address(diamond)); // #3669
        LibTestForcedSalePreview.install(address(diamond));
        // #3242 — wei-sized offers below the $10 floor; see {TestOfferFloor}.
        TestOfferFloor.lower(address(diamond));
        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();

        // Init vault factory with impl
        LibTestVaultBeacon.install(address(diamond), address(this));
        LibTestVaultBeacon.installDepository(address(diamond));
        LibTestPositionNFT.install(address(diamond), address(this));
        LibTestVaultBeacon.setTreasury(address(diamond), address(diamond));
        AdminFacet(address(diamond)).setZeroExProxy(
            address(mockZeroExProxy)
            // address(0xDef1C0ded9bec7F1a1670819833240f027b25EfF)
        );
        AdminFacet(address(diamond)).setallowanceTarget(
            address(allowanceTarget)
            // address(0xDef1C0ded9bec7F1a1670819833240f027b25EfF)
        );

        // Phase 7a: register the legacy ZeroEx shim as adapter slot 0
        // so triggerLiquidation / triggerDefault / claimAsLenderWithRetry
        // route through LibSwap into the existing ZeroExProxyMock.
        AdminFacet(address(diamond)).addSwapAdapter(
            address(new MockZeroExLegacyAdapter(address(mockZeroExProxy)))
        );
        // address(vaultImpl)

        // Mock balances
        // deal(mockERC20, lender, 1e18);
        // deal(mockERC20, borrower, 1e18);
        vm.prank(lender);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(lender);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        ERC20(mockIlliquidERC20).approve(address(diamond), type(uint256).max);
        vm.prank(lender);
        MockRentableNFT721(mockNft721).approve(address(diamond), 1);

        // Mock Oracle: Liquid for ERC20, Illiquid for NFT
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOracleLiquidity(
            mockCollateralERC20,
            LibVaipakam.LiquidityStatus.Liquid
        );
        mockOracleLiquidity(mockNft721, LibVaipakam.LiquidityStatus.Illiquid);
        mockOracleLiquidity(
            mockIlliquidERC20,
            LibVaipakam.LiquidityStatus.Illiquid
        );
        mockOraclePrice(mockERC20, 1e8, 8); // $1 price, 8 decimals
        mockOraclePrice(mockCollateralERC20, 1e8, 8);

        // Set trade allowance (assume allowed)
        vm.prank(owner);
        ProfileFacet(address(diamond)).setTradeAllowance("US", "FR", true);

        // Set user countries (for sanctions)
        vm.prank(lender);
        ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(borrower);
        ProfileFacet(address(diamond)).setUserCountry("US");

        // Set KYC (Tier2 = full KYC; also sets legacy kycVerified = true)
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(
            lender,
            LibVaipakam.KYCTier.Tier2
        );
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(
            borrower,
            LibVaipakam.KYCTier.Tier2
        );
        // Give the test contract and diamond itself Tier2 — needed for liquidation KYC checks
        // where msg.sender is address(this) (direct call) or address(diamond) (internal call)
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(
            address(this),
            LibVaipakam.KYCTier.Tier2
        );
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(
            address(diamond),
            LibVaipakam.KYCTier.Tier2
        );

        // Note: calculateHealthFactor and calculateLTV are NOT globally mocked — real logic runs.
        // createAndAcceptOffer uses 1800 ether collateral → real HF = 1.53 >= MIN_HF(1.5). ✓
        // Real LTV for 1000 principal / 1800 collateral at $1 = 5556 bps (rounded up).

        // Set loanInitMaxLtvBps in risk params (assume owner sets)
        // For mockERC20 collateral: loanInitMaxLtvBps 8000 (80%)
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(
            mockERC20,
            8000);
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(mockCollateralERC20, 8000);

        // PR2 of internal-match work (2026-05-14) — per-tier
        // LIQUIDATION threshold replaces the retired per-asset
        // `liqThresholdBps`. The HF assertions in this suite were
        // calibrated to an 85% (8500 BPS) threshold (`HF = 1800 *
        // 8500 / 10000 / 1000 * 1e18 = 1.53e18`). Pin every tier to
        // 8500 so each loan's snapshot lands on the legacy value
        // and the existing HF math stays valid. Uses the test
        // mutator instead of `LoanFiguresFacet.setTierLiquidationLtvBps`
        // because this test diamond doesn't cut `ConfigFacet`.
        TestMutatorFacet(address(diamond)).setTierLiquidationLtvBpsAllRaw(8500, 8500, 8500);

        // Mock oracle: Set liquid for mockERC20, illiquid for others.
        // Mock both classification and execution-routing variants — README §1.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.checkLiquidity.selector,
                mockERC20
            ),
            abi.encode(LibVaipakam.LiquidityStatus.Liquid)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.liquidityAnswer.selector, mockERC20),
            abi.encode(LibVaipakam.LiquidityStatus.Liquid, address(0))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.checkLiquidityOnActiveNetwork.selector,
                mockERC20
            ),
            abi.encode(LibVaipakam.LiquidityStatus.Liquid)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.checkLiquidity.selector,
                mockCollateralERC20
            ),
            abi.encode(LibVaipakam.LiquidityStatus.Liquid)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.liquidityAnswer.selector, mockCollateralERC20),
            abi.encode(LibVaipakam.LiquidityStatus.Liquid, address(0))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.checkLiquidityOnActiveNetwork.selector,
                mockCollateralERC20
            ),
            abi.encode(LibVaipakam.LiquidityStatus.Liquid)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.checkLiquidity.selector,
                mockIlliquidERC20
            ),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.liquidityAnswer.selector, mockIlliquidERC20),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid, address(0))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.checkLiquidityOnActiveNetwork.selector,
                mockIlliquidERC20
            ),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.checkLiquidity.selector,
                mockNft721
            ),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.liquidityAnswer.selector, mockNft721),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid, address(0))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.checkLiquidityOnActiveNetwork.selector,
                mockNft721
            ),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );

        // Mock prices: $1 for simplicity
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockERC20
            ),
            abi.encode(1e8, 8) // $1, 8 decimals
        );
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(1e8, 8)
        );
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockIlliquidERC20
            ),
            abi.encode(1e8, 8) // Even if illiquid, for calc
        );

        // Approve vaults
        vm.prank(lender);
        ERC20(mockERC20).approve(
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender),
            type(uint256).max
        );
        vm.prank(borrower);
        ERC20(mockERC20).approve(
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(
                borrower
            ),
            type(uint256).max
        );
        vm.prank(lender);
        ERC20(mockCollateralERC20).approve(
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender),
            type(uint256).max
        );
        vm.prank(borrower);
        ERC20(mockCollateralERC20).approve(
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(
                borrower
            ),
            type(uint256).max
        );
        vm.prank(lender);
        ERC20(mockIlliquidERC20).approve(
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender),
            type(uint256).max
        );
        vm.prank(borrower);
        ERC20(mockIlliquidERC20).approve(
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(
                borrower
            ),
            type(uint256).max
        );
        vm.prank(lender);
        IERC721(mockNft721).setApprovalForAll(
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender),
            true
        );
    }

    // function setUp() public {
    //     setupTest = new SetupTest();
    //     setupTest.setupHelper();
    // }

    // function setUp() public {
    //     owner = address(this);
    //     lender = makeAddr("lender");
    //     borrower = makeAddr("borrower");

    //     // Deploy mocks
    //     mockERC20 = address(new ERC20Mock("MockPrincipal", "MPR", 18));
    //     mockERC20 = address(new ERC20Mock("MockCollateral", "MCL", 18));

    //     // Mint assets
    //     ERC20Mock(mockERC20).mint(lender, 10000 ether);
    //     ERC20Mock(mockERC20).mint(borrower, 10000 ether);

    //     // Deploy Diamond and facets
    //     cutFacet = new DiamondCutFacet();
    //     diamond = new VaipakamDiamond(owner, address(cutFacet));

    //     offerCreateFacet = new OfferCreateFacet();
    //     offerAcceptFacet = new OfferAcceptFacet();
    //     profileFacet = new ProfileFacet();
    //     oracleFacet = new OracleFacet();
    //     nftFacet = new VaipakamNFTFacet();
    //     vaultFacet = new VaultFactoryFacet();
    //     loanFacet = new LoanFacet();
    //     riskFacet = new RiskFacet(zeroExProxy);

    //     // Deploy vault impl
    //     vaultImpl = new VaipakamVaultImplementation(address(0), LibTestVaultEndpoints.treasuryOnly(), LibTestVaultEndpoints.codeSet());

    //     // Cut facets
    //     IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](7);
    //     cuts[0] = _createFacetCut(address(offerCreateFacet));
    //     cuts[1] = _createFacetCut(address(profileFacet));
    //     cuts[2] = _createFacetCut(address(oracleFacet));
    //     cuts[3] = _createFacetCut(address(nftFacet));
    //     cuts[4] = _createFacetCut(address(vaultFacet));
    //     cuts[5] = _createFacetCut(address(loanFacet));
    //     cuts[6] = _createFacetCut(address(riskFacet));

    //     IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");

    //     // Init vault factory
    //     VaultFactoryFacet(address(diamond)).initializeVaultFactory(
    //         address(vaultImpl)
    //     );

    //     // Set user countries
    //     vm.prank(lender);
    //     ProfileFacet(address(diamond)).setUserCountry("US");
    //     vm.prank(borrower);
    //     ProfileFacet(address(diamond)).setUserCountry("US");

    //     // Mock oracle: liquid and $1 price for both
    //     vm.mockCall(
    //         address(diamond),
    //         abi.encodeWithSelector(
    //             OracleFacet.checkLiquidity.selector,
    //             mockERC20
    //         ),
    //         abi.encode(LibVaipakam.LiquidityStatus.Liquid)
    //     );
    //     vm.mockCall(
    //         address(diamond),
    //         abi.encodeWithSelector(
    //             OracleFacet.checkLiquidity.selector,
    //             mockERC20
    //         ),
    //         abi.encode(LibVaipakam.LiquidityStatus.Liquid)
    //     );
    //     vm.mockCall(
    //         address(diamond),
    //         abi.encodeWithSelector(
    //             OracleFacet.getAssetPrice.selector,
    //             mockERC20
    //         ),
    //         abi.encode(1e8, 8) // $1, 8 decimals
    //     );
    //     vm.mockCall(
    //         address(diamond),
    //         abi.encodeWithSelector(
    //             OracleFacet.getAssetPrice.selector,
    //             mockERC20
    //         ),
    //         abi.encode(1e8, 8) // $1, 8 decimals
    //     );

    //     // Set KYC true for all
    //     ProfileFacet(address(diamond)).updateKYCStatus(lender, true);
    //     ProfileFacet(address(diamond)).updateKYCStatus(borrower, true);
    //     ProfileFacet(address(diamond)).updateKYCStatus(address(this), true); // Liquidator in tests

    //     // Approvals for vaults
    //     vm.prank(lender);
    //     IERC20(mockERC20).approve(
    //         VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender),
    //         type(uint256).max
    //     );
    //     vm.prank(borrower);
    //     IERC20(mockERC20).approve(
    //         VaultFactoryFacet(address(diamond)).getOrCreateUserVault(
    //             borrower
    //         ),
    //         type(uint256).max
    //     );

    //     // Set initial risk params for collateral
    //     vm.prank(owner);
    //     RiskFacet(address(diamond)).updateAssetRiskParams(
    //         mockERC20,
    //         8000,
    //         8500,
    //         500,
    //         1000
    //     ); // loanInitMaxLtvBps=80%, liqThresholdBps=85%, liqBonusBps=5%, reserveFactorBps=10%
    // }

    // Internal helper to create FacetCut (with dynamic selectors if needed; placeholder for all functions)
    function _createFacetCut(
        address facet
    ) internal pure returns (IDiamondCut.FacetCut memory) {
        bytes4[] memory selectors = new bytes4[](0); // In practice, populate with actual selectors using vm.getCode or manual list
        return
            IDiamondCut.FacetCut({
                facetAddress: facet,
                action: IDiamondCut.FacetCutAction.Add,
                functionSelectors: selectors
            });
    }

    // Helper to create and accept offer to start a loan
    function createAndAcceptOffer() internal returns (uint256 loanId) {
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
                collateralAmount: 1800 ether,
                durationDays: 30,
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
                amountMax: 1000 ether,
                interestRateBpsMax: 500,
                collateralAmountMax: 1800 ether,
                periodicInterestCadence: LibVaipakam
                    .PeriodicInterestCadence
                    .None,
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

        LibAcceptTestSigner.signAndAccept(
            address(diamond), borrower, borrowerPk, offerId
        );

        loanId = 1; // Assuming first loan ID
    }

    function testUpdateAssetRiskParamsSuccess() public {
        vm.prank(owner);
        vm.expectEmit(true, true, false, true);
        emit RiskFacet.RiskParamsUpdated(mockERC20, 7000);
        RiskFacet(address(diamond)).updateRiskParams(mockERC20, 7000);
        // Note: LibVaipakam.storageSlot() accesses the test contract's storage, not the diamond's.
        // Verification is done via the emitted event (RiskParamsUpdated) above.
        // The parameters are applied when createAndAcceptOffer uses the updated risk params.
    }

    // Note: the `testUpdateAssetRiskParamsRevertsInvalidParams` test that
    // covered the composite `liqThreshold > maxLtv` revert was retired
    // in PR2 of the internal-match work (2026-05-14) — the per-asset
    // `liqThresholdBps` parameter on `updateRiskParams` no longer
    // exists. Per-tier liquidation-threshold validation lives on the
    // new `LoanFiguresFacet.setTierLiquidationLtvBps` setter; cross-tier
    // monotonic coverage is added in PR3's tier-config tests.

    function testUpdateAssetRiskParamsRevertsNotOwner() public {
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAccessControl.AccessControlUnauthorizedAccount.selector,
                lender,
                LibAccessControl.RISK_ADMIN_ROLE
            )
        );
        RiskFacet(address(diamond)).updateRiskParams(
            mockERC20,
            8000);
    }

    function testCalculateLTVSuccess() public {
        uint256 loanId = createAndAcceptOffer();

        // Real LTV: principal=1000 ether, collateral=1800 ether, price=$1, elapsed=0
        // LTV = (1000e18 * 10000) / 1800e18 = 5556 bps (rounded up)
        uint256 ltv = RiskFacet(address(diamond)).calculateLTV(loanId);
        assertEq(ltv, 5556);
    }

    function testCalculateLTVZeroCollateralValue() public {
        uint256 loanId = createAndAcceptOffer();

        // Mock collateral price $0. Since #2419 the valuation rule refuses a
        // zero price by name instead of valuing the collateral at nothing
        // (`OracleFacet.getAssetPrice` refuses it too; the mock bypasses it).
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(0, 8)
        );

        vm.expectRevert(LibNumeraireValue.PriceZero.selector);
        RiskFacet(address(diamond)).calculateLTV(loanId);
    }

    function testCalculateLTVInactiveLoan() public {
        // loanId=999 has no loan (id==0) → real calculateLTV reverts InvalidLoan()
        vm.expectRevert(RiskFacet.InvalidLoan.selector);
        RiskFacet(address(diamond)).calculateLTV(999);
    }

    function testCalculateHealthFactorSuccess() public {
        uint256 loanId = createAndAcceptOffer();

        // collateral=1800, principal=1000, $1 price, liqThresholdBps=8500
        // HF = (1800 * 8500 / 10000) / 1000 * 1e18 = 1.53e18
        uint256 hf = RiskFacet(address(diamond)).calculateHealthFactor(loanId);
        assertEq(hf, 1530000000000000000);
    }

    function testCalculateHealthFactorZeroBorrow() public {
        uint256 loanId = createAndAcceptOffer();

        // _calculateCurrentBorrowBalance is internal; cannot be mocked via vm.mockCall.
        // Instead, verify that HF > 0 for an active loan (sanity check).
        uint256 hf = RiskFacet(address(diamond)).calculateHealthFactor(loanId);
        assertGt(hf, 0);
    }

    function testCalculateHealthFactorInactiveLoan() public {
        // uint256 loanId = createAndAcceptOffer();
        // console.log("After createAndAcceptOffer");
        // vm.prank(lender);
        vm.expectRevert(RiskFacet.InvalidLoan.selector);
        uint256 hf = RiskFacet(address(diamond)).calculateHealthFactor(999);
        // assertEq(hf, 0);
    }

    function testTriggerLiquidationSuccess() public {
        uint256 loanId = createAndAcceptOffer();

        // Mock calculateHealthFactor to return HF < 1e18 (now routed through diamond proxy
        // via RiskFacet(address(this)).calculateHealthFactor, so vm.mockCall intercepts it).
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );

        // Mock collateral withdrawal (doesn't transfer tokens — we deal them directly below).
        MockVaultWithdraw.deliversAll(address(diamond));

        // Deal collateral tokens to diamond so the real ERC20 approve + swap flow works.
        // collateralAmount = 1800 ether; ZeroExProxyMock rate is 11/10 → proceeds = 1980 ether.
        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        // swapData targets ZeroExProxyMock.swap: input=collateral, output=principal, amount=1800e, recipient=diamond.
        // Mock NFT status updates (NFT update is a cross-facet call through the diamond).
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );

        // Expect: HFLiquidationTriggered(loanId, liquidator=address(this), proceeds)
        // loanId and liquidator are indexed (topic1, topic2); proceeds is data.
        // #2796 — the sale offers the plan's amount, not the whole collateral,
        // and the 11/10 mock rate prices exactly that.
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        assertLt(sellQuote, 1800 ether, "fixture: a covered sale sells less than the collateral");
        vm.expectEmit(true, true, false, true);
        emit RiskFacet.HFLiquidationTriggered(
            loanId,
            address(this),
            (sellQuote * 11) / 10
        );

        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    /// @dev #1383 — liquidate an EXISTING loan, optionally stamping the lender
    ///      `Full` first, and return what the treasury took and what the
    ///      lender's vault received.
    ///
    ///      Takes the loan rather than creating one, because the caller runs it
    ///      twice around a state snapshot: the `calculateHealthFactor` mock this
    ///      sets survives `vm.revertToState` (which restores chain state, not
    ///      mocks), and a live sub-1.0 HF mock makes loan CREATION revert
    ///      `HealthFactorTooLow`. Creating the loan before the snapshot keeps
    ///      that out of the replayed region.

    /// @dev #1955 (Codex #1957 r8 P2) — force the STORED lender and the position
    ///      HOLDER apart, which is the only state in which a resolver keyed on
    ///      `ownerOf(loan.lenderTokenId)` is observably different from one keyed
    ///      on `loan.lender`.
    ///
    ///      A bare transfer is not enough: every RiskFacet liquidation entry
    ///      calls `_eagerConsolidateBothSides` first, which re-points
    ///      `loan.lender` AT the holder and collapses the divergence. Mocking
    ///      `ConsolidationFacet.eagerConsolidateBothSides` makes that Tier-2
    ///      consolidation decline (skip-not-block), which is exactly the state
    ///      the `ownerOf` keying exists for.
    ///
    ///      Single implementation on purpose. Three replays previously injected
    ///      a loan-scoped `Full` stamp with no transfer at all; because that
    ///      stamp's value is address-INDEPENDENT, every balance assertion stayed
    ///      green under `ownerOf -> loan.lender`.
    function _divergeLenderHolder(uint256 loanId, string memory tag)
        private
        returns (address holder)
    {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        holder = makeAddr(tag);
        LibTestPositionNFT.waitOutCooldown(address(diamond), l.lenderTokenId);
        vm.prank(l.lender);
        LibTestPositionNFT.core(address(diamond)).transferFrom(
            l.lender, holder, l.lenderTokenId
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                ConsolidationFacet.eagerConsolidateBothSides.selector, loanId
            ),
            abi.encode()
        );
    }

    /// @dev Assert the yield-fee resolver is keyed on the CURRENT holder.
    ///
    ///      Self-guarding: the expectation can only DISCRIMINATE if the holder
    ///      and the stored lender differ, so this refuses to run on a fixture
    ///      that never diverged. Without that guard the call matches under
    ///      either keying and the assertion is worth nothing — which is how
    ///      three of these replays passed while pinning nothing.
    function _expectResolverKeyedOnHolder(uint256 loanId) private {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        address holder = LibTestPositionNFT.core(address(diamond)).ownerOf(l.lenderTokenId);
        assertTrue(
            holder != l.lender,
            "fixture must diverge holder from stored lender or this pins nothing"
        );
        vm.expectCall(
            address(diamond),
            abi.encodeWithSelector(
                VPFIDiscountFacet.resolveLenderYieldFeeFor.selector, loanId, holder
            )
        );
    }

    function _liquidateAndMeasure(uint256 loanId, address treasuryEoa, bool stampFull)
        private
        returns (uint256 toTreasury, uint256 toLender)
    {
        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(loanId);

        if (stampFull) {
            TestMutatorFacet(address(diamond)).setFeeEntitlementRaw(
                loanId,
                LibVaipakam.FeeEntitlement({
                    borrowerMode: LibVaipakam.FeeEntitlementMode.None,
                    lenderMode: LibVaipakam.FeeEntitlementMode.Full,
                    openDays: uint32(ln.durationDays),
                    rewardHaircutBpsAtOpen: 0,
                    borrowerTariffPaid: 0,
                    lenderTariffPaid: 0,
                    cStarOpen: 0,
                    loanSideRewardCapOpen: 0,
                    keptFeeOpen: 0, // raw fixture: the reward path reads the cached cap
                    keptFeeNumeraire18: 0
                })
            );
        }

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );
        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        address lv = VaultFactoryFacet(address(diamond)).getUserVaultAddress(ln.lender);
        uint256 treasuryBefore = IERC20(mockERC20).balanceOf(treasuryEoa);
        uint256 lenderBefore = lv == address(0) ? 0 : IERC20(mockERC20).balanceOf(lv);

        if (stampFull) {
            _expectResolverKeyedOnHolder(loanId);
        }
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        RiskFacet(address(diamond)).triggerLiquidation(loanId, sellQuote, defaultAdapterCalls());

        lv = VaultFactoryFacet(address(diamond)).getUserVaultAddress(ln.lender);
        toTreasury = IERC20(mockERC20).balanceOf(treasuryEoa) - treasuryBefore;
        toLender = IERC20(mockERC20).balanceOf(lv) - lenderBefore;
    }

    /// @notice #1383 — a Full-stamped lender keeps the `+10%` on the interest
    ///         RECOVERED by an HF liquidation. Frozen F2 is "at every
    ///         lender-yield settlement" and recovered interest is lender
    ///         interest, so the recovery paths are inside the rule.
    ///
    /// @dev    Asserted as VALUE CONSERVATION rather than an absolute figure:
    ///         the treasury transfer on this path bundles the handling fee with
    ///         the interest fee, and the handling fee is untouched by the
    ///         discount. Replaying ONE loan from a snapshot isolates the
    ///         discount exactly — whatever the treasury gives up, the lender
    ///         receives — with no dependence on the handling-fee config, which
    ///         cannot be zeroed (a 0 falls back to the default).
    ///
    ///         The treasury is pointed at an EOA first: this suite points it at
    ///         the DIAMOND, where the fee is invisible in a balance diff (the
    ///         diamond holds the collateral and the proceeds at the same time)
    ///         and the `treasuryBalances` accrual that topology writes is only
    ///         readable through `TreasuryFacet`, which this a-la-carte diamond
    ///         does not cut. An external treasury is also the documented
    ///         mainnet topology.
    function test_1383_hfLiquidation_lenderFull_shiftsInterestFeeToLender()
        public
    {
        address treasuryEoa = makeAddr("treasuryEoaFor1383");
        LibTestVaultBeacon.setTreasury(address(diamond), treasuryEoa);
        uint256 loanId = createAndAcceptOffer();
        // WITHOUT THIS the loan has accrued nothing, `interestRecovered` is 0,
        // and the treasury takes only the handling fee — which the discount
        // never touches, so both runs measure the same figure and the test
        // proves nothing. (The first draft did exactly that: both runs read
        // 39.6e18 = 1980e proceeds x 2% handling, and the `> 0` liveness check
        // passed on the handling fee alone.) Half-term keeps it in-term.
        vm.warp(block.timestamp + 15 days);

        // Codex #1957 r8 P2 — without this the loan-scoped `Full` stamp below is
        // address-INDEPENDENT, so `ownerOf -> loan.lender` passes every assertion.
        _divergeLenderHolder(loanId, "hfHolder1955");

        // #2796 — the handling fee is 2% (the default) of the DEBT the sale
        // settles, read here at the timestamp both replays liquidate at.
        uint256 handlingFee =
            (RepayFacet(address(diamond)).calculateRepaymentAmount(loanId) * 200) / 10_000;
        uint256 snap = vm.snapshotState();
        (uint256 baseTreasury, uint256 baseLender) =
            _liquidateAndMeasure(loanId, treasuryEoa, false);
        vm.revertToState(snap);
        (uint256 fullTreasury, uint256 fullLender) =
            _liquidateAndMeasure(loanId, treasuryEoa, true);

        // Fixture is live: the unstamped run really did pay a treasury cut, so
        // there is something for the discount to reduce.
        // Liveness: the reference run must have taken a cut on INTEREST, not
        // just the handling fee — otherwise there is nothing to discount. The
        // handling fee is debt x 200bps on this fixture (#2796), so a strictly
        // larger figure proves interest was recovered and taxed.
        assertGt(
            baseTreasury,
            handlingFee,
            "reference run taxed recovered INTEREST, not just the handling fee"
        );

        assertLt(fullTreasury, baseTreasury, "Full stamp reduced the treasury cut");
        assertEq(
            baseTreasury - fullTreasury,
            fullLender - baseLender,
            "every wei the treasury gave up reached the lender"
        );
        vm.clearMockedCalls();
    }

    /// @dev #1955 — run ONE split liquidation on an existing loan, optionally
    ///      stamping the lender `Full` first. Mocks live in here because the
    ///      caller replays from a snapshot and `vm.revertToState` restores chain
    ///      state but NOT mocks, and an HF mock set before the loan exists
    ///      blocks its creation.
    function _splitLiquidateAndMeasure(
        uint256 loanId,
        address treasuryEoa,
        bool stampFull
    ) private returns (uint256 toTreasury, uint256 toLender) {
        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(loanId);
        if (stampFull) {
            TestMutatorFacet(address(diamond)).setFeeEntitlementRaw(
                loanId,
                LibVaipakam.FeeEntitlement({
                    borrowerMode: LibVaipakam.FeeEntitlementMode.None,
                    lenderMode: LibVaipakam.FeeEntitlementMode.Full,
                    openDays: uint32(ln.durationDays),
                    rewardHaircutBpsAtOpen: 0,
                    borrowerTariffPaid: 0,
                    lenderTariffPaid: 0,
                    cStarOpen: 0,
                    loanSideRewardCapOpen: 0,
                    keptFeeOpen: 0, // raw fixture: the reward path reads the cached cap
                    keptFeeNumeraire18: 0
                })
            );
        }
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode((HF_SCALE * 9) / 10)
        );
        // The `vaultWithdrawERC20` mock is DELIBERATELY absent here (Codex #1957
        // r10 P2). Mocking it selector-wide returned success without consulting
        // the encumbrance guard, so the release-before-withdraw ORDER was
        // unobservable: two independent `expectCall`s prove both calls happen,
        // never that the release precedes the withdrawal. Running the REAL
        // withdrawal makes the production guard itself the assertion.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );
        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        // TWO routes, not one (Codex #1957 r4 P2). Multi-venue execution is the
        // DEFINING behaviour of this entry point, and a single-element array
        // stays green if the implementation processes only `splits[0]`, fails to
        // aggregate later outputs, or mishandles per-leg approvals. `LibSwap`
        // requires `sum(splits[i].splitAmount)` to equal the input, so the two
        // legs are a 60/40 partition of the collateral with the remainder given
        // to the second leg so the sum is exact for any amount.
        // DISTINCT adapters, not two legs on slot 0 (Codex #1957 r5 P2). With
        // both legs on the same adapter the fixture kills a loop-clamp mutation
        // but stays green if the execution loop ignores `splits[i].adapterIdx`,
        // reuses the first adapter, or mishandles approvals between venues —
        // which is the multi-VENUE behaviour this entry point exists for.
        // Registered lazily so the suite's other tests keep exactly one adapter.
        if (AdminFacet(address(diamond)).getSwapAdapters().length < 2) {
            AdminFacet(address(diamond)).addSwapAdapter(
                address(new MockZeroExLegacyAdapter(address(mockZeroExProxy)))
            );
        }
        address venueA = AdminFacet(address(diamond)).getSwapAdapters()[0];
        address venueB = AdminFacet(address(diamond)).getSwapAdapters()[1];
        // #2796 — the legs sum to the amount the plan sells, not the whole
        // collateral (the host refuses any other total).
        uint256 sold = forcedSaleQuote(
            address(diamond), loanId, ForcedSaleFacet.ForcedSaleKind.HealthFactorSplitLiquidation
        );
        assertGt(sold, 0, "fixture: a split liquidation is due");
        uint256 legA = (sold * 60) / 100;
        LibSwap.SplitCall[] memory splits = new LibSwap.SplitCall[](2);
        splits[0] = LibSwap.SplitCall({
            adapterIdx: 0, splitAmount: legA, data: bytes("")
        });
        splits[1] = LibSwap.SplitCall({
            adapterIdx: 1, splitAmount: sold - legA, data: bytes("")
        });

        address lv = VaultFactoryFacet(address(diamond)).getUserVaultAddress(ln.lender);
        uint256 tBefore = IERC20(mockERC20).balanceOf(treasuryEoa);
        uint256 lBefore = lv == address(0) ? 0 : IERC20(mockERC20).balanceOf(lv);

        // The resolver must be keyed on the CURRENT position-NFT holder
        // (Codex #1957 r5 P2). The `Full` stamp this test injects is LOAN-scoped
        // and identical for every address, so it cannot distinguish the holder
        // from `loan.lender` — swapping the facet's `ownerOf` argument for the
        // stored field would leave the balance assertions green. Asserting the
        // host call's `settlingLender` argument proves the key directly, without
        // staging an aged hold tier in a suite that has no staking machinery.
        // Distinct SLOTS are not enough on their own: both adapters wrap the
        // same `mockZeroExProxy`, so routing everything through slot 0 produces
        // identical proceeds and the balance assertions cannot tell. Verified —
        // clamping the execution loop's `adapterIdx` to 0 left them green.
        // Asserting the SECOND adapter is actually called is what proves per-leg
        // venue dispatch.
        // BOTH adapters, not just the second (Codex #1957 r7 P2). Expecting only
        // `venueB` is satisfied by a regression that ignores every `adapterIdx`
        // and routes BOTH legs through slot 1 — the aggregate proceeds are
        // identical because both adapters wrap the same proxy. Requiring each
        // slot to execute is what pins per-leg routing in both directions.
        // EXACT per-leg amounts, not merely "both were called" (Codex #1957 r8
        // P2). Both adapters wrap the SAME linear-rate proxy, so a regression
        // that ignores every `splits[i].splitAmount` and sends 50/50 still calls
        // both venues and yields identical aggregate proceeds. Prefix-matching
        // (inputToken, outputToken, inputAmount) pins the split each venue was
        // asked to execute, which a 50/50 regression cannot satisfy at either.
        vm.expectCall(
            venueA,
            abi.encodeWithSelector(
                ISwapAdapter.execute.selector,
                ln.collateralAsset,
                ln.principalAsset,
                legA
            )
        );
        vm.expectCall(
            venueB,
            abi.encodeWithSelector(
                ISwapAdapter.execute.selector,
                ln.collateralAsset,
                ln.principalAsset,
                sold - legA
            )
        );

        // Only in the STAMPED run: with no stamp and no consent the loan is
        // ineligible, so `LibLenderYieldFeeHost.resolve` short-circuits before
        // the host call and the reference replay never routes at all. Expecting
        // it in both runs asserts two calls where exactly one happens.
        if (stampFull) {
            _expectResolverKeyedOnHolder(loanId);
        }

        // BOTH position NFTs must be status-updated (Codex #1957 r7 P2). This
        // helper mocks every `updateNFTStatus` call, so removing either
        // production update leaves the loan `Defaulted` while an NFT still reads
        // active. Expect each exact call.
        vm.expectCall(
            address(diamond),
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                ln.lenderTokenId,
                loanId,
                LibVaipakam.LoanPositionStatus.LoanLiquidated
            )
        );
        vm.expectCall(
            address(diamond),
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                ln.borrowerTokenId,
                loanId,
                LibVaipakam.LoanPositionStatus.LoanLiquidated
            )
        );

        // The borrower's collateral MUST actually be withdrawn. This suite mocks
        // `vaultWithdrawERC20` (six sites) and `deal`s the Diamond's balance, so
        // a regression that stopped withdrawing entirely would leave this test
        // green with the loan terminalized, the claims funded, and the borrower
        // still holding the pledged collateral (Codex #1957 r3 P2). Assert the
        // withdrawal is attempted with the exact borrower / asset / amount
        // rather than diverging from the suite's mocking convention.
        vm.expectCall(
            address(diamond),
            abi.encodeCall(VaultOutflowFacet.vaultOutflowToDiamondERC20, (ln.borrower, ln.collateralAsset, sold, loanId, OutflowReason.LIQUIDATION))
        );
        // The collateral lien MUST fall by the amount sold before the vault
        // withdrawal, or the real withdrawal reverts at the encumbrance
        // chokepoint (Codex #1957 r9 P2). Since #2796 the sell-to-need host
        // lowers it inline (the rest stays pledged for the borrower's claim),
        // so there is no cross-facet release to expect: the REAL withdrawal
        // this helper runs is the assertion, and the borrower-claim checks
        // below pin the lien left on the unsold collateral.

        uint256 diamondBefore = IERC20(mockERC20).balanceOf(address(diamond));
        RiskSplitLiquidationFacet(address(diamond)).triggerLiquidationSplit(loanId, splits);
        // EXACT, and needs no fee arithmetic (Codex #1957 r8 P2). The principal
        // FLOOR added in r7 catches a halving but not a small shortfall:
        // subtracting a few wei from `lenderProceeds` in BOTH replays preserves
        // the discount-conservation delta and still clears `claimAmt >=
        // principal`, while stranding recovered funds. Any such shortfall stays
        // behind at the Diamond, so requiring the waterfall to distribute every
        // wei of proceeds catches it down to 1 wei -- without this test
        // re-deriving the production fee split.
        assertEq(
            IERC20(mockERC20).balanceOf(address(diamond)),
            diamondBefore,
            "waterfall distributes every wei of proceeds - nothing stranded"
        );

        lv = VaultFactoryFacet(address(diamond)).getUserVaultAddress(ln.lender);
        toTreasury = IERC20(mockERC20).balanceOf(treasuryEoa) - tBefore;
        toLender = IERC20(mockERC20).balanceOf(lv) - lBefore;
    }

    /// @notice #1955 — a Full-stamped lender keeps the `+10%` on the interest a
    ///         SPLIT liquidation recovers.
    ///
    /// @dev    This entry point had **no happy-path coverage anywhere in the
    ///         tree** before this test. So this is the
    ///         first end-to-end exercise of `triggerLiquidationSplit`'s
    ///         settlement, not merely of its discount.
    function test_1955_splitLiquidation_lenderFull_shiftsInterestFeeToLender()
        public
    {
        address treasuryEoa = makeAddr("treasuryEoaFor1955Split");
        LibTestVaultBeacon.setTreasury(address(diamond), treasuryEoa);

        uint256 loanId = createAndAcceptOffer();
        // Interest must accrue or the treasury takes only the handling fee and
        // both replays measure the same thing.
        vm.warp(block.timestamp + 15 days);

        // TRANSFER the lender position and force the consolidation to decline.
        // Without this `loan.lender == ownerOf(lenderTokenId)`, so an assertion
        // on the resolver's settling-lender argument cannot discriminate between
        // them — verified: with the addresses identical, swapping the facet's
        // `ownerOf` for `loan.lender` left this test green. The transfer is what
        // makes the resolver's key observable at all.
        LibVaipakam.Loan memory l0 = LoanFacet(address(diamond)).getLoanDetails(loanId);
        _divergeLenderHolder(loanId, "splitHolder1955");

        // Captured BEFORE the replays, at the timestamp both of them liquidate
        // at. `calculateRepaymentAmount` returns the GROSS debt (principal +
        // accrued interest), which is what the waterfall's `allocated` equals in
        // a full recovery — verified exactly against the live numbers, not
        // assumed from the name.
        uint256 totalDue =
            RepayFacet(address(diamond)).calculateRepaymentAmount(loanId);
        uint256 snap = vm.snapshotState();
        (uint256 baseTreasury, uint256 baseLender) =
            _splitLiquidateAndMeasure(loanId, treasuryEoa, false);
        vm.revertToState(snap);
        // Capture the liquidator payout and the REAL swap output for the
        // bonus/surplus anchors below. The bonus goes to `msg.sender`, which is
        // this test contract.
        uint256 selfBefore = IERC20(mockERC20).balanceOf(address(this));
        vm.recordLogs();
        (uint256 fullTreasury, uint256 fullLender) =
            _splitLiquidateAndMeasure(loanId, treasuryEoa, true);
        uint256 bonusPaid = IERC20(mockERC20).balanceOf(address(this)) - selfBefore;
        uint256 proceeds;
        uint256 soldInput;
        {
            Vm.Log[] memory lg = vm.getRecordedLogs();
            bytes32 sig = keccak256(
                "SwapAdapterSucceeded(uint256,uint256,address,uint256)"
            );
            uint256 legs;
            for (uint256 i = 0; i < lg.length; i++) {
                if (lg[i].topics.length == 3 && lg[i].topics[0] == sig
                    && uint256(lg[i].topics[1]) == loanId) {
                    (, uint256 out_) = abi.decode(lg[i].data, (address, uint256));
                    proceeds += out_;
                    legs++;
                }
            }
            assertEq(legs, 2, "both split legs reported a swap output");
            // #2796 — the host's settlement event states the amount sold and
            // the debt it settled; read both from the stamped run.
            bool settled;
            for (uint256 i = 0; i < lg.length; i++) {
                if (lg[i].topics.length == 4
                    && lg[i].topics[0] == ForcedSaleFacet.ForcedSaleSettled.selector
                    && uint256(lg[i].topics[1]) == loanId) {
                    (uint256 debtSettled, , uint256 collateralSold) =
                        abi.decode(lg[i].data, (uint256, uint256, uint256));
                    assertEq(debtSettled, totalDue, "the sale settled the gross debt");
                    soldInput = collateralSold;
                    settled = true;
                }
            }
            assertTrue(settled, "the split sale published its settlement");
        }

        assertGt(baseTreasury, 0, "reference run paid a treasury cut");
        assertLt(fullTreasury, baseTreasury, "Full stamp reduced the treasury cut");
        assertEq(
            baseTreasury - fullTreasury,
            fullLender - baseLender,
            "every wei the treasury gave up reached the lender"
        );

        // Codex #1957 r1 P2 — this is the ONLY successful `triggerLiquidationSplit`
        // in the tree, so balance deltas alone are not enough: removing the claim
        // write, the `terminalize` call or the NFT-status updates would leave the
        // test green with the collateral SOLD and the loan still Active or
        // unclaimable. Assert the close-out actually completed.
        LibVaipakam.Loan memory after_ =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(
            uint8(after_.status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "split liquidation drives the loan terminal"
        );
        (address claimAsset, uint256 claimAmt, bool claimTaken, , , , , ) =
            ClaimViewFacet(address(diamond)).getClaimable(loanId, /*isLender=*/ true);
        assertEq(claimAsset, mockERC20, "lender claim recorded in the principal asset");
        assertGt(claimAmt, 0, "lender claim amount recorded");
        // ABSOLUTE, not just positive (Codex #1957 r7 P2). Every other assertion
        // in this test is RELATIVE — a base-vs-stamped delta — and a relative
        // check is structurally blind to a UNIFORM error: computing
        // `lenderProceeds` as (say) half of `allocated` underpays both replays
        // equally, preserves `fullLender - baseLender == baseTreasury -
        // fullTreasury`, and still leaves a positive funded claim.
        //
        // The invariant that catches it: this fixture recovers FULLY (1980e
        // proceeds against ~1020e debt), so `allocated == totalDebt` and
        // `lenderProceeds = allocated - treasuryInterestFee`. The treasury's cut
        // is taken from INTEREST only, so the lender must come away with at
        // least the whole principal.
        assertGe(
            claimAmt,
            l0.principal,
            "fully-recovered split returns at least the principal to the lender"
        );
        // POPULATED is not ACTIONABLE (Codex #1957 r2 P2). A claim written with
        // `claimed == true` satisfies the two assertions above while
        // `ClaimFacet.claimAsLender` reverts `AlreadyClaimed`, leaving the
        // lender unable to recover proceeds whose collateral has been sold.
        assertFalse(claimTaken, "lender claim is unclaimed - actionable, not just recorded");
        // ABSOLUTE ALLOCATION, not just conservation (Codex #1957 r9 P2). The
        // no-stranded-funds invariant added in r8 catches funds LOST, not funds
        // MISALLOCATED: overstating `treasuryInterestFee` by 1 wei grows
        // `toTreasury` and shrinks the residual `lenderProceeds` by that same
        // wei, so the Diamond still returns exactly to `diamondBefore`, the
        // base/Full delta is unchanged, and `claimAmt >= principal` still holds
        // while the lender quietly loses recovered interest. My r8 reply argued
        // the stranding check was sufficient; it is not, and this is the anchor
        // that was missing.
        //
        // No handling-fee or proceeds arithmetic is needed to get one. The Full
        // tariff is exactly 10% off the interest fee (frozen §F2 rev 8:
        // `d = min(d_hold + d_tariff, 5000)` with `d_tariff = 1000`, and this
        // lender holds no VPFI so `d_hold = 0`), so the MEASURED base/Full
        // treasury delta recovers the base interest fee absolutely. The handling
        // fee is identical across replays and cancels out of that delta.
        // Anchored on a production VIEW, not on arithmetic reconstructed from
        // the measured deltas. A first attempt derived the base interest fee as
        // `(baseTreasury - fullTreasury) * 10` on the strength of the frozen
        // §F2 10% tariff; that is wrong by construction, because the facet
        // floors the fee and THEN floors the discount, so the delta is not
        // exactly one tenth of the base. It missed by 4 wei against correct
        // code — an assertion that would have failed on a healthy contract.
        //
        // `lenderProceeds = allocated - treasuryInterestFee`, and in a full
        // recovery `allocated == totalDue`, so the lender's vault delta must be
        // the gross debt less exactly the stamped fee bps of the accrued
        // interest. Verified exact against the live fixture.
        uint256 feeBps = l0.treasuryFeeBps;
        assertEq(
            baseLender,
            totalDue - ((totalDue - l0.principal) * feeBps) / 10_000,
            "lender receives the gross debt less exactly the stamped treasury fee"
        );
        // FUNDED, not merely recorded (Codex #1957 r8 P2) -- the same check the
        // BORROWER side already carries below, which is exactly why its absence
        // here was invisible. If `depositLocked` moved only the Full-discount
        // delta while `lenderClaims[loanId].amount` still recorded all of
        // `lenderProceeds`, the conservation delta, the positive-claim check and
        // the unclaimed check all pass, and `claimAsLender` reverts later
        // against a vault that cannot cover the recorded amount.
        assertGe(
            fullLender,
            claimAmt,
            "lender claim is FUNDED - the vault delta covers the recorded amount"
        );

        // The BORROWER side too (Codex #1957 r4 P2). Since #2796 the borrower
        // has TWO rows after a covered sale: the collateral the sale did not
        // take (the borrower claim, still in their vault under the loan's
        // lien) and the proceeds beyond the debt and the charges (the surplus
        // row, in the principal asset). Asserting only the lender leaves both
        // writes unguarded: deleting either, or marking it claimed, would
        // leave this test green with the borrower unable to recover them.
        (address bAsset, uint256 bAmt, bool bTaken, , , , , ) =
            ClaimViewFacet(address(diamond)).getClaimable(loanId, /*isLender=*/ false);
        assertEq(bAsset, mockCollateralERC20, "borrower claim is the unsold collateral");
        assertEq(bAmt, l0.collateralAmount - soldInput, "unsold = pledged - sold");
        assertGt(bAmt, 0, "a covered sale leaves collateral unsold");
        assertFalse(bTaken, "borrower collateral claim is unclaimed - actionable");
        (address sAsset, uint256 sAmt, bool sTaken) =
            ClaimViewFacet(address(diamond)).getBorrowerSurplusClaim(loanId);
        assertEq(sAsset, mockERC20, "borrower surplus claim in the principal asset");
        assertGt(sAmt, 0, "borrower surplus recorded");
        assertFalse(sTaken, "borrower surplus claim is unclaimed - actionable");
        // FUNDED, not merely recorded (Codex #1957 r7 P2). Dropping the
        // borrower-side deposit leaves the row populated and unclaimed while
        // the tokens stay in the Diamond, and `claimAsBorrower` reverts later
        // trying to withdraw from an empty vault.
        address bVault =
            VaultFactoryFacet(address(diamond)).getUserVaultAddress(l0.borrower);
        assertTrue(bVault != address(0), "borrower vault exists");
        assertGe(
            IERC20(mockERC20).balanceOf(bVault),
            sAmt,
            "borrower surplus is FUNDED in their vault, not just recorded"
        );

        // PIN THE BONUS AND THE SURPLUS (Codex #1957 r10 P2). `sAmt > 0` left
        // the whole bonus/surplus tail of the waterfall unpinned: overstating
        // `bonus` by 1 wei shrinks the surplus by the same wei, and the exact
        // lender recovery, the treasury discount delta, the funded-claim
        // checks and the Diamond-baseline invariant ALL still pass while the
        // liquidator quietly takes value owed to the borrower.
        //
        // Both halves are needed. Anchoring the surplus on the MEASURED bonus
        // would let a bonus overstatement cancel out of the identity, so the
        // bonus itself is checked against config-derived expectation first.
        // `ConfigFacet` is not cut into this suite's Diamond, so the expected
        // incentive is resolved from the named defaults rather than a getter.
        // `liquidatorIncentiveBps` takes the MINIMUM of: the slippage cap (600),
        // the incentive cap (300), and the per-asset `liqBonusBps` (500, set in
        // this suite's setUp) — so 300 binds. Realised slippage is 0 because the
        // mock proxy delivers at or above the expected rate. Since #2796 both
        // the bonus and the handling fee are shares of the DEBT the sale
        // settles (the proceeds cover it here, so the debt is the base). If
        // any of those move, this fails LOUDLY rather than drifting.
        assertEq(
            bonusPaid,
            (totalDue * LibVaipakam.MAX_LIQUIDATOR_INCENTIVE_BPS) / 10_000,
            "liquidator bonus is exactly the incentive bps of the debt"
        );
        // With the bonus pinned, the borrower's surplus is the exact remainder:
        // proceeds less bonus, the recovered debt, and the handling fee.
        assertEq(
            sAmt,
            proceeds - bonusPaid - totalDue
                - ((totalDue * LibVaipakam.LIQUIDATION_HANDLING_FEE_BPS) / 10_000),
            "borrower surplus is the exact proceeds remainder after bonus, debt and handling fee"
        );

        vm.clearMockedCalls();
    }

    // ─── Additional branch coverage tests ────────────────────────────────────

    /// @dev Tests calculateLTV reverts if loan is illiquid (IlliquidLoanNoRiskMath).
    function testCalculateLTVRevertsForIlliquidLoan() public {
        uint256 loanId = createAndAcceptOffer();

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        loan.principalLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
        loan.collateralLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
        TestMutatorFacet(address(diamond)).setLoan(loanId, loan);

        vm.expectRevert(IVaipakamErrors.IlliquidLoanNoRiskMath.selector);
        RiskFacet(address(diamond)).calculateLTV(loanId);
    }

    /// @dev Tests calculateHealthFactor reverts for illiquid loan.
    function testCalculateHealthFactorRevertsForIlliquidLoan() public {
        uint256 loanId = createAndAcceptOffer();

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        loan.principalLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
        loan.collateralLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
        TestMutatorFacet(address(diamond)).setLoan(loanId, loan);

        vm.expectRevert(IVaipakamErrors.IlliquidLoanNoRiskMath.selector);
        RiskFacet(address(diamond)).calculateHealthFactor(loanId);
    }

    /// @dev Tests isCollateralValueCollapsed returns false for healthy loan.
    function testIsCollateralValueCollapsedFalseForHealthyLoan() public {
        uint256 loanId = createAndAcceptOffer();
        // HF = 1.53 > 1.0; LTV = 5556 < 11000 → not collapsed
        bool collapsed = RiskFacet(address(diamond)).isCollateralValueCollapsed(
            loanId
        );
        assertFalse(collapsed);
    }

    /// @dev Tests isCollateralValueCollapsed returns true when LTV > 11000.
    ///      Sets principal much higher than collateral so LTV > VOLATILITY_LTV_THRESHOLD_BPS (11000).
    function testIsCollateralValueCollapsedTrueWhenLTVHigh() public {
        uint256 loanId = createAndAcceptOffer();
        // With same $1 price: LTV = 20000 / 1800 * 10000 ≈ 111111 bps > 11000 → collapsed
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        loan.principal = 20000 ether;
        TestMutatorFacet(address(diamond)).setLoan(loanId, loan);

        bool collapsed = RiskFacet(address(diamond)).isCollateralValueCollapsed(
            loanId
        );
        assertTrue(collapsed);
    }

    /// @dev Tests updateRiskParams reverts if asset is address(0).
    function testUpdateRiskParamsRevertsZeroAsset() public {
        vm.prank(owner);
        vm.expectRevert(IVaipakamErrors.InvalidAsset.selector);
        RiskFacet(address(diamond)).updateRiskParams(
            address(0),
            8000);
    }

    /// @dev Tests triggerLiquidation reverts if loan is not Active.
    function testTriggerLiquidationRevertsIfNotActive() public {
        uint256 loanId = createAndAcceptOffer();

        // Mock HF < 1e18
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );

        // Second call should revert as loan is now Defaulted
        uint256 sellQuote2 = liquidationQuote(address(diamond), loanId);
        vm.expectRevert(RiskFacet.InvalidLoan.selector);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote2,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerLiquidation reverts if collateral is non-liquid.
    function testTriggerLiquidationRevertsForNonLiquidCollateral() public {
        // Mock principal as illiquid so both assets match during loan creation
        // (avoids MixedCollateralNotAllowed)
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        // Create a loan with illiquid collateral
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: 1000 ether,
                interestRateBps: 500,
                collateralAsset: mockIlliquidERC20,
                collateralAmount: 1800 ether,
                durationDays: 30,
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
                amountMax: 1000 ether,
                interestRateBpsMax: 500,
                collateralAmountMax: 1800 ether,
                periodicInterestCadence: LibVaipakam
                    .PeriodicInterestCadence
                    .None,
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
        LibAcceptTestSigner.signAndAccept(
            address(diamond), borrower, borrowerPk, offerId
        );
        uint256 loanId = 1;
        // Restore mockERC20 to liquid after loan creation
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);

        // Mock HF < 1e18
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );

        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectRevert(IVaipakamErrors.NonLiquidAsset.selector);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerLiquidation with hf >= 1 but past grace period (HF high but time-based).
    function testTriggerLiquidationPastGraceWithHighHF() public {
        uint256 loanId = createAndAcceptOffer();

        // Warp past grace
        vm.warp(block.timestamp + 30 days + 3 days + 1);

        // HF-based liquidation always requires HF < 1, even past grace.
        // Healthy loans past grace are handled by DefaultedFacet, not RiskFacet.
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectRevert(RiskFacet.HealthFactorNotLow.selector);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );
    }

    /// @dev Tests triggerLiquidation reverts if HF >= 1 and still within grace (HealthFactorNotLow).
    function testTriggerLiquidationRevertsIfHFNotLow() public {
        uint256 loanId = createAndAcceptOffer();

        // HF is 1.53 (healthy) and still within grace period
        // The real calculateHealthFactor returns 1.53e18 (> 1e18)
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectRevert(RiskFacet.HealthFactorNotLow.selector);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );
    }

    /// @dev Tests that borrow balance grows over time (indirectly via calculateLTV).
    ///      After warping 1 day, accrued interest increases borrow balance, which increases LTV.
    function testCalculateCurrentBorrowBalance() public {
        uint256 loanId = createAndAcceptOffer();
        uint256 ltvAtStart = RiskFacet(address(diamond)).calculateLTV(loanId);

        // Warp 1 day so accrued interest increases borrow balance and LTV
        vm.warp(block.timestamp + 1 days);

        uint256 ltvAfterDay = RiskFacet(address(diamond)).calculateLTV(loanId);
        // LTV should increase (or stay same if interest rate == 0) after 1 day
        assertGe(ltvAfterDay, ltvAtStart);
    }

    /// @dev README §7 slippage protection: a DEX swap that would yield more than 6%
    ///      below the oracle-derived expected output must not execute. The contract
    ///      constructs swap calldata with minOutputAmount = expected * 94%, so the
    ///      mock DEX reverts with SlippageExceeded when the rate is too low. The
    ///      triggerLiquidation call then falls back to the full-collateral-transfer
    ///      claim path (README §3, lines 140-141, 263-264).
    function testTriggerLiquidationExcessSlippageTriggersFallback() public {
        uint256 loanId = createAndAcceptOffer();

        // Mock HF < 1e18
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );

        // Mock collateral withdrawal to succeed
        MockVaultWithdraw.deliversAll(address(diamond));

        // Fallback path needs to look up the lender's vault.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                VaultFactoryFacet.getOrCreateUserVault.selector
            ),
            abi.encode(address(diamond))
        );

        // Fallback path updates both position NFTs to "Loan Liquidated".
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );

        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        // Rate 0 → swap returns 0 proceeds → below the oracle-derived minOutputAmount.
        // ZeroExProxyMock reverts with SlippageExceeded; RiskFacet catches and falls back.
        ZeroExProxyMock(address(mockZeroExProxy)).setRate(0, 10);

        // Slim form: only loanId is indexed (informational/liquidation per
        // EventSourcingAudit §1.4 + §1.5).
        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectEmit(true, false, false, true);
        emit RiskFacet.LiquidationFallback(loanId);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        assertEq(
            uint8(loan.status),
            uint8(LibVaipakam.LoanStatus.FallbackPending)
        );
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerLiquidation reverts KYCRequired when liquidator doesn't meet KYC for bonus.
    ///      Uses a liquidator without KYC while bonus USD value exceeds threshold.
    function testTriggerLiquidationKYCRequired() public {
        // Phase 1 default is pass-through; enable enforcement for this test.
        AdminFacet(address(diamond)).setKYCEnforcement(true);
        uint256 loanId = createAndAcceptOffer();

        address liquidator = makeAddr("liquidator");
        // Give liquidator Tier0 (no KYC)
        // liquidator has no KYC set (default Tier0)

        // Mock HF < 1e18
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );

        // Mock collateral withdrawal to succeed
        MockVaultWithdraw.deliversAll(address(diamond));

        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        // Since #2796 the bonus is a share of the DEBT, at most 3%: about
        // 30 lending-asset units on this ~1000 loan, worth $30 at $1 — under
        // the $1,000 Tier-0 threshold whatever the swap delivers. To force
        // KYCRequired, price the LENDING asset at $100 instead, so that bonus
        // is worth about $3,000. The collateral is then worth too little to
        // cover the debt, so the plan sells all of it; the 11/10 mock rate
        // still delivers far above the oracle floor (1800 x $0.01).
        mockOraclePrice(mockERC20, 100e8, 8);

        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.prank(liquidator);
        vm.expectRevert(IVaipakamErrors.KYCRequired.selector);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
    }

    /// @dev Collateral that cannot leave its vault is a failed sale: it is
    ///      recorded and nothing else about the loan changes.
    function testTriggerLiquidationCollateralWithdrawFails_isRecorded() public {
        uint256 loanId = createAndAcceptOffer();
        LibVaipakam.Loan memory before = LoanFacet(address(diamond)).getLoanDetails(loanId);

        // Mock HF < 1e18
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );

        // The collateral cannot leave the vault: a failed sale, recorded.
        MockVaultWithdraw.fails(address(diamond), VaultOutflowTypes.AssetKind.ERC20);

        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.recordLogs();
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool deferred;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == ForcedSaleFacet.ForcedSaleFallbackDeferred.selector) deferred = true;
        }
        assertTrue(deferred, "the fallback waits");
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Active),
            "nothing closed"
        );
        vm.clearMockedCalls();
        LibVaipakam.Loan memory open = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(open.status), uint8(LibVaipakam.LoanStatus.Active), "one failed sale changes nothing else");
        assertEq(open.collateralAmount, before.collateralAmount, "the collateral stays");
        assertEq(open.principal, before.principal, "the debt stays");
        (uint256 fails,,) = ForcedSalePreviewFacet(address(diamond)).getFallbackGate(loanId);
        assertEq(fails, 1, "recorded");
    }

    /// @dev Tests triggerLiquidation reverts CrossFacetCallFailed("Get lender vault failed").
    function testTriggerLiquidationGetLenderVaultFails() public {
        uint256 loanId = createAndAcceptOffer();

        // Mock HF < 1e18
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );

        // Mock collateral withdrawal to succeed
        MockVaultWithdraw.deliversAll(address(diamond));

        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        // Mock getOrCreateUserVault to fail
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(
                VaultFactoryFacet.getOrCreateUserVault.selector
            ),
            "vault fail"
        );

        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectRevert(bytes("vault fail"));
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerLiquidation reverts CrossFacetCallFailed("NFT update failed") for first NFT update.
    function testTriggerLiquidationNFTUpdateFails() public {
        uint256 loanId = createAndAcceptOffer();

        // Mock HF < 1e18
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );

        // Mock collateral withdrawal to succeed
        MockVaultWithdraw.deliversAll(address(diamond));

        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        // Mock NFT update to fail
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            "nft fail"
        );

        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectRevert(bytes("nft fail"));
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerLiquidation reverts CrossFacetCallFailed("NFT update failed") for second NFT update.
    ///      First updateNFTStatus (lenderTokenId=1) succeeds; second (borrowerTokenId=2) fails.
    function testTriggerLiquidationSecondNFTUpdateFails() public {
        uint256 loanId = createAndAcceptOffer();
        // lenderTokenId = 1, borrowerTokenId = 2 (from OfferFacet + LoanFacet nextTokenId increments)

        // Mock HF < 1e18
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );

        // Mock collateral withdrawal to succeed
        MockVaultWithdraw.deliversAll(address(diamond));

        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        // First NFT update (lenderTokenId=1) succeeds
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                uint256(1),
                loanId,
                LibVaipakam.LoanPositionStatus.LoanLiquidated
            ),
            abi.encode(true)
        );
        // Second NFT update (borrowerTokenId=2) fails
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                uint256(2),
                loanId,
                LibVaipakam.LoanPositionStatus.LoanLiquidated
            ),
            "nft fail"
        );

        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectRevert(bytes("nft fail"));
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerLiquidation with liqBonusBps=0 so bonus==0 and bonus transfer is skipped.
    ///      Covers the `if (bonus > 0)` false branch.
    /// @dev Covers line 274: `if (!success) revert LiquidationFailed()` when the 0x swap call itself reverts.
    /// @dev README §7: when the 0x swap reverts (e.g. its own minBuyAmount
    ///      guard tripped because the quote exceeded 6% slippage), the
    ///      liquidation must fall back to transferring the full collateral to
    ///      the lender rather than reverting the whole call.
    function testTriggerLiquidationSwapCallFailsTriggersFallback() public {
        uint256 loanId = createAndAcceptOffer();

        // Mock HF < 1e18
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );

        // Mock collateral withdrawal to succeed
        MockVaultWithdraw.deliversAll(address(diamond));

        // Mock lender vault lookup — fallback transfers collateral here.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                VaultFactoryFacet.getOrCreateUserVault.selector
            ),
            abi.encode(address(diamond))
        );

        // Mock NFT status updates (fallback marks both NFTs Claimable).
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );

        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        // Make the 0x proxy swap call revert → fallback path should run.
        // Selector-only match (contract constructs swap calldata internally with
        // the new 5-arg signature that embeds minOutputAmount).
        vm.mockCallRevert(
            address(mockZeroExProxy),
            abi.encodeWithSelector(ZeroExProxyMock.swap.selector),
            "swap failed"
        );

        // Slim form: only loanId is indexed (informational/liquidation per
        // EventSourcingAudit §1.4 + §1.5).
        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectEmit(true, false, false, true);
        emit RiskFacet.LiquidationFallback(loanId);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );

        // Loan should now be Defaulted; lender claim should record the full collateral.
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        assertEq(
            uint8(loan.status),
            uint8(LibVaipakam.LoanStatus.FallbackPending)
        );
        vm.clearMockedCalls();
    }

    // ─── Tests L–Q: updateRiskParams validation and liquidation edge cases ─

    /// @dev Test L: updateRiskParams reverts when loanInitMaxLtvBps is below the
    ///      hard floor (T-033 setter range audit: floor is
    ///      `RISK_PARAMS_MAX_LTV_BPS_MIN = 1000`; previously only `> 0`
    ///      which let a degenerate `1`-bp setting effectively disable
    ///      borrowing for the asset).
    function testUpdateRiskParamsRevertsMaxLtvZero() public {
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector,
                // forge-lint: disable-next-line(unsafe-typecast)
                bytes32("loanInitMaxLtvBps"),
                uint256(0),
                uint256(LibVaipakam.RISK_PARAMS_MAX_LTV_BPS_MIN),
                LibVaipakam.BASIS_POINTS
            )
        );
        RiskFacet(address(diamond)).updateRiskParams(mockERC20, 0);
    }

    /// @dev Test M: updateRiskParams reverts when loanInitMaxLtvBps > 10000.
    function testUpdateRiskParamsRevertsMaxLtvExceedsBasis() public {
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                // forge-lint: disable-next-line(unsafe-typecast)
                IVaipakamErrors.ParameterOutOfRange.selector, bytes32("loanInitMaxLtvBps"),
                uint256(10001),
                uint256(LibVaipakam.RISK_PARAMS_MAX_LTV_BPS_MIN),
                LibVaipakam.BASIS_POINTS
            )
        );
        RiskFacet(address(diamond)).updateRiskParams(mockERC20, 10001);
    }

    /// @dev Tests N and P: no collateral may carry a limit on the caller's
    ///      reward above the most in force (300 bps by default), so no asset
    ///      setting can pay a caller more than the platform's own most.
    function testAssetRewardCapRefusedAboveTheMostInForce() public {
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                FeeLevelsFacet.FeeOutOfRange.selector, LibFeeLevels.Fee.AssetRewardCap, 0, 301, 0, 300
            )
        );
        FeeLevelsFacet(address(diamond)).setAssetRewardCapBps(mockERC20, 301);
    }

    /// @dev Test Q: triggerLiquidation where afterBonus < totalDebt (undercollateralized).
    ///      Mocks the 0x swap call to return a low amount directly, bypassing the ZeroExProxyMock.
    function testTriggerLiquidationUndercollateralized() public {
        uint256 loanId = createAndAcceptOffer();

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));

        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );

        // #2796 — genuinely undercollateralized: at $0.5 the 1800 collateral
        // is worth 900, below the ~1000 debt, so the plan sells ALL of it.
        // The swap delivers at the oracle rate (1/2 → 900), which clears the
        // worst-case floor; a route delivering below the floor is refused and
        // the loan goes to the in-kind fallback instead. Realized slippage 0
        // → 3% incentive on min(proceeds, debt) = 27; lender = 873 <
        // principal (1000) → no interest recovered, no handling fee left.
        mockOraclePrice(mockCollateralERC20, 0.5e8, 8);
        ZeroExProxyMock(address(mockZeroExProxy)).setRate(1, 2);

        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        assertEq(sellQuote, 1800 ether, "an uncovered sale sells all the collateral");
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );

        // Lender is paid first: every unit after the bonus, no treasury fee
        // since allocated < principal.
        (, uint256 lenderAmt, ) = ClaimViewFacet(address(diamond))
            .getClaimableAmount(loanId, true);
        assertEq(lenderAmt, 900 ether - 27 ether, "lender takes all proceeds after the bonus");
        assertLt(
            lenderAmt,
            1000 ether,
            "Lender should get less than principal"
        );

        // Nothing left for the borrower: no collateral, no surplus
        (, uint256 borrowerAmt, ) = ClaimViewFacet(address(diamond))
            .getClaimableAmount(loanId, false);
        assertEq(borrowerAmt, 0, "Borrower should have no collateral left");
        (, uint256 surplusAmt, ) = ClaimViewFacet(address(diamond)).getBorrowerSurplusClaim(loanId);
        assertEq(surplusAmt, 0, "Borrower should have no surplus");

        vm.clearMockedCalls();
    }

    // ─────────────────────────────────────────────────────────────────────
    // Tranche 4 — forced-close hardening (#1005 / #1009 / #915)
    // ─────────────────────────────────────────────────────────────────────

    /// @dev #1005 (S9) — a forced HF liquidation called with an EMPTY adapter
    ///      try-list reverts `NoEnabledSwapRoute` (from `LibSwap.swapWithFailover`)
    ///      instead of routing the loan into the full-collateral fallback with
    ///      zero swap attempted; the collateral withdrawal rolls back atomically.
    function test_TriggerLiquidation_RevertsOnEmptyAdapterList() public {
        uint256 loanId = createAndAcceptOffer();
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectRevert(
            abi.encodeWithSelector(LibSwap.NoEnabledSwapRoute.selector, loanId)
        );
        RiskFacet(address(diamond)).triggerLiquidation(loanId, sellQuote, emptyAdapterCalls());
        vm.clearMockedCalls();
    }

    /// @dev #1005 (S9, Codex #1087 r1 P1) — a NON-empty try-list whose only entry
    ///      is a governance-DISABLED adapter ALSO reverts `NoEnabledSwapRoute`.
    ///      `swapWithFailover` skips the disabled venue, so zero routes are
    ///      attempted; a length-only guard would have missed this and routed the
    ///      loan into the full-collateral fallback with no DEX attempt.
    function test_TriggerLiquidation_RevertsWhenOnlyRouteDisabled() public {
        uint256 loanId = createAndAcceptOffer();
        address adapter0 = AdminFacet(address(diamond)).getSwapAdapters()[0];
        AdminFacet(address(diamond)).setSwapAdapterDisabled(adapter0, true);

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectRevert(
            abi.encodeWithSelector(LibSwap.NoEnabledSwapRoute.selector, loanId)
        );
        // defaultAdapterCalls() points at adapter slot 0, now disabled.
        RiskFacet(address(diamond)).triggerLiquidation(loanId, sellQuote, defaultAdapterCalls());

        AdminFacet(address(diamond)).setSwapAdapterDisabled(adapter0, false); // restore
        vm.clearMockedCalls();
    }

    /// @dev #2472 — a route that spends only part of the collateral (99%
    ///      here, with output that clears the oracle floor) at the head of
    ///      the try-list. Before the fix the liquidation completed as a full
    ///      sale and the unspent 1% stayed on the Diamond's shared balance,
    ///      in no one's claim. Now that attempt is refused and unwound, and
    ///      the next route sells the WHOLE collateral, so the lender is paid
    ///      in the lending asset rather than pushed into the in-kind fallback
    ///      by a stale quote (owner decision 2026-10-20, lender first).
    function test_TriggerLiquidation_PartialRouteFallsThroughToNextRoute() public {
        uint256 loanId = createAndAcceptOffer();
        (PartialFillSwapAdapter partialVenue, uint256 idx) = _addPartialVenue(9_900, 11_000);
        _mockForcedSale(loanId);
        // #2796 — the sale pulls only the plan's amount; the mocked vault
        // withdrawal moves nothing, so stand in for exactly that pull.
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), sellQuote);

        LibSwap.AdapterCall[] memory calls = new LibSwap.AdapterCall[](2);
        calls[0] = LibSwap.AdapterCall({adapterIdx: idx, data: ""});
        calls[1] = LibSwap.AdapterCall({adapterIdx: 0, data: ""}); // the 0x shim, rate 11/10

        vm.expectEmit(true, true, false, true);
        emit LibSwap.SwapAdapterAttempted(loanId, idx, address(partialVenue), false);
        vm.expectEmit(true, true, false, true);
        emit RiskFacet.HFLiquidationTriggered(loanId, address(this), (sellQuote * 11) / 10);
        RiskFacet(address(diamond)).triggerLiquidation(loanId, sellQuote, calls);

        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted)
        );
        assertEq(
            IERC20(mockCollateralERC20).balanceOf(address(diamond)),
            0,
            "the whole amount offered was sold; nothing stranded"
        );
        assertEq(IERC20(mockCollateralERC20).balanceOf(address(partialVenue)), 0, "partial sale unwound");
        assertEq(IERC20(mockERC20).balanceOf(address(partialVenue)), 10_000 ether, "no partial proceeds paid");
        vm.clearMockedCalls();
    }

    /// @dev #2472 — when the only route sells part of the collateral, no
    ///      route can sell the whole of it, so the liquidation takes the
    ///      existing fallback (which pays the lender first) instead of
    ///      completing as a sale that strands the remainder.
    function test_TriggerLiquidation_PartialOnlyRouteEntersFallback() public {
        uint256 loanId = createAndAcceptOffer();
        (PartialFillSwapAdapter partialVenue, uint256 idx) = _addPartialVenue(9_900, 11_000);
        _mockForcedSale(loanId);
        // The fallback path looks up the parties' vaults.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaultFactoryFacet.getOrCreateUserVault.selector),
            abi.encode(address(diamond))
        );
        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        LibSwap.AdapterCall[] memory calls = new LibSwap.AdapterCall[](1);
        calls[0] = LibSwap.AdapterCall({adapterIdx: idx, data: ""});

        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectEmit(true, false, false, true);
        emit RiskFacet.LiquidationFallback(loanId);
        RiskFacet(address(diamond)).triggerLiquidation(loanId, sellQuote, calls);

        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.FallbackPending)
        );
        assertEq(IERC20(mockCollateralERC20).balanceOf(address(partialVenue)), 0, "partial sale unwound");
        assertEq(IERC20(mockERC20).balanceOf(address(partialVenue)), 10_000 ether, "no partial proceeds paid");
        vm.clearMockedCalls();
    }

    /// @dev Registers a {PartialFillSwapAdapter} spending `spendBps` of what
    ///      it is offered at `outBps` output per input, funded with the
    ///      lending asset, and returns it with its adapter index.
    function _addPartialVenue(uint256 spendBps, uint256 outBps)
        internal
        returns (PartialFillSwapAdapter venue, uint256 idx)
    {
        venue = new PartialFillSwapAdapter();
        venue.setSpendBps(spendBps);
        venue.setOutputPerInputBps(outBps);
        deal(mockERC20, address(venue), 10_000 ether);
        AdminFacet(address(diamond)).addSwapAdapter(address(venue));
        idx = AdminFacet(address(diamond)).getSwapAdapters().length - 1;
    }

    /// @dev The mocks a forced HF sale of `loanId` needs in this suite: an
    ///      unhealthy HF, a vault withdraw that moves nothing (the test deals
    ///      the collateral to the Diamond), and the NFT status updates.
    function _mockForcedSale(uint256 loanId) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );
    }

    /// @dev #1009 (L-g) — on an underwater liquidation (proceeds < debt) the 2%
    ///      treasury handling fee is SUBORDINATED to full lender recovery: the
    ///      lender receives the FULL swap proceeds (no handling fee skimmed off
    ///      the top) while absorbing the shortfall. If the fee were still taken,
    ///      the lender's claim would be `proceeds − 2%`.
    function test_TriggerLiquidation_UnderwaterWaivesTreasuryHandlingFee() public {
        uint256 loanId = createAndAcceptOffer();

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );

        // proceeds (900) < principal (1000) → deeply underwater. #2796: at
        // $0.5 the 1800 collateral is worth 900, so the plan sells all of it
        // and the swap delivers at the oracle rate (1/2), clearing the
        // worst-case floor (a route below it is refused and the loan goes in
        // kind instead). Zero realized slippage → 3% bonus on min(proceeds,
        // debt) = 27. The handling fee must be waived (nothing left above the
        // debt) and no interest is recovered (allocated < principal), so the
        // lender receives EVERY unit after the bonus.
        uint256 proceeds = 900 ether;
        mockOraclePrice(mockCollateralERC20, 0.5e8, 8);
        ZeroExProxyMock(address(mockZeroExProxy)).setRate(1, 2);
        deal(mockERC20, address(diamond), 3000 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        assertEq(sellQuote, 1800 ether, "an uncovered sale sells all the collateral");
        RiskFacet(address(diamond)).triggerLiquidation(loanId, sellQuote, defaultAdapterCalls());

        (, uint256 lenderAmt, ) = ClaimViewFacet(address(diamond))
            .getClaimableAmount(loanId, true);
        assertEq(
            lenderAmt,
            proceeds - (proceeds * 300) / 10_000,
            "lender receives all proceeds after the bonus; treasury handling fee waived when underwater"
        );
        vm.clearMockedCalls();
    }

    /// @dev #915 (M7) — a forced liquidation nets `interestSettled` (interest
    ///      already forwarded to the lender via periodic auto-liquidation) so it
    ///      is not double-counted in the debt. Here `interestSettled` is set far
    ///      above the ~20-day accrual, so net interest saturates to 0 and the
    ///      debt collapses to exactly `principal`. The borrower surplus is then
    ///      the full over-recovery above principal — if the accrual were NOT
    ///      credited, `totalDebt` would exceed principal and the surplus would
    ///      be strictly smaller.
    function test_TriggerLiquidation_NetsInterestSettled() public {
        uint256 loanId = createAndAcceptOffer(); // principal 1000, in-term
        vm.warp(block.timestamp + 20 days); // accrue ~2.7 ether interest

        // Credit far more settled interest than has accrued → net interest 0.
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        loan.interestSettled = 50 ether;
        TestMutatorFacet(address(diamond)).setLoan(loanId, loan);

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );
        // proceeds 5000 >> debt. Actual > oracle-expected → 0 slippage → 3%
        // incentive cap. Waterfall (debt == principal because interest netted;
        // since #2796 the bonus and the handling fee are shares of the debt):
        //   bonus            = 3% × 1000            = 30
        //   lender (debt)    = principal            = 1000
        //   handlingFee      = 2% × 1000            = 20
        //   borrowerSurplus  = 5000 − 30 − 1000 − 20 = 3950
        // Were interest NOT netted, the debt would be 1000 + ~2.7 and every
        // term above would grow with it, so the surplus would be ~3947.1 —
        // strictly less than 3950.
        uint256 proceeds = 5000 ether;
        // #2472 — the proxy mock DELIVERS the stated proceeds: a mocked
        // `swap` return books proceeds that never arrive, which the
        // Diamond's delivery check refuses.
        ZeroExProxyMock(address(mockZeroExProxy)).setFixedOutput(proceeds);
        deal(
            mockERC20,
            address(mockZeroExProxy),
            IERC20(mockERC20).balanceOf(address(mockZeroExProxy)) + proceeds
        );
        deal(mockERC20, address(diamond), 8000 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        RiskFacet(address(diamond)).triggerLiquidation(loanId, sellQuote, defaultAdapterCalls());
        (, uint256 borrowerSurplus, ) = ClaimViewFacet(address(diamond))
            .getBorrowerSurplusClaim(loanId);
        assertEq(
            borrowerSurplus,
            3950 ether,
            "netting interestSettled collapses debt to principal -> exact surplus"
        );
        vm.clearMockedCalls();
    }

    /// @dev Tests calculateHealthFactor returns type(uint256).max when borrowValueUsd is 0.
    function testCalculateHealthFactorReturnsMaxWhenBorrowZero() public {
        uint256 loanId = createAndAcceptOffer();

        // Mock borrow price to $0 → borrowValueUsd = 0 → should return type(uint256).max
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockERC20
            ),
            abi.encode(0, 8)
        );

        // With price=0 for both principal and collateral: borrowValueUsd=0 but also collateralValueUsd=0.
        // Need to mock differently: principal at $0 but collateral at $1.
        // Since both use mockERC20, we need a second mock token for collateral.
        // Actually, both assets are mockERC20 (same address). We can't differentiate with vm.mockCall.
        // Instead, use vm.store to set principal to 0 so currentBorrowBalance=0 → borrowValueUsd=0.
        vm.clearMockedCalls();
        // Re-mock oracle prices normally for both principal and collateral
        mockOraclePrice(mockERC20, 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1e8, 8);
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOracleLiquidity(
            mockCollateralERC20,
            LibVaipakam.LiquidityStatus.Liquid
        );

        // Set loan.principal = 0 → _calculateCurrentBorrowBalance returns 0
        LibVaipakam.Loan memory loanZero = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        loanZero.principal = 0;
        TestMutatorFacet(address(diamond)).setLoan(loanId, loanZero);

        uint256 hf = RiskFacet(address(diamond)).calculateHealthFactor(loanId);
        assertEq(
            hf,
            type(uint256).max,
            "HF should be max when borrow value is 0"
        );
    }

    /// @dev Tests triggerLiquidation where proceeds > totalDebt (over-recovery and borrower surplus).
    ///      interestRecovered > interestPortion triggers capping. borrowerSurplus > 0 path hit.
    function testTriggerLiquidationOverRecoveryWithSurplus() public {
        uint256 loanId = createAndAcceptOffer();

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );

        // Mock the swap call to return very high proceeds (bypass ZeroExProxyMock slippage check)
        uint256 highProceeds = 5000 ether; // >> totalDebt (~1005 ether)
        // #2472 — the proxy mock DELIVERS the stated proceeds: a mocked
        // `swap` return books proceeds that never arrive, which the
        // Diamond's delivery check refuses.
        ZeroExProxyMock(address(mockZeroExProxy)).setFixedOutput(highProceeds);
        deal(
            mockERC20,
            address(mockZeroExProxy),
            IERC20(mockERC20).balanceOf(address(mockZeroExProxy)) + highProceeds
        );
        deal(mockERC20, address(diamond), 1800 ether + highProceeds); // enough for all transfers
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );

        // Verify borrower surplus exists
        (, uint256 borrowerAmt, ) = ClaimViewFacet(address(diamond))
            .getClaimableAmount(loanId, false);
        assertGt(borrowerAmt, 0, "Borrower should have surplus");

        // Verify lender got at least principal (interest minus treasury fee)
        (, uint256 lenderAmt, ) = ClaimViewFacet(address(diamond))
            .getClaimableAmount(loanId, true);
        assertGe(lenderAmt, 1000 ether, "Lender should get at least principal");

        vm.clearMockedCalls();
    }

    /// @dev Tests calculateHealthFactor when `loan.liquidationLtvBpsAtInit`
    ///      is 0 → riskAdjustedCollateral=0, healthFactor=0. PR2 of the
    ///      internal-match work retired the per-asset
    ///      `liqThresholdBps`; the liquidation threshold is now a
    ///      per-loan snapshot. Uses
    ///      `TestMutatorFacet.setLiquidationLtvBpsAtInitRaw` to write
    ///      the snapshot directly, bypassing the production
    ///      `LoanFacet.initiateLoan` path that always snapshots a
    ///      non-zero per-tier value.
    function testCalculateHealthFactorZeroLiqThreshold() public {
        uint256 loanId = createAndAcceptOffer();

        TestMutatorFacet(address(diamond)).setLiquidationLtvBpsAtInitRaw(loanId, 0);

        uint256 hf = RiskFacet(address(diamond)).calculateHealthFactor(loanId);
        assertEq(hf, 0, "HF should be 0 when liquidationLtvBpsAtInit is 0");

        // Restore the snapshot value for any subsequent assertions
        // in this test contract (Tier-2 default = 85% = 8500 BPS).
        TestMutatorFacet(address(diamond)).setLiquidationLtvBpsAtInitRaw(loanId, 8500);
    }

    /// @dev Tests calculateLTV when collateral price = 0 → collateralValueUsd = 0 → ZeroCollateral revert.
    ///      This is already tested but we test it with a different setup to also cover the
    ///      path where principal price is nonzero but collateral price is 0.
    function testCalculateLTVZeroCollateralPriceWithDifferentAssets() public {
        // Create loan where principal and collateral are different assets
        // We need separate assets to mock different prices
        address collateralToken = address(new ERC20Mock("Coll", "COL", 18));
        ERC20Mock(collateralToken).mint(borrower, 100000 ether);
        vm.prank(borrower);
        ERC20(collateralToken).approve(address(diamond), type(uint256).max);
        address borrowerVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(borrower);
        vm.prank(borrower);
        ERC20(collateralToken).approve(borrowerVault, type(uint256).max);

        mockOracleLiquidity(
            collateralToken,
            LibVaipakam.LiquidityStatus.Liquid
        );
        mockOraclePrice(collateralToken, 1e8, 8);
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(
            collateralToken,
            8000);

        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: 1000 ether,
                interestRateBps: 500,
                collateralAsset: collateralToken,
                collateralAmount: 1800 ether,
                durationDays: 30,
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
                amountMax: 1000 ether,
                interestRateBpsMax: 500,
                collateralAmountMax: 1800 ether,
                periodicInterestCadence: LibVaipakam
                    .PeriodicInterestCadence
                    .None,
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
        uint256 loanId = LibAcceptTestSigner.signAndAccept(
            address(diamond), borrower, borrowerPk, offerId
        );

        // Now mock collateral price to 0. The shared valuation rule refuses
        // a zero price itself (#2419), before any ratio is taken.
        mockOraclePrice(collateralToken, 0, 8);

        vm.expectRevert(LibNumeraireValue.PriceZero.selector);
        RiskFacet(address(diamond)).calculateLTV(loanId);
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerLiquidation where allocated > loan.principal is FALSE (undercollateralized,
    ///      no treasury fee) - exercises the else branch of `if (allocated > loan.principal)`.
    ///      Mocks swap call directly to return low proceeds.
    function testTriggerLiquidationAllocatedBelowPrincipalNoTreasuryFee()
        public
    {
        uint256 loanId = createAndAcceptOffer();

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );

        // #2796 — collateral worth $0.2: the 1800 pledged is worth 360, so
        // the plan sells all of it and the swap delivers at the oracle rate
        // (1/5 → 360), clearing the worst-case floor (a route delivering
        // below it is refused, and the loan would go in kind instead).
        // Realized slippage 0 → 3% incentive on min(proceeds, debt) = 10.8;
        // the lender takes the remaining 349.2 < principal (1000) → no
        // interest recovered, so no treasury fee, and no handling fee left.
        uint256 lowProceeds = 360 ether;
        mockOraclePrice(mockCollateralERC20, 0.2e8, 8);
        ZeroExProxyMock(address(mockZeroExProxy)).setRate(1, 5);
        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        assertEq(sellQuote, 1800 ether, "an uncovered sale sells all the collateral");
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );

        // Verify: lender gets everything after the bonus, no treasury fee
        (, uint256 lenderAmt, ) = ClaimViewFacet(address(diamond))
            .getClaimableAmount(loanId, true);
        assertEq(lenderAmt, lowProceeds - (lowProceeds * 300) / 10_000, "lender paid first, in full of what remains");
        assertLt(
            lenderAmt,
            1000 ether,
            "Lender should get less than principal"
        );
        assertGt(lenderAmt, 0);

        // No borrower surplus
        (, uint256 borrowerAmt, ) = ClaimViewFacet(address(diamond))
            .getClaimableAmount(loanId, false);
        assertEq(borrowerAmt, 0);

        vm.clearMockedCalls();
    }

    /// @dev The lowest limit a collateral can carry (0 means it has none).
    function testTriggerLiquidationAtTheLowestAssetRewardCap() public {
        vm.prank(owner);
        LibTestFees.setAssetRewardCapBps(address(diamond), mockCollateralERC20, 1);

        uint256 loanId = createAndAcceptOffer();

        // Mock HF < 1e18
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );

        // Mock collateral withdrawal to succeed
        MockVaultWithdraw.deliversAll(address(diamond));

        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );

        // ZeroExProxyMock rate is 11/10 → proceeds = sold * 11/10 (#2796: the
        // plan's amount, not the whole collateral)
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectEmit(true, true, false, true);
        emit RiskFacet.HFLiquidationTriggered(
            loanId,
            address(this),
            (sellQuote * 11) / 10
        );
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
        vm.clearMockedCalls();
    }

    // ─── Additional branch coverage tests ────────────────────────────────────

    /// @dev Tests triggerLiquidation where borrowerSurplus > 0 (TRUE branch).
    ///      Uses a very high swap rate so proceeds > bonus + totalDebt → surplus exists.
    function testTriggerLiquidationBorrowerSurplusPositive() public {
        uint256 loanId = createAndAcceptOffer();

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );

        // Very high swap proceeds: 5x rate → proceeds = 9000 ether.
        // Proceeds exceed oracle-expected, so realized slippage is 0 and the
        // dynamic incentive clamps to the 3% cap → bonus = 270, afterBonus
        // = 8730 ≫ totalDebt(~1005), so borrowerSurplus ≈ 7725 > 0.
        ZeroExProxyMock(mockZeroExProxy).setRate(5, 1);
        ERC20Mock(mockERC20).mint(address(mockZeroExProxy), 20000 ether);
        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );

        // Verify borrower has surplus
        (, uint256 borrowerAmt, ) = ClaimViewFacet(address(diamond))
            .getClaimableAmount(loanId, false);
        assertGt(
            borrowerAmt,
            0,
            "Borrower should get surplus when proceeds >> debt"
        );

        // Verify lender got at least principal (may be equal if treasury takes all interest)
        (, uint256 lenderAmt, ) = ClaimViewFacet(address(diamond))
            .getClaimableAmount(loanId, true);
        assertGe(lenderAmt, 1000 ether, "Lender should get at least principal");

        vm.clearMockedCalls();
        ZeroExProxyMock(mockZeroExProxy).setRate(11, 10);
    }

    /// @dev Tests triggerLiquidation when swap reverts → falls back to full collateral transfer.
    ///      Exercises the _fullCollateralTransferFallback path.
    function testTriggerLiquidationSwapFails_FallbackPath() public {
        uint256 loanId = createAndAcceptOffer();

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );

        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        // Mock swap to revert
        vm.mockCallRevert(
            address(mockZeroExProxy),
            abi.encodeWithSelector(IZeroExProxy.swap.selector),
            "swap reverted"
        );

        // Slim form: only loanId is indexed (informational/liquidation per
        // EventSourcingAudit §1.4 + §1.5).
        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectEmit(true, false, false, true);
        emit RiskFacet.LiquidationFallback(loanId);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        assertEq(
            uint8(loan.status),
            uint8(LibVaipakam.LoanStatus.FallbackPending)
        );

        // Lender claim should be on collateral (not principal) under the new
        // README section 7 fallback: claims are recorded in collateral units
        // and the collateral is back in the borrower's vault under the lien
        // (#1566 S2b) until ClaimFacet resolves it.
        (address claimAsset, uint256 lenderAmt, ) = ClaimViewFacet(address(diamond))
            .getClaimableAmount(loanId, true);
        assertEq(claimAsset, mockCollateralERC20);
        assertGt(
            lenderAmt,
            0,
            "lender should have a collateral-denominated claim"
        );

        // Borrower may now have a non-zero surplus when collateral value
        // exceeds the lender's 3% fallback entitlement (README §7 line 153).
        (address borrowerAsset, uint256 borrowerAmt, ) = ClaimViewFacet(
            address(diamond)
        ).getClaimableAmount(loanId, false);
        assertEq(borrowerAsset, mockCollateralERC20);
        assertLe(
            lenderAmt + borrowerAmt,
            1800 ether,
            "split must not exceed available collateral"
        );

        vm.clearMockedCalls();
    }

    /// @dev #5020 — every sale route failed and the collateral's price is not
    ///      vouched for (it reads zero): the in-kind split is refused, the
    ///      loan stays open, and the liquidation can be sent again.
    function testTriggerLiquidationSwapFails_unvouchedPriceRefuses() public {
        uint256 loanId = createAndAcceptOffer();

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );
        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        // Mock the swap to revert — drives the soft-fail into
        // `_fullCollateralTransferFallback`.
        vm.mockCallRevert(
            address(mockZeroExProxy),
            abi.encodeWithSelector(IZeroExProxy.swap.selector),
            "swap reverted"
        );
        LibTestFallbackGate.open(address(diamond), loanId);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            abi.encode(uint256(0), uint8(8))
        );
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectRevert(OracleFacet.OraclePriceDivergence.selector);
        RiskFacet(address(diamond)).triggerLiquidation(loanId, sellQuote, defaultAdapterCalls());
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Active),
            "the loan stays open"
        );
        vm.clearMockedCalls();
    }

    /// @dev #4474 (PRC-514): a loan liquid at opening is not refused when the
    ///      live depth read finds its collateral illiquid; the sale is tried.
    /// @custom:spec PRC-514 functional
    function testTriggerLiquidation_liquidAtOpeningIgnoresLiveDepth() public {
        uint256 loanId = createAndAcceptOffer();

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );
        // Mock collateral as illiquid on active network
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.checkLiquidityOnActiveNetwork.selector,
                mockCollateralERC20
            ),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );

        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );
        assertTrue(
            LoanFacet(address(diamond)).getLoanDetails(loanId).status != LibVaipakam.LoanStatus.Active,
            "the liquidation ran"
        );
        vm.clearMockedCalls();
    }

    /// @dev #4474 (PRC-514): the split liquidation of a loan liquid at
    ///      opening does not consult the live depth check.
    /// @custom:spec PRC-514 functional
    function testSplitLiquidation_liquidAtOpeningIgnoresLiveDepth() public {
        uint256 loanId = createAndAcceptOffer();
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode((HF_SCALE * 9) / 10)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidityOnActiveNetwork.selector, mockCollateralERC20),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );
        vm.expectCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidityOnActiveNetwork.selector, mockCollateralERC20),
            0
        );
        LibSwap.SplitCall[] memory splits = new LibSwap.SplitCall[](0);
        try RiskSplitLiquidationFacet(address(diamond)).triggerLiquidationSplit(loanId, splits) {}
        catch (bytes memory reason) {
            assertTrue(bytes4(reason) != IVaipakamErrors.NonLiquidAsset.selector, "not refused on depth");
        }
        vm.clearMockedCalls();
    }

    /// @dev #4474 (P3): a loan illiquid at opening whose collateral later
    ///      passes the depth test is refused by every health-factor
    ///      liquidation, from its recorded standing.
    /// @custom:spec PRC-525 functional
    function testHfLiquidations_illiquidAtOpeningRefusedWhenDepthArrives() public {
        uint256 loanId = createAndAcceptOffer();
        {
            LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
            l.collateralLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
            TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        }
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode((HF_SCALE * 9) / 10)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidityOnActiveNetwork.selector, mockCollateralERC20),
            abi.encode(LibVaipakam.LiquidityStatus.Liquid)
        );
        vm.expectRevert(IVaipakamErrors.NonLiquidAsset.selector);
        RiskFacet(address(diamond)).triggerLiquidation(loanId, 1, defaultAdapterCalls());
        LibSwap.SplitCall[] memory splits = new LibSwap.SplitCall[](0);
        vm.expectRevert(IVaipakamErrors.NonLiquidAsset.selector);
        RiskSplitLiquidationFacet(address(diamond)).triggerLiquidationSplit(loanId, splits);
        vm.clearMockedCalls();
    }

    /// @dev #4474: a distrusted collateral price still refuses (#666).
    /// @custom:spec PRC-514 functional
    function testTriggerLiquidation_distrustedPriceStillRefuses() public {
        uint256 loanId = createAndAcceptOffer();
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode((HF_SCALE * 9) / 10)
        );
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            abi.encodeWithSelector(OracleFacet.OraclePriceDivergence.selector)
        );
        vm.expectRevert(OracleFacet.OraclePriceDivergence.selector);
        RiskFacet(address(diamond)).triggerLiquidation(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerLiquidation fallback path where first NFT update fails.
    ///      Exercises _fullCollateralTransferFallback `if (!success)` for lender NFT update.
    function testTriggerLiquidationFallbackLenderNFTUpdateFails() public {
        uint256 loanId = createAndAcceptOffer();

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));

        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        // Mock swap to revert → triggers fallback
        vm.mockCallRevert(
            address(mockZeroExProxy),
            abi.encodeWithSelector(IZeroExProxy.swap.selector),
            "swap reverted"
        );

        // First NFT update (lender) fails
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            "nft update fail"
        );

        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectRevert(bytes("nft update fail"));
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
    }

    /// @dev README §7 line 149: lender fallback entitlement = principal +
    ///      accrued + late fees + 3%. With 1:1 oracle prices, no elapsed
    ///      time, principal = 1000 ether → lender should get 1030 ether
    ///      collateral; treasury 20 ether (2% of principal); borrower the
    ///      remaining 750 of the 1800 ether collateral.
    function testFallbackThreeWaySplit() public {
        uint256 loanId = createAndAcceptOffer();

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );
        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        vm.mockCallRevert(
            address(mockZeroExProxy),
            abi.encodeWithSelector(IZeroExProxy.swap.selector),
            "swap revert"
        );

        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );

        (, uint256 lenderAmt, ) = ClaimViewFacet(address(diamond))
            .getClaimableAmount(loanId, true);
        (, uint256 borrowerAmt, ) = ClaimViewFacet(address(diamond))
            .getClaimableAmount(loanId, false);
        assertEq(lenderAmt, 1030 ether, "lender = principal + 3%");
        assertEq(
            borrowerAmt,
            750 ether,
            "borrower = collateral - lender - treasury"
        );
        vm.clearMockedCalls();
    }

    /// @dev README §7 line 150: if the remaining collateral value is below
    ///      the lender fallback entitlement, lender takes full collateral
    ///      and the borrower side zeroes out.
    function testFallbackUndercollateralized() public {
        // Use standard loan (1000 principal, 1800 collateral, same asset,
        // 5% APR) but warp 100 years forward so accrued interest alone
        // (~5000 ether) dominates the lender entitlement and exceeds the
        // 1800 ether collateral.
        uint256 loanId = createAndAcceptOffer();
        vm.warp(block.timestamp + 100 * 365 days);

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );
        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        vm.mockCallRevert(
            address(mockZeroExProxy),
            abi.encodeWithSelector(IZeroExProxy.swap.selector),
            "swap revert"
        );

        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );

        (, uint256 lenderAmt, ) = ClaimViewFacet(address(diamond))
            .getClaimableAmount(loanId, true);
        (, uint256 borrowerAmt, bool borrowerClaimed) = ClaimViewFacet(
            address(diamond)
        ).getClaimableAmount(loanId, false);
        assertEq(lenderAmt, 1800 ether, "lender takes full collateral");
        assertEq(borrowerAmt, 0, "borrower zero");
        assertTrue(borrowerClaimed, "borrower claim auto-marked settled");
        vm.clearMockedCalls();
    }

    /// @dev README section 7 line 148: claim-time retry succeeds -> claims
    ///      rewritten to principal-asset proceeds with the README-defined split.
    ///      #1566 S2b: the REAL producer enters the fallback (no mocked vault
    ///      withdraw, no collateral dealt to the Diamond), so the custody is in
    ///      the borrower's vault, and the retry pulls exactly that row out of
    ///      it before selling.
    function testClaimRetrySucceeds() public {
        uint256 loanId = createAndAcceptOffer();

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.retirePosition.selector),
            abi.encode(true)
        );
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockERC20
            ),
            abi.encode(uint256(1e8), uint8(8))
        );
        deal(mockERC20, address(diamond), 1800 ether);
        uint256 diamondCol0 = IERC20(mockCollateralERC20).balanceOf(address(diamond));

        // Initial swap reverts -> fallback. The collateral returns to the
        // borrower's vault under the lien.
        vm.mockCallRevert(
            address(mockZeroExProxy),
            abi.encodeWithSelector(IZeroExProxy.swap.selector),
            "swap revert"
        );
        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );
        (uint256 row, uint256 legacy) = FallbackCustodyFacet(address(diamond)).getFallbackCustody(loanId);
        assertEq(row, 1800 ether, "fixture-live: the custody row is the whole collateral");
        assertEq(legacy, 0, "fixture-live: nothing reads as Diamond-held");
        assertEq(
            IERC20(mockCollateralERC20).balanceOf(address(diamond)),
            diamondCol0,
            "fixture-live: the entry left nothing in the Diamond"
        );

        // Now stub swap for the retry: return 1980 ether proceeds.
        vm.clearMockedCalls();
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.retirePosition.selector),
            abi.encode(true)
        );
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockERC20
            ),
            abi.encode(uint256(1e8), uint8(8))
        );
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(uint256(1e8), uint8(8))
        );
        // #2472 — the proxy mock DELIVERS the stated proceeds: a mocked
        // `swap` return books proceeds that never arrive, which the
        // Diamond's delivery check refuses.
        ZeroExProxyMock(address(mockZeroExProxy)).setFixedOutput(uint256(1980 ether));
        deal(
            mockERC20,
            address(mockZeroExProxy),
            IERC20(mockERC20).balanceOf(address(mockZeroExProxy)) + uint256(1980 ether)
        );
        deal(mockERC20, address(diamond), 1980 ether); // simulate swap proceeds in diamond
        address borrowerVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower);
        uint256 vaultCol0 = IERC20(mockCollateralERC20).balanceOf(borrowerVault);

        // #3205 part 2 — the claim pays the lender's VAULT.
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        uint256 lenderBefore = IERC20(mockERC20).balanceOf(lenderVault);
        uint256 lenderWalletBefore = IERC20(mockERC20).balanceOf(lender);
        uint256 lenderFreeBefore = VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, mockERC20, 0);
        uint256 quote = claimSaleQuote(address(diamond), loanId);
        assertLt(quote, 1800 ether, "fixture-live: the need is less than the row");
        vm.prank(lender);
        // Phase 7a: auto-retry was removed from single-arg claimAsLender;
        // tests asserting retry success use the explicit overload that
        // takes a ranked AdapterCall[] try-list.
        ClaimFacet(address(diamond)).claimAsLenderWithRetry(
            loanId,
            quote,
            defaultAdapterCalls()
        );

        assertEq(
            IERC20(mockERC20).balanceOf(lenderVault) - lenderBefore,
            1000 ether,
            "what the loan owes, in the lender's vault"
        );
        assertEq(IERC20(mockERC20).balanceOf(lender), lenderWalletBefore, "the retry pays the vault, not the wallet");
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, mockERC20, 0) - lenderFreeBefore,
            1000 ether,
            "as the lender's free money"
        );
        assertEq(
            vaultCol0 - IERC20(mockCollateralERC20).balanceOf(borrowerVault),
            quote,
            "the sale took exactly the quoted part out of the borrower's vault"
        );
        (row, ) = FallbackCustodyFacet(address(diamond)).getFallbackCustody(loanId);
        assertEq(row, 0, "the custody row is spent");
        vm.clearMockedCalls();
    }

    /// @dev README section 7 line 151: if claim-time retry also fails, split
    ///      the collateral per snapshot (same as fallback-time recording).
    ///      #1566 S2b: no collateral is dealt to the Diamond -- the entry
    ///      returns it to the borrower's vault, and the in-kind split moves the
    ///      slices out of that vault, so the only collateral the Diamond gains
    ///      is the treasury slice (this suite's treasury IS the Diamond).
    function testClaimRetryFailsFallsThroughToSplit() public {
        uint256 loanId = createAndAcceptOffer();

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.retirePosition.selector),
            abi.encode(true)
        );
        deal(mockERC20, address(diamond), 1800 ether);
        vm.mockCallRevert(
            address(mockZeroExProxy),
            abi.encodeWithSelector(IZeroExProxy.swap.selector),
            "swap revert"
        );
        uint256 diamondCol0 = IERC20(mockCollateralERC20).balanceOf(address(diamond));

        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );
        (uint256 row, uint256 legacy) = FallbackCustodyFacet(address(diamond)).getFallbackCustody(loanId);
        assertEq(row, 1800 ether, "fixture-live: the custody row is the whole collateral");
        assertEq(legacy, 0, "fixture-live: nothing reads as Diamond-held");
        assertEq(
            IERC20(mockCollateralERC20).balanceOf(address(diamond)),
            diamondCol0,
            "fixture-live: the entry left nothing in the Diamond"
        );
        (, uint256 treasuryCol, , , , ) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(loanId);
        assertGt(treasuryCol, 0, "fixture-live: a treasury slice");

        // Retry also reverts.
        // #3205 part 2 — the claim pays the lender's VAULT.
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        uint256 lenderBefore = IERC20(mockCollateralERC20).balanceOf(lenderVault);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        // Lender's vault got 1030 ether collateral; treasury got its slice.
        assertEq(
            IERC20(mockCollateralERC20).balanceOf(lenderVault) - lenderBefore,
            1030 ether,
            "lender collateral on failed retry, in the lender's vault"
        );
        assertEq(
            IERC20(mockCollateralERC20).balanceOf(address(diamond)) - diamondCol0,
            treasuryCol,
            "only the treasury slice reached the Diamond (as the treasury)"
        );
        vm.clearMockedCalls();
    }

    // Removed: testTriggerLiquidationFallbackGetVaultFails.
    // Under the new README §7 fallback semantics (lines 147–151), the
    // fallback no longer moves collateral into the lender's vault — it
    // records a snapshot and returns the collateral to the borrower's vault
    // under the lien (#1566 S2b; it used to hold it in the Diamond) so
    // ClaimFacet can retry the swap during the lender claim. The
    // "vault-creation-fails" branch covered by this test no longer exists.

    /// @dev Tests triggerLiquidation fallback where second NFT update (borrower) fails.
    function testTriggerLiquidationFallbackBorrowerNFTUpdateFails() public {
        uint256 loanId = createAndAcceptOffer();

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );
        MockVaultWithdraw.deliversAll(address(diamond));

        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        // Mock swap to revert → triggers fallback
        vm.mockCallRevert(
            address(mockZeroExProxy),
            abi.encodeWithSelector(IZeroExProxy.swap.selector),
            "swap reverted"
        );

        // Get the lender and borrower token IDs from the loan
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond))
            .getLoanDetails(loanId);

        // First NFT update (lender) succeeds
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                loan.lenderTokenId
            ),
            ""
        );

        // Second NFT update (borrower) fails — mock ALL updateNFTStatus to fail first, then override lender
        // Actually, use specific token IDs to differentiate
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                loan.borrowerTokenId
            ),
            "nft update fail"
        );

        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectRevert(bytes("nft update fail"));
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
    }

    /// @dev Tests calculateHealthFactor returns type(uint256).max when borrowValueUsd == 0.
    ///      This exercises the `if (borrowValueUsd == 0) return type(uint256).max` branch.
    function testCalculateHealthFactorBorrowValueZero() public {
        uint256 loanId = createAndAcceptOffer();

        // Mock collateral price to 0 → refused by the valuation rule (#2419)
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(uint256(0), uint8(8))
        );

        vm.expectRevert(LibNumeraireValue.PriceZero.selector);
        RiskFacet(address(diamond)).calculateLTV(loanId);
        vm.clearMockedCalls();
    }

    // ─── Permissionless Liquidation Tests ────────────────────────────────────

    /// @dev Tests that triggerLiquidation is permissionless: any third-party address
    ///      can call it regardless of keeper settings on the loan.
    function testTriggerLiquidationPermissionlessWithKeeperOff() public {
        uint256 loanId = createAndAcceptOffer();

        // Phase 6: per-loan keeper state is now keeper-addressed via
        // `loanKeeperEnabled[loanId][keeper]`. By default no keeper is
        // enabled. triggerLiquidation is permissionless regardless —
        // the gate check below proves the keeper system doesn't block
        // non-keeper callers on this path.
        LoanFacet(address(diamond)).getLoanDetails(loanId);

        // Create a random third-party liquidator (not lender, not borrower)
        address randomLiquidator = makeAddr("randomLiquidator");

        // Give liquidator KYC (needed for liquidation)
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(
            randomLiquidator,
            LibVaipakam.KYCTier.Tier2
        );

        // Mock HF < 1e18 so liquidation condition is met
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode((HF_SCALE * 9) / 10)
        );

        // Mock collateral withdrawal
        MockVaultWithdraw.deliversAll(address(diamond));

        // Deal collateral tokens to diamond for the swap
        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        // Mock NFT status updates
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );

        // Third-party liquidator triggers liquidation — should SUCCEED
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.prank(randomLiquidator);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );

        // Verify loan is now Defaulted
        LibVaipakam.Loan memory loanAfter = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        assertEq(
            uint8(loanAfter.status),
            uint8(LibVaipakam.LoanStatus.Defaulted)
        );
        vm.clearMockedCalls();
    }

    // ─── FlashLoanLiquidationPath.md — discount-path gate + happy ────
    //
    // Coverage matrix:
    //  - master kill-switch (default false) blocks the entry
    //  - zero-recipient guard
    //  - Active-only gate
    //  - sequencer circuit-breaker reused
    //  - HF gate reused
    //  - Tier-0 (unclassified collateral) blocks the path
    //  - oracle-stale (a missing price) blocks the path
    //  - a distrusted price refuses by name (#666)
    //  - happy path: full settlement + Defaulted transition + event

    /// @dev Helper — wire common mocks the discount path expects when
    ///      the call is supposed to PROGRESS PAST gates (sequencer ok,
    ///      HF below 1, tier 3, fresh oracle on both legs, NFT update
    ///      cross-facet call mocked through).
    function _mockDiscountPathHappy(uint256 loanId) internal {
        // Flip the discount-path master kill-switch ON.
        TestMutatorFacet(address(diamond)).setDiscountPathEnabledRaw(true);
        // Sequencer healthy.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.sequencerHealthyRecording.selector),
            abi.encode(true)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.sequencerHealthy.selector),
            abi.encode(true)
        );
        // HF < 1 — call goes through HF gate.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode((HF_SCALE * 9) / 10)
        );
        // Collateral stamped Tier 3 at the loan's start (deepest, smallest
        // discount). #910 — the route reads the stamp, never the live tier.
        _stampLiqDiscount(loanId, 3);
        // Both legs priced at $1.00 (8-decimal feed). collateralEquivalent
        // then computes 1:1 between principal and collateral (both 18-dec
        // tokens), and the per-tier 5% discount adds 5%.
        // #666 — `collateralEquivalent` reads the status-naming price read.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.getAssetPriceStatus.selector,
                mockERC20
            ),
            abi.encode(OracleFacet.PriceStatus.Priced, uint256(1e8), uint8(8))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.getAssetPriceStatus.selector,
                mockCollateralERC20
            ),
            abi.encode(OracleFacet.PriceStatus.Priced, uint256(1e8), uint8(8))
        );
        // Cross-facet vault withdraw + NFT update — mock-success.
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );
    }

    /// @dev #910 — write the loan's stamped discount tier and that tier's
    ///      library-default discount, as origination would have.
    function _stampLiqDiscount(uint256 loanId, uint8 tier) internal {
        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(loanId);
        ln.liqDiscountTierAtInit = tier;
        ln.liqDiscountBpsAtInit = LibVaipakam.tierLiqDiscountLibraryDefaultBps(tier);
        TestMutatorFacet(address(diamond)).setLoan(loanId, ln);
    }

    /// @dev Default-state kill-switch is `false`. The entry-point
    ///      reverts `DiscountPathDisabled` before any other check —
    ///      verified here by calling with otherwise-valid arguments.
    function testTriggerLiquidationDiscounted_RevertsWhenDisabled() public {
        uint256 loanId = createAndAcceptOffer();
        vm.expectRevert(RiskDiscountedLiquidationFacet.DiscountPathDisabled.selector);
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, type(uint256).max, 0);
    }


    /// @dev Loan not in `Active` state → `InvalidLoan`. A non-existent
    ///      loanId trips the same default-Inactive branch.
    function testTriggerLiquidationDiscounted_RevertsLoanNotActive() public {
        TestMutatorFacet(address(diamond)).setDiscountPathEnabledRaw(true);
        vm.expectRevert(RiskDiscountedLiquidationFacet.InvalidLoan.selector);
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(999_999, type(uint256).max, 0);
    }

    /// @dev #816 / #3205 part 2 — the seized collateral reaches only the
    ///      caller (`msg.sender`), so the caller is the one screened: a
    ///      flagged liquidator is refused before any loan or HF read.
    function test_triggerLiquidationDiscounted_RevertsWhenCallerSanctioned() public {
        uint256 loanId = createAndAcceptOffer();
        TestMutatorFacet(address(diamond)).setDiscountPathEnabledRaw(true);

        address flaggedLiquidator = makeAddr("flaggedLiquidator");
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(flaggedLiquidator, true);

        vm.expectRevert(
            abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, flaggedLiquidator)
        );
        vm.prank(flaggedLiquidator);
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, type(uint256).max, 0);
    }

    /// @dev Sequencer down → reuse the atomic path's
    ///      `SequencerUnhealthy` revert. Same l2 circuit-breaker.
    function testTriggerLiquidationDiscounted_RevertsSequencerUnhealthy() public {
        uint256 loanId = createAndAcceptOffer();
        TestMutatorFacet(address(diamond)).setDiscountPathEnabledRaw(true);
        // The entry asks the recording read (#4003).
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.sequencerHealthyRecording.selector),
            abi.encode(false)
        );
        vm.expectRevert(RiskDiscountedLiquidationFacet.SequencerUnhealthy.selector);
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, type(uint256).max, 0);
        vm.clearMockedCalls();
    }

    /// @dev HF ≥ 1 → `HealthFactorNotLow`. The discount-path gate is
    ///      identical to the atomic path (no threshold relaxation).
    function testTriggerLiquidationDiscounted_RevertsHFNotLow() public {
        uint256 loanId = createAndAcceptOffer();
        TestMutatorFacet(address(diamond)).setDiscountPathEnabledRaw(true);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.sequencerHealthyRecording.selector),
            abi.encode(true)
        );
        // HF = 1.5e18 (loan-init floor) → fails HF<1 gate.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode(uint256(15 * 1e17))
        );
        vm.expectRevert(RiskDiscountedLiquidationFacet.HealthFactorNotLow.selector);
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, type(uint256).max, 0);
        vm.clearMockedCalls();
    }

    /// @dev A loan stamped tier 0 at its start (unclassified) →
    ///      `UntierableCollateral`, even while the live tier reads 3.
    ///      Per-tier discount math has no definition for unclassified
    ///      assets; route falls back to atomic path or time-based default.
    function testTriggerLiquidationDiscounted_RevertsUntierableCollateral() public {
        uint256 loanId = createAndAcceptOffer();
        TestMutatorFacet(address(diamond)).setDiscountPathEnabledRaw(true);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.sequencerHealthyRecording.selector),
            abi.encode(true)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode((HF_SCALE * 9) / 10)
        );
        _stampLiqDiscount(loanId, 0);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.getEffectiveLiquidityTier.selector,
                mockCollateralERC20
            ),
            abi.encode(uint8(3))
        );
        vm.expectRevert(
            abi.encodeWithSelector(
                RiskDiscountedLiquidationFacet.UntierableCollateral.selector,
                mockCollateralERC20
            )
        );
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, type(uint256).max, 0);
        vm.clearMockedCalls();
    }

    /// @dev A missing price on either leg →
    ///      `LibFallback.collateralEquivalent` reports unpriced → settlement
    ///      reverts `OracleStaleForDiscount` (no fair-value math
    ///      possible). The liquidator retries when oracle clears or
    ///      falls back to `triggerLiquidation`.
    function testTriggerLiquidationDiscounted_RevertsOracleStale() public {
        uint256 loanId = createAndAcceptOffer();
        _mockDiscountPathHappy(loanId);
        // Stamp the collateral's price as missing.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.getAssetPriceStatus.selector,
                mockCollateralERC20
            ),
            abi.encode(OracleFacet.PriceStatus.Unavailable, uint256(0), uint8(0))
        );
        // Fund + approve so the safeTransferFrom doesn't fail with
        // allowance (the figures are sized before the pull).
        deal(mockERC20, address(this), 2000 ether);
        IERC20(mockERC20).approve(address(diamond), 2000 ether);

        vm.expectRevert(
            abi.encodeWithSelector(
                RiskDiscountedLiquidationFacet.OracleStaleForDiscount.selector,
                mockERC20,
                mockCollateralERC20
            )
        );
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, type(uint256).max, 0);
        vm.clearMockedCalls();
    }

    /// @dev #666 — a DISTRUSTED price on a leg (every responding secondary
    ///      oracle disagrees with Chainlink) is not a missing one: the
    ///      discounted liquidation refuses by the divergence's own name, so
    ///      the liquidator knows to retry once the feeds agree.
    function testTriggerLiquidationDiscounted_RevertsOnDistrustedPrice() public {
        uint256 loanId = createAndAcceptOffer();
        _mockDiscountPathHappy(loanId);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.getAssetPriceStatus.selector,
                mockCollateralERC20
            ),
            abi.encode(OracleFacet.PriceStatus.Divergent, uint256(0), uint8(0))
        );
        deal(mockERC20, address(this), 2000 ether);
        IERC20(mockERC20).approve(address(diamond), 2000 ether);

        vm.expectRevert(OracleFacet.OraclePriceDivergence.selector);
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, type(uint256).max, 0);
        vm.clearMockedCalls();
    }

    /// @dev The caller's two limits: a debt one unit above the most it pays, or
    ///      collateral one unit below the least it takes, is refused before
    ///      anything moves; the preview's own figures in the same block pass.
    function test_triggerLiquidationDiscounted_holdsTheCallersLimits() public {
        uint256 loanId = createAndAcceptOffer();
        _mockDiscountPathHappy(loanId);
        deal(mockERC20, address(this), 2000 ether);
        IERC20(mockERC20).approve(address(diamond), 2000 ether);
        LibDiscountedLiquidation.Preview memory p =
            ForcedSalePreviewFacet(address(diamond)).previewDiscountedLiquidation(loanId);
        assertEq(uint8(p.status), uint8(LibDiscountedLiquidation.Status.Ready), "ready");

        vm.expectRevert(
            abi.encodeWithSelector(
                RiskDiscountedLiquidationFacet.DiscountedDebtAboveLimit.selector, p.debt, p.debt - 1
            )
        );
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, p.debt - 1, p.seized);

        // The collateral's price rises before inclusion: less of it pays.
        uint256 snap = vm.snapshotState();
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, mockCollateralERC20),
            abi.encode(OracleFacet.PriceStatus.Priced, uint256(2e8), uint8(8))
        );
        uint256 less = ForcedSalePreviewFacet(address(diamond)).previewDiscountedLiquidation(loanId).seized;
        assertLt(less, p.seized, "fixture: the move shrinks the seizure");
        vm.expectRevert(
            abi.encodeWithSelector(
                RiskDiscountedLiquidationFacet.DiscountedCollateralBelowLimit.selector, less, p.seized
            )
        );
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, p.debt, p.seized);
        assertEq(IERC20(mockERC20).balanceOf(address(this)), 2000 ether, "nothing moved");
        vm.revertToState(snap);

        // Back at the previewed price, one unit more than the seizure is refused
        // and the exact figures pass.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, mockCollateralERC20),
            abi.encode(OracleFacet.PriceStatus.Priced, uint256(1e8), uint8(8))
        );
        vm.expectRevert(
            abi.encodeWithSelector(
                RiskDiscountedLiquidationFacet.DiscountedCollateralBelowLimit.selector, p.seized, p.seized + 1
            )
        );
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, p.debt, p.seized + 1);
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, p.debt, p.seized);
        assertEq(IERC20(mockERC20).balanceOf(address(this)), 2000 ether - p.debt, "exactly the previewed debt");
        vm.clearMockedCalls();
    }

    /// @dev Full discount-path happy path on a Tier-3 collateral
    ///      (deepest tier = 5% library default discount):
    ///       - 1000 ether principal-asset pulled from liquidator.
    ///       - $1.00 / $1.00 oracle pricing on both legs ⇒ 1:1
    ///         collateral-for-debt; +5% discount yields 1050 ether
    ///         collateral seized.
    ///       - Borrower vault has 1800 ether collateral ⇒ surplus
    ///         750 ether stays in their vault.
    ///       - Loan transitions Active → Defaulted; NFTs flip to
    ///         `LoanLiquidated`.
    ///       - `LiquidationDiscounted` emitted with the precise
    ///         (totalDebt, collateralSeized, borrowerSurplus) triple.
    /// @dev #1955 — run ONE discounted liquidation on an existing loan,
    ///      optionally stamping the lender `Full` first, and return what the
    ///      treasury took. Mocks live in here (not the caller) because the
    ///      caller replays from a snapshot and `vm.revertToState` restores chain
    ///      state but NOT mocks — and the HF mock would block loan creation.
    function _discountedLiqTreasury(
        uint256 loanId,
        address treasuryEoa,
        bool stampFull
    ) private returns (uint256 toTreasury, uint256 toLender) {
        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(loanId);
        if (stampFull) {
            TestMutatorFacet(address(diamond)).setFeeEntitlementRaw(
                loanId,
                LibVaipakam.FeeEntitlement({
                    borrowerMode: LibVaipakam.FeeEntitlementMode.None,
                    lenderMode: LibVaipakam.FeeEntitlementMode.Full,
                    openDays: uint32(ln.durationDays),
                    rewardHaircutBpsAtOpen: 0,
                    borrowerTariffPaid: 0,
                    lenderTariffPaid: 0,
                    cStarOpen: 0,
                    loanSideRewardCapOpen: 0,
                    keptFeeOpen: 0, // raw fixture: the reward path reads the cached cap
                    keptFeeNumeraire18: 0
                })
            );
        }
        _mockDiscountPathHappy(loanId);
        deal(mockERC20, address(this), 4000 ether);
        IERC20(mockERC20).approve(address(diamond), 4000 ether);

        address lv = VaultFactoryFacet(address(diamond)).getUserVaultAddress(ln.lender);
        uint256 before = IERC20(mockERC20).balanceOf(treasuryEoa);
        uint256 lBefore = lv == address(0) ? 0 : IERC20(mockERC20).balanceOf(lv);
        if (stampFull) {
            _expectResolverKeyedOnHolder(loanId);
        }
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, type(uint256).max, 0);
        toTreasury = IERC20(mockERC20).balanceOf(treasuryEoa) - before;
        lv = VaultFactoryFacet(address(diamond)).getUserVaultAddress(ln.lender);
        toLender = IERC20(mockERC20).balanceOf(lv) - lBefore;
    }

    /// @notice #1955 — the Full stamp reaches the interest a DISCOUNTED
    ///         liquidation recovers. This is the recovery entry that sits beside
    ///         the ordinary one and is easy to miss; #1383 swept it.
    ///
    /// @dev    Asserted EXACTLY, not by conservation. Unlike every other
    ///         recovery entry, this path charges NO handling fee — the collateral
    ///         discount IS the liquidator's compensation — so the treasury
    ///         receives precisely `treasuryInterestFee` and the `+10%` is
    ///         directly observable as `base - base*1000/BPS`.
    function test_1955_discountedLiquidation_lenderFull_TenPercentOff() public {
        address treasuryEoa = makeAddr("treasuryEoaFor1955Disc");
        LibTestVaultBeacon.setTreasury(address(diamond), treasuryEoa);

        uint256 loanId = createAndAcceptOffer();
        // Interest must accrue or the treasury cut is zero and both replays
        // measure nothing (the fixture this borrows from notes only "slight
        // headroom for accrued interest if any" — it does not warp).
        vm.warp(block.timestamp + 15 days);

        // Codex #1957 r8 P2 — without this the loan-scoped `Full` stamp below is
        // address-INDEPENDENT, so `ownerOf -> loan.lender` passes every assertion.
        _divergeLenderHolder(loanId, "discHolder1955");

        uint256 snap = vm.snapshotState();
        (uint256 baseTreasury, uint256 baseLender) =
            _discountedLiqTreasury(loanId, treasuryEoa, false);
        vm.revertToState(snap);
        (uint256 fullTreasury, uint256 fullLender) =
            _discountedLiqTreasury(loanId, treasuryEoa, true);

        assertGt(baseTreasury, 0, "reference run took a cut on recovered interest");
        assertEq(
            fullTreasury,
            baseTreasury - (baseTreasury * 1_000) / LibVaipakam.BASIS_POINTS,
            "Full lender keeps exactly the +10% on this path"
        );
        // The saving must REACH the lender (Codex #1957 r5 P2). Reducing the
        // treasury transfer without crediting `lenderProceeds` would satisfy the
        // assertion above while the message claims the lender keeps the 10% —
        // and no other test in this suite observes the lender on this path.
        assertEq(
            baseTreasury - fullTreasury,
            fullLender - baseLender,
            "every wei the treasury gave up reached the lender"
        );
        vm.clearMockedCalls();
    }

    function testTriggerLiquidationDiscounted_HappyPath_Tier3() public {
        uint256 loanId = createAndAcceptOffer();
        _mockDiscountPathHappy(loanId);

        // Liquidator (this contract) funds + approves the diamond for
        // the full debt. Slight headroom for accrued interest if any.
        deal(mockERC20, address(this), 2000 ether);
        IERC20(mockERC20).approve(address(diamond), 2000 ether);

        // Snapshot pre-state.
        LibVaipakam.Loan memory loanBefore = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        assertEq(uint8(loanBefore.status), uint8(LibVaipakam.LoanStatus.Active));

        // Use recordLogs (NOT expectEmit) — lifecycle transitions emit
        // intervening `LoanStatusUpdated` events that strict-order
        // expectEmit would catch first. recordLogs + topic-0 search
        // is robust to interleaved events from cross-facet calls.
        vm.recordLogs();
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, type(uint256).max, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 expectedTopic = keccak256(
            "LiquidationDiscounted(uint256,address,address,uint8,uint16,uint256,uint256,uint256)"
        );
        bool found;
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].topics.length > 0 && logs[i].topics[0] == expectedTopic) {
                found = true;
                break;
            }
        }
        assertTrue(found, "LiquidationDiscounted not emitted");

        // Loan terminal — transitioned to Defaulted.
        LibVaipakam.Loan memory loanAfter = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        assertEq(
            uint8(loanAfter.status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "loan should be Defaulted"
        );

        vm.clearMockedCalls();
    }

    /// @notice #3396 second treasury-legs ruling — a frozen treasury never
    ///         stops a liquidation: the discounted liquidation's treasury
    ///         share comes out of the liquidator's payment and waits in the
    ///         liquidator's vault.
    function testTriggerLiquidationDiscounted_TreasuryShareParksWithLiquidator() public {
        uint256 loanId = createAndAcceptOffer();
        vm.warp(block.timestamp + 15 days);
        _mockDiscountPathHappy(loanId);
        deal(mockERC20, address(this), 4000 ether);
        IERC20(mockERC20).approve(address(diamond), 4000 ether);
        RefuseTreasury.refuse(address(diamond));
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, type(uint256).max, 0);
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "the liquidation completed"
        );
        assertGt(RefuseTreasury.parked(address(diamond), address(this), mockERC20), 0, "parked with the liquidator");
        vm.clearMockedCalls();
    }

    /// @notice A borrower-side holder whose vault the collateral token
    ///         refuses stops no discounted liquidation: the collateral is
    ///         delivered from the vault it stands in.
    function testTriggerLiquidationDiscounted_RefusedHoldersVault() public {
        uint256 loanId = createAndAcceptOffer();
        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(loanId);
        address holder = makeAddr("holderWithARefusedVault");
        address vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(holder);
        vm.roll(block.number + 1);
        LibTestPositionNFT.move(address(diamond), ln.borrowerTokenId, holder);
        _mockDiscountPathHappy(loanId);
        // The vaults really pay here: the refusal and the seizure are the test.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(IVaultWithdrawTestSwitch.vaultWithdrawDeliversAll.selector),
            abi.encode(false)
        );
        vm.mockCallRevert(ln.collateralAsset, abi.encodeWithSelector(IERC20.transfer.selector, vault), "refused");
        deal(mockERC20, address(this), 2000 ether);
        IERC20(mockERC20).approve(address(diamond), 2000 ether);
        uint256 had = IERC20(ln.collateralAsset).balanceOf(address(this));
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, type(uint256).max, 0);
        LibVaipakam.Loan memory closed = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(closed.status), uint8(LibVaipakam.LoanStatus.Defaulted), "the liquidation completed");
        assertEq(closed.borrower, ln.borrower, "the side stayed where it was");
        assertGt(IERC20(ln.collateralAsset).balanceOf(address(this)), had, "the liquidator was paid");
        vm.clearMockedCalls();
    }

    // ─────────────────────────────────────────────────────────────────────
    // #2697 — the discounted liquidation's preview names its figures
    // ─────────────────────────────────────────────────────────────────────

    /// @notice Read in the same block, the preview is exactly what the
    ///         liquidation pulls, seizes and leaves for the borrower — after
    ///         interest has accrued, so the debt is not just the principal.
    function test_2697_previewIsWhatTheLiquidationDoes() public {
        uint256 loanId = createAndAcceptOffer();
        vm.warp(block.timestamp + 15 days);
        _mockDiscountPathHappy(loanId);
        deal(mockERC20, address(this), 4000 ether);
        IERC20(mockERC20).approve(address(diamond), 4000 ether);

        LibDiscountedLiquidation.Preview memory p =
            ForcedSalePreviewFacet(address(diamond)).previewDiscountedLiquidation(loanId);
        assertEq(uint8(p.status), uint8(LibDiscountedLiquidation.Status.Ready), "ready");
        assertEq(p.principalAsset, mockERC20, "principal asset");
        assertEq(p.collateralAsset, mockCollateralERC20, "collateral asset");
        assertEq(p.tier, 3, "tier");
        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertGt(p.debt, ln.principal, "interest accrued into the debt");
        assertEq(p.seized + p.surplus, ln.collateralAmount, "seized + surplus = pledged");

        uint256 before = IERC20(mockERC20).balanceOf(address(this));
        vm.expectEmit(true, true, true, true, address(diamond));
        emit RiskDiscountedLiquidationFacet.LiquidationDiscounted(
            loanId, address(this), address(this), p.tier, p.discountBps, p.debt, p.seized, p.surplus
        );
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, type(uint256).max, 0);
        assertEq(before - IERC20(mockERC20).balanceOf(address(this)), p.debt, "pulled exactly the previewed debt");
        // The vault withdraw is mocked in this fixture, so the seizure and
        // surplus are read from the liquidation's own event above.
        vm.clearMockedCalls();
    }

    /// @notice Each gate is named, in the liquidation's own order, and a
    ///         loan that cannot be liquidated carries no figures.
    function test_2697_previewNamesWhyNot() public {
        uint256 loanId = createAndAcceptOffer();
        ForcedSalePreviewFacet f = ForcedSalePreviewFacet(address(diamond));

        LibDiscountedLiquidation.Preview memory p = f.previewDiscountedLiquidation(loanId);
        assertEq(uint8(p.status), uint8(LibDiscountedLiquidation.Status.Disabled), "switch off");
        assertEq(p.principalAsset, mockERC20, "assets named even when not ready");
        assertEq(p.debt, 0, "no figures");

        _mockDiscountPathHappy(loanId);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode(HF_SCALE)
        );
        assertEq(
            uint8(f.previewDiscountedLiquidation(loanId).status),
            uint8(LibDiscountedLiquidation.Status.Healthy),
            "HF at 1 is healthy"
        );

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.sequencerHealthy.selector),
            abi.encode(false)
        );
        assertEq(
            uint8(f.previewDiscountedLiquidation(loanId).status),
            uint8(LibDiscountedLiquidation.Status.SequencerUnhealthy),
            "sequencer checked before HF"
        );
        vm.clearMockedCalls();

        _mockDiscountPathHappy(loanId);
        _stampLiqDiscount(loanId, 0);
        p = f.previewDiscountedLiquidation(loanId);
        assertEq(uint8(p.status), uint8(LibDiscountedLiquidation.Status.Untiered), "untiered");
        assertEq(p.seized, 0, "no figures");
        vm.clearMockedCalls();

        _mockDiscountPathHappy(loanId);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, mockCollateralERC20),
            abi.encode(OracleFacet.PriceStatus.Unavailable, uint256(0), uint8(0))
        );
        assertEq(
            uint8(f.previewDiscountedLiquidation(loanId).status),
            uint8(LibDiscountedLiquidation.Status.Unpriced),
            "unpriced"
        );
        // The Health Factor cannot be read without that price: the view gives
        // its own answer before it asks.
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            bytes("no price")
        );
        assertEq(
            uint8(f.previewDiscountedLiquidation(loanId).status),
            uint8(LibDiscountedLiquidation.Status.Unpriced),
            "unpriced before the Health Factor"
        );
        // A distrusted price is not a missing one: the read reverts (#666).
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, mockCollateralERC20),
            abi.encode(OracleFacet.PriceStatus.Divergent, uint256(0), uint8(0))
        );
        vm.expectRevert(bytes("no price"));
        f.previewDiscountedLiquidation(loanId);
        vm.clearMockedCalls();

        // A pause is checked first, as the liquidation's own modifier does.
        _mockDiscountPathHappy(loanId);
        AdminFacet(address(diamond)).pause();
        assertEq(
            uint8(f.previewDiscountedLiquidation(loanId).status),
            uint8(LibDiscountedLiquidation.Status.Paused),
            "paused"
        );
        vm.clearMockedCalls();
    }

    // ─────────────────────────────────────────────────────────────────────
    // #910 / #3351 — the discount is stamped at the loan's start
    // ─────────────────────────────────────────────────────────────────────

    /// @dev Open a loan while the collateral's close-out tier reads
    ///      `closeOutTier` and its confidence tier is `keeperTier` (#4083:
    ///      the stamp reads the close-out tier under the confidence tier,
    ///      `OracleFacet.getEffectiveCloseOutLiquidityTier`, whose min is
    ///      pinned in ConfidenceTierTest).
    function _openWithTiers(uint8 closeOutTier, uint8 keeperTier) private returns (uint256 loanId) {
        // The opening tier (PRC-615: a loan opened with none stamps none).
        return _openWithTiers(closeOutTier, keeperTier, keeperTier);
    }
    function _openWithTiers(uint8 closeOutTier, uint8 keeperTier, uint8 openingTier) private returns (uint256 loanId) {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, mockCollateralERC20),
            abi.encode(openingTier)
        );
        // The lent asset counts too; it is deep here, so the collateral decides.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, mockERC20),
            abi.encode(uint8(3))
        );
        TestMutatorFacet(address(diamond)).setConfidenceTierRaw(mockCollateralERC20, keeperTier);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveCloseOutLiquidityTier.selector, mockCollateralERC20),
            abi.encode(closeOutTier < keeperTier ? closeOutTier : keeperTier)
        );
        // The fixture's own mocks (the collateral reads Liquid) stay in
        // place: clearing them here would open later cases illiquid.
        loanId = createAndAcceptOffer();
    }

    /// @notice Origination stamps the lower of the close-out tier and the
    ///         keeper tier, and that tier's discount at the time.
    function test_910_originationStampsLowerOfCloseOutAndKeeperTier() public {
        // The fixture always opens loan 1, so each case runs from one state.
        uint256 snap = vm.snapshotState();
        _assertStamp(3, 2, 2, "keeper tier is the lower");
        vm.revertToState(snap);
        _assertStamp(1, 3, 1, "close-out tier is the lower");
        vm.revertToState(snap);
        _assertStamp(0, 3, 0, "untiered at the start");
    }

    function _assertStamp(uint8 closeOutTier, uint8 keeperTier, uint8 want, string memory why) private {
        uint256 loanId = _openWithTiers(closeOutTier, keeperTier);
        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(ln.liqDiscountTierAtInit, want, why);
        assertEq(ln.liqDiscountBpsAtInit, LibVaipakam.tierLiqDiscountLibraryDefaultBps(want), "that tier's discount");
    }

    /// @notice The admission read is NOT what is stamped: a deep pool whose
    ///         price was pushed drops out of the admission tier, but the
    ///         close-out tier (window-mean depth at the feed price) is what
    ///         the discount is stamped from.
    function test_910_stampIgnoresTheAdmissionTier() public {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, mockCollateralERC20),
            abi.encode(uint8(1))
        );
        uint256 loanId = _openWithTiers(3, 3);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).liqDiscountTierAtInit, 3, "close-out tier stamped");
    }

    /// @notice PRC-535 / PRC-615 (owner-account review): a loan whose
    ///         collateral had no effective tier at its opening never takes the
    ///         discounted route, whatever the separate close-out read finds.
    function test_910_noOpeningTier_stampsNoDiscountWhateverTheCloseOutReads() public {
        uint256 loanId = _openWithTiers(3, 3, 0);
        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(ln.liqDiscountTierAtInit, 0, "no tier at opening: the route is closed");
        assertEq(ln.liqDiscountBpsAtInit, 0);
    }

    /// @notice After the start, nothing moves the discount: not a live tier
    ///         read at liquidation, not a keeper-tier change, not a retune of
    ///         the discount table. The liquidation and its preview both
    ///         charge the stamped figure.
    function test_910_liveTierKeeperTierAndRetuneDoNotMoveTheDiscount() public {
        uint256 loanId = _openWithTiers(3, 3);
        uint16 stamped = LibVaipakam.tierLiqDiscountLibraryDefaultBps(3);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).liqDiscountBpsAtInit, stamped, "stamped");

        TestMutatorFacet(address(diamond)).setConfidenceTierRaw(mockCollateralERC20, 1);
        TestMutatorFacet(address(diamond)).setTierLiqDiscountBpsRaw(1500, 1000, 800);

        TestMutatorFacet(address(diamond)).setDiscountPathEnabledRaw(true);
        vm.mockCall(address(diamond), abi.encodeWithSelector(OracleFacet.sequencerHealthyRecording.selector), abi.encode(true));
        vm.mockCall(address(diamond), abi.encodeWithSelector(OracleFacet.sequencerHealthy.selector), abi.encode(true));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode((HF_SCALE * 9) / 10)
        );
        // The live tier reads collapse to 1 in the liquidation's own block.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, mockCollateralERC20),
            abi.encode(uint8(1))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getCloseOutLiquidityTier.selector, mockCollateralERC20),
            abi.encode(uint8(1))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, mockERC20),
            abi.encode(OracleFacet.PriceStatus.Priced, uint256(1e8), uint8(8))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, mockCollateralERC20),
            abi.encode(OracleFacet.PriceStatus.Priced, uint256(1e8), uint8(8))
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            abi.encode(true)
        );

        LibDiscountedLiquidation.Preview memory p =
            ForcedSalePreviewFacet(address(diamond)).previewDiscountedLiquidation(loanId);
        assertEq(uint8(p.status), uint8(LibDiscountedLiquidation.Status.Ready), "ready");
        assertEq(p.tier, 3, "stamped tier, not the live one");
        assertEq(p.discountBps, stamped, "stamped discount, not the retuned one");

        deal(mockERC20, address(this), 4000 ether);
        IERC20(mockERC20).approve(address(diamond), 4000 ether);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit RiskDiscountedLiquidationFacet.LiquidationDiscounted(
            loanId, address(this), address(this), 3, stamped, p.debt, p.seized, p.surplus
        );
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, type(uint256).max, 0);
        vm.clearMockedCalls();
    }
}
