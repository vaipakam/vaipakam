// test/DefaultedFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestCollateralCut} from "./helpers/LibTestCollateralCut.sol";
import {LibTestLiquidationFormCut} from "./helpers/LibTestLiquidationFormCut.sol";
import {LibTestTermsCut} from "./helpers/LibTestTermsCut.sol";
import {LibTestAcceptTermsCut} from "./helpers/LibTestAcceptTermsCut.sol";
import {LibTestLoanOpenRecordCut} from "./helpers/LibTestLoanOpenRecordCut.sol"; // #3851
import {LibTestCadenceAdmissionCut} from "./helpers/LibTestCadenceAdmissionCut.sol"; // #4475
import {LibTestRateLinkCut} from "./helpers/LibTestRateLinkCut.sol";
import {LibTestClaimViewCut} from "./helpers/LibTestClaimViewCut.sol";
import {LibTestProtectedCut} from "./helpers/LibTestProtectedCut.sol";
import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {LibTestFallbackGate} from "./helpers/LibTestFallbackGate.sol";
import {TreasuryParkFacet} from "../src/facets/TreasuryParkFacet.sol";
import {WeirdERC20Mock} from "./mocks/WeirdERC20Mock.sol";
import {SettlementLegFacet} from "../src/facets/SettlementLegFacet.sol";
import {LibTestSettlementLeg} from "./helpers/LibTestSettlementLeg.sol";
import {LibTestVaultEndpoints} from "./helpers/LibTestVaultEndpoints.sol";
import {VaultOutflowTypes} from "../src/vault/VaultOutflowTypes.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {Test} from "forge-std/Test.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {console} from "forge-std/console.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {VPFIDiscountFacet} from "../src/facets/VPFIDiscountFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {FeeEntitlementFacet} from "../src/facets/FeeEntitlementFacet.sol";
import {OfferAcceptFeeFacet} from "../src/facets/OfferAcceptFeeFacet.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibGraceSchedule} from "../src/libraries/LibGraceSchedule.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {IERC4907} from "../src/interfaces/IERC4907.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {MisbehavingRentableNFT721} from "./mocks/MisbehavingRentableNFT721.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {IZeroExProxy} from "../src/interfaces/IZeroExProxy.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {LibOwedAtDefault} from "../src/libraries/LibOwedAtDefault.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
 // For mock ERC20
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
 // For mock NFT
import {IERC4907} from "../src/interfaces/IERC4907.sol";
 // For rentable NFT
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
 // For cutting
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC4907} from "../src/interfaces/IERC4907.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
 // For vault impl
import {ERC20Mock} from "../test/mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {FallbackCustodyFacet} from "../src/facets/FallbackCustodyFacet.sol";
import {SwapAttemptFacet} from "../src/facets/SwapAttemptFacet.sol";
import {LibFallback} from "../src/libraries/LibFallback.sol";
import {LibNumeraireValue} from "../src/libraries/LibNumeraireValue.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {InteractionRewardsFacet} from "../src/facets/InteractionRewardsFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {SaleFloorFacet} from "../src/facets/SaleFloorFacet.sol";
import {TreasuryFeeFacet} from "../src/facets/TreasuryFeeFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {OfferBookFacet} from "../src/facets/OfferBookFacet.sol";
import {TestOfferFloor} from "./helpers/TestOfferFloor.sol";
import {HelperTest} from "./HelperTest.sol";
import {defaultAdapterCalls, emptyAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {IERC4907} from "../src/interfaces/IERC4907.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {IZeroExProxy} from "../src/interfaces/IZeroExProxy.sol";
import {console} from "forge-std/console.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {EncumbranceMutateFacet} from "../src/facets/EncumbranceMutateFacet.sol";
import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ZeroExProxyMock} from "./mocks/ZeroExProxyMock.sol";
import {MockZeroExLegacyAdapter} from "./mocks/MockZeroExLegacyAdapter.sol";
import {MockRentableNFT721} from "./mocks/MockRentableNFT721.sol";
import {ClaimPartsFacet} from "../src/facets/ClaimPartsFacet.sol";
import {ClaimPart, ClaimPartView} from "../src/interfaces/IClaimPartsHost.sol";
import {MockVaultWithdraw} from "./helpers/MockVaultWithdraw.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {VPFIDiscountAccumulatorFacet} from "../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {defaultQuote, liquidationQuote, forcedSalePlan} from "./helpers/ForcedSaleQuote.sol";
import {LibTestForcedSalePreview} from "./helpers/LibTestForcedSalePreview.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

