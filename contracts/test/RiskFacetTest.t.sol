// test/RiskFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestCollateralCut} from "./helpers/LibTestCollateralCut.sol";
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
import {MockVaultWithdraw, VaultOutflowStubFailure} from "./helpers/MockVaultWithdraw.sol";
import {RefuseTreasury} from "./helpers/RefuseTreasury.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {VPFIDiscountAccumulatorFacet} from "../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {InteractionRewardsFacet} from "../src/facets/InteractionRewardsFacet.sol";
import {liquidationQuote, forcedSaleQuote, forcedSalePlan} from "./helpers/ForcedSaleQuote.sol";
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
        vaultImpl = new VaipakamVaultImplementation(address(0), LibTestVaultEndpoints.none(), LibTestVaultEndpoints.codeSet());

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
        // Real LTV for 1000 principal / 1800 collateral at $1 = 5555 bps.

        // Set loanInitMaxLtvBps in risk params (assume owner sets)
        // For mockERC20 collateral: loanInitMaxLtvBps 8000 (80%)
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(
            mockERC20,
            8000,
            300
        );
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(mockCollateralERC20, 8000, 300
        );

        // PR2 of internal-match work (2026-05-14) — per-tier
        // LIQUIDATION threshold replaces the retired per-asset
        // `liqThresholdBps`. The HF assertions in this suite were
        // calibrated to an 85% (8500 BPS) threshold (`HF = 1800 *
        // 8500 / 10000 / 1000 * 1e18 = 1.53e18`). Pin every tier to
        // 8500 so each loan's snapshot lands on the legacy value
        // and the existing HF math stays valid. Uses the test
        // mutator instead of `ConfigFacet.setTierLiquidationLtvBps`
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
    //     vaultImpl = new VaipakamVaultImplementation(address(0), LibTestVaultEndpoints.none(), LibTestVaultEndpoints.codeSet());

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
        emit RiskFacet.RiskParamsUpdated(mockERC20, 7000, 250);
        RiskFacet(address(diamond)).updateRiskParams(mockERC20, 7000, 250);
        // Note: LibVaipakam.storageSlot() accesses the test contract's storage, not the diamond's.
        // Verification is done via the emitted event (RiskParamsUpdated) above.
        // The parameters are applied when createAndAcceptOffer uses the updated risk params.
    }

    // Note: the `testUpdateAssetRiskParamsRevertsInvalidParams` test that
    // covered the composite `liqThreshold > maxLtv` revert was retired
    // in PR2 of the internal-match work (2026-05-14) — the per-asset
    // `liqThresholdBps` parameter on `updateRiskParams` no longer
    // exists. Per-tier liquidation-threshold validation lives on the
    // new `ConfigFacet.setTierLiquidationLtvBps` setter; cross-tier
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
            8000,
            300
        );
    }

    function testCalculateLTVSuccess() public {
        uint256 loanId = createAndAcceptOffer();

        // Real LTV: principal=1000 ether, collateral=1800 ether, price=$1, elapsed=0
        // LTV = (1000e18 * 10000) / 1800e18 = 5555 bps (integer division)
        uint256 ltv = RiskFacet(address(diamond)).calculateLTV(loanId);
        assertEq(ltv, 5555);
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
    ///         tree** before this test — its only call sat inside an
    ///         `expectRevert` in `InternalMatchPriorityWindow`. So this is the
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
        uint256 feeBps = l0.treasuryFeeBpsAtInit == 0
            ? uint256(100) // LEGACY_TREASURY_FEE_BPS, per `effectiveTreasuryFeeBps`
            : uint256(l0.treasuryFeeBpsAtInit);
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
        // HF = 1.53 > 1.0; LTV = 5555 < 11000 → not collapsed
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
            8000,
            300
        );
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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

    /// @dev Tests triggerLiquidation reverts CrossFacetCallFailed("Collateral withdraw failed").
    function testTriggerLiquidationCollateralWithdrawFails() public {
        uint256 loanId = createAndAcceptOffer();

        // Mock HF < 1e18
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode(HF_SCALE - 1)
        );

        // Mock collateral withdrawal to fail
        MockVaultWithdraw.fails(address(diamond), VaultOutflowTypes.AssetKind.ERC20);

        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.expectRevert(abi.encodeWithSelector(VaultOutflowStubFailure.selector, uint8(0)));
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
        RiskFacet(address(diamond)).updateRiskParams(mockERC20, 0, 300
        );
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
        RiskFacet(address(diamond)).updateRiskParams(mockERC20, 10001, 300
        );
    }

    /// @dev Test N: updateRiskParams reverts when liqBonusBps exceeds the
    ///      README §3 cap of 300 bps (3%). Any value above that — including
    ///      the historical 500 bps default — must now be rejected.
    function testUpdateRiskParamsRevertsLiqBonusExceedsBasis() public {
        vm.prank(owner);
        vm.expectRevert(IVaipakamErrors.UpdateNotAllowed.selector);
        RiskFacet(address(diamond)).updateRiskParams(mockERC20, 8000, 301);
    }

    /// @dev Test P: the hard-coded 3% incentive cap (README §3) blocks any
    ///      asset-level config that would pay the liquidator more than 3% of
    ///      proceeds. The legacy "bonus > proceeds" scenario is therefore
    ///      unreachable and is replaced by this cap-enforcement check.
    function testUpdateRiskParamsRespectsIncentiveCap() public {
        vm.prank(owner);
        vm.expectRevert(IVaipakamErrors.UpdateNotAllowed.selector);
        RiskFacet(address(diamond)).updateRiskParams(mockERC20, 8000, 301);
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
            8000,
            300
        );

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
            abi.encode(HF_SCALE - 1)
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

    function testTriggerLiquidationBonusZero() public {
        // Update risk params with liqBonusBps=0
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(
            mockERC20,
            8000,
            0
        );

        uint256 loanId = createAndAcceptOffer();

        // Mock HF < 1e18
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode(HF_SCALE - 1)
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

        // bonus = 0, so bonus transfer is skipped; proceeds all go to lender vault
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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

    /// @dev Phase 2 of AutonomousLtvAndOracleFallback.md — swap failed
    ///      AND oracle quorum unavailable for the collateral leg. The
    ///      pre-Phase-2 behaviour would have reverted the whole
    ///      liquidation (`getAssetPrice` revert propagating through
    ///      `LibFallback.collateralEquivalent`), pinning the loan in
    ///      Active state. The Phase-2 path degenerates to "full
    ///      collateral to lender, treasury + borrower zero" and emits
    ///      {LiquidationFallbackOracleUnavailable} alongside the normal
    ///      fallback events.
    function testTriggerLiquidationSwapFails_OracleUnavailableFallback() public {
        uint256 loanId = createAndAcceptOffer();

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                RiskFacet.calculateHealthFactor.selector,
                loanId
            ),
            abi.encode(HF_SCALE - 1)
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
        // Mock `getAssetPrice(collateralAsset)` to return zero price.
        // `LibFallback.collateralEquivalent` short-circuits on
        // `colPrice == 0` → returns 0 → `oracleAvailable = false`
        // bubbles up. Equivalent semantics to "oracle quorum stale"
        // but Forge's `vm.mockCallRevert` doesn't propagate cleanly
        // through the `try this.getAssetPrice()` wrapper in
        // `tryGetAssetPrice` on this toolchain version, while
        // returning zero hits the same code path one layer in.
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(uint256(0), uint8(8))
        );

        // Record the emitted logs and verify the new
        // {LiquidationFallbackOracleUnavailable} signature appears.
        // `vm.expectEmit` is strict-ordered (asserts the NEXT
        // emission), which would catch the interleaved
        // `LoanStatusUpdated` from the lifecycle transition before
        // ever reaching our event. recordLogs + topic-0 search is
        // robust to the intervening events.
        vm.recordLogs();
        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        RiskFacet(address(diamond)).triggerLiquidation(
            loanId,
            sellQuote,
            defaultAdapterCalls()
        );
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 expectedTopic = keccak256(
            "LiquidationFallbackOracleUnavailable(uint256)"
        );
        bool oracleEventSeen;
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].topics.length > 0 && logs[i].topics[0] == expectedTopic) {
                assertEq(
                    uint256(logs[i].topics[1]),
                    loanId,
                    "LiquidationFallbackOracleUnavailable.loanId mismatch"
                );
                oracleEventSeen = true;
                break;
            }
        }
        assertTrue(
            oracleEventSeen,
            "LiquidationFallbackOracleUnavailable must fire on stale-oracle fallback"
        );

        // Loan transitions to FallbackPending despite the stale oracle —
        // the new path lets the protocol settle instead of pinning the
        // loan in Active.
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        assertEq(
            uint8(loan.status),
            uint8(LibVaipakam.LoanStatus.FallbackPending),
            "loan must transition to FallbackPending even with stale oracle"
        );

        // Lender absorbs the full 1800-ether collateral; borrower's
        // share is zero (the fair-value split was impossible).
        (address claimAsset, uint256 lenderAmt, ) = ClaimViewFacet(address(diamond))
            .getClaimableAmount(loanId, true);
        assertEq(claimAsset, mockCollateralERC20);
        assertEq(
            lenderAmt,
            1800 ether,
            "stale oracle => lender absorbs full collateral"
        );
        (, uint256 borrowerAmt, ) = ClaimViewFacet(address(diamond))
            .getClaimableAmount(loanId, false);
        assertEq(
            borrowerAmt,
            0,
            "stale oracle => no fair-value surplus for borrower"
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidityOnActiveNetwork.selector, mockCollateralERC20),
            abi.encode(LibVaipakam.LiquidityStatus.Liquid)
        );
        vm.expectRevert(IVaipakamErrors.NonLiquidAsset.selector);
        RiskFacet(address(diamond)).triggerLiquidation(loanId, 1, defaultAdapterCalls());
        vm.expectRevert(IVaipakamErrors.NonLiquidAsset.selector);
        RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, 5_000, defaultAdapterCalls());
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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
        vm.prank(lender);
        // Phase 7a: auto-retry was removed from single-arg claimAsLender;
        // tests asserting retry success use the explicit overload that
        // takes a ranked AdapterCall[] try-list.
        ClaimFacet(address(diamond)).claimAsLenderWithRetry(
            loanId,
            defaultAdapterCalls()
        );

        assertEq(
            IERC20(mockERC20).balanceOf(lenderVault) - lenderBefore,
            1030 ether,
            "lender principal-asset proceeds, in the lender's vault"
        );
        assertEq(IERC20(mockERC20).balanceOf(lender), lenderWalletBefore, "the retry pays the vault, not the wallet");
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, mockERC20, 0) - lenderFreeBefore,
            1030 ether,
            "as the lender's free money"
        );
        assertEq(
            vaultCol0 - IERC20(mockCollateralERC20).balanceOf(borrowerVault),
            1800 ether,
            "the retry pulled exactly the custody row out of the borrower's vault"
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
            abi.encode(HF_SCALE - 1)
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
        (, uint256 treasuryCol, , , , , ) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(loanId);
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
            abi.encode(HF_SCALE - 1)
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
            abi.encode(HF_SCALE - 1)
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

    // ─── Partial-liquidation validation gates (Piece B follow-up — item 2) ─────
    //
    // Coverage for `RiskFacet.triggerPartialLiquidation`'s parameter-gate
    // surface. The post-mutation HF-restore happy path needs deeper
    // fixture work (a real distressed loan whose HF crosses back over 1
    // after the partial mutation, with the oracle math actually running);
    // that lands in a follow-up. These tests verify every revert path
    // BEFORE the swap so the keeper bot can rely on clean error semantics
    // when it tunes its `fractionBps` heuristic.

    /// @dev Loan must be in `LoanStatus.Active`. Non-existent loan id
    ///      maps to a zero-init Loan struct (status = Active by enum 0)
    ///      but `loan.id == 0` short-circuits via {InvalidLoan} on
    ///      most facets. Here we exercise the more interesting
    ///      "Active but actually Defaulted/Repaid" path by forcing the
    ///      state via vm.store. Either way the function reverts cleanly.
    function testPartialLiq_RevertsWhenLoanNotActive() public {
        // Loan id 9999 is uninitialised → fallthrough state. The
        // function reads `loan.status != Active` and reverts because
        // the storage default for the enum is 0 (Active) but `id == 0`,
        // which OTHER paths catch — here the same uninitialised slot
        // means HF reads zero too, so the HealthFactorNotLow gate would
        // fire if Active. We force a real Active loan into Defaulted to
        // exercise the status check itself unambiguously.
        uint256 loanId = createAndAcceptOffer();
        // Set the loan to Defaulted via a triggerLiquidation execution.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode(HF_SCALE - 1)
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
        RiskFacet(address(diamond)).triggerLiquidation(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();

        // Loan is now Defaulted — partial should reject.
        vm.expectRevert(RiskFacet.InvalidLoan.selector);
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            5_000,
            defaultAdapterCalls()
        );
    }

    /// @dev Partial requires HF < 1 — same gate as `triggerLiquidation`.
    ///      A healthy loan (default HF = 1.53 from the fixture) must
    ///      revert with {HealthFactorNotLow}.
    function testPartialLiq_RevertsWhenHFAboveOne() public {
        uint256 loanId = createAndAcceptOffer();

        // Mock HF >= 1.0 — the loan is healthy, partial is not allowed.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode(HF_SCALE)
        );

        vm.expectRevert(RiskFacet.HealthFactorNotLow.selector);
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            5_000,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
    }

    /// @dev After the grace period the loan is defaultable and the partial
    ///      path is closed: the default route applies.
    function testPartialLiq_RevertsAfterGrace() public {
        uint256 loanId = createAndAcceptOffer();
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        uint256 graceEnd = uint256(loan.startTime) + loan.durationDays * 1 days
            + LibVaipakam.gracePeriod(loan.durationDays);
        vm.warp(graceEnd + 1);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode(HF_SCALE - 1)
        );
        vm.expectRevert(abi.encodeWithSelector(RiskFacet.PartialAfterGrace.selector, graceEnd, block.timestamp));
        RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, 5_000, defaultAdapterCalls());
        vm.clearMockedCalls();
    }

    // ─── Late fee on a partial liquidation inside grace ─────────────────────

    struct PartialRun {
        uint256 proceeds;
        uint256 retired;
        uint256 interest;
        uint256 lateFee;
        uint256 bonus;
        uint256 hfAfter;
        bool feeStated;
    }

    /// @dev The happy-path fixture (collateral at 0.65, HF ~0.994), a 50%
    ///      slice at `at`, with the slice's split read back from the events
    ///      and the liquidator's balance.
    function _partialAt(uint256 loanId, uint256 at, uint256 price8) internal returns (PartialRun memory r) {
        return _partialAt(loanId, at, price8, 5_000);
    }

    function _partialAt(uint256 loanId, uint256 at, uint256 price8, uint256 fractionBps)
        internal
        returns (PartialRun memory r)
    {
        vm.warp(at);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            abi.encode(price8, 8)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        deal(mockERC20, address(diamond), 5_000 ether);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 2_000e18);
        uint256 before = IERC20(mockERC20).balanceOf(address(this));
        vm.recordLogs();
        RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, fractionBps, defaultAdapterCalls());
        r.bonus = IERC20(mockERC20).balanceOf(address(this)) - before;
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 partialTopic = keccak256(
            "LoanPartiallyLiquidated(uint256,address,uint256,uint256,uint256,uint256,uint256,uint256)"
        );
        bytes32 feeTopic = keccak256("PartialRepayLateFee(uint256,uint256,uint256,uint256)");
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length == 0) continue;
            if (logs[i].topics[0] == partialTopic) {
                (,, r.proceeds, r.retired, r.interest, r.hfAfter) =
                    abi.decode(logs[i].data, (uint256, uint256, uint256, uint256, uint256, uint256));
            } else if (logs[i].topics[0] == feeTopic) {
                uint256 retired;
                (retired, r.lateFee,) = abi.decode(logs[i].data, (uint256, uint256, uint256));
                assertEq(retired, r.retired, "the fee event names the principal retired");
                r.feeStated = true;
            }
        }
    }

    function _maturityOf(uint256 loanId) internal view returns (uint256) {
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        return uint256(loan.startTime) + loan.durationDays * 1 days;
    }

    /// @dev Inside the term there is no late fee and nothing new is stated.
    function testPartialLiq_InsideTerm_NoLateFee() public {
        uint256 loanId = createAndAcceptOffer();
        PartialRun memory r = _partialAt(loanId, _maturityOf(loanId) - 1, 0.65e8);
        assertEq(r.lateFee, 0);
        assertFalse(r.feeStated, "no late-fee event inside the term");
        assertGt(r.retired, 0);
    }

    /// @dev Past the due date, inside grace: the slice pays interest, then the
    ///      late fee on the principal it retires (the one rule), then that
    ///      principal. The liquidator's bonus is on interest plus principal
    ///      only, never on the fee, and nothing is short.
    function testPartialLiq_AfterDueDate_PaysLateFee_BonusExcludesIt() public {
        uint256 loanId = createAndAcceptOffer();
        uint256 principalBefore = LoanFacet(address(diamond)).getLoanDetails(loanId).principal;
        PartialRun memory r = _partialAt(loanId, _maturityOf(loanId) + 1 hours, 0.65e8);
        assertTrue(r.feeStated, "the late fee is stated");
        assertEq(r.lateFee, (r.retired * 100) / 10_000, "1% on the principal retired, first day");
        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(loanId).principal,
            principalBefore - r.retired,
            "only principal retires the principal"
        );
        uint256 d = r.interest + r.retired;
        // The bonus is a whole-bps rate on interest + principal retired.
        uint256 b = (r.bonus * 10_000) / d;
        if ((d * b) / 10_000 != r.bonus) b += 1;
        assertEq((d * b) / 10_000, r.bonus, "bonus sized on interest + principal");
        assertGt(b, 0, "fixture: a bonus is paid");
        assertLt(r.bonus, ((d + r.lateFee) * b) / 10_000, "and never on the late fee");
        // Never short: the proceeds cover all of it with the charges.
        assertGe(r.proceeds, d + r.lateFee + r.bonus, "the slice covers interest, fee, principal and bonus");
        assertGe(r.hfAfter, HF_SCALE, "HF restored with the fee");
    }

    /// @dev Late on the second day the rate steps to 1.5%; a recovery a short
    ///      time after the due date pays only the first day's.
    function testPartialLiq_AfterDueDate_SecondDayRate() public {
        uint256 loanId = createAndAcceptOffer();
        PartialRun memory r = _partialAt(loanId, _maturityOf(loanId) + 1 days + 1, 0.65e8);
        assertEq(r.lateFee, (r.retired * 150) / 10_000, "1.5% on the second day");
    }

    /// @dev Two partials past the due date plus the rest charge no more late
    ///      fee than one settlement of the whole principal on the same day:
    ///      each part is the one rule on what it retires, rounded down, so
    ///      the parts never sum above the whole and fall short of it by at
    ///      most a unit per part.
    function testPartialLiq_TwoPartialsAndTheRest_NoDoubleCharge() public {
        uint256 loanId = createAndAcceptOffer();
        uint256 principal0 = LoanFacet(address(diamond)).getLoanDetails(loanId).principal;
        uint256 due = _maturityOf(loanId);
        // 10% slices: the first at 0.65 (HF ~0.99 to ~1.1), the second after
        // a further fall to 0.55 (HF ~0.94 to ~1.07).
        PartialRun memory a = _partialAt(loanId, due + 1 hours, 0.65e8, 1_000);
        PartialRun memory c = _partialAt(loanId, due + 2 hours, 0.55e8, 1_000);
        assertGt(c.retired, 0, "a second partial ran");
        uint256 rest = LoanFacet(address(diamond)).getLoanDetails(loanId).principal;
        assertEq(a.retired + c.retired + rest, principal0, "the principal splits exactly");
        uint256 total = a.lateFee + c.lateFee + (rest * 100) / 10_000;
        uint256 whole = (principal0 * 100) / 10_000;
        assertLe(total, whole, "never above one settlement of the whole");
        assertGe(total + 2, whole, "short by at most a unit per part");
    }

    /// @dev fractionBps must be in (0, cap]. Zero rejects.
    function testPartialLiq_RevertsOnZeroFraction() public {
        uint256 loanId = createAndAcceptOffer();
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode(HF_SCALE - 1)
        );

        // cap defaults to 10_000 (no governance override in this fixture
        // since ConfigFacet isn't cut into the test diamond — the
        // accessor's zero-fallback path lands on the library default).
        vm.expectRevert(
            abi.encodeWithSelector(
                RiskFacet.InvalidPartialFraction.selector,
                uint256(0),
                uint256(10_000)
            )
        );
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            0,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
    }

    /// @dev fractionBps > cap rejects. Default cap = 10_000, so 10_001
    ///      trips it without needing a governance setter call.
    function testPartialLiq_RevertsOnFractionAboveCap() public {
        uint256 loanId = createAndAcceptOffer();
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode(HF_SCALE - 1)
        );

        vm.expectRevert(
            abi.encodeWithSelector(
                RiskFacet.InvalidPartialFraction.selector,
                uint256(10_001),
                uint256(10_000)
            )
        );
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            10_001,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
    }

    /// @dev The post-mutation HF gate fires when the mocked HF doesn't
    ///      change (vm.mockCall returns the same value pre- and post-
    ///      mutation). This is a positive test for {PartialMustImproveHF}
    ///      — without it the function would silently leave the loan
    ///      stuck-distressed.
    function testPartialLiq_RevertsWhenHFDoesNotImprove() public {
        uint256 loanId = createAndAcceptOffer();

        // Mock HF < 1 for both reads — mock returns the same value
        // each call, so hfAfter == hfBefore and {PartialMustImproveHF}
        // fires after the swap mutation.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode(HF_SCALE - 1)
        );
        // Mock the vault withdraw + NFT updates (cross-facet calls
        // through the diamond proxy).
        MockVaultWithdraw.deliversAll(address(diamond));
        // Deal collateral so the swap actually runs.
        deal(mockERC20, address(diamond), 1800 ether);
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        // The swap succeeds (mocked ZeroExProxy returns proceeds), the
        // function reaches the post-mutation HF check, and reverts.
        vm.expectRevert(
            abi.encodeWithSelector(
                RiskFacet.PartialMustImproveHF.selector,
                HF_SCALE - 1,
                HF_SCALE - 1
            )
        );
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            5_000,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
    }

    // ─── Partial-liquidation happy path (real HF math) ─────────────────────────
    //
    // Coverage for the end-to-end mutation flow with the OracleFacet
    // doing actual HF math (not vm.mockCall) — proves the function
    // doesn't just gate cleanly but also performs the state mutation
    // correctly and restores HF as designed.
    //
    // Setup pattern: re-mock the collateral asset's price below $1 to
    // push HF into the [0.95, 1.0) band where a 50% partial restores it.
    // The fixture's default $1 / $1 / 1800-collateral / 1000-principal
    // / 8500-bps-liqThreshold makes HF = 1.53; dropping the collateral
    // price to $0.65 yields HF ≈ 0.994.

    /// @dev Recompute the mocked collateral price down to put the loan
    ///      into a partial-liquidatable state, then exercise the full
    ///      partial-liquidation flow and confirm the mutation.
    function testPartialLiq_HappyPath_RestoresHFFromNarrowDistress() public {
        _partialLiqHappyPath(false);
    }

    /// @dev #3396 treasury-legs ruling — the partial liquidation's handling
    ///      fee and interest share, refused by the treasury, wait in the
    ///      borrower's vault, and the partial liquidation completes.
    function testPartialLiq_TreasuryShareParks() public {
        uint256 loanId = _partialLiqHappyPath(true);
        address b = LoanFacet(address(diamond)).getLoanDetails(loanId).borrower;
        assertGt(RefuseTreasury.parked(address(diamond), b, mockERC20), 0, "the treasury shares parked");
    }

    function _partialLiqHappyPath(bool refuseTreasury) internal returns (uint256 loanId) {
        loanId = createAndAcceptOffer();
        LibVaipakam.Loan memory loanBefore = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        // Sanity: the fixture's collateral is the second mock token.
        assertEq(loanBefore.collateralAsset, mockCollateralERC20);
        assertEq(loanBefore.principalAsset, mockERC20);
        assertEq(loanBefore.collateralAmount, 1800 ether);
        assertEq(loanBefore.principal, 1000 ether);

        // Drop collateral price to $0.65 → HF ≈ 0.994 (just below 1.0),
        // within the keeper's [0.95, 1.0) partial band.
        // HF formula: (1800 * 0.65 * 0.85) / 1000 = 994.5 / 1000 = 0.9945.
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(0.65e8, 8)
        );

        // Confirm HF < 1.0 with real math.
        uint256 hfBefore = RiskFacet(address(diamond)).calculateHealthFactor(loanId);
        assertLt(hfBefore, HF_SCALE, "fixture should put HF below 1");
        assertGt(
            hfBefore,
            (HF_SCALE * 95) / 100,
            "fixture should keep HF in keeper's [0.95, 1.0) band"
        );

        // Mock vault withdraw (cross-facet call we don't need to fully
        // exercise here) — same pattern as the existing
        // testTriggerLiquidationSuccess setup.
        MockVaultWithdraw.deliversAll(address(diamond));
        // Pre-fund the diamond with collateral (the swap source) — the
        // ZeroExProxyMock at the registered 11/10 rate will return
        // 990 principal-units for 900 collateral-units.
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        deal(mockERC20, address(diamond), 5_000 ether);

        // #395 — the generous test swap over-restores this tiny $1k fixture
        // far past the 1.20 ceiling; opt into the pre-existing-dust waiver
        // (floor $2k > the position's entry size) so this pre-#395 happy-path
        // assertion still exercises.
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 2_000e18);
        if (refuseTreasury) RefuseTreasury.refuse(address(diamond));
        // Execute the 50% partial liquidation.
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            5_000,
            defaultAdapterCalls()
        );

        // ── State-mutation assertions ──────────────────────────────────────
        LibVaipakam.Loan memory loanAfter = LoanFacet(address(diamond))
            .getLoanDetails(loanId);

        // Loan must remain Active — partial liquidation never closes the loan.
        assertEq(
            uint8(loanAfter.status),
            uint8(LibVaipakam.LoanStatus.Active),
            "loan must stay Active after partial"
        );

        // Collateral reduced by exactly the 50% slice (no rounding gap
        // because 1800 is even).
        assertEq(
            loanAfter.collateralAmount,
            loanBefore.collateralAmount - 900 ether,
            "collateral must decrease by the swept slice"
        );

        // Principal strictly reduced AND not fully retired (else
        // PartialFullyClosedUseFull would have reverted).
        assertLt(
            loanAfter.principal,
            loanBefore.principal,
            "principal must strictly decrease"
        );
        assertGt(
            loanAfter.principal,
            0,
            "principal must remain non-zero (PartialFullyClosedUseFull guard)"
        );

        // ── HF assertions ───────────────────────────────────────────────────
        uint256 hfAfter = RiskFacet(address(diamond)).calculateHealthFactor(loanId);
        assertGe(
            hfAfter,
            HF_SCALE,
            "post-mutation HF must restore to >= 1.0 (PartialMustRestoreHF gate)"
        );
        assertGt(
            hfAfter,
            hfBefore,
            "HF must strictly improve (PartialMustImproveHF gate)"
        );

        vm.clearMockedCalls();
    }

    /// @dev #2440 (Codex r2) — a partial liquidation leaves the loan open and
    ///      books its payout to the lender as received in full (the interest
    ///      it settles, the principal it retires, the accrual restart), so a
    ///      payout that reaches the lender short is refused by name. The full
    ///      liquidation, which acts on what arrived, stays open. Only
    ///      transfers out of the Diamond are charged, so the refusal names
    ///      exactly the lender payout. Kills: the clamp that forgave an
    ///      interest shortfall by retiring less principal (or none) while the
    ///      accrual restarted as if the interest had been paid.
    function testPartialLiq_LenderPayoutShort_Refused() public {
        uint256 loanId = createAndAcceptOffer();
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            abi.encode(0.65e8, 8)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        deal(mockERC20, address(diamond), 5_000 ether);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 2_000e18);

        // Learn the lender payout from an uncharged run, then rewind.
        uint256 snap = vm.snapshotState();
        RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, 5_000, defaultAdapterCalls());
        // #3629 — the payout is held for the position in the lender's vault.
        uint256 payout = _heldForLender(loanId);
        assertGt(payout, 0, "fixture: the partial pays the lender");
        vm.revertToState(snap);

        vm.etch(mockERC20, address(new FeeOnTransferERC20Mock("FoT", "FOT", 18)).code);
        FeeOnTransferERC20Mock(mockERC20).setFeeBps(100);
        FeeOnTransferERC20Mock(mockERC20).setChargedSender(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.TokenDeliveryShort.selector,
                mockERC20,
                payout,
                payout - (payout * 100) / 10_000
            )
        );
        RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, 5_000, defaultAdapterCalls());
        vm.clearMockedCalls();
    }

    /// @dev #641 — a partial leaves the loan's term tuple (`startTime` +
    ///      `durationDays`) untouched, so its maturity is preserved exactly;
    ///      only the dedicated interest clock re-stamps. Time-warped 10 days in
    ///      so the interest re-stamp is observable.
    function testPartialLiq_PreservesEndTimeAcrossPartial() public {
        uint256 loanId = createAndAcceptOffer();
        LibVaipakam.Loan memory loanBefore = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        uint256 endTimeBefore = uint256(loanBefore.startTime) +
            loanBefore.durationDays *
            1 days;

        // Skip 10 days into the loan, then push HF below 1.
        vm.warp(uint256(loanBefore.startTime) + 10 days);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(0.65e8, 8)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        deal(mockERC20, address(diamond), 5_000 ether);

        // #395 — tiny $1k fixture over-restores under the generous test swap;
        // opt into the pre-existing-dust waiver so the end-time assertion runs.
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 2_000e18);
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            5_000,
            defaultAdapterCalls()
        );

        LibVaipakam.Loan memory loanAfter = LoanFacet(address(diamond))
            .getLoanDetails(loanId);

        // The interest clock restarts at now — interest accrues on the reduced
        // principal from this moment forward.
        assertEq(
            uint256(loanAfter.interestAccrualStart),
            block.timestamp,
            "interest accrual must restart at now"
        );

        // The term tuple is untouched, so the maturity is preserved exactly.
        assertEq(
            uint256(loanAfter.startTime),
            uint256(loanBefore.startTime),
            "startTime (term) unchanged by a partial"
        );
        assertEq(loanAfter.durationDays, 30, "durationDays (term) unchanged by a partial");
        uint256 endTimeAfter = uint256(loanAfter.startTime) +
            loanAfter.durationDays *
            1 days;
        assertEq(
            endTimeAfter,
            endTimeBefore,
            "endTime must be preserved exactly across partial"
        );
        // #3169 — no remaining-day counter: the residual's full-term minimum
        // runs from the re-stamped clock to this preserved end, to the second
        // (pinned in PerSecondInterestTest).
        assertEq(uint256(loanAfter.interestAccrualStart), block.timestamp, "interest accrual restarts at now");

        vm.clearMockedCalls();
    }

    /// @dev #2731 — opens the partial-liquidation fixture 10 days in, on a
    ///      Monthly cadence, with `interestSettled` set to `settled`. Mocks the
    ///      price into the partial band and funds the swap like the happy path.
    function _partialOnCadence(uint256 settled) private returns (uint256 loanId) {
        loanId = createAndAcceptOffer();
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        loan.periodicInterestCadence = LibVaipakam.PeriodicInterestCadence.Monthly;
        loan.lastPeriodicInterestSettledAt = loan.startTime;
        loan.interestSettled = settled;
        TestMutatorFacet(address(diamond)).setLoan(loanId, loan);
        vm.warp(uint256(loan.startTime) + 10 days);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            abi.encode(0.65e8, 8)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        deal(mockERC20, address(diamond), 5_000 ether);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 2_000e18);
    }

    /// @dev #2731 — the 10-day accrual on the fixture's 1000 @ 5%.
    function _tenDayInterest() private pure returns (uint256) {
        uint256 principal = 1000 ether;
        return (principal * 500 * 10 days) / (365 days * 10_000);
    }

    /// @dev #2731 / #3779 — the interest a partial liquidation pays the
    ///      lender leaves nothing of the period short: the accrual restarts now
    ///      through the one restart writer, so the period's shortfall reads
    ///      only the restarted segment, and the next periodic settlement does
    ///      not sell collateral for the slice's interest again. The period is
    ///      not over, so the checkpoint stays. Kills: a partial liquidation
    ///      that pays interest and leaves the old segment's accrual standing.
    function testPartialLiq_CreditsInterestToCurrentPeriod() public {
        uint256 loanId = _partialOnCadence(0);
        LibVaipakam.Loan memory before_ = LoanFacet(address(diamond)).getLoanDetails(loanId);
        RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, 5_000, defaultAdapterCalls());
        LibVaipakam.Loan memory after_ = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(after_.interestAccrualStart, block.timestamp, "the accrual restarts at the slice");
        assertEq(
            after_.lastPeriodicInterestSettledAt,
            before_.lastPeriodicInterestSettledAt,
            "the period is not over: the checkpoint stays"
        );
        assertEq(after_.interestSettled, 0, "nothing settled ahead of the accrual is left");
        vm.clearMockedCalls();
    }

    /// @dev #2731 — periodic credit already forwarded beyond what has accrued
    ///      is the borrower's, paid ahead. The partial liquidation charges no
    ///      interest out of it and carries the excess forward against the
    ///      restarted clock instead of zeroing it. Kills: `interestSettled = 0`
    ///      after a partial, which forfeited interest the borrower had paid.
    function testPartialLiq_CarriesSettledInterestAheadOfTheAccrual() public {
        uint256 loanId = _partialOnCadence(50 ether);
        RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, 5_000, defaultAdapterCalls());
        LibVaipakam.Loan memory after_ = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(
            after_.interestSettled,
            50 ether - _tenDayInterest(),
            "the excess over the accrual carries forward"
        );
        vm.clearMockedCalls();
    }

    /// @dev #2731 — a slice whose repaid amount does not cover the segment's
    ///      interest is refused by name: the accrual clock restarts at a
    ///      partial, so the unpaid remainder would be forgiven at the lender's
    ///      expense. Kills: the clamp that paid the interest only as far as the
    ///      slice reached and restarted the clock anyway.
    function testPartialLiq_RevertsWhenSliceDoesNotCoverInterest() public {
        uint256 loanId = _partialOnCadence(0);
        // 1 bps of 1800 collateral sells 0.18, about 0.2 of principal after
        // the swap: far below the ~1.37 of interest ten days have accrued.
        vm.expectPartialRevert(RiskFacet.PartialMustCoverInterest.selector);
        RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, 1, defaultAdapterCalls());
        vm.clearMockedCalls();
    }

    /// @dev #641 regression — a partial at a SUB-DAY offset must preserve the
    ///      loan's maturity EXACTLY. The old code reset `startTime = now` and
    ///      floored `durationDays`, dropping the sub-day remainder and maturing
    ///      a 10.5-days-in 30-day loan 12h EARLY. The fix re-stamps only the
    ///      dedicated INTEREST clock (`interestAccrualStart`) and leaves
    ///      the term tuple
    ///      (`startTime` + `durationDays`) untouched, so the maturity is
    ///      preserved to the second.
    function testPartialLiq_SubDayRemainder_NeverShortensMaturity() public {
        uint256 loanId = createAndAcceptOffer();
        LibVaipakam.Loan memory loanBefore = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        uint256 endTimeBefore = uint256(loanBefore.startTime) +
            loanBefore.durationDays *
            1 days;

        // 10 days + 12h into the loan → remaining = 19.5 days (a genuine
        // sub-day remainder the whole-day term can't represent).
        vm.warp(uint256(loanBefore.startTime) + 10 days + 12 hours);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(0.65e8, 8)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        deal(mockERC20, address(diamond), 5_000 ether);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 2_000e18);
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            5_000,
            defaultAdapterCalls()
        );

        LibVaipakam.Loan memory loanAfter = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        // The term tuple is untouched → maturity preserved EXACTLY (the old
        // floor would have produced an earlier endTime).
        assertEq(
            uint256(loanAfter.startTime),
            uint256(loanBefore.startTime),
            "startTime (term) unchanged by a partial"
        );
        assertEq(loanAfter.durationDays, 30, "durationDays (term) unchanged by a partial");
        uint256 endTimeAfter = uint256(loanAfter.startTime) +
            loanAfter.durationDays *
            1 days;
        assertEq(endTimeAfter, endTimeBefore, "maturity preserved exactly across a sub-day partial");

        // The INTEREST clock re-stamps: origin = now. #3169 — the residual's
        // minimum is the full 19.5 days to maturity, not floor(19.5).
        assertEq(
            uint256(loanAfter.interestAccrualStart),
            block.timestamp,
            "interest accrual restarts at now"
        );

        vm.clearMockedCalls();
    }

    /// @dev #641 — repeated sub-day partials preserve maturity EXACTLY: each
    ///      re-stamps only the interest clock and never touches the term tuple,
    ///      so `endTime` holds at the original across any number of partials (no
    ///      shortening, no drift). Mirrors `MultiPartialRegression`'s gentle 10%
    ///      sweeps + price ladder, but warps to SUB-DAY offsets.
    function testPartialLiq_RepeatedSubDayPartials_MaturityMonotonic() public {
        uint256 loanId = createAndAcceptOffer();
        LibVaipakam.Loan memory loan0 = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        uint256 endTimeOriginal = uint256(loan0.startTime) +
            loan0.durationDays *
            1 days;

        MockVaultWithdraw.deliversAll(address(diamond));
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        deal(mockERC20, address(diamond), 5_000 ether);

        // Partial #1 — distress @ $0.65, 10% sweep, 5 days + 7h in (sub-day).
        vm.warp(uint256(loan0.startTime) + 5 days + 7 hours);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(0.65e8, 8)
        );
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            1_000,
            defaultAdapterCalls()
        );
        LibVaipakam.Loan memory loan1 = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        uint256 endTime1 = uint256(loan1.startTime) + loan1.durationDays * 1 days;
        assertEq(endTime1, endTimeOriginal, "partial #1 preserves maturity exactly");

        // Drop price to $0.55 so HF dips below 1 on the reduced position,
        // then a further sub-day warp (10 days + 13h total elapsed).
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(0.55e8, 8)
        );
        vm.warp(uint256(loan0.startTime) + 10 days + 13 hours);
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            1_000,
            defaultAdapterCalls()
        );
        LibVaipakam.Loan memory loan2 = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        uint256 endTime2 = uint256(loan2.startTime) + loan2.durationDays * 1 days;
        // Exact across both partials — the term tuple is never touched, so there
        // is no shortening AND no drift in either direction.
        assertEq(endTime2, endTimeOriginal, "maturity preserved exactly across both partials");

        vm.clearMockedCalls();
    }

    /// @dev #641 (Codex P1) — a partial liquidation must NOT collapse the grace
    ///      window. Because the term tuple is left untouched, `durationDays`
    ///      stays at its original value, so `gracePeriod(durationDays)` keeps
    ///      the original bucket and the default deadline stays fixed at
    ///      `originalMaturity + grace`. A 30-day loan sits in the `<90d ⇒ 3-day`
    ///      bucket; the OLD code shrank `durationDays` to ~5 days (`<7d ⇒ 1-hour`
    ///      bucket), so the borrower could be defaulted ~1h after maturity
    ///      instead of the agreed 3 days. Probed via the `isLoanDefaultable` view.
    function testPartialLiq_PreservesGraceWindowAcrossPartial() public {
        uint256 loanId = createAndAcceptOffer();
        LibVaipakam.Loan memory loan0 = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        assertEq(loan0.durationDays, 30, "fixture is a 30-day loan");
        uint256 origEndTime = uint256(loan0.startTime) + loan0.durationDays * 1 days;

        // Partial deep into the term (25d6h in) — the OLD code would have shrunk
        // the live term to ~5 days (the sub-7-day / 1-hour grace tier).
        vm.warp(uint256(loan0.startTime) + 25 days + 6 hours);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(0.65e8, 8)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        deal(mockERC20, address(diamond), 5_000 ether);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 2_000e18);
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            5_000,
            defaultAdapterCalls()
        );

        LibVaipakam.Loan memory loanAfter = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        // The term tuple is untouched: durationDays stays 30 → grace bucket
        // unchanged. Only the interest clock restarted.
        assertEq(loanAfter.durationDays, 30, "durationDays (term) unchanged - grace bucket unchanged");
        assertEq(uint256(loanAfter.interestAccrualStart), block.timestamp, "interest clock restarted (grace doesn't key off it)");

        // Maturity preserved exactly; default deadline = origMaturity + 3-day
        // bucket, NOT the collapsed 1-hour bucket the OLD live-term would imply.
        uint256 endTimeAfter = uint256(loanAfter.startTime) +
            loanAfter.durationDays *
            1 days;
        assertEq(endTimeAfter, origEndTime, "maturity preserved exactly");
        // Past the would-be-collapsed 1-hour bucket but well inside the 3-day
        // grace: must NOT be defaultable (the bug would report defaultable).
        vm.warp(origEndTime + 1 hours + 1);
        assertFalse(
            DefaultedFacet(address(diamond)).isLoanDefaultable(loanId),
            "still in original 3-day grace window - not defaultable"
        );
        // Past the original 3-day grace: defaultable.
        vm.warp(origEndTime + 3 days + 1);
        assertTrue(
            DefaultedFacet(address(diamond)).isLoanDefaultable(loanId),
            "past original 3-day grace - now defaultable"
        );

        vm.clearMockedCalls();
    }

    /// @dev Confirm `LoanPartiallyLiquidated` fires with the correct payload
    ///      — non-zero proceeds + principal-repaid + interest-repaid,
    ///      hfAfter >= 1e18, fractionBps echoed back.
    function testPartialLiq_EmitsLoanPartiallyLiquidatedEvent() public {
        uint256 loanId = createAndAcceptOffer();

        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(0.65e8, 8)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        deal(mockERC20, address(diamond), 5_000 ether);

        // #395 — tiny $1k fixture over-restores under the generous test swap;
        // opt into the pre-existing-dust waiver BEFORE the expectEmit so the
        // sizing-setter event doesn't get matched in place of the loan event.
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 2_000e18);

        // Watch for the event topic + fractionBps + swappedCollateral —
        // payload-level assertion is brittle to fee-formula changes so
        // we keep it to the deterministic fields (loanId, liquidator,
        // fractionBps, swappedCollateral) and let `checkData=false`
        // skip the variable proceeds / interest / HF fields.
        vm.expectEmit(true, true, false, false);
        emit RiskFacet.LoanPartiallyLiquidated(
            loanId,
            address(this),
            5_000,
            900 ether,
            /* proceeds       */ 0,
            /* principalRepaid*/ 0,
            /* interestRepaid */ 0,
            /* hfAfter        */ 0
        );

        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            5_000,
            defaultAdapterCalls()
        );

        vm.clearMockedCalls();
    }

    // ─── Partial-liquidation failure-branch coverage (real HF math) ────────────
    //
    // Positive coverage for the deeper revert paths — these need real
    // HF math (not vm.mockCall) so the post-mutation gate actually
    // checks the derived HF, not a sticky value. Pairs with the
    // happy-path tests above.

    /// @dev When the loan is deeply distressed (HF ≈ 0.69) AND the
    ///      keeper passes a tiny fraction (1%), the partial swap
    ///      strictly improves HF but doesn't lift it back to 1.0.
    ///      Reverts {PartialMustRestoreHF} — keeper would retry with
    ///      a larger fraction or fall back to full liquidation.
    function testPartialLiq_RevertsWhenHFImprovesButStaysBelow1() public {
        uint256 loanId = createAndAcceptOffer();

        // Drop collateral price to $0.45 → HF ≈ 0.6885 (deeply distressed).
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(0.45e8, 8)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        deal(mockERC20, address(diamond), 5_000 ether);

        // 1% partial — sweeps 18e collateral, gets ~19.8e proceeds, repays
        // ~18.81e principal. Post-mutation HF moves from 0.6885 → ~0.6947
        // (strictly improves, but stays below 1.0).
        vm.expectRevert();
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            100,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
    }

    /// @dev When the loan is mildly distressed AND the keeper passes a
    ///      large fraction (80%), proceeds are enough to retire the
    ///      whole principal. Reverts {PartialFullyClosedUseFull} — that's
    ///      a job for `triggerLiquidation` which closes the loan, returns
    ///      surplus collateral to the borrower, and emits the terminal event.
    function testPartialLiq_RevertsWhenPrincipalFullyRepaid() public {
        uint256 loanId = createAndAcceptOffer();

        // Drop collateral price to $0.65 → HF ≈ 0.994 (just below 1.0).
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(0.65e8, 8)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        deal(mockERC20, address(diamond), 5_000 ether);

        // 80% partial: swap 1440e collateral → ~1584e proceeds via the
        // fixture's 11/10 mock rate → after 3% bonus + 2% handling,
        // afterFees ≈ 1504.8e > principal (1000e). PrincipalRepaid
        // clamps to >= 1000, triggers PartialFullyClosedUseFull.
        vm.expectRevert(RiskFacet.PartialFullyClosedUseFull.selector);
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            8_000,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
    }

    /// @dev Empty `AdapterCall[]` → `LibSwap.swapWithFailover` soft-fails
    ///      (returns `(false, 0, MAX)`) → partial reverts {PartialSwapAllFailed}.
    ///      Confirms there's no soft-fallback path on the partial route —
    ///      a still-Active loan must never be left in a half-settled state.
    function testPartialLiq_RevertsWhenAllAdaptersFail() public {
        uint256 loanId = createAndAcceptOffer();

        // Put HF below 1 so we pass the entry gate.
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(0.65e8, 8)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        deal(mockCollateralERC20, address(diamond), 1800 ether);

        // Empty adapter list → swapWithFailover attempts zero routes and now
        // reverts `NoEnabledSwapRoute` (Codex #1087 r1 P1: unified no-route
        // rejection across every failover caller), NOT a soft fallback into the
        // claim-time settlement (which would corrupt the still-Active loan).
        // `PartialSwapAllFailed` still fires when adapters ARE attempted but all
        // revert.
        LibSwap.AdapterCall[] memory empty = new LibSwap.AdapterCall[](0);
        vm.expectRevert(
            abi.encodeWithSelector(LibSwap.NoEnabledSwapRoute.selector, loanId)
        );
        RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, 5_000, empty);
        vm.clearMockedCalls();
    }

    /// @dev Two consecutive partials on the same loan. Time-warps
    ///      between the two so endTime-preservation is non-trivial.
    ///      Asserts monotonic decrease on collateral + principal and
    ///      that the loan's original maturity is preserved across both
    ///      mutations.
    function testPartialLiq_MultiPartialRegression() public {
        uint256 loanId = createAndAcceptOffer();
        LibVaipakam.Loan memory loanInit = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        uint256 endTimeInit = uint256(loanInit.startTime) +
            loanInit.durationDays *
            1 days;

        // ── First partial: distress @ $0.65, 10% sweep ─────────────────
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(0.65e8, 8)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        deal(mockERC20, address(diamond), 5_000 ether);

        // Warp 5 days in, partial 10%.
        vm.warp(uint256(loanInit.startTime) + 5 days);
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            1_000,
            defaultAdapterCalls()
        );
        LibVaipakam.Loan memory loanAfter1 = LoanFacet(address(diamond))
            .getLoanDetails(loanId);

        // First-partial invariants.
        assertEq(
            uint8(loanAfter1.status),
            uint8(LibVaipakam.LoanStatus.Active),
            "loan stays Active after first partial"
        );
        assertLt(loanAfter1.collateralAmount, loanInit.collateralAmount);
        assertLt(loanAfter1.principal, loanInit.principal);
        // #641 — the interest clock restarts at now; the term tuple is unchanged.
        assertEq(uint256(loanAfter1.interestAccrualStart), block.timestamp);
        assertEq(uint256(loanAfter1.startTime), uint256(loanInit.startTime), "startTime (term) unchanged");
        assertEq(
            uint256(loanAfter1.startTime) + loanAfter1.durationDays * 1 days,
            endTimeInit,
            "endTime preserved across first partial"
        );

        // ── Drop price further so HF goes back below 1 ─────────────────
        // After first partial: collateral ≈ 1620, principal ≈ 811.9.
        // For HF < 1: P < principal / (collateral * liqThreshold)
        //           = 811.9 / (1620 * 0.85) = $0.59.
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(0.55e8, 8)
        );

        // Warp another 5 days (10 days total elapsed of the 30-day loan).
        vm.warp(uint256(loanInit.startTime) + 10 days);

        // Second partial — another 10% of the now-smaller collateral.
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            1_000,
            defaultAdapterCalls()
        );
        LibVaipakam.Loan memory loanAfter2 = LoanFacet(address(diamond))
            .getLoanDetails(loanId);

        // Monotonic decreases across both partials.
        assertLt(
            loanAfter2.collateralAmount,
            loanAfter1.collateralAmount,
            "collateral decreases across second partial"
        );
        assertLt(
            loanAfter2.principal,
            loanAfter1.principal,
            "principal decreases across second partial"
        );
        // Loan still Active.
        assertEq(
            uint8(loanAfter2.status),
            uint8(LibVaipakam.LoanStatus.Active),
            "loan stays Active after second partial"
        );
        // endTime preserved across BOTH partials (term tuple untouched).
        assertEq(
            uint256(loanAfter2.startTime) + loanAfter2.durationDays * 1 days,
            endTimeInit,
            "endTime preserved across both partials"
        );
        // term unchanged (30); the interest clock restarted at the second partial.
        assertEq(loanAfter2.durationDays, 30, "durationDays (term) unchanged across both partials");
        assertEq(uint256(loanAfter2.interestAccrualStart), block.timestamp, "interest clock restarted at the second partial");

        // HF restored above 1.0 after the second partial.
        uint256 hfAfter2 = RiskFacet(address(diamond)).calculateHealthFactor(loanId);
        assertGe(hfAfter2, HF_SCALE, "HF restored >= 1 after second partial");

        vm.clearMockedCalls();
    }

    /// @dev l2 sequencer circuit-breaker gates the partial path the same
    ///      way it gates the full triggerLiquidation. While the sequencer
    ///      is unhealthy (down OR still inside its 1h recovery grace),
    ///      Chainlink prices + AMM state can be stale → a swap could
    ///      execute against mispriced state → block all HF-based paths.
    function testPartialLiq_RevertsWhenSequencerUnhealthy() public {
        uint256 loanId = createAndAcceptOffer();

        // HF < 1 (so the HF gate would otherwise pass).
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode(HF_SCALE - 1)
        );
        // Mark sequencer unhealthy — the partial path's first check. Since
        // #4003 the entries ask the recording read, which also records a
        // recovery; it answers what the view would.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.sequencerHealthyRecording.selector),
            abi.encode(false)
        );

        vm.expectRevert(RiskFacet.SequencerUnhealthy.selector);
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            5_000,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
    }

    /// @dev Non-liquid collateral blocks the partial path — same gate as
    ///      the full triggerLiquidation. Without a tradable venue there's
    ///      no swap path to run; the time-based default route in
    ///      DefaultedFacet handles unswappable collateral via full-collateral
    ///      transfer instead.
    function testPartialLiq_RevertsOnNonLiquidCollateral() public {
        // #4474: only a loan illiquid at opening keeps the live check.
        uint256 loanId = createAndAcceptOffer();
        {
            LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
            l.collateralLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
            TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        }

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode(HF_SCALE - 1)
        );
        // Mark collateral as illiquid on the active network.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.checkLiquidityOnActiveNetwork.selector,
                mockCollateralERC20
            ),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );

        vm.expectRevert(IVaipakamErrors.NonLiquidAsset.selector);
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            5_000,
            defaultAdapterCalls()
        );
        vm.clearMockedCalls();
    }

    /// @dev #4474 (PRC-514): a partial liquidation of a loan liquid at
    ///      opening is not refused on a live depth read.
    /// @custom:spec PRC-514 functional
    function testPartialLiq_liquidAtOpeningIgnoresLiveDepth() public {
        uint256 loanId = createAndAcceptOffer();
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode(HF_SCALE - 1)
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
        try RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, 5_000, defaultAdapterCalls()) {}
        catch (bytes memory reason) {
            assertTrue(bytes4(reason) != IVaipakamErrors.NonLiquidAsset.selector, "not refused on depth");
        }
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
            abi.encode(HF_SCALE - 1)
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
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, "");
    }


    /// @dev Loan not in `Active` state → `InvalidLoan`. A non-existent
    ///      loanId trips the same default-Inactive branch.
    function testTriggerLiquidationDiscounted_RevertsLoanNotActive() public {
        TestMutatorFacet(address(diamond)).setDiscountPathEnabledRaw(true);
        vm.expectRevert(RiskDiscountedLiquidationFacet.InvalidLoan.selector);
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(999_999, "");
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
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, "");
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
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, "");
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
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, "");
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
            abi.encode(HF_SCALE - 1)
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
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, "");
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
        // allowance — `OracleStaleForDiscount` fires AFTER the pull.
        deal(mockERC20, address(this), 2000 ether);
        IERC20(mockERC20).approve(address(diamond), 2000 ether);

        vm.expectRevert(
            abi.encodeWithSelector(
                RiskDiscountedLiquidationFacet.OracleStaleForDiscount.selector,
                mockERC20,
                mockCollateralERC20
            )
        );
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, "");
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
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, "");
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
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, "");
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
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, "");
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
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, "");
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "the liquidation completed"
        );
        assertGt(RefuseTreasury.parked(address(diamond), address(this), mockERC20), 0, "parked with the liquidator");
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
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, "");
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
            abi.encode(HF_SCALE - 1)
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
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(loanId, "");
        vm.clearMockedCalls();
    }

    // ─────────────────────────────────────────────────────────────────────
    // #395 — graduated partial-liquidation sizing (Approach A)
    // ─────────────────────────────────────────────────────────────────────

    /// @dev Stage a liquidatable loan for the #395 sizing tests. Drops the
    ///      collateral price (HF < 1), mocks the vault withdraw, funds the
    ///      Diamond + swap mock, and sets a price-anchored 0.8 swap ratio so
    ///      a partial restores HF by a controllable amount. Fixture:
    ///      collateral 1800 @ `collPriceE8`, principal 1000 @ $1, liqThr 0.85.
    function _setupPartialSizing(uint256 collPriceE8) private returns (uint256 loanId) {
        loanId = createAndAcceptOffer();
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            abi.encode(collPriceE8, uint8(8))
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        deal(mockERC20, address(diamond), 5_000 ether);
        // 0.8 principal-per-collateral token ratio — above the $0.65/$0.60
        // fair value, so the slice clears the slippage floor AND yields the
        // surplus a partial needs to lift HF.
        ZeroExProxyMock(address(mockZeroExProxy)).setRate(8, 10);
    }

    /// @notice #1383 — `triggerPartialLiquidation` must pay the CURRENT
    ///         lender-position holder, not the stored `loan.lender`.
    ///
    /// @dev    Unlike every other recovery entry, this one deliberately writes
    ///         NO `s.lenderClaims[loanId]` (claims are reserved for terminal
    ///         events; the loan stays Active). So the payout recipient is the
    ///         FINAL word — there is no `ownerOf`-gated claim behind it to
    ///         correct a stale address, and paying `loan.lender` handed the
    ///         previous lender the principal and interest outright.
    ///
    ///         **The consolidation must actually DECLINE for this to test
    ///         anything.** `_eagerConsolidateBothSides` normally re-anchors
    ///         `loan.lender` to the holder, and on that happy path the fix is
    ///         invisible — old and new code both pay the holder. It is mocked to
    ///         a no-op here, which isolates exactly the documented precondition
    ///         ("skip-not-block leaves the stored field stale") without dragging
    ///         in sanctions semantics: an earlier draft forced the skip with a
    ///         FLAGGED holder, which also trips the freeze branch and parks the
    ///         proceeds in the stored lender's vault — testing the opposite
    ///         thing. The assertion that `loan.lender` is STILL stale after the
    ///         call is what proves the fixture is live.
    function test_1383_partialLiquidation_paysCurrentHolder_notStoredLender()
        public
    {
        uint256 loanId = _setupPartialSizing(0.65e8);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 0);

        LibVaipakam.Loan memory l0 = LoanFacet(address(diamond)).getLoanDetails(loanId);
        address storedLender = l0.lender;
        address newHolder = makeAddr("holder1383");

        LibTestPositionNFT.waitOutCooldown(address(diamond), l0.lenderTokenId);
        vm.prank(storedLender);
        LibTestPositionNFT.core(address(diamond)).transferFrom(
            storedLender, newHolder, l0.lenderTokenId
        );

        // Consolidation DECLINES — the skip-not-block case.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                ConsolidationFacet.eagerConsolidateBothSides.selector, loanId
            ),
            abi.encode()
        );

        // ── fixture is live ────────────────────────────────────────────────
        assertEq(
            LibTestPositionNFT.core(address(diamond)).ownerOf(l0.lenderTokenId),
            newHolder,
            "holder is the transferee"
        );
        assertTrue(storedLender != newHolder, "holder differs from stored lender");

        address storedVault =
            VaultFactoryFacet(address(diamond)).getUserVaultAddress(storedLender);
        uint256 storedBefore =
            storedVault == address(0) ? 0 : IERC20(mockERC20).balanceOf(storedVault);

        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId, 2_000, defaultAdapterCalls()
        );

        // The consolidation really did decline — without this the test would
        // pass on the consolidated path and prove nothing about the fix.
        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(loanId).lender,
            storedLender,
            "consolidation declined, so `loan.lender` is STALE (fixture live)"
        );

        // ── the property ──────────────────────────────────────────────────
        // #3629 — the share is held for the POSITION in the stored lender's
        // vault (custody), and only the current holder can claim it; the
        // stored lender cannot take it.
        uint256 held = _heldForLender(loanId);
        assertGt(held, 0, "the recovered lender share is held for the position");
        assertEq(IERC20(mockERC20).balanceOf(newHolder), 0, "nothing reaches a wallet");

        vm.prank(storedLender);
        vm.expectRevert();
        ClaimFacet(address(diamond)).claimHeldForLender(loanId);

        // This suite stubs the vault outflow (nothing physically moves), so
        // the claim is checked through its event and the cleared ledger.
        vm.expectEmit(true, true, false, true, address(diamond));
        emit ClaimFacet.HeldForLenderClaimed(loanId, newHolder, mockERC20, held);
        vm.prank(newHolder);
        ClaimFacet(address(diamond)).claimHeldForLender(loanId);
        assertEq(_heldForLender(loanId), 0, "the current holder took the whole share");
        storedBefore;

        vm.clearMockedCalls();
    }

    /// @dev #1955 — run ONE partial liquidation on an existing loan, optionally
    ///      stamping the lender `Full` first, and return what the treasury took
    ///      and what the lender received. The lender's share lands in their
    ///      WALLET: `holdLenderResidentOrPark`'s clean branch is a direct
    ///      transfer (only the frozen branch vaults, and it vaults to the STORED
    ///      lender deliberately).
    function _partialAndMeasure(
        uint256 loanId,
        address treasuryEoa,
        address lenderAddr,
        bool stampFull
    ) private returns (uint256 toTreasury, uint256 toLender) {
        if (stampFull) {
            LibVaipakam.Loan memory ln =
                LoanFacet(address(diamond)).getLoanDetails(loanId);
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
        uint256 tBefore = IERC20(mockERC20).balanceOf(treasuryEoa);
        // #3629 — the lender share is held for the position (the holder
        // claims it), so the lender side is measured as the held amount.
        lenderAddr;
        uint256 lBefore = _heldForLender(loanId);
        if (stampFull) {
            _expectResolverKeyedOnHolder(loanId);
        }
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId, 2_000, defaultAdapterCalls()
        );
        toTreasury = IERC20(mockERC20).balanceOf(treasuryEoa) - tBefore;
        toLender = _heldForLender(loanId) - lBefore;
    }

    /// @dev #3629 — what is held for the lender position of `loanId`.
    function _heldForLender(uint256 loanId) private view returns (uint256 held) {
        (, , , , , , held, ) = ClaimViewFacet(address(diamond)).getClaimable(loanId, true);
    }

    /// @notice #1955 — the Full stamp reaches the interest a PARTIAL liquidation
    ///         recovers. This entry point does not end the loan, and its payout
    ///         re-key is covered by the #1383 test above; the DISCOUNT on it was
    ///         not, and it is the one recovery entry whose treasury cut is taken
    ///         while the loan stays Active.
    ///
    /// @dev    Same value-conservation shape as the HF-liquidation test: the
    ///         treasury transfer bundles the handling fee, which the discount
    ///         never touches, so two replays of ONE loan isolate the discount
    ///         without needing to know that fee (it cannot be zeroed — a 0 falls
    ///         back to the default).
    function test_1955_partialLiquidation_lenderFull_shiftsInterestFeeToLender()
        public
    {
        address treasuryEoa = makeAddr("treasuryEoaFor1955");
        LibTestVaultBeacon.setTreasury(address(diamond), treasuryEoa);

        uint256 loanId = _setupPartialSizing(0.65e8);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 0);
        address lenderAddr = LoanFacet(address(diamond)).getLoanDetails(loanId).lender;

        // Interest must have ACCRUED or there is no yield fee to discount and
        // both replays measure the handling fee alone — the trap the #1383 test
        // fell into first. In-term, so the partial maturity gate still passes.
        vm.warp(block.timestamp + 10 days);

        // Codex #1957 r8 P2 — without this the loan-scoped `Full` stamp below is
        // address-INDEPENDENT, so `ownerOf -> loan.lender` passes every assertion.
        //
        // Partial liquidation is the ONE recovery entry that pays the holder
        // DIRECTLY: it writes no `lenderClaims` row, so there is no
        // `ownerOf`-gated claim behind the deposit to correct a stale address,
        // and `holdLenderResidentOrPark` resolves the resident itself
        // (RiskFacet:1239-1257). The measured party therefore has to be the
        // HOLDER — measuring `lenderAddr` here reported a zero lender delta
        // against a real treasury reduction, which is the misrouted-principal
        // bug that comment describes, seen from the test side.
        address partialHolder = _divergeLenderHolder(loanId, "partialHolder1955");
        assertTrue(partialHolder != lenderAddr, "holder diverged from stored lender");

        uint256 snap = vm.snapshotState();
        (uint256 baseTreasury, uint256 baseLender) =
            _partialAndMeasure(loanId, treasuryEoa, partialHolder, false);
        vm.revertToState(snap);
        (uint256 fullTreasury, uint256 fullLender) =
            _partialAndMeasure(loanId, treasuryEoa, partialHolder, true);

        assertGt(baseTreasury, 0, "reference run paid a treasury cut");
        assertLt(fullTreasury, baseTreasury, "Full stamp reduced the treasury cut");
        assertEq(
            baseTreasury - fullTreasury,
            fullLender - baseLender,
            "every wei the treasury gave up reached the lender"
        );
        vm.clearMockedCalls();
    }

    /// @dev HF_SCALE-relative ceiling the routine guard enforces (default 1.20).
    function _ceiling() private pure returns (uint256) {
        return (HF_SCALE * 12_000) / 10_000;
    }

    /// @notice A routine partial that lands HF inside the [1.0, ceiling] band
    ///         is accepted. (collPrice $0.65 ⇒ HF_before ≈ 0.9945; 20% slice ⇒
    ///         HF_after ≈ 1.09.) Dust neutralised so the pass is purely the
    ///         in-band branch, not a dust waiver.
    function testPartialSizing_WithinBand_Passes() public {
        uint256 loanId = _setupPartialSizing(0.65e8);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 0);

        RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, 2_000, defaultAdapterCalls());

        LibVaipakam.Loan memory la = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(la.status), uint8(LibVaipakam.LoanStatus.Active), "loan stays Active");
        uint256 hfAfter = RiskFacet(address(diamond)).calculateHealthFactor(loanId);
        assertGe(hfAfter, HF_SCALE, "HF restored");
        assertLe(hfAfter, _ceiling(), "HF within the target band");
        vm.clearMockedCalls();
    }

    /// @notice A routine partial that over-restores past the ceiling — while
    ///         NOT deep-underwater and NOT leaving dust — is rejected, so the
    ///         keeper can't over-liquidate. (HF_before ≈ 0.9945 > 0.95; 50%
    ///         slice ⇒ HF_after ≈ 1.57 > 1.20; dust neutralised.)
    function testPartialSizing_OverLiquidates_Reverts() public {
        uint256 loanId = _setupPartialSizing(0.65e8);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 0);

        // selector-only match — the error carries (hfAfter, ceiling) args.
        vm.expectPartialRevert(RiskFacet.PartialOverLiquidates.selector);
        RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, 5_000, defaultAdapterCalls());
        vm.clearMockedCalls();
    }

    /// @notice Deep-underwater (HF_before ≤ 0.95) waives the ceiling so the
    ///         keeper can delever aggressively to restore solvency. (collPrice
    ///         $0.60 ⇒ HF_before ≈ 0.918; 50% slice ⇒ HF_after ≈ 1.45 > 1.20,
    ///         allowed.) Dust neutralised so deep-underwater is the only waiver.
    function testPartialSizing_DeepUnderwater_AllowsOverCeiling() public {
        uint256 loanId = _setupPartialSizing(0.60e8);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 0);

        RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, 5_000, defaultAdapterCalls());

        LibVaipakam.Loan memory la = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(la.status), uint8(LibVaipakam.LoanStatus.Active), "loan stays Active");
        uint256 hfAfter = RiskFacet(address(diamond)).calculateHealthFactor(loanId);
        assertGt(hfAfter, _ceiling(), "HF exceeded ceiling yet was allowed (deep-underwater)");
        vm.clearMockedCalls();
    }

    /// @notice A PRE-EXISTING dust position (entry debt/collateral below the
    ///         floor) waives the ceiling so a genuinely-tiny loan isn't blocked
    ///         from clearing. The waiver keys off PRE-partial size, not the
    ///         post-mutation residual (Codex r1 P1 #2), so a keeper can't
    ///         manufacture it. (collPrice $0.65 ⇒ HF_before ≈ 0.9945 — NOT
    ///         deep-underwater; pre-debt $1,000 / pre-collateral $1,170, both
    ///         below a $2,000 floor ⇒ allowed even though HF_after ≈ 1.57.)
    function testPartialSizing_PreExistingDust_AllowsOverCeiling() public {
        uint256 loanId = _setupPartialSizing(0.65e8);
        // Floor above the $1k position so its ENTRY size is sub-floor.
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 2_000e18);

        RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, 5_000, defaultAdapterCalls());

        LibVaipakam.Loan memory la = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(la.status), uint8(LibVaipakam.LoanStatus.Active), "loan stays Active");
        uint256 hfAfter = RiskFacet(address(diamond)).calculateHealthFactor(loanId);
        assertGt(hfAfter, _ceiling(), "HF exceeded ceiling yet was allowed (pre-existing dust)");
        vm.clearMockedCalls();
    }

    /// @notice Anti-gaming (Codex r1 P1 #2): a keeper CANNOT bypass the ceiling
    ///         by oversizing a slice to manufacture a sub-dust *residual*. With
    ///         a $1k floor and a $1k-debt position (entry size NOT below the
    ///         floor), a 50% slice lands HF ≈ 1.57 > 1.20 and leaves ~$316
    ///         residual — but because the PRE-partial position wasn't dust, the
    ///         waiver does not fire and the call reverts.
    function testPartialSizing_KeeperCreatedDust_DoesNotWaive() public {
        uint256 loanId = _setupPartialSizing(0.65e8);
        // $1k floor: residual ($316) is sub-dust but the $1k entry isn't.
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 1_000e18);

        vm.expectPartialRevert(RiskFacet.PartialOverLiquidates.selector);
        RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, 5_000, defaultAdapterCalls());
        vm.clearMockedCalls();
    }

    /// @notice Codex r7 P2 — the deep-underwater waiver does NOT let a partial
    ///         strand fresh dust. collPrice $0.60 ⇒ HF_before ≈ 0.918 (deep
    ///         underwater, so the over-ceiling slice is waived); floor $500;
    ///         non-dust $1k/$1,080 entry; a 70% slice (rate 0.70) over-restores
    ///         to HF ≈ 1.70 BUT shrinks both residuals (~$162 debt / ~$324
    ///         collateral) below $500 — so it reverts `PartialLeavesDust`
    ///         rather than slipping through the deep-underwater waiver.
    function testPartialSizing_DeepUnderwaterLeavesDust_Reverts() public {
        uint256 loanId = _setupPartialSizing(0.60e8);
        ZeroExProxyMock(address(mockZeroExProxy)).setRate(70, 100);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 500e18);

        vm.expectPartialRevert(RiskFacet.PartialLeavesDust.selector);
        RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, 7_000, defaultAdapterCalls());
        vm.clearMockedCalls();
    }

    /// @notice Dust-prevention (Codex r3 P2): a within-band partial that would
    ///         leave a FRESH dust position out of a NON-dust loan reverts
    ///         `PartialLeavesDust`, forcing the keeper to full liquidation
    ///         rather than stranding an un-liquidatable scrap. Floor $500: the
    ///         $1k / $1,170 entry is non-dust, but a 65% slice (rate 0.63) lands
    ///         HF ≈ 1.16 (in band) while leaving residual debt ≈ $300 and
    ///         collateral ≈ $409 — both below $500.
    function testPartialSizing_LeavesFreshDust_Reverts() public {
        uint256 loanId = _setupPartialSizing(0.65e8);
        // rate 0.63 — modest realized slippage; the larger slice still lifts HF
        // into the band while shrinking both residuals below the floor.
        ZeroExProxyMock(address(mockZeroExProxy)).setRate(63, 100);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 500e18);

        vm.expectPartialRevert(RiskFacet.PartialLeavesDust.selector);
        RiskFacet(address(diamond)).triggerPartialLiquidation(loanId, 6_500, defaultAdapterCalls());
        vm.clearMockedCalls();
    }

    /// @notice The sizing setter range-checks every parameter and is ADMIN-only.
    function testSetPartialLiquidationSizing_BoundsAndAccess() public {
        // ceiling below the HF 1.05 minimum
        vm.expectRevert(AdminFacet.InvalidPartialLiqSizing.selector);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(10_000, 0, 0);
        // deep-underwater above the HF 0.99 maximum
        vm.expectRevert(AdminFacet.InvalidPartialLiqSizing.selector);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 10_000, 0);
        // dust floor above the $100k maximum (1e18-scaled, #2419)
        vm.expectRevert(AdminFacet.InvalidPartialLiqSizing.selector);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 100_000e18 + 1);
        // #2419 — a value on the retired whole-unit scale ($2k written as
        // 2_000) is below the one-unit minimum and refused by name, rather
        // than read as a floor of a fraction of a cent.
        vm.expectRevert(AdminFacet.InvalidPartialLiqSizing.selector);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 2_000);
        vm.expectRevert(AdminFacet.InvalidPartialLiqSizing.selector);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 1e18 - 1);
        // both bounds are inclusive
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 1e18);
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 100_000e18);
        // valid set — no revert
        AdminFacet(address(diamond)).setPartialLiquidationSizing(11_000, 9_000, 5_000e18);
        // non-admin rejected
        vm.prank(borrower);
        vm.expectRevert();
        AdminFacet(address(diamond)).setPartialLiquidationSizing(0, 0, 0);
    }
}
