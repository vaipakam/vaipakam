// test/AddCollateralFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibTestCollateralCut} from "./helpers/LibTestCollateralCut.sol";
import {LibTestTermsCut} from "./helpers/LibTestTermsCut.sol";
import {LibTestAcceptTermsCut} from "./helpers/LibTestAcceptTermsCut.sol";
import {LibTestLoanOpenRecordCut} from "./helpers/LibTestLoanOpenRecordCut.sol"; // #3851
import {LibTestCadenceAdmissionCut} from "./helpers/LibTestCadenceAdmissionCut.sol"; // #4475
import {LibTestRateLinkCut} from "./helpers/LibTestRateLinkCut.sol";
import {LibTestClaimViewCut} from "./helpers/LibTestClaimViewCut.sol";
import {LibTestProtectedCut} from "./helpers/LibTestProtectedCut.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestSettlementLeg} from "./helpers/LibTestSettlementLeg.sol";
import {LibTestVaultEndpoints} from "./helpers/LibTestVaultEndpoints.sol";
import {Test} from "forge-std/Test.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {FeeEntitlementFacet} from "../src/facets/FeeEntitlementFacet.sol";
import {OfferAcceptFeeFacet} from "../src/facets/OfferAcceptFeeFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {EncumbranceMutateFacet} from "../src/facets/EncumbranceMutateFacet.sol";
import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {ERC20Mock} from "../test/mocks/ERC20Mock.sol";
import {FallbackCustodyFacet} from "../src/facets/FallbackCustodyFacet.sol";
import {SwapAttemptFacet} from "../src/facets/SwapAttemptFacet.sol";
import {TreasuryFeeFacet} from "../src/facets/TreasuryFeeFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {OfferBookFacet} from "../src/facets/OfferBookFacet.sol";
import {TestOfferFloor} from "./helpers/TestOfferFloor.sol";
import {HelperTest} from "./HelperTest.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ZeroExProxyMock} from "./mocks/ZeroExProxyMock.sol";
import {MockZeroExLegacyAdapter} from "./mocks/MockZeroExLegacyAdapter.sol";
import {MockRentableNFT721} from "./mocks/MockRentableNFT721.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {VPFIDiscountAccumulatorFacet} from "../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title AddCollateralFacetTest
 * @notice Tests the AddCollateralFacet which allows borrowers to top up liquid
 *         ERC-20 collateral on active loans to reduce LTV and avoid liquidation.
 */