contract DefaultedFacetTest is Test {
    VaipakamDiamond diamond;
    address owner;
    address lender; // User1
    address borrower; // User2
    uint256 borrowerPk;
    /// @dev Lets one test open a loan whose offer allows partial repayment.
    bool internal _allowPartialRepay;
    address mockERC20; // Liquid asset
    address mockCollateralERC20; // Distinct liquid asset for collateral (SelfCollateralizedOffer invariant)
    address mockIlliquidERC20; // Illiquid asset
    address mockNft721; // Rentable NFT
    address mockZeroExProxy;
    uint256 constant KYC_THRESHOLD_USD = 2000 * 1e18;
    uint256 constant BASIS_POINTS = 10000;
    uint256 constant RENTAL_BUFFER_BPS = 500;
    uint256 constant MIN_HEALTH_FACTOR = 150 * 1e16; // 1.5 scaled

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
            abi.encodeWithSelector(OracleFacet.checkLiquidityOnActiveNetwork.selector, asset),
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

    // Vault impl
    VaipakamVaultImplementation vaultImpl;

    function setUp() public {
        owner = address(this);
        lender = makeAddr("lender");
        (borrower, borrowerPk) = makeAddrAndKey("borrower");

        // Deploy mocks
        mockERC20 = address(new ERC20Mock("MockLiquid", "MLQ", 18));
        mockCollateralERC20 = address(new ERC20Mock("MockCollateral", "MCK", 18));
        mockIlliquidERC20 = address(new ERC20Mock("MockIlliquid", "MIL", 18));
        mockNft721 = address(new MockRentableNFT721());
        mockZeroExProxy = address(new ZeroExProxyMock());
        address allowanceTarget = mockZeroExProxy; //makeAddr("allowanceTarget"); // Mock for tests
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
        ERC20Mock(mockCollateralERC20).mint(address(mockZeroExProxy), 1000000 ether);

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
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](31);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(offerCreateFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferCreateFacetSelectors() // .getOfferCreateFacetSelectors()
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
        // #407 PR 4 (T-407-B, 2026-06-12) — encumbrance mutate facet,
        // required so the loan-lifecycle terminals' cross-facet
        // release call resolves on this minimal diamond cut.
        cuts[17] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(EncumbranceMutateFacet).name),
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

        // #1955 — the recovery/refinance paths resolve the lender yield-fee

        // discount through `VPFIDiscountFacet` (host-routed). Production cuts

        // it; without it a Full-STAMPED loan reverts `FunctionDoesNotExist`

        // here, so this suite could not exercise a stamped settlement at all.

        cuts[20] = IDiamondCut.FacetCut({

            facetAddress: ArtifactDeploy.deploy(type(VPFIDiscountFacet).name),

            action: IDiamondCut.FacetCutAction.Add,

            functionSelectors: helperTest.getVPFIDiscountFacetSelectors()

        });


        // #1566 S2a - RiskFacet, DefaultedFacet and ClaimFacet reach the
        // fallback custody flows (entry, retry swap, in-kind distribution)
        // through a Diamond self-call into FallbackCustodyFacet, the one host
        // of those flows. A hand-built Diamond that cuts any of the three must
        // cut this host too, or a failed-swap liquidation or default and the
        // fallback claim revert FunctionDoesNotExist at that self-call.
        cuts[21] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FallbackCustodyFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFallbackCustodyFacetSelectors()
        });
        // #2472 - every failover seller (Risk, Defaulted, RepayPeriodic,
        // Treasury, SwapToRepay, FallbackCustody) runs each swap attempt by a
        // self-call into SwapAttemptFacet. A hand-built Diamond that cuts any
        // of them must cut this host too, or every attempt is refused
        // SwapAttemptHostMissing.
        cuts[22] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SwapAttemptFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSwapAttemptFacetSelectors()
        });
        // #2440 - every fee-charging facet (Repay, Preclose, Refinance,
        // EarlyWithdrawal, Defaulted, RepayPeriodic, OfferAcceptFee) moves a
        // fee into the treasury by a self-call into TreasuryFeeFacet. A
        // hand-built Diamond that cuts any of them must cut this host too, or
        // the fee reverts FunctionDoesNotExist at that self-call.
        cuts[23] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(TreasuryFeeFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getTreasuryFeeFacetSelectors()
        });
        // #2419 - RiskFacet (LTV / HF) and the offer facets value every amount
        // through NumeraireValueFacet by self-call, so a hand-built Diamond
        // that cuts any of them must cut this host too.
        cuts[24] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(NumeraireValueFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getNumeraireValueFacetSelectors()
        });
        // #3009 - offer creation and mutation admit a periodic-interest
        // cadence through a self-call to OfferPreviewFacet's one copy of the
        // rule, so a hand-built Diamond that cuts OfferCreateFacet must cut it.
        cuts[26] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OfferPreviewFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferPreviewFacetSelectors()
        });
        // #3242 — every creation enters the book through OfferBookFacet.
        cuts[27] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OfferBookFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferBookFacetSelectors()
        });
        // #2795 / #2796 - every forced sale (the periodic settlement, the HF
        // liquidation and the time-based default) runs through a self-call
        // into ForcedSaleFacet, so a hand-built Diamond that cuts any seller
        // must cut this host too.
        cuts[25] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ForcedSaleFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getForcedSaleFacetSelectors()
        });
        // #3359 - both forced sellers read their slippage floor through a
        // self-call into SaleFloorFacet.
        cuts[28] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SaleFloorFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSaleFloorFacetSelectors()
        });

        // #3360 - every ERC-20 accept stamps the loan's fee-entitlement record
        // (its loan-side reward cap) through a self-call to FeeEntitlementFacet.
        cuts[29] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FeeEntitlementFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFeeEntitlementFacetSelectors()
        });
        // #3562 — every lender token's holder is recorded by the accumulator
        // facet, so a Diamond that mints position NFTs must route it.
        cuts[30] = IDiamondCut.FacetCut({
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
        cuts = LibTestClaimViewCut.withClaimView(cuts); // the claim reads
        IDiamondCut(address(diamond)).diamondCut(LibTestProtectedCut.withProtected(cuts), address(0), "");
        LibTestSettlementLeg.install(address(diamond)); // #3669
        LibTestForcedSalePreview.install(address(diamond));
        // #3242 — wei-sized offers below the $10 floor; see {TestOfferFloor}.
        TestOfferFloor.lower(address(diamond));
        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();

        // Init vault factory with impl
        vm.prank(owner);
        LibTestVaultBeacon.install(address(diamond), address(this));
        // An NFT an owner sends to its vault is booked by the depository.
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
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOracleLiquidity(mockNft721, LibVaipakam.LiquidityStatus.Illiquid);
        mockOracleLiquidity(
            mockIlliquidERC20,
            LibVaipakam.LiquidityStatus.Illiquid
        );
        mockOraclePrice(mockERC20, 1e8, 8); // $1 price, 8 decimals
        mockOraclePrice(mockCollateralERC20, 1e8, 8); // $1 price, 8 decimals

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
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier2);
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(borrower, LibVaipakam.KYCTier.Tier2);
        // Give the diamond itself and the test contract Tier2 KYC.
        // Needed because internal cross-facet liquidation calls set msg.sender = diamond,
        // and the test contract (address(this)) acts as liquidator in direct calls.
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(address(diamond), LibVaipakam.KYCTier.Tier2);
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(address(this), LibVaipakam.KYCTier.Tier2);

        // Mock RiskFacet for HF and LTV
        // For successful: HF 2e18 (2.0), LTV 6666 (66.66% for 1000/1500)
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(2e18)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector),
            abi.encode(6666)
        );

        // Set loanInitMaxLtvBps in risk params (assume owner sets)
        // For mockERC20 collateral: loanInitMaxLtvBps 8000 (80%)
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(mockERC20, 8000);
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(mockCollateralERC20, 8000);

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
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(1e8, 8) // $1, 8 decimals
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
                mockIlliquidERC20
            ),
            abi.encode(1e8, 8) // Even if illiquid, for calc
        );
        // Mock price for NFT principal asset (needed for KYC USD check in triggerDefault)
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockNft721
            ),
            abi.encode(1e8, 8) // $1, 8 decimals
        );
        // Mock decimals() on NFT address (triggerDefault calls IERC20Metadata.decimals on principalAsset)
        vm.mockCall(
            mockNft721,
            abi.encodeWithSelector(IERC20Metadata.decimals.selector),
            abi.encode(uint8(18))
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

    // // Helper to get selectors
    // function getSelectors(
    //     address facet
    // ) internal view returns (bytes4[] memory selectors) {
    //     // Use loupe or manual; for simplicity, assume implemented or use vm.getCode
    //     // Placeholder: Return empty or specific; in practice, use DiamondLoupe post-cut
    //     selectors = new bytes4[](0); // Adjust as needed for actual cut
    // }

    // Helper to create a lender offer and accept to start a loan
    function createAndAcceptOffer(
        address lendingAsset,
        address collateralAsset,
        LibVaipakam.AssetType assetType,
        uint256 amount,
        uint256 collateralAmount,
        uint256 durationDays,
        uint256 tokenId,
        uint256 quantity
    ) internal returns (uint256 loanId) {
        // #2949 — a rental carries no collateral, so a rental caller's
        // collateral arguments are not sent.
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: lendingAsset,
                amount: amount,
                interestRateBps: 500,
                collateralAsset: assetType == LibVaipakam.AssetType.ERC20 ? collateralAsset : address(0),
                // #998 S15: liquid-both-legs ERC-20 lender offers must post
                // collateral >= ~1.765x the lending amount (amount * 1.5 / 0.85)
                // to clear the create-time floor (LibOfferBounds). Callers that
                // used 1500 ether against 1000 ether lending were bumped to 2000.
                collateralAmount: assetType == LibVaipakam.AssetType.ERC20 ? collateralAmount : 0,
                durationDays: durationDays,
                assetType: assetType,
                tokenId: tokenId,
                quantity: quantity,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: _allowPartialRepay,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: amount,
                interestRateBpsMax: 500,
                collateralAmountMax: assetType == LibVaipakam.AssetType.ERC20 ? collateralAmount : 0,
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

        // Assume loanId = 1 (first loan)
        loanId = 1; // Adjust if multiple
    }

    function testTriggerLiquidationLiquidCollateral() public {
        // Create loan with liquid collateral
        uint256 loanId = createAndAcceptOffer(
            mockERC20,
            mockCollateralERC20,
            LibVaipakam.AssetType.ERC20,
            1000 ether,
            2000 ether, // #998 S15: was 1500 (below ~1764 create floor)
            30,
            0,
            0
        );

        // Warp past grace
        uint256 endTime = block.timestamp + 30 days;
        uint256 grace = LibGraceSchedule.period(30, 0);
        vm.warp(endTime + grace + 1);

        // E.g., mock lower collateral price to make HF < 1e18
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20 /* collateral */
            ),
            abi.encode(5e7, 8) // $0.5, making collateralValue lower
        );
        // Mock HF < 1 so triggerLiquidation succeeds (RiskFacet now always requires HF < 1)
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(0.5e18))
        );
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(
            loanId
        );

        // #2796 — the sale offers the plan's amount. At $0.5 the whole
        // collateral cannot cover the debt plus charges, so the plan sells all
        // of it. ZeroExProxyMock rate is 11/10 → proceeds = sold * 11 / 10.
        ForcedSaleFacet.ForcedSalePlan memory plan = forcedSalePlan(
            address(diamond), loanId, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation
        );
        uint256 sellQuote = plan.sell;
        uint256 expectedProceeds = (sellQuote * 11) / 10;
        assertGe(expectedProceeds, plan.debt, "fixture: proceeds still cover the debt");

        vm.expectEmit(true, true, false, true);
        emit RiskFacet.HFLiquidationTriggered(
            loanId,
            address(this), // msg.sender,
            expectedProceeds
        );
        RiskFacet(address(diamond)).triggerLiquidation(loanId, sellQuote, defaultAdapterCalls());

        // Assert loan status Defaulted
        loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));

        // Assert proceeds distributed: liqBonus to liquidator, debt to lender, surplus to borrower.
        // The mock swap delivers above the oracle value (zero realized
        // slippage), so the dynamic incentive clamps to the 3% README cap,
        // taken on the debt since #2796 (the proceeds cover it here).
        uint256 incentiveBps = LibVaipakam.MAX_LIQUIDATOR_INCENTIVE_BPS;
        uint256 bonus = (plan.debt * incentiveBps) / BASIS_POINTS;
        // Bonus sent directly to liquidator (msg.sender = address(this))
        assertEq(IERC20(loan.principalAsset).balanceOf(address(this)), bonus);
        // Verify lender claim recorded correctly (includes treasury fee deduction)
        // The contract computes: currentBorrowBalance (accrued interest through present)
        // + late fees + treasury fee on (interest + late fees).
        (address claimAsset, uint256 claimAmount, bool claimed) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertEq(claimAsset, loan.principalAsset);
        assertFalse(claimed);

        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(loan.lender);
        // Lender vault balance should match the recorded claim amount
        assertEq(IERC20(loan.principalAsset).balanceOf(lenderVault), claimAmount);
        // Verify lender got at least principal (shouldn't lose principal when proceeds cover it)
        assertTrue(claimAmount >= loan.principal, "Lender should get at least principal back");
    }

    /// @dev #2796 — the default's sale plan exists exactly when the default
    ///      sells ({LibDefaultRoute}): for an in-kind move or a default refused for
    ///      want of consent the preview returns the all-zero plan,
    ///      read here without a try/catch so a revert fails the test.
    function _assertNoDefaultSalePlan(uint256 loanId) internal view {
        ForcedSaleFacet.ForcedSalePlan memory plan =
            forcedSalePlan(address(diamond), loanId, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        assertEq(plan.debt, 0, "no-sale default: plan debt");
        assertEq(plan.sell, 0, "no-sale default: plan sell");
        assertEq(plan.maxSell, 0, "no-sale default: plan maxSell");
    }

    function testTriggerDefaultLiquidCollateral() public {
        // Create loan with liquid collateral
        uint256 loanId = createAndAcceptOffer(
            mockERC20,
            mockCollateralERC20,
            LibVaipakam.AssetType.ERC20,
            1000 ether,
            2000 ether, // #998 S15: was 1500 (below ~1764 create floor)
            30,
            0,
            0
        );

        // Warp past grace
        uint256 endTime = block.timestamp + 30 days;
        uint256 grace = LibGraceSchedule.period(30, 0);
        vm.warp(endTime + grace + 1);

        // E.g., mock lower collateral price to make HF < 1e18
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20 /* collateral */
            ),
            abi.encode(5e7, 8) // $0.5, making collateralValue lower
        );
        // Mock HF < 1 so triggerLiquidation succeeds (RiskFacet now always requires HF < 1)
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(0.5e18))
        );

        // Ensure diamond has principal balance to cover proceeds transfer (mock proceeds flow)
        deal(mockERC20, address(diamond), 3000 ether);
        deal(mockCollateralERC20, address(diamond), 3000 ether);

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.prank(lender);
        vm.expectEmit(true, false, false, true);
        emit DefaultedFacet.LoanDefaulted(loanId, true, LibVaipakam.LoanStatus.Defaulted); // riskAndTermsConsentFromBoth = true
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(
            loanId
        );
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    /// @dev #1955 — drive ONE liquid ERC-20 default to completion on an existing
    ///      loan, optionally stamping the lender `Full` first, and return what
    ///      the treasury took and what the lender's vault received.
    ///
    ///      The warp and the mocks live IN HERE, not in the caller: the caller
    ///      replays this from a state snapshot, and `vm.revertToState` undoes
    ///      chain state (the warp) but NOT mocked calls. Setting the HF mock
    ///      before the loan exists would also block its creation.
    function _defaultAndMeasure(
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

        // The resolver must key on the CURRENT position-NFT holder. The `Full`
        // stamp above is LOAN-scoped and identical for every address, so it
        // cannot distinguish the holder from `loan.lender` — swapping
        // `DefaultedFacet`'s `ownerOf(loan.lenderTokenId)` for the stored field
        // would leave every balance assertion green (Codex #1957 r7 P2).
        // Asserting the host call's settling-lender argument pins the key, and
        // only works because the caller TRANSFERRED the position: with the two
        // addresses equal an argument matcher cannot tell them apart.
        if (stampFull) {
            vm.expectCall(
                address(diamond),
                abi.encodeWithSelector(
                    VPFIDiscountFacet.resolveLenderYieldFeeFor.selector,
                    loanId,
                    LibTestPositionNFT.core(address(diamond)).ownerOf(ln.lenderTokenId)
                )
            );
        }

        vm.warp(uint256(ln.startTime) + uint256(ln.durationDays) * 1 days
            + LibGraceSchedule.period(ln.durationDays, 0) + 1);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector, mockCollateralERC20
            ),
            abi.encode(5e7, 8)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(0.5e18))
        );
        deal(mockERC20, address(diamond), 3000 ether);
        deal(mockCollateralERC20, address(diamond), 3000 ether);

        address lv = VaultFactoryFacet(address(diamond)).getUserVaultAddress(ln.lender);
        uint256 tBefore = IERC20(mockERC20).balanceOf(treasuryEoa);
        uint256 lBefore = lv == address(0) ? 0 : IERC20(mockERC20).balanceOf(lv);

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.prank(lender);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        lv = VaultFactoryFacet(address(diamond)).getUserVaultAddress(ln.lender);
        toTreasury = IERC20(mockERC20).balanceOf(treasuryEoa) - tBefore;
        toLender = IERC20(mockERC20).balanceOf(lv) - lBefore;
    }

    /// @notice #1955 — a Full-stamped lender keeps the `+10%` on the interest a
    ///         TIME-BASED DEFAULT recovers. `DefaultedFacet.triggerDefault` is
    ///         one of the five recovery entry points #1383 swept; this covers
    ///         its ERC-20 leg.
    ///
    /// @dev    Treasury is pointed at an EOA first — this suite points it at the
    ///         DIAMOND (`setUp`), where the fee is invisible in a balance diff
    ///         because the diamond holds the collateral and the swap proceeds at
    ///         the same time.
    ///
    ///         Value conservation rather than an absolute: the treasury transfer
    ///         bundles the handling fee, which the discount never touches and
    ///         which cannot be zeroed (a 0 falls back to the default).
    function test_1955_timeDefault_lenderFull_shiftsInterestFeeToLender() public {
        address treasuryEoa = makeAddr("treasuryEoaFor1955Default");
        LibTestVaultBeacon.setTreasury(address(diamond), treasuryEoa);

        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0
        );

        // Make the stored lender and the position HOLDER diverge, which is the
        // only state in which keying the resolver on `ownerOf` differs
        // observably from keying it on `loan.lender`.
        //
        // A plain transfer does NOT achieve this: `markDefaulted` runs
        // `LibConsolidation.consolidateToHolder(..., Ctx.Tier2CloseOut)` first,
        // which re-points `loan.lender` AT the new holder — after which the two
        // are equal and the mutation is undetectable. (Verified: with a bare
        // transfer this test passed against `ownerOf -> loan.lender`.)
        //
        // The divergence needs consolidation to SKIP. At Tier-2 a SANCTIONED
        // current holder returns `Result.Skipped` — skip-not-block, so the
        // close-out still completes while `loan.lender` stays stale. That is
        // exactly the case the `ownerOf` keying at DefaultedFacet:497 exists for.
        LibVaipakam.Loan memory l0 = LoanFacet(address(diamond)).getLoanDetails(loanId);
        address dHolder = makeAddr("defaultHolder1955");
        LibTestPositionNFT.waitOutCooldown(address(diamond), l0.lenderTokenId);
        vm.prank(l0.lender);
        LibTestPositionNFT.core(address(diamond)).transferFrom(
            l0.lender, dHolder, l0.lenderTokenId
        );
        MockSanctionsList dSanc = new MockSanctionsList();
        dSanc.setFlagged(dHolder, true);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(dSanc));

        uint256 snap = vm.snapshotState();
        (uint256 baseTreasury, uint256 baseLender) =
            _defaultAndMeasure(loanId, treasuryEoa, false);
        vm.revertToState(snap);
        (uint256 fullTreasury, uint256 fullLender) =
            _defaultAndMeasure(loanId, treasuryEoa, true);

        assertGt(baseTreasury, 0, "reference run paid a treasury cut");
        assertLt(fullTreasury, baseTreasury, "Full stamp reduced the treasury cut");
        assertEq(
            baseTreasury - fullTreasury,
            fullLender - baseLender,
            "every wei the treasury gave up reached the lender"
        );
        vm.clearMockedCalls();
    }

    // ─── #998 S10 (#1006) — fail-closed frozen-claimant end-to-end ─────────────

    /// @dev Full close-out proof: a default whose CURRENT lender-position holder
    ///      is sanctions-flagged records the fail-closed frozen-claimant marker
    ///      (park threading), the parked proceeds then STAY frozen through an
    ///      oracle outage (fail-closed release), and only a real de-list releases
    ///      them + clears the marker.
    function testS10_defaultFreezesLenderProceeds_untilDelist() public {
        uint256 loanId = createAndAcceptOffer(
            mockERC20,
            mockCollateralERC20,
            LibVaipakam.AssetType.ERC20,
            1000 ether,
            2000 ether,
            30,
            0,
            0
        );

        // The stored lender still holds the lender position NFT (no transfer):
        // that current holder is the intended claimant the marker keys on.
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(
            LibTestPositionNFT.core(address(diamond)).ownerOf(loan.lenderTokenId),
            lender,
            "lender holds the position NFT"
        );

        // Install the oracle and flag the current holder BEFORE the close-out so
        // the park records an affirmative freeze.
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(lender, true);

        // Drive a real default (liquid-collateral path — same mocks as
        // testTriggerDefaultLiquidCollateral). A flagged lender never
        // holds back a default someone else sends.
        uint256 endTime = block.timestamp + 30 days;
        vm.warp(endTime + LibGraceSchedule.period(30, 0) + 1);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            abi.encode(5e7, 8)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(0.5e18))
        );
        deal(mockERC20, address(diamond), 3000 ether);
        deal(mockCollateralERC20, address(diamond), 3000 ether);

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.prank(makeAddr("cleanCaller"));
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // (1) Park threading: the marker recorded the flagged current holder.
        assertEq(
            TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(loanId, true),
            lender,
            "default park recorded the frozen lender claimant"
        );

        // (1b) #1123 registry population — the same authoritative flag that set
        //      the per-loan marker also registered the holder in the
        //      confirmed-flagged registry, so the fail-closed MOVEMENT gate can bar
        //      them from shuffling a still-open position during a later outage.
        assertTrue(
            ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(lender),
            "default park registered the flagged holder in the #1123 registry"
        );

        // (2) Fail-closed release: during an oracle outage the confirmed freeze
        //     does NOT lift — the lender's own claim reverts fail-closed.
        m.setRevertOnRead(true);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender));
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        // (3) De-list (oracle recovers, holder cleared) → the real release
        //     succeeds and clears the marker.
        m.setRevertOnRead(false);
        m.setFlagged(lender, false);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(
            TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(loanId, true),
            address(0),
            "clean release cleared the frozen-claimant marker"
        );
    }

    /// @dev Regression guard: an ordinary default whose holder is NOT flagged
    ///      records NO marker, so the claim stays fail-open (an oracle blip can
    ///      never brick an honest claimant).
    function testS10_defaultWithCleanHolder_recordsNoMarker() public {
        uint256 loanId = createAndAcceptOffer(
            mockERC20,
            mockCollateralERC20,
            LibVaipakam.AssetType.ERC20,
            1000 ether,
            2000 ether,
            30,
            0,
            0
        );
        // Oracle installed, but the holder is clean.
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));

        uint256 endTime = block.timestamp + 30 days;
        vm.warp(endTime + LibGraceSchedule.period(30, 0) + 1);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            abi.encode(5e7, 8)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(0.5e18))
        );
        deal(mockERC20, address(diamond), 3000 ether);
        deal(mockCollateralERC20, address(diamond), 3000 ether);

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.prank(lender);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        assertEq(
            TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(loanId, true),
            address(0),
            "clean-holder default records no frozen marker"
        );
    }

    /// @dev Codex #1122-rework r1 P1 (central fix): a holder PREVIOUSLY confirmed
    ///      flagged (in the #1123 registry) must still be FROZEN when the close-out
    ///      lands during an oracle OUTAGE. Bare fail-open `isSanctionedAddress`
    ///      would skip the marker in that window, and the ordinary claim screen is
    ///      fail-open too — so the confirmed-flagged holder could take the payout.
    ///      `mustFreezeParty` is fail-closed on the prior confirmation.
    function testS10_defaultDuringOutage_registeredHolder_stillFreezes() public {
        uint256 loanId = createAndAcceptOffer(
            mockERC20,
            mockCollateralERC20,
            LibVaipakam.AssetType.ERC20,
            1000 ether,
            2000 ether,
            30,
            0,
            0
        );

        // Confirm + register the lender-position holder while the oracle is UP.
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(lender, true);
        ProfileFacet(address(diamond)).refreshSanctionsFlag(lender);
        assertTrue(ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(lender));

        uint256 endTime = block.timestamp + 30 days;
        vm.warp(endTime + LibGraceSchedule.period(30, 0) + 1);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            abi.encode(5e7, 8)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(0.5e18))
        );
        deal(mockERC20, address(diamond), 3000 ether);
        deal(mockCollateralERC20, address(diamond), 3000 ether);

        // Oracle goes DOWN before the close-out. `isSanctionedAddress` now fails
        // open, but the holder is in the registry → `mustFreezeParty` freezes.
        m.setRevertOnRead(true);

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.prank(makeAddr("cleanCaller"));
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Marker recorded despite the outage (the load-bearing assertion).
        assertEq(
            TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(loanId, true),
            lender,
            "outage close-out of a registered holder still records the frozen marker"
        );
        // And the claim stays fail-closed while the oracle is down.
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender));
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    /// @dev Codex #1122-rework r2 P2 (self-heal): a close-out that reads the holder
    ///      authoritatively CLEAN must clear a stale `sanctionsConfirmedFlagged`
    ///      registry bit — so a de-listed wallet isn't left wrongly blocked from
    ///      moving another open position during a later outage — AND records no
    ///      frozen marker.
    function testS10_cleanCloseOut_selfHealsStaleRegistry() public {
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0
        );

        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        // Confirm + register the holder, then de-list them (all oracle-up).
        m.setFlagged(lender, true);
        ProfileFacet(address(diamond)).refreshSanctionsFlag(lender);
        assertTrue(ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(lender));
        m.setFlagged(lender, false); // authoritatively de-listed

        uint256 endTime = block.timestamp + 30 days;
        vm.warp(endTime + LibGraceSchedule.period(30, 0) + 1);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            abi.encode(5e7, 8)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(0.5e18))
        );
        deal(mockERC20, address(diamond), 3000 ether);
        deal(mockCollateralERC20, address(diamond), 3000 ether);

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.prank(lender);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Self-heal: the clean read cleared the stale registry bit + no marker.
        assertFalse(
            ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(lender),
            "clean close-out self-healed the stale registry entry"
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(loanId, true),
            address(0),
            "de-listed holder records no frozen marker"
        );
    }

    /// @dev Finding-1 fix: a FAILED liquidation (FallbackPending) whose lender
    ///      holder is flagged records the fail-closed marker at fallback ENTRY
    ///      (oracle up on the HF/grace-gated path), so the lender's later fallback
    ///      claim — distributed inside a claim that can run during an outage — is
    ///      still blocked fail-closed. Without the entry marker this path was
    ///      fail-open (the distribution-time screen no-ops during an outage).
    function testS10_fallbackEntryFreezesLenderProceeds_duringOutage() public {
        uint256 loanId = createAndAcceptOffer(
            mockERC20,
            mockCollateralERC20,
            LibVaipakam.AssetType.ERC20,
            1000 ether,
            2000 ether,
            30,
            0,
            0
        );

        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(lender, true); // current lender-position holder, oracle up

        vm.warp(block.timestamp + 33 days + 3);
        // Force the swap to revert so triggerDefault falls to the
        // _fullCollateralTransferFallback entry (FallbackPending).
        vm.mockCallRevert(
            address(ZeroExProxyMock(mockZeroExProxy)),
            abi.encodeWithSelector(IZeroExProxy.swap.selector),
            "swap failed"
        );
        // #1566 S2b: the REAL producer runs -- no mocked vault withdraw and no
        // Diamond funding, since the entry returns the collateral to the
        // borrower's vault in the same transaction and keeps nothing.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            ""
        );
        uint256 diamondCol0 = IERC20(mockCollateralERC20).balanceOf(address(diamond));

        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.prank(makeAddr("cleanCaller"));
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(
            uint8(loan.status),
            uint8(LibVaipakam.LoanStatus.FallbackPending),
            "loan entered FallbackPending"
        );
        _assertVaultHeldFallbackEntry(loanId, diamondCol0);
        // The entry recorded the flagged lender holder as the frozen claimant.
        assertEq(
            TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(loanId, true),
            lender,
            "fallback entry recorded the frozen lender claimant"
        );

        // During an oracle outage the lender's fallback claim is blocked
        // fail-closed at the release gate (before any distribution runs).
        m.setRevertOnRead(true);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender));
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        vm.clearMockedCalls();
    }

    /// @dev #1566 S2b fixture-live check for a REAL fallback entry: the
    ///      custody row is the whole collateral, nothing reads as Diamond-held,
    ///      and the Diamond's collateral balance is what it was before the
    ///      entry (the producer returned the collateral to the borrower's vault
    ///      in the same transaction).
    function _assertVaultHeldFallbackEntry(uint256 loanId, uint256 diamondCol0) internal view {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        (uint256 row, uint256 legacy) = FallbackCustodyFacet(address(diamond)).getFallbackCustody(loanId);
        assertEq(row, l.collateralAmount, "the collateral is the borrower's vault-held custody row");
        assertEq(legacy, 0, "nothing reads as Diamond-held");
        assertEq(
            IERC20(mockCollateralERC20).balanceOf(address(diamond)),
            diamondCol0,
            "the entry left nothing in the Diamond"
        );
    }

    function testTriggerDefaultIlliquidCollateral() public {
        // Mock principal as illiquid so both assets match (avoids MixedCollateralNotAllowed)
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        // Create loan with illiquid collateral
        uint256 loanId = createAndAcceptOffer(
            mockERC20,
            mockIlliquidERC20,
            LibVaipakam.AssetType.ERC20,
            1000 ether,
            1500 ether,
            30,
            0,
            0
        );
        // Restore mockERC20 to liquid after loan creation
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);

        // Warp past grace
        uint256 endTime = block.timestamp + 30 days;
        uint256 grace = LibGraceSchedule.period(30, 0);
        vm.warp(endTime + grace + 1);

        // #2796 — a default that takes no sale publishes no sale plan (and
        // needs no price to say so), so the quote is 0 and the try-list unread.
        _assertNoDefaultSalePlan(loanId);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.prank(lender);
        vm.expectEmit(true, false, false, true);
        emit DefaultedFacet.LoanDefaulted(loanId, true, LibVaipakam.LoanStatus.Defaulted); // riskAndTermsConsentFromBoth = true
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Claim model: collateral stays in borrower's vault; lender claim is recorded
        (address claimAsset, uint256 claimAmount, bool claimed) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertEq(claimAsset, mockIlliquidERC20);
        assertEq(claimAmount, 1500 ether);
        assertFalse(claimed);

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(
            loanId
        );
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    /// @dev #3318 Codex r6 — the holder lock never blocks a forced close: a
    ///      default CLOSES the position (it hands nothing to a new party), so
    ///      it settles with both holders locked.
    function test_r6_defaultSettlesWithBothHoldersLocked() public {
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockIlliquidERC20, LibVaipakam.AssetType.ERC20, 1000 ether, 1500 ether, 30, 0, 0
        );
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        vm.prank(lender);
        LibTestPositionNFT.core(address(diamond)).lock();
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();

        vm.warp(block.timestamp + 30 days + LibGraceSchedule.period(30, 0) + 1);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.prank(lender);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "the default settles despite both holder locks"
        );
    }

    function testTriggerDefaultNFTRental() public {
        // Create NFT rental loan
        uint256 loanId = createAndAcceptOffer(
            mockNft721,
            mockERC20,
            LibVaipakam.AssetType.ERC721,
            10 ether, // Rental fee
            1500 ether, // Collateral (ERC20)
            30,
            1, // tokenId
            1
        );

        // Warp past grace
        uint256 endTime = block.timestamp + 30 days;
        uint256 grace = LibGraceSchedule.period(30, 0);
        vm.warp(endTime + grace + 1);

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.prank(lender);
        vm.expectEmit(true, false, false, true);
        emit DefaultedFacet.LoanDefaulted(loanId, true, LibVaipakam.LoanStatus.Defaulted); // riskAndTermsConsentFromBoth = true
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Check NFT user reset
        assertEq(IERC4907(mockNft721).userOf(1), address(0));

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(
            loanId
        );
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    // function testTriggerDefaultRevertsIfNotLender() public {
    //     uint256 loanId = createAndAcceptOffer(
    //         mockERC20,
    //         mockERC20,
    //         LibVaipakam.AssetType.ERC20,
    //         1000 ether,
    //         1500 ether,
    //         30,
    //         0,
    //         0
    //     );

    //     // Warp past grace
    //     vm.warp(block.timestamp + 33 days + 1);

    //     vm.prank(borrower); // Not lender
    //     vm.expectRevert(IVaipakamErrors.NotLender.selector);
    //     DefaultedFacet(address(diamond)).triggerDefault(loanId, defaultAdapterCalls());
    // }

    function testTriggerDefaultRevertsIfNotDefaultedYet() public {
        uint256 loanId = createAndAcceptOffer(
            mockERC20,
            mockCollateralERC20,
            LibVaipakam.AssetType.ERC20,
            1000 ether,
            2000 ether, // #998 S15: was 1500 (below ~1764 create floor)
            30,
            0,
            0
        );

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.prank(lender);
        vm.expectRevert(DefaultedFacet.NotDefaultedYet.selector);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
    }

    function testTriggerDefaultRequiresKYCForHighValue() public {
        // README §16 Phase 1 default is pass-through; flip enforcement on
        // so the tiered-KYC revert path is exercised.
        AdminFacet(address(diamond)).setKYCEnforcement(true);
        // Create high-value loan (>2k USD, assume $1 price -> 3000 ether > 2k)
        uint256 loanId = createAndAcceptOffer(
            mockERC20,
            mockCollateralERC20,
            LibVaipakam.AssetType.ERC20,
            3000 ether,
            6000 ether, // #998 S15: was 4500 (below ~5294 floor for 3000 lending)
            30,
            0,
            0
        );

        // Warp past grace
        vm.warp(block.timestamp + 31 days + 1);
        // Downgrade lender KYC to Tier0 (no KYC) — loan principal > $1k triggers KYC check
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier0);

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.KYCRequired.selector);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
    }

    /// @dev #2083 — the view reports the same verdict the default applies:
    ///      admitted while enforcement is off, refused with `KYCRequired()`'s
    ///      exact revert data once it is on and the lender falls short of the
    ///      tier, and admitted again when the lender's tier covers the value.
    /// @dev #2083 — the default values the loan by the KYC thresholds' own
    ///      rule, principal PLUS collateral: a principal under the tier-0 line
    ///      whose collateral takes the total over it is refused for a tier-0
    ///      lender, as the accept that opened it would have been.
    function testDefaultKycAdmissionCountsCollateral() public {
        uint256 loanId = createAndAcceptOffer(
            mockERC20,
            mockCollateralERC20,
            LibVaipakam.AssetType.ERC20,
            600 ether,
            1200 ether,
            30,
            0,
            0
        );
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier0);
        AdminFacet(address(diamond)).setKYCEnforcement(true);

        (bool admitted, bytes memory refusal) =
            DefaultedFacet(address(diamond)).defaultKycAdmission(loanId);
        assertFalse(admitted, "principal + collateral over tier 0: refused");
        assertEq(refusal, abi.encodeWithSelector(IVaipakamErrors.KYCRequired.selector));

        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier1);
        (admitted,) = DefaultedFacet(address(diamond)).defaultKycAdmission(loanId);
        assertTrue(admitted, "tier 1 covers the total: admitted");
    }

    function testDefaultKycAdmissionMatchesTriggerDefault() public {
        uint256 loanId = createAndAcceptOffer(
            mockERC20,
            mockCollateralERC20,
            LibVaipakam.AssetType.ERC20,
            3000 ether,
            6000 ether,
            30,
            0,
            0
        );
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier0);

        (bool admitted, bytes memory refusal) =
            DefaultedFacet(address(diamond)).defaultKycAdmission(loanId);
        assertTrue(admitted, "enforcement off: admitted");
        assertEq(refusal.length, 0);

        AdminFacet(address(diamond)).setKYCEnforcement(true);
        (admitted, refusal) = DefaultedFacet(address(diamond)).defaultKycAdmission(loanId);
        assertFalse(admitted, "lender below tier: refused");
        assertEq(refusal, abi.encodeWithSelector(IVaipakamErrors.KYCRequired.selector));

        vm.warp(block.timestamp + 31 days + 1);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectRevert(refusal);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier2);
        (admitted, refusal) = DefaultedFacet(address(diamond)).defaultKycAdmission(loanId);
        assertTrue(admitted, "lender tier covers the value: admitted");
        assertEq(refusal.length, 0);
    }

    /// @dev The lender position moves to a new holder; that holder's tier
    ///      decides both the read and the default, and the tier of the wallet
    ///      that opened the loan and of the sender decide neither.
    function _kycFollowsTheHolder(uint256 loanId, uint256 daysPast) internal {
        address holder = makeAddr("lenderPositionHolder");
        LibTestPositionNFT.move(
            address(diamond), LoanFacet(address(diamond)).getLoanDetails(loanId).lenderTokenId, holder
        );
        // This suite's Diamond has no reward facet, and the default moves the
        // reward entry with the lender position.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(InteractionRewardsFacet.repointRewardEntryInternal.selector),
            ""
        );
        AdminFacet(address(diamond)).setKYCEnforcement(true);
        vm.warp(block.timestamp + daysPast * 1 days);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);

        // The holder below the tier: refused, with the opener cleared.
        (bool admitted, bytes memory refusal) = DefaultedFacet(address(diamond)).defaultKycAdmission(loanId);
        assertFalse(admitted, "read: the holder's tier decides");
        vm.expectRevert(refusal);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // The holder cleared: admitted, with the opener and the sender not.
        ProfileFacet(address(diamond)).updateKYCTier(holder, LibVaipakam.KYCTier.Tier2);
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier0);
        (admitted,) = DefaultedFacet(address(diamond)).defaultKycAdmission(loanId);
        assertTrue(admitted, "read: the cleared holder is admitted");
        vm.prank(makeAddr("unverifiedSender"));
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "the default agrees with the read"
        );
    }

    function testDefaultKyc_followsTheLenderPositionsHolder() public {
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20, 3000 ether, 6000 ether, 30, 0, 0
        );
        _kycFollowsTheHolder(loanId, 34);
    }

    function testDefaultKyc_rentalFollowsTheLenderPositionsHolder() public {
        uint256 loanId = createAndAcceptOffer(
            mockNft721, mockERC20, LibVaipakam.AssetType.ERC721, 100 ether, 1500 ether, 30, 1, 1
        );
        _kycFollowsTheHolder(loanId, 34);
    }

    /// @dev #2083 — an illiquid principal is worth 0, which the gate always
    ///      admits, so the view admits a lender below every tier.
    function testDefaultKycAdmissionIlliquidPrincipalAdmitted() public {
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockIlliquidERC20, LibVaipakam.AssetType.ERC20,
            5000 ether, 7500 ether, 30, 0, 0
        );
        AdminFacet(address(diamond)).setKYCEnforcement(true);
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier0);
        (bool admitted, bytes memory refusal) =
            DefaultedFacet(address(diamond)).defaultKycAdmission(loanId);
        assertTrue(admitted);
        assertEq(refusal.length, 0);
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
    }

    function testIsLoanDefaultable() public {
        uint256 loanId = createAndAcceptOffer(
            mockERC20,
            mockCollateralERC20,
            LibVaipakam.AssetType.ERC20,
            1000 ether,
            2000 ether, // #998 S15: was 1500 (below ~1764 create floor)
            30,
            0,
            0
        );

        assertFalse(DefaultedFacet(address(diamond)).isLoanDefaultable(loanId));

        // Warp past grace
        vm.warp(block.timestamp + 33 days + 3);
        assertTrue(DefaultedFacet(address(diamond)).isLoanDefaultable(loanId));
    }

    // ─── Additional branch coverage tests ────────────────────────────────────

    /// @dev isLoanDefaultable returns false if loan is not Active (covers non-Active branch).
    function testIsLoanDefaultableReturnsFalseIfNotActive() public {
        uint256 loanId = createAndAcceptOffer(
            mockERC20,
            mockCollateralERC20,
            LibVaipakam.AssetType.ERC20,
            1000 ether,
            2000 ether, // #998 S15: was 1500 (below ~1764 create floor)
            30, 0, 0
        );

        // Warp past grace to make it defaultable, then trigger default
        vm.warp(block.timestamp + 33 days + 3);
        // Mock HF < 1 so triggerLiquidation succeeds (RiskFacet now always requires HF < 1)
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(0.5e18))
        );
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Now the loan is Defaulted (not Active) — should return false
        assertFalse(DefaultedFacet(address(diamond)).isLoanDefaultable(loanId));
    }

    /// @dev triggerDefault reverts if loan status is not Active.
    function testTriggerDefaultRevertsIfNotActive() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        vm.warp(block.timestamp + 33 days + 3);
        // Mock HF < 1 so triggerLiquidation succeeds (RiskFacet now always requires HF < 1)
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(0.5e18))
        );
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Try to trigger default again on the now-Defaulted loan
        uint256 sellQuote2 = defaultQuote(address(diamond), loanId);
        vm.expectRevert(IVaipakamErrors.InvalidLoanStatus.selector);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote2, defaultAdapterCalls());
    }

    /// @dev Tests triggerDefault with liquid collateral where isCollateralValueCollapsed returns true
    ///      and riskAndTermsConsentFromBoth is true — takes the illiquid/collapsed else-if branch.
    function testTriggerDefaultLiquidCollateralCollapsed() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );

        vm.warp(block.timestamp + 33 days + 3);

        // #1192 (Pass-2 C1) — the liquid in-kind branch now keys on a genuine
        // LTV>110% collapse (via `calculateLTV`), not `isCollateralValueCollapsed`.
        // Mock LTV to 120% so the loan takes the value-collapsed in-kind path.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector),
            abi.encode(uint256(12000))
        );
        // collateral is liquid (mockERC20), consent=true, LTV-collapsed=true
        // → should take the illiquid/collapsed path (else-if branch)
        // #2796 — a default that takes no sale publishes no sale plan (and
        // needs no price to say so), so the quote is 0 and the try-list unread.
        _assertNoDefaultSalePlan(loanId);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectEmit(true, false, false, true);
        emit DefaultedFacet.LoanDefaulted(loanId, true, LibVaipakam.LoanStatus.Defaulted);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerDefault with illiquid collateral and no consent — takes LiquidationFailed revert branch.
    ///      LiquidationFailed requires: collateral is Illiquid AND riskAndTermsConsentFromBoth = false.
    function testTriggerDefaultLiquidationFailedNoConsent() public {
        // Mock principal as illiquid so both assets match (avoids MixedCollateralNotAllowed)
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        // Create a loan with illiquid collateral asset (mockIlliquidERC20).
        // The loan's collateral asset oracle returns Illiquid.
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockIlliquidERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 1500 ether, 30, 0, 0
        );
        // Restore mockERC20 to liquid after loan creation
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);

        vm.warp(block.timestamp + 33 days + 3);

        // Clear riskAndTermsConsentFromBoth (and prepayAsset) via mutator.
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        loan.riskAndTermsConsentFromBoth = false;
        loan.prepayAsset = address(0);
        TestMutatorFacet(address(diamond)).setLoan(loanId, loan);

        // Now: Illiquid collateral AND riskAndTermsConsentFromBoth=false → LiquidationFailed
        // (Neither the liquid swap branch nor the illiquid+consent branch is taken)
        // #2796 — a default that takes no sale publishes no sale plan (and
        // needs no price to say so), so the quote is 0 and the try-list unread.
        _assertNoDefaultSalePlan(loanId);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectRevert(IVaipakamErrors.LiquidationFailed.selector);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
    }

    /// @dev Tests cross-facet call failure when triggerDefault tries to get lender vault.
    function testTriggerDefaultVaultLookupFailureParks() public {
        // Mock principal as illiquid so both assets match (avoids MixedCollateralNotAllowed)
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockIlliquidERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 1500 ether, 30, 0, 0
        );
        // Restore mockERC20 to liquid after loan creation
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        vm.warp(block.timestamp + 33 days + 3);

        // Mock getOrCreateUserVault to fail
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(VaultFactoryFacet.getOrCreateUserVault.selector),
            "mock revert"
        );
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        // #3669 — the move fails while the borrower's vault holds the whole
        // collateral: it stays there under the lien and the loan defaults.
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
        _assertCollateralParked(loanId);
    }

    /// @dev Tests triggerDefault cross-facet failure: collateral withdrawal fails for illiquid path.
    function testTriggerDefaultIlliquidCollateralWithdrawFailureParks() public {
        // Mock principal as illiquid so both assets match (avoids MixedCollateralNotAllowed)
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockIlliquidERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 1500 ether, 30, 0, 0
        );
        // Restore mockERC20 to liquid after loan creation
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        vm.warp(block.timestamp + 33 days + 3);

        // First call (getOrCreateUserVault) succeeds, second (vaultWithdrawERC20) fails.
        MockVaultWithdraw.fails(address(diamond), VaultOutflowTypes.AssetKind.ERC20);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        // #3669 — as above, through a failing vault outflow.
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
        _assertCollateralParked(loanId);
    }

    /// @dev #3669 — collateral parked for the lender side by a refused
    ///      in-kind default stays the lender's even when the borrower side
    ///      has its own claim in another asset (as a periodic sale's held
    ///      extra would leave): the borrower claim neither pays that
    ///      collateral nor lifts its lien, and the lender claim still
    ///      releases it whole.
    function testParkedDefaultCollateralStaysOutOfBorrowerClaim() public {
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockIlliquidERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 1500 ether, 30, 0, 0
        );
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        vm.warp(block.timestamp + 33 days + 3);
        MockVaultWithdraw.fails(address(diamond), VaultOutflowTypes.AssetKind.ERC20);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
        _assertCollateralParked(loanId);

        // A borrower claim in the principal asset, held in the borrower's vault.
        address borrowerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        deal(mockERC20, borrowerVault, IERC20(mockERC20).balanceOf(borrowerVault) + 5 ether);
        TestMutatorFacet(address(diamond)).setBorrowerClaimAssetRaw(loanId, mockERC20);
        TestMutatorFacet(address(diamond)).setBorrowerClaimAmountRaw(loanId, 5 ether);

        uint256 collateralBefore = IERC20(mockIlliquidERC20).balanceOf(borrowerVault);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        assertEq(
            IERC20(mockIlliquidERC20).balanceOf(borrowerVault), collateralBefore, "the parked collateral did not move"
        );
        assertTrue(
            SettlementLegFacet(address(diamond)).getParkedLenderLeg(loanId).collateralLien, "still parked for the lender"
        );
        assertGe(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(borrower, mockIlliquidERC20, 0),
            1500 ether,
            "the borrower claim left the lender's lien in place"
        );

        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        uint256 lenderBefore = IERC20(mockIlliquidERC20).balanceOf(lender) + IERC20(mockIlliquidERC20).balanceOf(lenderVault);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(
            IERC20(mockIlliquidERC20).balanceOf(lender) + IERC20(mockIlliquidERC20).balanceOf(lenderVault) - lenderBefore,
            1500 ether,
            "the lender claim released the whole collateral"
        );
    }

    /// @notice The lender claims while the whole collateral still waits for it
    ///         under the loan's lien: it receives the collateral, and no part of
    ///         it is written as the borrower position's claim.
    function testParkedDefaultCollateralIsNeverRecordedForTheBorrower() public {
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockIlliquidERC20, LibVaipakam.AssetType.ERC20, 1000 ether, 1500 ether, 30, 0, 0
        );
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        vm.warp(block.timestamp + 33 days + 3);
        MockVaultWithdraw.fails(address(diamond), VaultOutflowTypes.AssetKind.ERC20);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
        _assertCollateralParked(loanId);

        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        uint256 lenderBefore = IERC20(mockIlliquidERC20).balanceOf(lenderVault);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(IERC20(mockIlliquidERC20).balanceOf(lenderVault) - lenderBefore, 1500 ether, "the lender has it all");
        (address asset, uint256 amount,,,,,,) = ClaimViewFacet(address(diamond)).getClaimable(loanId, false);
        assertTrue(amount == 0 || asset != mockIlliquidERC20, "none of it is owed to the borrower side");
    }

    function _assertCollateralParked(uint256 loanId) internal view {
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted)
        );
        LibVaipakam.ParkedLeg memory leg = SettlementLegFacet(address(diamond)).getParkedLenderLeg(loanId);
        assertEq(leg.payer, borrower, "left in the borrower's vault");
        assertEq(leg.amount, 1500 ether, "the whole collateral");
        assertTrue(leg.collateralLien, "under the loan's lien");
    }

    /// @dev A rental default never stops for a refused move: every payment out
    ///      of the renter's vault waits there for whoever it is owed to.
    function testTriggerDefaultNFTRefusedMovesWaitInTheRentersVault() public {
        uint256 loanId = createAndAcceptOffer(
            mockNft721, mockERC20, LibVaipakam.AssetType.ERC721,
            10 ether, 1500 ether, 30, 1, 1
        );
        vm.warp(block.timestamp + 33 days + 3);

        MockVaultWithdraw.fails(address(diamond), VaultOutflowTypes.AssetKind.ERC20);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, 0, defaultAdapterCalls());
        vm.clearMockedCalls();
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(l.status), uint8(LibVaipakam.LoanStatus.Defaulted), "the default finished");
        LibVaipakam.ParkedLeg memory leg = SettlementLegFacet(address(diamond)).getParkedLenderLeg(loanId);
        assertEq(leg.payer, l.borrower, "the rent waits in the renter's vault");
        assertGt(leg.amount, 0);
    }

    /// @dev The payment token refuses the renter's vault: rent, fee and buffer
    ///      all wait there.
    function testTriggerDefaultNFT_tokenRefusesTheRentersVault() public {
        _rentalDefaultWithRefusal(true, false);
    }

    /// @dev It refuses the lender's vault only: the rent waits in the renter's
    ///      vault, the treasury is paid.
    function testTriggerDefaultNFT_tokenRefusesTheLendersVault() public {
        _rentalDefaultWithRefusal(false, true);
    }

    /// @dev It refuses both.
    function testTriggerDefaultNFT_tokenRefusesBothVaults() public {
        _rentalDefaultWithRefusal(true, true);
    }

    /// @dev A rental default with a token that refuses the named vaults: the
    ///      rental ends, the renter is cleared, what moved plus what waits is
    ///      the whole prepay and buffer, and the NFT and the rent are claimable
    ///      once the token accepts the vaults again.
    function _rentalDefaultWithRefusal(bool renterRefused, bool lenderRefused) internal {
        uint256 loanId = createAndAcceptOffer(
            mockNft721, mockERC20, LibVaipakam.AssetType.ERC721,
            10 ether, 1500 ether, 30, 1, 1
        );
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        address renterVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(l.borrower);
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(l.lender);
        address treasury = AdminFacet(address(diamond)).getTreasury();
        vm.etch(mockERC20, address(new WeirdERC20Mock("Weird", "WRD", 18)).code);
        WeirdERC20Mock w = WeirdERC20Mock(mockERC20);
        w.setFrozen(renterVault, renterRefused);
        w.setFrozen(lenderVault, lenderRefused);
        uint256 renter0 = w.balanceOf(renterVault);
        uint256 lender0 = w.balanceOf(lenderVault);
        uint256 treasury0 = w.balanceOf(treasury);

        vm.warp(vm.getBlockTimestamp() + 33 days + 3);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, 0, defaultAdapterCalls());

        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "the rental ends"
        );
        assertEq(IERC4907(mockNft721).userOf(1), address(0), "the renter is cleared");
        assertEq(w.balanceOf(lenderVault), lender0, "no rent moved");
        uint256 rent = SettlementLegFacet(address(diamond)).getParkedLenderLeg(loanId).amount;
        assertGt(rent, 0, "the rent waits in the renter's vault");
        uint256 paid = w.balanceOf(treasury) - treasury0;
        (uint256 parked,) = TreasuryParkFacet(address(diamond)).getParkedTreasury(l.borrower, mockERC20);
        assertEq(renterRefused ? paid : parked, 0, "the treasury's part moved, or waits whole");
        assertEq(rent + paid + parked, l.prepayAmount + l.bufferAmount, "rent, fee and buffer, whole");
        assertEq(renter0 - w.balanceOf(renterVault), paid, "nothing else left the renter's vault");

        w.setFrozen(renterVault, false);
        w.setFrozen(lenderVault, false);
        vm.prank(l.lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(w.balanceOf(lenderVault) - lender0, rent, "the rent is claimed");
        assertEq(IERC721(mockNft721).ownerOf(1), lenderVault, "the NFT is in the lender's vault");
    }

    /// @dev Tests triggerDefault NFT rental cross-facet failure: reset NFT user fails.
    function testTriggerDefaultNFTResetUserFails() public {
        uint256 loanId = createAndAcceptOffer(
            mockNft721, mockERC20, LibVaipakam.AssetType.ERC721,
            10 ether, 1500 ether, 30, 1, 1
        );
        vm.warp(block.timestamp + 33 days + 3);

        // Mock vaultSetRentalUser to fail
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(VaultFactoryFacet.vaultSetRentalUser.selector),
            "mock revert"
        );
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectRevert(bytes("mock revert"));
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerDefault liquid path cross-facet failure: liquidation fails.
    function testTriggerDefaultLiquidCollateralWithdrawalFails_isRecorded() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        vm.warp(block.timestamp + 33 days + 3);

        // The collateral cannot leave the vault: a failed sale, recorded.
        MockVaultWithdraw.fails(address(diamond), VaultOutflowTypes.AssetKind.ERC20);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Active),
            "one failed sale changes nothing else"
        );
        (uint256 fails,,) = ForcedSalePreviewFacet(address(diamond)).getFallbackGate(loanId);
        assertEq(fails, 1, "recorded");
    }

    /// @dev Tests NFT rental default with ERC1155 asset type to cover the ERC1155 branch.
    function testTriggerDefaultNFTRentalERC1155Branch() public {
        // We can't easily create an ERC1155 loan in setUp, so we directly set loan assetType
        // via storage. First create an NFT (ERC721) loan, then override assetType to ERC1155.
        uint256 loanId = createAndAcceptOffer(
            mockNft721, mockERC20, LibVaipakam.AssetType.ERC721,
            10 ether, 1500 ether, 30, 1, 1
        );

        vm.warp(block.timestamp + 33 days + 3);

        // Override assetType to ERC1155 via mutator.
        LibVaipakam.Loan memory override1155 = LoanFacet(address(diamond)).getLoanDetails(loanId);
        override1155.assetType = LibVaipakam.AssetType.ERC1155;
        TestMutatorFacet(address(diamond)).setLoan(loanId, override1155);

        // Mock the ERC1155 vault withdraw call to succeed
        MockVaultWithdraw.stubs(address(diamond), VaultOutflowTypes.AssetKind.ERC1155);

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectEmit(true, false, false, false);
        emit DefaultedFacet.LoanDefaulted(loanId, true, LibVaipakam.LoanStatus.Defaulted);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerDefault NFT ERC1155 vault withdraw fails → CrossFacetCallFailed("NFT claim failed").
    /// @dev Verifies that NFT rental default no longer attempts immediate NFT withdrawal.
    /// NFT return is now handled by ClaimFacet.claimAsLender (NFT-gated claim model).
    function testTriggerDefaultNFTRentalDoesNotWithdrawNFT() public {
        uint256 loanId = createAndAcceptOffer(
            mockNft721, mockERC20, LibVaipakam.AssetType.ERC721,
            10 ether, 1500 ether, 30, 1, 1
        );
        vm.warp(block.timestamp + 33 days + 3);

        // Mock vaultSetRentalUser to succeed (renter reset is still done)
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaultFactoryFacet.vaultSetRentalUser.selector), abi.encode(true));

        // Default should succeed without attempting vaultWithdrawERC721/ERC1155
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerDefault second updateNFTStatus fails (borrowerTokenId update) when status != Defaulted.
    ///      First updateNFTStatus (lenderTokenId) succeeds; second (borrowerTokenId) fails.
    function testTriggerDefaultSecondNFTUpdateFails() public {
        // Mock principal as illiquid so both assets match (avoids MixedCollateralNotAllowed)
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockIlliquidERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 1500 ether, 30, 0, 0
        );
        // Restore mockERC20 to liquid after loan creation
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        vm.warp(block.timestamp + 33 days + 3);

        // The illiquid path succeeds but the second NFT update fails.
        // lenderTokenId=1, borrowerTokenId=2 (first offer token=1, second token=2)
        // First updateNFTStatus (lenderTokenId=1) succeeds
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector, uint256(1), loanId, LibVaipakam.LoanPositionStatus.LoanDefaulted),
            abi.encode(true)
        );
        // Second updateNFTStatus (borrowerTokenId=2) fails
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector, uint256(2), loanId, LibVaipakam.LoanPositionStatus.LoanDefaulted),
            "nft fail"
        );

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectRevert(bytes("nft fail"));
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
    }

    /// @dev Covers line 261: first NFT update fails (lenderTokenId NFT update fails).
    ///      The illiquid path + ERC20 loan completes, then the first updateNFTStatus fails.
    function testTriggerDefaultFirstNFTUpdateFails() public {
        // Mock principal as illiquid so both assets match (avoids MixedCollateralNotAllowed)
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockIlliquidERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 1500 ether, 30, 0, 0
        );
        // Restore mockERC20 to liquid after loan creation
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        vm.warp(block.timestamp + 33 days + 3);

        // lenderTokenId=1, borrowerTokenId=2
        // Make the first updateNFTStatus (lenderTokenId=1) fail
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector, uint256(1), loanId, LibVaipakam.LoanPositionStatus.LoanDefaulted),
            "first nft fail"
        );

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectRevert(bytes("first nft fail"));
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerDefault liquid path where swap reverts → fallback to full collateral transfer.
    function testTriggerDefaultLiquidSwapReverts() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        vm.warp(block.timestamp + 33 days + 3);

        // Mock zeroExProxy call to revert (swap fails)
        vm.mockCallRevert(
            address(ZeroExProxyMock(mockZeroExProxy)),
            abi.encodeWithSelector(IZeroExProxy.swap.selector),
            "swap failed"
        );

        // #1566 S2b: the REAL producer runs (no mocked vault withdraw, no
        // Diamond funding); the failed sale is undone and `enterFallback`
        // takes custody in the borrower's vault.
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");
        uint256 diamondCol0 = IERC20(mockCollateralERC20).balanceOf(address(diamond));

        // Pilot — primary-key-only payload + companion state-change event
        // LoanFallbackPending fires in the same tx (EventSourcingAudit §1.4 + §1.5).
        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectEmit(true, false, false, true);
        emit DefaultedFacet.LiquidationFallback(loanId);
        vm.expectEmit(true, true, false, true);
        emit DefaultedFacet.LoanFallbackPending(
            loanId,
            lender,
            true,
            LibVaipakam.LoanStatus.FallbackPending
        );
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.FallbackPending));
        _assertVaultHeldFallbackEntry(loanId, diamondCol0);
        vm.clearMockedCalls();
    }

    /// @dev #5020 — a loan priced at opening whose lending asset has no price
    ///      now: the default waits, and goes through once the price reads.
    /// @custom:spec PRC-018 functional
    function testTriggerDefault_waitsWhileTheLendingAssetHasNoPrice() public {
        uint256 loanId = _pastGraceLoan();
        _status(mockERC20, OracleFacet.PriceStatus.Unavailable);
        _assertDefaultWaits(loanId, abi.encodeWithSelector(LibFallback.CloseOutPriceMissing.selector, mockERC20));
        _status(mockERC20, OracleFacet.PriceStatus.Priced);
        _assertDefaultGoesThrough(loanId);
    }

    /// @dev #5020 — the same for the collateral.
    function testTriggerDefault_waitsWhileTheCollateralHasNoPrice() public {
        uint256 loanId = _pastGraceLoan();
        _status(mockCollateralERC20, OracleFacet.PriceStatus.Unavailable);
        _assertDefaultWaits(
            loanId, abi.encodeWithSelector(LibFallback.CloseOutPriceMissing.selector, mockCollateralERC20)
        );
        _status(mockCollateralERC20, OracleFacet.PriceStatus.Priced);
        _assertDefaultGoesThrough(loanId);
    }

    /// @dev #5020 — a token whose `decimals()` can't be read can't be valued:
    ///      the default waits, naming that token, for either asset.
    function testTriggerDefault_waitsWhileDecimalsCantBeRead() public {
        uint256 loanId = _pastGraceLoan();
        address[2] memory tokens = [mockCollateralERC20, mockERC20];
        for (uint256 i; i < 2; ++i) {
            vm.mockCallRevert(tokens[i], abi.encodeWithSignature("decimals()"), "");
            _assertDefaultWaits(
                loanId, abi.encodeWithSelector(LibNumeraireValue.TokenDecimalsUnreadable.selector, tokens[i])
            );
            vm.mockCall(tokens[i], abi.encodeWithSignature("decimals()"), abi.encode(uint8(18)));
        }
        _assertDefaultGoesThrough(loanId);
    }

    /// @dev #5020 — collateral price distrusted, lending asset without one: the
    ///      default waits either way, and the refusal names the missing price.
    function testTriggerDefault_missingPriceNamedBeforeADistrustedOne() public {
        uint256 loanId = _pastGraceLoan();
        _status(mockCollateralERC20, OracleFacet.PriceStatus.Divergent);
        _status(mockERC20, OracleFacet.PriceStatus.Unavailable);
        _assertDefaultWaits(loanId, abi.encodeWithSelector(LibFallback.CloseOutPriceMissing.selector, mockERC20));
    }

    /// @dev #5020 — while an asset has no price the borrower can still add
    ///      collateral and repay.
    function testMissingPrice_topUpAndRepayStillGoThrough() public {
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20, 1000 ether, 2000 ether, 30, 0, 0
        );
        vm.warp(block.timestamp + 5 days);
        _status(mockCollateralERC20, OracleFacet.PriceStatus.Unavailable);
        ERC20Mock(mockCollateralERC20).mint(borrower, 1 ether);
        ERC20Mock(mockERC20).mint(borrower, 2000 ether);
        vm.startPrank(borrower);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 1 ether);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "repaid with no price"
        );
    }

    /// @dev An ERC-20 loan priced at opening, past its grace period.
    function _pastGraceLoan() internal returns (uint256 loanId) {
        loanId = createAndAcceptOffer(
            mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20, 1000 ether, 2000 ether, 30, 0, 0
        );
        vm.warp(block.timestamp + 33 days + 3);
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");
    }

    function _status(address asset, OracleFacet.PriceStatus st) internal {
        bool has = st == OracleFacet.PriceStatus.Priced;
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, asset),
            abi.encode(st, has ? uint256(1e8) : 0, uint8(8))
        );
    }

    /// @dev The preview and the default refuse alike, and nothing moves.
    function _assertDefaultWaits(uint256 loanId, bytes memory refusal) internal {
        address vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        uint256 held = IERC20(mockCollateralERC20).balanceOf(vault);
        vm.expectRevert(refusal);
        ForcedSalePreviewFacet(address(diamond)).previewForcedSale(
            loanId, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault
        );
        vm.expectRevert(refusal);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, 0, defaultAdapterCalls());
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Active),
            "still open"
        );
        assertEq(IERC20(mockCollateralERC20).balanceOf(vault), held, "nothing moved");
    }

    function _assertDefaultGoesThrough(uint256 loanId) internal {
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "defaulted once the price reads"
        );
    }

    /// @dev #2419 — a loan that began illiquid on a leg (here the principal)
    ///      was consented as illiquid and defaults IN KIND, whatever the live
    ///      probe says about the collateral now: no swap, no risk math (which
    ///      would refuse such a loan with IlliquidLoanNoRiskMath), the lender
    ///      takes the collateral.
    function testTriggerDefaultIlliquidAtOriginationDefaultsInKindWhenCollateralLiquidNow() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0
        );
        {
            LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
            l.principalLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
            l.riskAndTermsConsentFromBoth = true;
            TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        }
        vm.warp(block.timestamp + 33 days + 3);
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectCall(
            address(ZeroExProxyMock(mockZeroExProxy)),
            abi.encodeWithSelector(IZeroExProxy.swap.selector),
            0
        );
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
        (address asset, uint256 amount,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertEq(asset, mockCollateralERC20, "lender claims the collateral in kind");
        assertEq(amount, 2000 ether);
        vm.clearMockedCalls();
    }

    /// @dev #4474 (PRC-525, PRC-534, PRC-622): a loan liquid at opening whose
    ///      collateral the live depth check now finds illiquid still defaults
    ///      by sale; the depth read is not consulted and does not route it in
    ///      kind.
    /// @custom:spec PRC-525 functional
    /// @custom:spec PRC-534 extra
    function testTriggerDefault_liquidAtOpeningSellsWhateverLiveDepthSays() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0
        );
        vm.warp(block.timestamp + 33 days + 3);
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidityOnActiveNetwork.selector, mockCollateralERC20),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidityOnActiveNetwork.selector, mockCollateralERC20),
            0
        );
        vm.expectCall(address(diamond), abi.encodeWithSelector(ForcedSaleFacet.sellToNeed.selector));
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
    }

    /// @dev #2419 — a loan illiquid on either leg at origination defaults in
    ///      kind on its consent without consulting the live market check, so
    ///      a distrusted collateral price (the check would refuse it, #666)
    ///      cannot hold the default up.
    function testTriggerDefaultIlliquidAtOriginationSkipsTheLiveCheck() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0
        );
        {
            LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
            l.principalLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
            l.riskAndTermsConsentFromBoth = true;
            TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        }
        vm.warp(block.timestamp + 33 days + 3);
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidityOnActiveNetwork.selector, mockCollateralERC20),
            abi.encodeWithSelector(OracleFacet.OraclePriceDivergence.selector)
        );
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidityOnActiveNetwork.selector, mockCollateralERC20),
            0
        );

        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
        (address asset, uint256 amount,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertEq(asset, mockCollateralERC20, "lender claims the collateral in kind");
        assertEq(amount, 2000 ether);
        vm.clearMockedCalls();
    }

    /// @dev #4474 (P3): a loan whose collateral was illiquid at opening and
    ///      later passes the depth test defaults by its recorded route (in
    ///      kind on consent), never by sale.
    /// @custom:spec PRC-525 functional
    function testTriggerDefault_illiquidAtOpeningKeepsRecordedRouteWhenDepthArrives() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0
        );
        {
            LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
            l.collateralLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
            l.riskAndTermsConsentFromBoth = true;
            TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        }
        vm.warp(block.timestamp + 33 days + 3);
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        (address asset, uint256 amount,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertEq(asset, mockCollateralERC20, "lender claims the collateral in kind");
        assertEq(amount, 2000 ether);
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerDefault liquid path with successful swap where borrower has surplus.
    function testTriggerDefaultLiquidWithBorrowerSurplus() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        vm.warp(block.timestamp + 33 days + 3);

        // Mock: swap proceeds > total debt. ZeroExProxyMock rate is 11/10 → proceeds=2200 ether (2000 coll).
        // Total debt = principal (1000) + accrued + late fees. With 33 days elapsed:
        // accrued ≈ (1000 * 500 * 33*86400) / (365*86400 * 10000) = ~4.52 ether
        // late ≈ some amount. Total ~1005 ether. 2200 > 1005 → surplus exists.
        deal(mockERC20, address(diamond), 2000 ether);
        deal(mockCollateralERC20, address(diamond), 2000 ether);
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Check borrower has a surplus claim
        (, uint256 borrowerAmt,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);
        assertGt(borrowerAmt, 0, "Borrower should have surplus");
        vm.clearMockedCalls();
    }

    /// @dev #1192 (Pass-2 C1) — a liquid time-based default with HF<1 but LTV
    ///      still at/below the 110% volatility cap ("covered" band) must route
    ///      through the swap/split waterfall (Path A), NOT hand the lender the
    ///      whole collateral in-kind. Previously the route keyed on
    ///      `isCollateralValueCollapsed` (ltv>110% || hf<1), so ANY HF<1 loan
    ///      collapsed to in-kind — zero swap, no borrower residual. The fix keys
    ///      on LTV>110% only: an LTV=105% loan (HF<1 for any liqThreshold<100%)
    ///      is swapped, the lender is capped at total debt (claim paid in the
    ///      PRINCIPAL asset), and the borrower keeps the recoverable surplus.
    ///      Spec §774/§790/§1373; covers the debt < collateral < debt/threshold band.
    function testTriggerDefault_HfBelowOne_LtvUnderCap_RoutesToSwap() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll floor
        );
        vm.warp(block.timestamp + 33 days + 3);

        // LTV 105% — under the 110% collapse cap but well into HF<1 territory.
        // The old predicate would have collapsed this to whole-collateral-in-kind;
        // the fix swaps it. ZeroExProxyMock default rate 11/10 → 2000 collateral
        // swaps to 2200 proceeds, comfortably above the ~1005 total debt.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId),
            abi.encode(uint256(10500))
        );
        deal(mockERC20, address(diamond), 2000 ether);
        deal(mockCollateralERC20, address(diamond), 2000 ether);
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));

        // Lender claim is paid in the PRINCIPAL asset → proves the swap ran
        // (Path A), NOT the collateral asset the in-kind branch would record.
        (address lenderAsset, uint256 lenderAmt,) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertEq(lenderAsset, mockERC20, "lender claim must be principal asset (swapped), not collateral");
        assertGt(lenderAmt, 0, "lender recovers from swap proceeds");

        // Borrower keeps the recoverable surplus — the §790/§774 entitlement the
        // old whole-collateral-in-kind branch destroyed. Since #2796 that is
        // two rows: the collateral the sale did not take (the borrower claim,
        // in the collateral asset) and the proceeds beyond the debt and the
        // charges (the surplus row, in the principal asset).
        (address borrowerAsset, uint256 borrowerAmt,) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);
        assertEq(borrowerAsset, mockCollateralERC20, "borrower keeps the unsold collateral");
        assertEq(borrowerAmt, 2000 ether - sellQuote, "unsold collateral = pledged - sold");
        assertGt(borrowerAmt, 0, "borrower must retain recoverable surplus (C1 fix)");
        (address surplusAsset, uint256 surplusAmt,) =
            ClaimViewFacet(address(diamond)).getBorrowerSurplusClaim(loanId);
        assertEq(surplusAsset, mockERC20, "proceeds extra held in the principal asset");
        assertGt(surplusAmt, 0, "proceeds beyond the debt and charges are the borrower's");
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerDefault liquid path where proceeds < principal (undercollateralized)
    function testTriggerDefaultLiquidUndercollateralized() public {
        // #998 S15: an undercollateralized loan can no longer be ORIGINATED (the
        // create-time floor rejects thin collateral), so originate HEALTHY (2000
        // clears the floor) and then reduce the loan's collateral to the
        // undercollateralized 500 to exercise the loss-bearing liquidation path.
        // The liquidation sells `loan.collateralAmount` (500) at the 1/10 rate →
        // proceeds 50 << principal, so the lender bears the loss.
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0
        );
        LibVaipakam.Loan memory _uc = LoanFacet(address(diamond)).getLoanDetails(loanId);
        _uc.collateralAmount = 500 ether; // undercollateralized post-origination
        TestMutatorFacet(address(diamond)).setLoan(loanId, _uc);
        vm.warp(block.timestamp + 33 days + 3);

        // Set ZeroEx rate very low so proceeds < principal (1/10 rate → 50 ether proceeds)
        ZeroExProxyMock(mockZeroExProxy).setRate(1, 10);
        deal(mockERC20, address(diamond), 2000 ether);
        deal(mockCollateralERC20, address(diamond), 2000 ether);
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Lender gets whatever proceeds there were (loss-bearing)
        (, uint256 lenderAmt,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertLt(lenderAmt, 1000 ether, "Lender should have lost some principal");
        // No treasury fee when proceeds < principal
        vm.clearMockedCalls();
        ZeroExProxyMock(mockZeroExProxy).setRate(11, 10); // restore
    }

    /// @dev Tests triggerDefault liquid path where swap proceeds > principal but < total debt (treasury fee on interest)
    function testTriggerDefaultLiquidProceedsAbovePrincipal() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        vm.warp(block.timestamp + 33 days + 3);

        deal(mockERC20, address(diamond), 2000 ether);
        deal(mockCollateralERC20, address(diamond), 2000 ether);
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
        // Lender should get at least principal back (proceeds > total debt)
        (, uint256 lenderAmt,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertGt(lenderAmt, 0);
        vm.clearMockedCalls();
    }

    // ─────────────────────────────────────────────────────────────────────
    // Tranche 4 — time-based-default hardening (#1005 / #1010)
    // ─────────────────────────────────────────────────────────────────────

    /// @dev #1005 (S9) — a liquid time-based default called with an EMPTY
    ///      adapter try-list reverts `NoEnabledSwapRoute` (from
    ///      `LibSwap.swapWithFailover`) instead of routing into the full-
    ///      collateral fallback with zero swap attempted; the collateral
    ///      move-out rolls back atomically.
    function test_TriggerDefault_RevertsOnEmptyAdapterList() public {
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        vm.warp(block.timestamp + 33 days + 3);
        MockVaultWithdraw.deliversAll(address(diamond));
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectRevert(
            abi.encodeWithSelector(LibSwap.NoEnabledSwapRoute.selector, loanId)
        );
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, emptyAdapterCalls());
        vm.clearMockedCalls();
    }

    /// @dev #1010 (L-h) — a liquid time-based default now pays the CALLER the
    ///      same dynamic liquidator incentive (6% − slippage, capped 3%) the HF
    ///      liquidation paths pay, so permissionless default-triggering stays
    ///      economically motivated. Previously the time-default swap paid the
    ///      caller nothing. As a Tier-2 close-out the bonus is NOT sanctions/
    ///      KYC-gated on the caller (see the facet note), so an arbitrary keeper
    ///      earns it.
    function test_TriggerDefault_LiquidSwapPaysCallerIncentive() public {
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        vm.warp(block.timestamp + 33 days + 3);
        deal(mockERC20, address(diamond), 3000 ether);
        deal(mockCollateralERC20, address(diamond), 3000 ether);
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            ""
        );

        address keeper = makeAddr("defaultKeeper");
        uint256 balBefore = ERC20Mock(mockERC20).balanceOf(keeper);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        CollateralConcentrationFacet limits = CollateralConcentrationFacet(address(diamond));
        assertEq(limits.getLending(mockERC20).owed, 1000 ether, "the open loan counts to the lending limit");
        vm.prank(keeper);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        assertEq(limits.getLending(mockERC20).owed, 0, "a defaulted loan counts no longer");

        assertGt(
            ERC20Mock(mockERC20).balanceOf(keeper) - balBefore,
            0,
            "time-based-default caller must receive the liquidator incentive (L-h #1010)"
        );
        // Terminal status must be Liquidated (swap succeeded), not just Defaulted.
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
        vm.clearMockedCalls();
    }

    // ─── Who may send a default (PLT-065, PLT-066) ─────────────────────

    /// @dev An overdue loan and a sanctions list set on the Diamond.
    function _overdueUnderList() private returns (uint256 loanId, MockSanctionsList list) {
        loanId = createAndAcceptOffer(
            mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0
        );
        vm.warp(block.timestamp + 33 days + 3);
        deal(mockERC20, address(diamond), 3000 ether);
        deal(mockCollateralERC20, address(diamond), 3000 ether);
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            ""
        );
        list = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
    }

    function _defaultAs(address who, uint256 loanId) private {
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.prank(who);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
    }

    function _assertDefaultRefused(address who, uint256 loanId) private {
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.prank(who);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, who));
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Active),
            "a refused default leaves the loan open"
        );
    }

    /// @dev A flagged sender is refused, a party to the loan or not; the loan
    ///      stays open, and a clean caller still closes it although the
    ///      borrower is flagged.
    function test_PLT066_triggerDefault_flaggedSenderRefused_cleanCallerCloses() public {
        (uint256 loanId, MockSanctionsList list) = _overdueUnderList();
        address outsider = makeAddr("flaggedOutsider");
        list.setFlagged(outsider, true);
        _assertDefaultRefused(outsider, loanId);
        list.setFlagged(lender, true);
        _assertDefaultRefused(lender, loanId);
        list.setFlagged(lender, false);
        list.setFlagged(borrower, true);
        _assertDefaultRefused(borrower, loanId);

        _defaultAs(makeAddr("cleanCaller"), loanId);
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "a clean caller closes a flagged borrower's loan"
        );
        vm.clearMockedCalls();
    }

    /// @dev While the list can't be read a default stays open, except to a
    ///      wallet already confirmed flagged.
    function test_PLT065_triggerDefault_listUnreadable_onlyConfirmedRefused() public {
        (uint256 loanId, MockSanctionsList list) = _overdueUnderList();
        address confirmed = makeAddr("confirmedFlagged");
        list.setFlagged(confirmed, true);
        ProfileFacet(address(diamond)).refreshSanctionsFlag(confirmed);
        list.setRevertOnRead(true);
        _assertDefaultRefused(confirmed, loanId);

        _defaultAs(makeAddr("cleanCaller"), loanId);
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "the default stays open while the list can't be read"
        );
        vm.clearMockedCalls();
    }

    /// @dev Test H: triggerDefault with illiquid ERC721 collateral.
    ///      Sets loan.collateralAssetType to ERC721 via vm.store on an illiquid-consent loan.
    function testTriggerDefaultIlliquidERC721Collateral() public {
        // Mock principal as illiquid so both assets match (avoids MixedCollateralNotAllowed)
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockIlliquidERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 1500 ether, 30, 0, 0
        );
        // Restore mockERC20 to liquid after loan creation
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        vm.warp(block.timestamp + 33 days + 3);

        // Override collateralAssetType to ERC721 and set collateralTokenId via TestMutatorFacet
        LibVaipakam.Loan memory loanOverride = LoanFacet(address(diamond)).getLoanDetails(loanId);
        loanOverride.collateralAssetType = LibVaipakam.AssetType.ERC721;
        loanOverride.collateralTokenId = 99;
        TestMutatorFacet(address(diamond)).setLoan(loanId, loanOverride);

        // Mock vaultWithdrawERC721 to succeed
        MockVaultWithdraw.stubs(address(diamond), VaultOutflowTypes.AssetKind.ERC721);

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        // #3205 part 2 — the token is parked in the stored lender's vault as
        // claim custody through the outflow policy, which books both sides
        // (the stub here answers for the policy, so the move is pinned as the
        // policy call itself).
        vm.expectCall(
            address(diamond),
            abi.encodePacked(
                VaultOutflowFacet.vaultOutflowArgs.selector,
                abi.encode(loanOverride.borrower, VaultOutflowTypes.AssetKind.ERC721, mockIlliquidERC20, uint256(99), uint256(1))
            )
        );
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
        vm.clearMockedCalls();
    }

    /// @dev Test I: triggerDefault with illiquid ERC1155 collateral.
    function testTriggerDefaultIlliquidERC1155Collateral() public {
        // Mock principal as illiquid so both assets match
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockIlliquidERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 1500 ether, 30, 0, 0
        );
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        vm.warp(block.timestamp + 33 days + 3);

        // Override collateralAssetType to ERC1155, set tokenId and quantity via TestMutatorFacet
        LibVaipakam.Loan memory loanOverride = LoanFacet(address(diamond)).getLoanDetails(loanId);
        loanOverride.collateralAssetType = LibVaipakam.AssetType.ERC1155;
        loanOverride.collateralTokenId = 99;
        loanOverride.collateralQuantity = 5;
        TestMutatorFacet(address(diamond)).setLoan(loanId, loanOverride);

        // Mock vaultWithdrawERC1155 to succeed
        MockVaultWithdraw.stubs(address(diamond), VaultOutflowTypes.AssetKind.ERC1155);

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        // #3205 part 2 — the token is parked in the stored lender's vault as
        // claim custody through the outflow policy, which books both sides
        // (the stub here answers for the policy, so the move is pinned as the
        // policy call itself).
        vm.expectCall(
            address(diamond),
            abi.encodePacked(
                VaultOutflowFacet.vaultOutflowArgs.selector,
                abi.encode(loanOverride.borrower, VaultOutflowTypes.AssetKind.ERC1155, mockIlliquidERC20, uint256(99), uint256(5))
            )
        );
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
        vm.clearMockedCalls();
    }

    /// @dev Test J: triggerDefault liquid path where swap proceeds < principal (undercollateralized below principal).
    ///      Lender gets all proceeds, no treasury fee.
    function testTriggerDefaultLiquidUndercollateralizedBelowPrincipal() public {
        // #998 S15: an undercollateralized loan can no longer be ORIGINATED, so
        // originate HEALTHY (2000 clears the ~1875 create floor) then reduce the
        // loan's collateral to 500 to exercise the below-principal loss path. The
        // liquidation sells `loan.collateralAmount` (500) at the 1/2 rate →
        // proceeds 250 < principal (1000), preserving the loss-bearing assertion.
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0
        );
        LibVaipakam.Loan memory _uc = LoanFacet(address(diamond)).getLoanDetails(loanId);
        _uc.collateralAmount = 500 ether; // undercollateralized post-origination
        TestMutatorFacet(address(diamond)).setLoan(loanId, _uc);
        vm.warp(block.timestamp + 33 days + 3);

        // Set ZeroEx rate very low so proceeds < principal
        ZeroExProxyMock(mockZeroExProxy).setRate(1, 2); // 0.5x rate → 250 ether proceeds
        deal(mockERC20, address(diamond), 2000 ether);
        deal(mockCollateralERC20, address(diamond), 2000 ether);
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Lender gets all proceeds (loss-bearing), no treasury fee
        (, uint256 lenderAmt,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertLt(lenderAmt, 1000 ether, "Lender should have less than principal");
        assertGt(lenderAmt, 0, "Lender should have some proceeds");

        // Borrower has no surplus
        (, uint256 borrowerAmt,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);
        assertEq(borrowerAmt, 0, "Borrower should have no surplus");

        vm.clearMockedCalls();
        ZeroExProxyMock(mockZeroExProxy).setRate(11, 10); // restore
    }

    /// @dev Test K: triggerDefault liquid path where borrower surplus vault lookup fails.
    function testTriggerDefaultBorrowerSurplusVaultFails_waitsInTheLendersVault() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        vm.warp(block.timestamp + 33 days + 3);

        // Rate 11/10 → proceeds = 2200 (2000 coll) > total debt (~1005) → surplus exists
        deal(mockERC20, address(diamond), 2000 ether);
        deal(mockCollateralERC20, address(diamond), 2000 ether);
        MockVaultWithdraw.deliversAll(address(diamond));

        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(VaultFactoryFacet.getOrCreateUserVault.selector, borrower),
            "vault fail"
        );

        // What the sale leaves for the borrower waits in the lender's vault,
        // on record, and the loan ends.
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted)
        );
        ClaimPartView[] memory parts = ClaimPartsFacet(address(diamond)).getClaimParts(loanId, false);
        assertEq(uint8(parts[parts.length - 1].part), uint8(ClaimPart.BorrowerShare));
        assertEq(parts[parts.length - 1].vaultOwner, lender, "waits in the lender's vault");
        assertGt(parts[parts.length - 1].amount, 0, "the borrower's share");
    }

    /// @dev Tests triggerDefault NFT rental path where prepayAmount is large enough to exercise
    ///      treasuryFee > 0 AND treasuryFee == 0 paths. This creates an NFT rental loan with
    ///      significant prepay, verifies buffer and prepay distribution.
    function testTriggerDefaultNFTRentalWithTreasuryFee() public {
        // Create NFT rental loan with larger rental fee to ensure treasuryFee > 0
        uint256 loanId = createAndAcceptOffer(
            mockNft721, mockERC20, LibVaipakam.AssetType.ERC721,
            100 ether, // larger rental fee → prepay = 100*30=3000, treasuryFee = 3000*100/10000 = 30
            1500 ether, 30, 1, 1
        );

        vm.warp(block.timestamp + 33 days + 3);

        // Deal tokens to diamond for safeTransfer calls
        deal(mockERC20, address(diamond), 5000 ether);
        deal(mockCollateralERC20, address(diamond), 5000 ether);

        // Mock vaultWithdrawERC20 and vaultSetRentalUser
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaultFactoryFacet.vaultSetRentalUser.selector), abi.encode(true));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));

        // Check lender claim was recorded with prepay minus treasury fee
        (address claimAsset, uint256 claimAmount, bool claimed) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertEq(claimAsset, mockERC20);
        assertGt(claimAmount, 0, "Lender should have prepay claim");
        assertFalse(claimed);
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerDefault ERC20 path when principal liquidity is Illiquid (skips KYC check).
    ///      The KYC check in the ERC20 branch should be skipped for illiquid principal assets.
    ///      We need to keep the principalAsset oracle returning Illiquid during triggerDefault too.
    function testTriggerDefaultERC20IlliquidPrincipalSkipsKYC() public {
        // Create loan with both assets illiquid
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockIlliquidERC20, LibVaipakam.AssetType.ERC20,
            5000 ether, 7500 ether, 30, 0, 0
        );
        // Keep mockERC20 (principalAsset) as Illiquid during triggerDefault so KYC is skipped.
        // Only restore the checkLiquidityOnActiveNetwork mock for collateral check.
        // Actually collateral is mockIlliquidERC20 which is already Illiquid.

        // Downgrade lender KYC to Tier0 — shouldn't matter since principal is illiquid
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier0);

        vm.warp(block.timestamp + 33 days + 3);

        // Should NOT revert with KYCRequired because illiquid principal is valued at $0
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));

        // Restore KYC and mocks
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier2);
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
    }

    /// @dev Tests triggerDefault NFT rental path where prepayAsset is illiquid (skips KYC check).
    function testTriggerDefaultNFTRentalIlliquidPrepaySkipsKYC() public {
        // Create NFT rental with mockERC20 as prepay asset but mock it illiquid for KYC check
        uint256 loanId = createAndAcceptOffer(
            mockNft721, mockERC20, LibVaipakam.AssetType.ERC721,
            100 ether, 1500 ether, 30, 1, 1
        );

        // After loan creation, set prepay liquidity to Illiquid for KYC bypass
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, mockERC20),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.liquidityAnswer.selector, mockERC20),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid, address(0))
        );

        // Downgrade lender KYC
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier0);

        vm.warp(block.timestamp + 33 days + 3);

        // Should NOT revert with KYCRequired because illiquid prepay asset is valued at $0
        deal(mockERC20, address(diamond), 5000 ether);
        deal(mockCollateralERC20, address(diamond), 5000 ether);
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaultFactoryFacet.vaultSetRentalUser.selector), abi.encode(true));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));

        // Restore
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier2);
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerDefault NFT rental KYC required when prepay is liquid and high value.
    function testTriggerDefaultNFTRentalKYCRequiredForLiquidPrepay() public {
        // Phase 1 pass-through default — enable enforcement for this path.
        AdminFacet(address(diamond)).setKYCEnforcement(true);
        uint256 loanId = createAndAcceptOffer(
            mockNft721, mockERC20, LibVaipakam.AssetType.ERC721,
            100 ether, 1500 ether, 30, 1, 1
        );

        // Downgrade lender KYC
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier0);

        vm.warp(block.timestamp + 33 days + 3);

        // prepayAmount = 100*30 = 3000 ether, price $1 → $3000 > KYC threshold $2000
        // With Tier0 KYC, should revert
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectRevert(IVaipakamErrors.KYCRequired.selector);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Restore
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier2);
    }

    /// @dev Tests triggerDefault liquid path where interestRecovered > interestPortion (capping).
    ///      This happens when proceeds > totalDebt (allocated = totalDebt), and
    ///      (allocated - principal) > interestPortion can happen when lateFees are large relative to proceeds.
    ///      Actually: allocated = min(proceeds, totalDebt). So allocated - principal = min(proceeds,totalDebt) - principal.
    ///      interestPortion = accruedInterest + lateFee. totalDebt = principal + interestPortion.
    ///      If proceeds >= totalDebt: allocated = totalDebt, interestRecovered = totalDebt - principal = interestPortion.
    ///      So capping only triggers when proceeds >= totalDebt → interestRecovered == interestPortion (no cap needed, but == still passes).
    ///      The cap is a safety check. Let's trigger the path with proceeds > totalDebt to at least exercise this line.
    function testTriggerDefaultLiquidInterestRecoveredCapping() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        // Warp minimal time past grace so interest is small
        uint256 endTime = block.timestamp + 30 days;
        uint256 grace = LibGraceSchedule.period(30, 0);
        vm.warp(endTime + grace + 1);

        // ZeroExProxyMock rate is 11/10 → proceeds = 1650 ether. totalDebt ~= 1005.
        // allocated = 1005, interestRecovered = 5, interestPortion ~= 5. No capping needed.
        // But let's ensure the path runs. Set rate very high so proceeds >> totalDebt.
        ZeroExProxyMock(mockZeroExProxy).setRate(3, 1); // 3x rate → proceeds = 4500 ether
        ERC20Mock(mockERC20).mint(address(mockZeroExProxy), 10000 ether);
        deal(mockERC20, address(diamond), 2000 ether);
        deal(mockCollateralERC20, address(diamond), 2000 ether);

        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Verify borrower surplus is large (since proceeds >> totalDebt)
        (, uint256 borrowerAmt,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);
        assertGt(borrowerAmt, 0, "Borrower should have large surplus");

        // Verify lender got at least principal + interest
        (, uint256 lenderAmt,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertGt(lenderAmt, 1000 ether, "Lender should get more than principal");

        vm.clearMockedCalls();
        ZeroExProxyMock(mockZeroExProxy).setRate(11, 10); // restore
    }

    /// @dev Tests triggerDefault ERC20 path where collateral is liquid but not collapsed
    ///      and lender gets vault creation failure → CrossFacetCallFailed in liquid swap path.
    function testTriggerDefaultLiquidLenderVaultFailureParks() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        vm.warp(block.timestamp + 33 days + 3);

        deal(mockERC20, address(diamond), 2000 ether);
        deal(mockCollateralERC20, address(diamond), 2000 ether);
        MockVaultWithdraw.deliversAll(address(diamond));

        // Swap succeeds but getOrCreateUserVault for lender fails
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(VaultFactoryFacet.getOrCreateUserVault.selector, lender),
            "vault fail"
        );

        // #3669 — the lender share cannot reach the lender's vault, so it
        // parks in the borrower's vault for the lender side; the loan defaults.
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted)
        );
        LibVaipakam.ParkedLeg memory leg = SettlementLegFacet(address(diamond)).getParkedLenderLeg(loanId);
        assertEq(leg.payer, borrower, "parked in the borrower's vault");
        assertGt(leg.amount, 0, "the lender share parked");
    }

    /// @dev Tests triggerDefault liquid path where triggerLiquidation sets loan to Defaulted
    ///      so the `if (loan.status != Defaulted)` block is SKIPPED (false branch).
    function testTriggerDefaultLiquidAlreadySetToDefaulted() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        vm.warp(block.timestamp + 33 days + 3);

        // Mock triggerLiquidation to succeed AND set loan status to Defaulted inside
        // We simulate this by mocking triggerLiquidation to return success
        // AND also mocking updateNFTStatus to succeed (they will be called in the not-Defaulted branch)
        // Since triggerLiquidation (real) sets loan.status = Defaulted, the check on line 249 is false.
        // We need to mock triggerLiquidation so the diamond's RiskFacet actually sets the status.
        // The real test: use the real triggerLiquidation flow which sets Defaulted.
        // Use vm.mockCall to mock triggerLiquidation to just work but NOT set the status via storage.
        // Instead: let's use the mock that does set the status by setting up real deal tokens.
        // #998 S15: collateral bumped to 2000, so the diamond must pre-hold
        // >= 2000 collateral for the swap's transferFrom (was 1500).
        deal(mockERC20, address(diamond), 3000 ether);
        deal(mockCollateralERC20, address(diamond), 3000 ether);
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");
        // Mock HF to be low so triggerLiquidation succeeds
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId), abi.encode(uint256(0)));

        // This should trigger liquidation which sets loan to Defaulted, then the outer `if (loan.status != Defaulted)` is false
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
        vm.clearMockedCalls();
    }

    // ─── Additional branch coverage tests ────────────────────────────────────

    /// @dev Tests triggerDefault liquid ERC20 path where allocated > loan.principal (TRUE branch)
    ///      AND borrowerSurplus > 0 (TRUE branch). Exercises surplus distribution to borrower vault.
    function testTriggerDefaultLiquidBorrowerSurplus() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        uint256 endTime = block.timestamp + 30 days;
        uint256 grace = LibGraceSchedule.period(30, 0);
        vm.warp(endTime + grace + 1);

        // Set very high swap rate so proceeds >> totalDebt → borrowerSurplus > 0
        ZeroExProxyMock(mockZeroExProxy).setRate(5, 1); // 5x rate
        ERC20Mock(mockERC20).mint(address(mockZeroExProxy), 20000 ether);
        deal(mockERC20, address(diamond), 2000 ether);
        deal(mockCollateralERC20, address(diamond), 2000 ether);

        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Verify borrower got surplus
        (, uint256 borrowerAmt,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);
        assertGt(borrowerAmt, 0, "Borrower should have surplus when proceeds >> debt");

        // Verify lender got more than principal (interest recovered)
        (, uint256 lenderAmt,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertGt(lenderAmt, 1000 ether, "Lender should get principal + interest minus treasury");

        vm.clearMockedCalls();
        ZeroExProxyMock(mockZeroExProxy).setRate(11, 10);
    }

    /// @dev Tests triggerDefault NFT rental path fully, covering:
    ///      - resetNFTRenter (vaultSetRentalUser)
    ///      - bufferAmount to treasury
    ///      - prepayAmount treasury fee deduction
    ///      - prepayToLender distribution
    function testTriggerDefaultNFTRentalFullPath() public {
        uint256 loanId = createAndAcceptOffer(
            mockNft721, mockERC20, LibVaipakam.AssetType.ERC721,
            100 ether, 1500 ether, 30, 1, 1
        );

        vm.warp(block.timestamp + 33 days + 3);

        // Give diamond enough ERC20 for distributions
        deal(mockERC20, address(diamond), 50000 ether);
        deal(mockCollateralERC20, address(diamond), 50000 ether);

        // Mock cross-facet calls for NFT rental default path
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaultFactoryFacet.vaultSetRentalUser.selector), abi.encode(true));
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));

        vm.clearMockedCalls();
    }

    /// @dev Tests triggerDefault liquid ERC20 where swap fails → fallback to full collateral transfer.
    ///      Exercises the `if (!success)` branch after the 0x swap call.
    function testTriggerDefaultLiquidSwapFails_FallbackPath() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        vm.warp(block.timestamp + 33 days + 3);

        // #1566 S2b: the REAL producer runs (no mocked vault withdraw, no
        // Diamond funding); the failed sale is undone and `enterFallback`
        // takes custody in the borrower's vault.
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");
        uint256 diamondCol0 = IERC20(mockCollateralERC20).balanceOf(address(diamond));

        // Make swap revert (mock the 0x proxy to fail)
        vm.mockCallRevert(
            address(mockZeroExProxy),
            abi.encodeWithSelector(IZeroExProxy.swap.selector),
            "swap failed"
        );

        // Pilot — primary-key-only payload + companion state-change event
        // LoanFallbackPending fires in the same tx (EventSourcingAudit §1.4 + §1.5).
        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectEmit(true, false, false, true);
        emit DefaultedFacet.LiquidationFallback(loanId);
        vm.expectEmit(true, true, false, true);
        emit DefaultedFacet.LoanFallbackPending(
            loanId,
            lender,
            true,
            LibVaipakam.LoanStatus.FallbackPending
        );
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Loan should be defaulted via fallback
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.FallbackPending));
        _assertVaultHeldFallbackEntry(loanId, diamondCol0);

        vm.clearMockedCalls();
    }

    /// @dev Tests triggerDefault ERC20 path where liquid collateral value has collapsed
    ///      (LTV > 110% or HF < 1) — exercises the collateral-value-collapsed full-transfer branch
    ///      with ERC20 collateral type specifically.
    function testTriggerDefaultLiquidCollateralCollapsedERC20Transfer() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        vm.warp(block.timestamp + 33 days + 3);

        // #1192 (Pass-2 C1) — mock a genuine LTV>110% collapse via `calculateLTV`.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId),
            abi.encode(uint256(12000))
        );

        deal(mockERC20, address(diamond), 2000 ether);
        deal(mockCollateralERC20, address(diamond), 2000 ether);
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerDefault when collateral is illiquid without illiquidConsent → revert LiquidationFailed.
    ///      Exercises the else branch that reverts when no consent given.
    function testTriggerDefaultIlliquidNoConsentRevertsLiquidationFailed() public {
        // Create a loan with illiquid collateral, but NO illiquid consent
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockIlliquidERC20, LibVaipakam.AssetType.ERC20,
            5000 ether, 7500 ether, 30, 0, 0
        );

        // Flip riskAndTermsConsentFromBoth to false via TestMutatorFacet
        LibVaipakam.Loan memory loanNoConsent = LoanFacet(address(diamond)).getLoanDetails(loanId);
        loanNoConsent.riskAndTermsConsentFromBoth = false;
        loanNoConsent.prepayAsset = address(0);
        loanNoConsent.collateralAssetType = LibVaipakam.AssetType.ERC20;
        TestMutatorFacet(address(diamond)).setLoan(loanId, loanNoConsent);

        vm.warp(block.timestamp + 33 days + 3);

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectRevert(IVaipakamErrors.LiquidationFailed.selector);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Restore
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
    }

    /// @dev Tests triggerDefault ERC20 path where allocated <= loan.principal (no treasury fee).
    ///      Mocks swap to return low proceeds directly.
    function testTriggerDefaultLiquidAllocatedBelowPrincipal() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        uint256 endTime = block.timestamp + 30 days;
        uint256 grace = LibGraceSchedule.period(30, 0);
        vm.warp(endTime + grace + 1);

        // #2796 — the collateral is worth too little to cover the debt: at
        // $0.5 the 2000 pledged is worth 1000, below principal plus interest
        // and charges, so the plan sells ALL of it. The swap delivers at the
        // oracle rate (1/2), which clears the worst-case floor; a route
        // delivering below the floor would be refused and the loan would go
        // to the in-kind fallback instead.
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            abi.encode(5e7, 8)
        );
        ZeroExProxyMock(address(mockZeroExProxy)).setRate(1, 2);
        deal(mockERC20, address(diamond), 2000 ether);
        deal(mockCollateralERC20, address(diamond), 2000 ether);

        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        ForcedSaleFacet.ForcedSalePlan memory plan = forcedSalePlan(
            address(diamond), loanId, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault
        );
        assertFalse(plan.covered, "fixture: the whole collateral cannot cover the debt");
        assertEq(plan.sell, 2000 ether, "an uncovered sale sells all the collateral");
        DefaultedFacet(address(diamond)).triggerDefault(loanId, plan.sell, defaultAdapterCalls());

        // Verify: nothing left for the borrower (all collateral sold, proceeds < debt)
        (, uint256 borrowerAmt,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);
        assertEq(borrowerAmt, 0, "No collateral left when every unit was sold");
        (, uint256 surplusAmt,) = ClaimViewFacet(address(diamond)).getBorrowerSurplusClaim(loanId);
        assertEq(surplusAmt, 0, "No surplus when proceeds < principal");

        // Verify lender got less than principal (loss)
        (, uint256 lenderAmt,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertLt(lenderAmt, 1000 ether, "Lender bears loss when undercollateralized");

        vm.clearMockedCalls();
    }

    /// @dev Tests triggerDefault NFT rental path with ERC1155 asset type (line 88 FALSE, 369 TRUE).
    ///      Uses ERC1155 asset type for the lending asset to exercise the NFT-specific handling.
    function testTriggerDefaultNFTRentalERC1155FullPath() public {
        // Create NFT rental loan with ERC1155 asset type
        // We'll use mockNft721 address but set assetType to ERC1155 via storage
        // First create with ERC721 (which existing helper supports), then override assetType
        uint256 loanId = createAndAcceptOffer(
            mockNft721, mockERC20, LibVaipakam.AssetType.ERC721,
            100 ether, 1500 ether, 30, 1, 1
        );

        // Override assetType to ERC1155 via TestMutatorFacet
        LibVaipakam.Loan memory loanOverride1155 = LoanFacet(address(diamond)).getLoanDetails(loanId);
        loanOverride1155.assetType = LibVaipakam.AssetType.ERC1155;
        TestMutatorFacet(address(diamond)).setLoan(loanId, loanOverride1155);

        vm.warp(block.timestamp + 33 days + 3);
        deal(mockERC20, address(diamond), 50000 ether);
        deal(mockCollateralERC20, address(diamond), 50000 ether);

        vm.mockCall(address(diamond), abi.encodeWithSelector(VaultFactoryFacet.vaultSetRentalUser.selector), abi.encode(true));
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerDefault _fullCollateralTransferFallback first NFT update fails.
    function testTriggerDefaultFallbackLenderNFTUpdateFails() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        vm.warp(block.timestamp + 33 days + 3);

        deal(mockERC20, address(diamond), 2000 ether);
        deal(mockCollateralERC20, address(diamond), 2000 ether);
        MockVaultWithdraw.deliversAll(address(diamond));

        // Swap fails → fallback
        vm.mockCallRevert(
            address(mockZeroExProxy),
            abi.encodeWithSelector(IZeroExProxy.swap.selector),
            "swap fail"
        );

        // NFT update fails in fallback
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            "nft update fail"
        );

        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectRevert(bytes("nft update fail"));
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerDefault _fullCollateralTransferFallback get lender vault fails.
    // Removed: testTriggerDefaultFallbackGetLenderVaultFails.
    // Same rationale as RiskFacet's removed twin — the fallback path no
    // longer resolves the LENDER's vault at entry (#1566 S2b: the entry
    // returns the collateral to the borrower's vault under the lien; the
    // lender's vault is reached only at claim time), so this branch is
    // unreachable.
    function testTriggerDefaultFallbackGetLenderVaultFails_Removed() public {}

    /// @dev Tests triggerDefault liquid collateral collapsed path with ERC20 collateral transfer.
    ///      Exercises the isCollateralValueCollapsed=true && liquid branch.
    function testTriggerDefaultLiquidCollapsedERC20CollateralTransfer() public {
        uint256 loanId = createAndAcceptOffer(mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0 // #998 S15: coll 1500->2000 (create floor)
        );
        vm.warp(block.timestamp + 33 days + 3);

        // #1192 (Pass-2 C1) — mock a genuine LTV>110% collapse via `calculateLTV`.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId),
            abi.encode(uint256(12000))
        );

        deal(mockERC20, address(diamond), 2000 ether);
        deal(mockCollateralERC20, address(diamond), 2000 ether);
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Defaulted));

        // Lender claim should be on collateral (not principal, since no swap)
        (address claimAsset,,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertEq(claimAsset, mockCollateralERC20);
        vm.clearMockedCalls();
    }

    /// @dev Tests triggerDefault NFT path where vaultSetRentalUser (reset renter) fails.
    function testTriggerDefaultNFTResetRenterFails() public {
        uint256 loanId = createAndAcceptOffer(
            mockNft721, mockERC20, LibVaipakam.AssetType.ERC721,
            100 ether, 1500 ether, 30, 1, 1
        );
        vm.warp(block.timestamp + 33 days + 3);

        deal(mockERC20, address(diamond), 50000 ether);
        deal(mockCollateralERC20, address(diamond), 50000 ether);
        vm.mockCallRevert(address(diamond), abi.encodeWithSelector(VaultFactoryFacet.vaultSetRentalUser.selector), "set user fail");

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectRevert(bytes("set user fail"));
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
    }

    // ─── #2374 — what the loan owed at default is recorded ───────────────

    /// What `loanId` owes right now on the forced-close basis: principal,
    /// per-second accrued interest net of interest settled, and the late fee.
    function _owedNow(uint256 loanId)
        internal
        view
        returns (uint256 principal, uint256 interest, uint256 lateFee)
    {
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        principal = loan.principal;
        uint256 start = loan.interestAccrualStart != 0 ? loan.interestAccrualStart : loan.startTime;
        interest = (principal * loan.interestRateBps * (block.timestamp - start))
            / (365 days * BASIS_POINTS) - loan.interestSettled;
        uint256 endTime = loan.startTime + loan.durationDays * 1 days;
        uint256 daysLate = (block.timestamp - endTime) / 1 days;
        uint256 feeBps = 100 + daysLate * 50;
        if (feeBps > 500) feeBps = 500;
        lateFee = (principal * feeBps) / 10000;
    }

    function _assertOwedRecorded(
        uint256 loanId,
        uint256 principal,
        uint256 interest,
        uint256 lateFee,
        bool viaFallback
    ) internal view {
        (uint256 p, uint256 i, uint256 l, uint64 at, bool vf) =
            ClaimViewFacet(address(diamond)).getOwedAtDefault(loanId);
        assertEq(p, principal, "principal at default");
        assertEq(i, interest, "interest at default");
        assertEq(l, lateFee, "late fee at default");
        assertEq(at, uint64(block.timestamp), "recorded at the default");
        assertEq(vf, viaFallback, "fallback flag");
    }

    /// A time-based default records what the loan owed at that block, on the
    /// same basis the close settled its debt on.
    function test_2374_aTimeDefaultRecordsWhatTheLoanOwed() public {
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0
        );
        vm.warp(block.timestamp + 30 days + LibGraceSchedule.period(30, 0) + 1);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            abi.encode(5e7, 8)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(0.5e18))
        );
        deal(mockERC20, address(diamond), 3000 ether);
        deal(mockCollateralERC20, address(diamond), 3000 ether);
        (uint256 p, uint256 i, uint256 l) = _owedNow(loanId);
        assertGt(i, 0, "precondition: interest accrued");
        assertGt(l, 0, "precondition: a late fee is due");

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.expectEmit(true, true, false, true);
        emit LibOwedAtDefault.OwedAtDefaultRecorded(loanId, mockERC20, p, i, l, false);
        vm.prank(lender);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted)
        );
        _assertOwedRecorded(loanId, p, i, l, false);
    }

    /// An HF liquidation records it too.
    function test_2374_anHfLiquidationRecordsWhatTheLoanOwed() public {
        uint256 loanId = createAndAcceptOffer(
            mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20,
            1000 ether, 2000 ether, 30, 0, 0
        );
        vm.warp(block.timestamp + 10 days);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            abi.encode(5e7, 8)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(0.5e18))
        );
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        uint256 interest = (loan.principal * loan.interestRateBps * 10 days) / (365 days * BASIS_POINTS);
        assertGt(interest, 0, "precondition: interest accrued");

        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        RiskFacet(address(diamond)).triggerLiquidation(loanId, sellQuote, defaultAdapterCalls());

        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted)
        );
        // Before maturity: no late fee.
        _assertOwedRecorded(loanId, loan.principal, interest, 0, false);
    }

    /// An NFT rental's "principal" is a daily fee and its claim is the NFT, so
    /// nothing is recorded for it.
    function test_2374_anNftRentalDefaultRecordsNothing() public {
        uint256 loanId = createAndAcceptOffer(
            mockNft721, mockERC20, LibVaipakam.AssetType.ERC721,
            10 ether, 1500 ether, 30, 1, 1
        );
        vm.warp(block.timestamp + 30 days + LibGraceSchedule.period(30, 0) + 1);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.prank(lender);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "precondition: the rental defaulted"
        );
        (, , , uint64 at,) = ClaimViewFacet(address(diamond)).getOwedAtDefault(loanId);
        assertEq(at, 0, "no record for a rental");
    }

    // ─── A lender token passed to an address with no vault, flagged later ───
    //
    // Vault creation is refused for a flagged address. A lender token may be
    // given to an address that has never had a vault, and that address may be
    // flagged afterwards. Every close-out someone else starts (the borrower's
    // full or part repayment, a default, a liquidation) must still complete,
    // holding the lender side's money in the STORED lender's vault for the
    // holder's later claim. None may need the holder's vault to exist, and
    // none may create it.

    /// @dev Opens a liquid loan, moves its lender token to a fresh address
    ///      with no vault, then flags that address.
    function _lenderTokenToVaultlessThenFlag(bool partialRepay)
        internal
        returns (uint256 loanId, address holder, MockSanctionsList m)
    {
        _allowPartialRepay = partialRepay;
        loanId = createAndAcceptOffer(
            mockERC20, mockCollateralERC20, LibVaipakam.AssetType.ERC20, 1000 ether, 2000 ether, 30, 0, 0
        );
        _allowPartialRepay = false;
        LibVaipakam.Loan memory l0 = LoanFacet(address(diamond)).getLoanDetails(loanId);
        holder = makeAddr("vaultlessLenderHolder");
        assertEq(VaultFactoryFacet(address(diamond)).getUserVaultAddress(holder), address(0), "fixture: no vault");
        LibTestPositionNFT.waitOutCooldown(address(diamond), l0.lenderTokenId);
        vm.prank(l0.lender);
        LibTestPositionNFT.core(address(diamond)).transferFrom(l0.lender, holder, l0.lenderTokenId);
        m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(holder, true);
    }

    function _assertHeldForVaultlessHolder(uint256 loanId, address holder) internal view {
        assertEq(
            VaultFactoryFacet(address(diamond)).getUserVaultAddress(holder),
            address(0),
            "no step created the flagged holder's vault"
        );
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(l.lender, lender, "the stored lender is unchanged (consolidation skipped the flagged holder)");
        assertEq(
            LibTestPositionNFT.core(address(diamond)).ownerOf(l.lenderTokenId),
            holder,
            "the flagged holder still holds the lender token"
        );
    }

    /// @dev The holder, once cleared, claims: its vault is created then and
    ///      receives the held money.
    function _clearAndClaim(uint256 loanId, address holder, MockSanctionsList m) internal {
        vm.clearMockedCalls();
        m.setFlagged(holder, false);
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        address v = VaultFactoryFacet(address(diamond)).getUserVaultAddress(holder);
        assertTrue(v != address(0), "the claim opened the cleared holder's vault");
        assertGt(IERC20(mockERC20).balanceOf(v), 0, "and paid the held money into it");
    }

    function test_vaultlessFlaggedLenderHolder_fullRepayCompletes_heldForClaim() public {
        (uint256 loanId, address holder, MockSanctionsList m) = _lenderTokenToVaultlessThenFlag(false);
        vm.warp(block.timestamp + 10 days);
        deal(mockERC20, borrower, 100_000 ether);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "the repayment completed"
        );
        (, uint256 owed, ) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertGe(owed, 1000 ether, "principal and interest owed to the lender position");
        address storedVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        assertGe(IERC20(mockERC20).balanceOf(storedVault), owed, "held in the stored lender's vault");
        _assertHeldForVaultlessHolder(loanId, holder);
        _clearAndClaim(loanId, holder, m);
    }

    function test_vaultlessFlaggedLenderHolder_partRepayCompletes_heldForClaim() public {
        (uint256 loanId, address holder, ) = _lenderTokenToVaultlessThenFlag(true);
        vm.warp(block.timestamp + 10 days);
        address storedVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        uint256 before = IERC20(mockERC20).balanceOf(storedVault);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(loanId, 400 ether);

        (, , , , , , uint256 held, ) = ClaimViewFacet(address(diamond)).getClaimable(loanId, true);
        assertGe(held, 400 ether, "the part repayment is held for the lender position");
        assertEq(IERC20(mockERC20).balanceOf(storedVault) - before, held, "in the stored lender's vault");
        _assertHeldForVaultlessHolder(loanId, holder);

        // The flagged holder cannot take it while flagged.
        vm.prank(holder);
        vm.expectRevert();
        ClaimFacet(address(diamond)).claimHeldForLender(loanId);
    }

    function test_vaultlessFlaggedLenderHolder_defaultCompletes_heldForClaim() public {
        (uint256 loanId, address holder, MockSanctionsList m) = _lenderTokenToVaultlessThenFlag(false);
        vm.warp(block.timestamp + 30 days + LibGraceSchedule.period(30, 0) + 1);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            abi.encode(5e7, 8)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(0.5e18))
        );
        deal(mockERC20, address(diamond), 3000 ether);
        deal(mockCollateralERC20, address(diamond), 3000 ether);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        vm.prank(makeAddr("someKeeper"));
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "the default completed"
        );
        (, uint256 owed, ) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertGt(owed, 0, "the lender position's proceeds are recorded");
        address storedVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        assertGe(IERC20(mockERC20).balanceOf(storedVault), owed, "held in the stored lender's vault");
        _assertHeldForVaultlessHolder(loanId, holder);
        _clearAndClaim(loanId, holder, m);
    }

    function test_vaultlessFlaggedLenderHolder_liquidationCompletes_heldForClaim() public {
        (uint256 loanId, address holder, MockSanctionsList m) = _lenderTokenToVaultlessThenFlag(false);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            abi.encode(5e7, 8)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(0.5e18))
        );
        ForcedSaleFacet.ForcedSalePlan memory plan =
            forcedSalePlan(address(diamond), loanId, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        vm.prank(makeAddr("someLiquidator"));
        RiskFacet(address(diamond)).triggerLiquidation(loanId, plan.sell, defaultAdapterCalls());

        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "the liquidation completed"
        );
        (, uint256 owed, ) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertGt(owed, 0, "the lender position's proceeds are recorded");
        address storedVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        assertGe(IERC20(mockERC20).balanceOf(storedVault), owed, "held in the stored lender's vault");
        _assertHeldForVaultlessHolder(loanId, holder);
        _clearAndClaim(loanId, holder, m);
    }

    // ── A rented item's collection cannot hold a close-out ─────────────
    //    The vault's own record ends the rental; the copy on the
    //    collection's user role is capped and best-effort on a clearing,
    //    and fails closed on an opening.

    function _misbehaveFromNow(uint8 mode) internal {
        vm.etch(mockNft721, type(MisbehavingRentableNFT721).runtimeCode);
        MisbehavingRentableNFT721(mockNft721).setMode(mode);
    }

    function _defaultRental(uint8 mode) internal returns (uint256 loanId) {
        loanId = createAndAcceptOffer(
            mockNft721, mockERC20, LibVaipakam.AssetType.ERC721, 10 ether, 1500 ether, 30, 1, 1
        );
        _misbehaveFromNow(mode);
        vm.warp(block.timestamp + 30 days + LibGraceSchedule.period(30, 0) + 1);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        if (mode == 1 || mode == 2) {
            address lv = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
            vm.expectEmit(true, true, false, false, lv);
            emit VaipakamVaultImplementation.RenterForwardFailed(mockNft721, 1);
        }
        vm.prank(lender);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "the default settles"
        );
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        assertEq(VaipakamVaultImplementation(vault).userOf(mockNft721, 1), address(0), "the vault's record is cleared");
    }

    function test_rentalDefault_collectionRevertsOnClear_stillSettles() public {
        _defaultRental(1);
    }

    function test_rentalDefault_collectionBurnsGasOnClear_stillSettles() public {
        _defaultRental(2);
    }

    function test_rentalDefault_probeBurnsGas_stillSettles() public {
        _defaultRental(3);
    }

    function test_rentalOpen_collectionRefusesTheUserRole_failsClosed() public {
        _misbehaveFromNow(1);
        vm.expectRevert();
        this.openRentalExternal();
        assertEq(MisbehavingRentableNFT721(mockNft721).userOf(1), address(0), "no renter recorded");
    }

    /// @dev External hop so `expectRevert` sees the whole accept.
    function openRentalExternal() external returns (uint256) {
        return createAndAcceptOffer(
            mockNft721, mockERC20, LibVaipakam.AssetType.ERC721, 10 ether, 1500 ether, 30, 1, 1
        );
    }

    /// @dev The vault's own opening refuses by name when the collection
    ///      refuses its user-role copy, naming the collection and the token;
    ///      a clearing on the same collection only logs.
    function test_rentalForward_refusedOpeningIsNamed_clearingOnlyLogs() public {
        createAndAcceptOffer(mockNft721, mockERC20, LibVaipakam.AssetType.ERC721, 10 ether, 1500 ether, 30, 1, 1);
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        _misbehaveFromNow(1);
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(VaipakamVaultImplementation.RenterForwardRefused.selector, mockNft721, uint256(1))
        );
        VaipakamVaultImplementation(vault).setUser(mockNft721, 1, makeAddr("renter2"), uint64(block.timestamp + 1 days));

        vm.expectEmit(true, true, false, false, vault);
        emit VaipakamVaultImplementation.RenterForwardFailed(mockNft721, 1);
        vm.prank(address(diamond));
        VaipakamVaultImplementation(vault).setUser(mockNft721, 1, address(0), 0);
        assertEq(VaipakamVaultImplementation(vault).userOf(mockNft721, 1), address(0), "the record is cleared");
    }

    function test_rentalForward_starvedCallIsRefusedByName() public {
        uint256 loanId = createAndAcceptOffer(
            mockNft721, mockERC20, LibVaipakam.AssetType.ERC721, 10 ether, 1500 ether, 30, 1, 1
        );
        loanId;
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        vm.prank(address(diamond));
        vm.expectRevert(VaipakamVaultImplementation.CollectionCallGasShort.selector);
        VaipakamVaultImplementation(vault).setUser{gas: 120_000}(mockNft721, 1, address(0), 0);
    }
}