contract AddCollateralFacetTest is Test {
    VaipakamDiamond diamond;
    address owner;
    address lender;
    address borrower;
    // #662 — borrower accepts offers, so it needs a key to sign AcceptTerms.
    uint256 borrowerPk;
    address mockERC20;
    address mockCollateralERC20;
    address mockIlliquidERC20;
    address mockNft721;
    address mockZeroExProxy;

    uint256 constant BASIS_POINTS = 10000;

    // Facet instances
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

        mockERC20 = address(new ERC20Mock("MockLiquid", "MLQ", 18));
        mockCollateralERC20 = address(new ERC20Mock("MockCollateral", "MCK", 18));
        mockIlliquidERC20 = address(new ERC20Mock("MockIlliquid", "MIL", 18));
        mockNft721 = address(new MockRentableNFT721());
        mockZeroExProxy = address(new ZeroExProxyMock());

        ERC20Mock(mockERC20).mint(lender, 100000 ether);
        ERC20Mock(mockERC20).mint(borrower, 100000 ether);
        ERC20Mock(mockCollateralERC20).mint(lender, 100000 ether);
        ERC20Mock(mockCollateralERC20).mint(borrower, 100000 ether);
        ERC20Mock(mockIlliquidERC20).mint(borrower, 100000 ether);
        MockRentableNFT721(mockNft721).mint(lender, 1);
        ERC20Mock(mockERC20).mint(address(mockZeroExProxy), 1000000 ether);
        ERC20Mock(mockCollateralERC20).mint(address(mockZeroExProxy), 1000000 ether);
        ZeroExProxyMock(mockZeroExProxy).setRate(11, 10);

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
        helperTest = new HelperTest();
        vaultImpl = new VaipakamVaultImplementation(address(0), LibTestVaultEndpoints.treasuryOnly(), LibTestVaultEndpoints.codeSet());

        // Cut all facets
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](28);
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
        cuts[18] = IDiamondCut.FacetCut({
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
        // #407 PR 3 (2026-06-12) — encumbrance mutate facet.
        EncumbranceMutateFacet encumbranceMutateFacet = EncumbranceMutateFacet(ArtifactDeploy.deploy(type(EncumbranceMutateFacet).name));
        cuts[16] = IDiamondCut.FacetCut({
            facetAddress: address(encumbranceMutateFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getEncumbranceMutateFacetSelectors()
        });
        // #658 — eager consolidation cross-facet entry; the liquidation family
        // routes its #594 close-out consolidation through this facet.
        cuts[17] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ConsolidationFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getConsolidationFacetSelectors()
        });

        // #1566 S2a - RiskFacet, DefaultedFacet and ClaimFacet reach the
        // fallback custody flows (entry, retry swap, in-kind distribution)
        // through a Diamond self-call into FallbackCustodyFacet, the one host
        // of those flows. A hand-built Diamond that cuts any of the three must
        // cut this host too, or a failed-swap liquidation or default and the
        // fallback claim revert FunctionDoesNotExist at that self-call.
        cuts[19] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FallbackCustodyFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFallbackCustodyFacetSelectors()
        });
        // #2472 - every failover seller (Risk, Defaulted, RepayPeriodic,
        // Treasury, SwapToRepay, FallbackCustody) runs each swap attempt by a
        // self-call into SwapAttemptFacet. A hand-built Diamond that cuts any
        // of them must cut this host too, or every attempt is refused
        // SwapAttemptHostMissing.
        cuts[20] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SwapAttemptFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSwapAttemptFacetSelectors()
        });
        // #2440 - every fee-charging facet (Repay, Preclose, Refinance,
        // EarlyWithdrawal, Defaulted, RepayPeriodic, OfferAcceptFee) moves a
        // fee into the treasury by a self-call into TreasuryFeeFacet. A
        // hand-built Diamond that cuts any of them must cut this host too, or
        // the fee reverts FunctionDoesNotExist at that self-call.
        cuts[21] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(TreasuryFeeFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getTreasuryFeeFacetSelectors()
        });
        // #2419 - RiskFacet (LTV / HF) and the offer facets value every amount
        // through NumeraireValueFacet by self-call, so a hand-built Diamond
        // that cuts any of them must cut this host too.
        cuts[22] = IDiamondCut.FacetCut({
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

        // #3360 - every ERC-20 accept stamps the loan's fee-entitlement record
        // (its loan-side reward cap) through a self-call to FeeEntitlementFacet.
        cuts[25] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FeeEntitlementFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFeeEntitlementFacetSelectors()
        });
        // #3562 — every lender token's holder is recorded by the accumulator
        // facet, so a Diamond that mints position NFTs must route it.
        cuts[26] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(VPFIDiscountAccumulatorFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVpfiDiscountAccumulatorFacetSelectors()
        });
        // Test-only writes of a loan's stored fields.
        cuts[27] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(TestMutatorFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getTestMutatorFacetSelectors()
        });
        cuts = LibTestCollateralCut.withCollateralHosts(cuts); // #3685
        cuts = LibTestCadenceAdmissionCut.withCadenceHost(cuts); // #4475
        cuts = LibTestLoanOpenRecordCut.withLoanOpenRecordHost(LibTestAcceptTermsCut.withAcceptTermsHost(
            LibTestRateLinkCut.withRateLinkHost(LibTestTermsCut.withTermsHost(cuts))
        )); // #3734, #3635 A
        cuts = LibTestClaimViewCut.withClaimView(cuts); // the claim reads
        IDiamondCut(address(diamond)).diamondCut(LibTestProtectedCut.withProtected(cuts), address(0), "");
        LibTestSettlementLeg.install(address(diamond)); // #3669
        // #3242 — wei-sized offers below the $10 floor; see {TestOfferFloor}.
        TestOfferFloor.lower(address(diamond));

        // Initialize access control roles (must be first — all admin calls require roles)
        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();

        // Init admin state
        LibTestVaultBeacon.install(address(diamond), address(this));
        // An NFT an owner sends to its vault is booked by the depository.
        LibTestVaultBeacon.installDepository(address(diamond));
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

        // Token approvals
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

        // Oracle mocks
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOracleLiquidity(mockIlliquidERC20, LibVaipakam.LiquidityStatus.Illiquid);
        mockOracleLiquidity(mockNft721, LibVaipakam.LiquidityStatus.Illiquid);
        mockOraclePrice(mockERC20, 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1e8, 8);

        // Country / KYC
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

        // Risk params and HF/LTV mocks
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector), abi.encode(2e18));
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector), abi.encode(6666));
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(mockERC20, 8000);
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(mockCollateralERC20, 8000);
        // No tier-liquidation-LTV pin needed here — `calculateHealthFactor`
        // is mocked at the diamond level (line 200), so the loan-init HF
        // check never hits real math against `loan.liquidationLtvBpsAtInit`.

        // Vault approvals
        vm.prank(lender);
        ERC20(mockERC20).approve(VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender), type(uint256).max);
        vm.prank(borrower);
        ERC20(mockERC20).approve(VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower), type(uint256).max);
        vm.prank(lender);
        ERC20(mockCollateralERC20).approve(VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender), type(uint256).max);
        vm.prank(borrower);
        ERC20(mockCollateralERC20).approve(VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower), type(uint256).max);
        vm.prank(borrower);
        ERC20(mockIlliquidERC20).approve(VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower), type(uint256).max);
        vm.prank(lender);
        IERC721(mockNft721).setApprovalForAll(VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender), true);
    }

    /// @dev Creates a lender offer and borrower accepts it to initiate a liquid ERC20 loan.
    function _createActiveLiquidLoan() internal returns (uint256 loanId) {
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
                collateralAmount: 2000 ether, // #998 S15 (#900/#1101): above the ~1875 create floor (was 1500)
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
                collateralAmountMax: 2000 ether, // #998 S15 (#900/#1101): above the ~1875 create floor (was 1500)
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
        LibAcceptTestSigner.signAndAccept(
            address(diamond), borrower, borrowerPk, offerId
        );
        loanId = 1;
    }

    /// @dev Creates a loan with illiquid collateral (mockIlliquidERC20).
    function _createActiveIlliquidLoan() internal returns (uint256 loanId) {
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
                collateralAmount: 2000 ether, // #998 S15 (#900/#1101): above the ~1875 create floor (was 1500)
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
                collateralAmountMax: 2000 ether, // #998 S15 (#900/#1101): above the ~1875 create floor (was 1500)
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
        LibAcceptTestSigner.signAndAccept(
            address(diamond), borrower, borrowerPk, offerId
        );
        loanId = 1;
    }

    // ─── addCollateral — success ──────────────────────────────────────────────

    function testAddCollateralSuccess() public {
        uint256 loanId = _createActiveLiquidLoan();

        LibVaipakam.Loan memory loanBefore = LoanFacet(address(diamond)).getLoanDetails(loanId);
        uint256 addAmount = 500 ether;

        vm.prank(borrower);
        vm.expectEmit(true, true, false, false);
        emit AddCollateralFacet.CollateralAdded(loanId, borrower, addAmount, loanBefore.collateralAmount + addAmount, 0, 0, false);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, addAmount);

        LibVaipakam.Loan memory loanAfter = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loanAfter.collateralAmount, loanBefore.collateralAmount + addAmount);
    }

    /// @dev PLT-065: while the list cannot be read, a holder confirmed flagged
    ///      earlier cannot add collateral; any other holder can.
    function testAddCollateral_outage_onlyAConfirmedFlagRefuses() public {
        uint256 loanId = _createActiveLiquidLoan();
        uint256 before = LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount;
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet p = ProfileFacet(address(diamond));
        p.setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);
        p.refreshSanctionsFlag(borrower);
        m.setRevertOnRead(true);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, borrower));
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 100 ether);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount, before, "nothing added");
        m.setRevertOnRead(false);
        m.setFlagged(borrower, false);
        p.refreshSanctionsFlag(borrower);
        m.setRevertOnRead(true);
        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 100 ether);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount, before + 100 ether);
    }

    /// @dev #3887 — a top-up adds backing, so the per-asset pause leaves it
    ///      open whichever of the loan's assets is paused (as the global pause
    ///      already does, D2).
    function testAddCollateral_openWhileEitherAssetPaused() public {
        uint256 loanId = _createActiveLiquidLoan();
        uint256 before = LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount;
        AdminFacet(address(diamond)).pauseAsset(mockCollateralERC20, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        AdminFacet(address(diamond)).pauseAsset(mockERC20, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));

        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 100 ether);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount, before + 100 ether, "the top-up ran");
    }

    function testAddCollateralMovesTokensIntoVault() public {
        uint256 loanId = _createActiveLiquidLoan();

        address borrowerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        uint256 vaultBalBefore = IERC20(mockCollateralERC20).balanceOf(borrowerVault);
        uint256 borrowerBalBefore = IERC20(mockCollateralERC20).balanceOf(borrower);
        uint256 addAmount = 200 ether;

        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, addAmount);

        assertEq(IERC20(mockCollateralERC20).balanceOf(borrowerVault) - vaultBalBefore, addAmount);
        assertEq(borrowerBalBefore - IERC20(mockCollateralERC20).balanceOf(borrower), addAmount);
    }

    // ─── addCollateral — reverts ──────────────────────────────────────────────

    function testAddCollateralRevertsIfNotEffectiveBorrowerNFTOwner() public {
        uint256 loanId = _createActiveLiquidLoan();

        // Auth is the current borrower-side NFT owner. The lender has no
        // claim on the borrower token, so addCollateral must revert for them.
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 100 ether);
    }

    function testAddCollateralRevertsIfZeroAmount() public {
        uint256 loanId = _createActiveLiquidLoan();

        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.InvalidAmount.selector);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 0);
    }

    /// @dev #4474 (DE-8): a loan liquid at opening is topped up on its price
    ///      alone; a live depth read that finds the collateral illiquid cannot
    ///      stop the borrower's cure, since it no longer stops the liquidation.
    /// @custom:spec PRC-514 functional
    function testAddCollateral_liquidAtOpeningIgnoresLiveDepth() public {
        uint256 loanId = _createActiveLiquidLoan();
        uint256 before = LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount;
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Illiquid);
        vm.expectCall(
            address(diamond), abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, mockCollateralERC20), 0
        );
        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 100 ether);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount, before + 100 ether);
    }

    /// @dev A borrower can always add collateral (PLT-041): a price that is
    ///      not vouched for, or missing, refuses nothing, and the event says
    ///      the figures could not be read.
    function testAddCollateral_openWithoutAPrice_statesTheFiguresUnread() public {
        uint256 loanId = _createActiveLiquidLoan();
        bytes[2] memory errs =
            [abi.encodeWithSelector(OracleFacet.OraclePriceDivergence.selector), abi.encodeWithSelector(OracleFacet.NoPriceFeed.selector)];
        for (uint256 i; i < errs.length; ++i) {
            vm.mockCallRevert(
                address(diamond), abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20), errs[i]
            );
            vm.mockCallRevert(
                address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId), errs[i]
            );
            vm.mockCallRevert(address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId), errs[i]);
            uint256 before = LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount;
            vm.expectEmit(true, true, false, true, address(diamond));
            emit AddCollateralFacet.CollateralAdded(
                loanId, borrower, 100 ether, before + 100 ether, 0, 0, false
            );
            vm.prank(borrower);
            AddCollateralFacet(address(diamond)).addCollateral(loanId, 100 ether);
        }
    }

    /// @dev Both figures or neither: a health factor read beside a
    ///      loan-to-value that is not stands for nothing.
    function testAddCollateral_oneFigureUnread_statesBothUnread() public {
        uint256 loanId = _createActiveLiquidLoan();
        uint256 before = LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount;
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId), abi.encode(2e18)
        );
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId),
            abi.encodeWithSelector(OracleFacet.NoPriceFeed.selector)
        );
        vm.expectEmit(true, true, false, true, address(diamond));
        emit AddCollateralFacet.CollateralAdded(loanId, borrower, 100 ether, before + 100 ether, 0, 0, false);
        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 100 ether);
    }

    /// @dev A loan opened on an unpriced asset takes more of it too.
    function testAddCollateral_openOnAnIlliquidPledge() public {
        // Mock principal (mockERC20) as illiquid so both assets match liquidity
        // and MixedCollateralNotAllowed is not triggered during loan creation
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        uint256 loanId = _createActiveIlliquidLoan();
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        uint256 before = LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount;

        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 100 ether);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount, before + 100 ether);
    }

    /// @dev A loan backed by an NFT has no amount to add to: refused by name,
    ///      and nothing is pulled from the wallet.
    function testAddCollateral_nftPledge_refused() public {
        uint256 loanId = _createActiveLiquidLoan();
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.collateralAssetType = LibVaipakam.AssetType.ERC721;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        uint256 wallet = ERC20Mock(mockCollateralERC20).balanceOf(borrower);
        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.IlliquidAsset.selector);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 1);
        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.IlliquidAsset.selector);
        AddCollateralFacet(address(diamond)).addCollateralFromVault(loanId, 1);
        assertEq(ERC20Mock(mockCollateralERC20).balanceOf(borrower), wallet, "nothing left the wallet");
    }

    function testAddCollateralRevertsIfLoanNotActive() public {
        uint256 loanId = _createActiveLiquidLoan();

        // Repay to move loan out of Active
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.LoanNotActive.selector);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 100 ether);
    }

    // ─── Additional branch coverage tests ────────────────────────────────────

    /// @dev A failed deposit into the borrower's vault aborts the whole top-up and bubbles
    ///      the vault's own revert data (the name is kept for history; the eager vault lookup
    ///      it once covered was removed in #1566 S2b with the Diamond-held cure transfer).
    function testAddCollateralGetVaultFails() public {
        uint256 loanId = _createActiveLiquidLoan();
        // #1566 S2b — the top-up's ONLY vault call is the deposit into the borrower's vault
        // (the eager vault lookup that fed the old Diamond-held cure transfer is gone). A
        // failure there must still abort the top-up, bubbling the vault's own revert.
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(VaultFactoryFacet.vaultDepositERC20From.selector),
            "vault fail"
        );
        vm.prank(borrower);
        vm.expectRevert(bytes("vault fail"));
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 100 ether);
        vm.clearMockedCalls();
    }

    /// @dev Tests that when calculateHF staticcall fails gracefully, event still emits with newHf=0.
    ///      This covers the `if (success && result.length > 0)` FALSE branch.
    function testAddCollateralHFCalcFailGraceful() public {
        uint256 loanId = _createActiveLiquidLoan();

        // Mock calculateHealthFactor to revert (staticcall failure)
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            "mock revert"
        );
        // Mock calculateLTV to also revert
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector),
            "mock revert"
        );

        LibVaipakam.Loan memory loanBefore = LoanFacet(address(diamond)).getLoanDetails(loanId);
        uint256 addAmount = 100 ether;

        // Should not revert — failures in HF/LTV calc are swallowed (best-effort)
        vm.prank(borrower);
        vm.expectEmit(true, true, false, false);
        emit AddCollateralFacet.CollateralAdded(loanId, borrower, addAmount, loanBefore.collateralAmount + addAmount, 0, 0, false);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, addAmount);

        vm.clearMockedCalls();
    }

    /// @notice #820 — a sanctioned payer / current borrower-NFT holder cannot
    ///         top up collateral. The position is TRANSFERRED to a fresh flagged
    ///         holder while the stored `loan.borrower` stays clean, so the
    ///         pre-existing `getOrCreateUserVault(loan.borrower)` deposit screen
    ///         (on the clean stored borrower) does NOT fire — only the new
    ///         payer/holder screen catches it. This isolates the #820 fix: drop
    ///         the screen and this test would pass the deposit and then fail.
    function test_addCollateral_RevertsWhenTransferredHolderSanctioned() public {
        uint256 loanId = _createActiveLiquidLoan();
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);

        // Simulate the position sitting with a different (flagged) holder:
        // ownerOf(borrowerTokenId) → flaggedHolder, while the stored
        // loan.borrower stays clean. `requireBorrowerNftOwner` reads this same
        // `IERC721.ownerOf` call, so the flagged holder passes ownership and the
        // new payer screen is the only thing left to catch them.
        address flaggedHolder = makeAddr("flaggedTopupHolder");
        LibTestPositionNFT.mockHolder(address(diamond), loan.borrowerTokenId, flaggedHolder);

        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(flaggedHolder, true); // ONLY the current holder, not loan.borrower

        vm.prank(flaggedHolder);
        vm.expectRevert(
            abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, flaggedHolder)
        );
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 500 ether);
    }
}
