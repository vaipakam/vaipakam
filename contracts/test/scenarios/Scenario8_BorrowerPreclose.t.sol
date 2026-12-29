// test/Scenario8_BorrowerPreclose.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestCollateralCut} from "../helpers/LibTestCollateralCut.sol";
import {LibTestTermsCut} from "../helpers/LibTestTermsCut.sol";
import {LibTestAcceptTermsCut} from "../helpers/LibTestAcceptTermsCut.sol";
import {LibTestLoanOpenRecordCut} from "../helpers/LibTestLoanOpenRecordCut.sol"; // #3851
import {LibTestCadenceAdmissionCut} from "../helpers/LibTestCadenceAdmissionCut.sol"; // #4475
import {LibTestRateLinkCut} from "../helpers/LibTestRateLinkCut.sol";
import {LibTestClaimViewCut} from "../helpers/LibTestClaimViewCut.sol";
import {LibTestProtectedCut} from "../helpers/LibTestProtectedCut.sol";
import {LibTestPositionNFT} from "../helpers/LibTestPositionNFT.sol";
import {LibTestSettlementLeg} from "../helpers/LibTestSettlementLeg.sol";
import {Test} from "forge-std/Test.sol";
import {LibTestVaultBeacon} from "../helpers/LibTestVaultBeacon.sol";
import {VaipakamDiamond} from "../../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {PrecloseFacet} from "../../src/facets/PrecloseFacet.sol";
import {PrecloseOffsetFacet} from "../../src/facets/PrecloseOffsetFacet.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {VaipakamNFTFacet} from "../../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {OfferCreateFacet} from "../../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../../src/facets/OfferAcceptFacet.sol";
import {FeeEntitlementFacet} from "../../src/facets/FeeEntitlementFacet.sol";
import {OfferAcceptFeeFacet} from "../../src/facets/OfferAcceptFeeFacet.sol";
import {OfferCancelFacet} from "../../src/facets/OfferCancelFacet.sol";
import {LoanFacet} from "../../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../../src/facets/ProfileFacet.sol";
import {TestMutatorFacet} from "../mocks/TestMutatorFacet.sol";
import {OracleFacet} from "../../src/facets/OracleFacet.sol";
import {RiskFacet} from "../../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../../src/facets/RiskMatchLiquidationFacet.sol";
import {RepayFacet} from "../../src/facets/RepayFacet.sol";
import {DefaultedFacet} from "../../src/facets/DefaultedFacet.sol";
import {AdminFacet} from "../../src/facets/AdminFacet.sol";
import {ClaimFacet} from "../../src/facets/ClaimFacet.sol";
import {AddCollateralFacet} from "../../src/facets/AddCollateralFacet.sol";
import {DiamondCutFacet} from "../../src/facets/DiamondCutFacet.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {FallbackCustodyFacet} from "../../src/facets/FallbackCustodyFacet.sol";
import {SwapAttemptFacet} from "../../src/facets/SwapAttemptFacet.sol";
import {TreasuryFeeFacet} from "../../src/facets/TreasuryFeeFacet.sol";
import {NumeraireValueFacet} from "../../src/facets/NumeraireValueFacet.sol";
import {OfferPreviewFacet} from "../../src/facets/OfferPreviewFacet.sol";
import {OfferBookFacet} from "../../src/facets/OfferBookFacet.sol";
import {TestOfferFloor} from "../helpers/TestOfferFloor.sol";
import {HelperTest} from "../HelperTest.sol";
import {AccessControlFacet} from "../../src/facets/AccessControlFacet.sol";
import {EncumbranceMutateFacet} from "../../src/facets/EncumbranceMutateFacet.sol";
import {ConsolidationFacet} from "../../src/facets/ConsolidationFacet.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {LibAcceptTestSigner} from "../helpers/LibAcceptTestSigner.sol";
import {MockVaultWithdraw} from "../helpers/MockVaultWithdraw.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {VPFIDiscountAccumulatorFacet} from "../../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {InteractionRewardsFacet} from "../../src/facets/InteractionRewardsFacet.sol";
import {LibTestPriceGuard} from "../helpers/LibTestPriceGuard.sol";
import {LibTestTiming} from "../helpers/LibTestTiming.sol";
import {LibTestOfferPost} from "../helpers/TestOfferPoster.sol";

/**
 * @title Scenario8_BorrowerPreclose
 * @notice Integration tests for borrower preclose workflows.
 *         Scenario 8a: Transfer obligation via existing Borrower Offer (Option 2).
 *         Scenario 8b: Offset with new Lender Offer, new borrower accepts (Option 3).
 */
contract Scenario8_BorrowerPreclose is Test {
    VaipakamDiamond diamond;
    address owner;
    address lender;
    address borrower;
    uint256 borrowerPk;
    address newBorrower;
    address mockERC20;
    address mockCollateralERC20;
    address mockZeroExProxy;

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
    PrecloseFacet precloseFacet;
    AccessControlFacet accessControlFacet;
    HelperTest helperTest;

    uint256 activeLoanId;
    uint256 constant PRINCIPAL  = 1000 ether;
    uint256 constant COLLATERAL = 1800 ether;

    address lenderVault;
    address borrowerVault;
    address newBorrowerVault;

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
    function mockHealthFactor(uint256 loanId, uint256 hf) internal {
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId), abi.encode(hf));
    }
    function mockLtv(uint256 loanId, uint256 ltv) internal {
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId), abi.encode(ltv));
    }

    function setUp() public {
        owner = address(this);
        lender      = makeAddr("lender");
        (borrower, borrowerPk) = makeAddrAndKey("borrower");
        newBorrower = makeAddr("newBorrower");

        mockERC20 = address(new ERC20Mock("Token", "TKN", 18));
        mockCollateralERC20 = address(new ERC20Mock("MockCollateral", "MCK", 18));
        mockZeroExProxy = makeAddr("zeroEx");

        ERC20Mock(mockERC20).mint(lender,      100000 ether);
        ERC20Mock(mockERC20).mint(borrower,    100000 ether);
        ERC20Mock(mockERC20).mint(newBorrower, 100000 ether);
        ERC20Mock(mockCollateralERC20).mint(lender,      100000 ether);
        ERC20Mock(mockCollateralERC20).mint(borrower,    100000 ether);
        ERC20Mock(mockCollateralERC20).mint(newBorrower, 100000 ether);

        cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond  = new VaipakamDiamond(owner, address(cutFacet));
        offerCreateFacet = OfferCreateFacet(ArtifactDeploy.deploy(type(OfferCreateFacet).name));
        offerAcceptFacet = OfferAcceptFacet(ArtifactDeploy.deploy(type(OfferAcceptFacet).name));
        offerCancelFacet = OfferCancelFacet(ArtifactDeploy.deploy(type(OfferCancelFacet).name));
        profileFacet = ProfileFacet(ArtifactDeploy.deploy(type(ProfileFacet).name));
        oracleFacet = OracleFacet(ArtifactDeploy.deploy(type(OracleFacet).name));
        nftFacet = VaipakamNFTFacet(ArtifactDeploy.deploy(type(VaipakamNFTFacet).name));
        vaultFacet = VaultFactoryFacet(ArtifactDeploy.deploy(type(VaultFactoryFacet).name));
        loanFacet = LoanFacet(ArtifactDeploy.deploy(type(LoanFacet).name));
        riskFacet = RiskFacet(ArtifactDeploy.deploy(type(RiskFacet).name));
        repayFacet = RepayFacet(ArtifactDeploy.deploy(type(RepayFacet).name));
        defaultFacet = DefaultedFacet(ArtifactDeploy.deploy(type(DefaultedFacet).name));
        adminFacet = AdminFacet(ArtifactDeploy.deploy(type(AdminFacet).name));
        claimFacet = ClaimFacet(ArtifactDeploy.deploy(type(ClaimFacet).name));
        addCollateralFacet = AddCollateralFacet(ArtifactDeploy.deploy(type(AddCollateralFacet).name));
        precloseFacet = PrecloseFacet(ArtifactDeploy.deploy(type(PrecloseFacet).name));
        accessControlFacet = AccessControlFacet(ArtifactDeploy.deploy(type(AccessControlFacet).name));
        helperTest = new HelperTest();

        TestMutatorFacet testMutatorFacet = new TestMutatorFacet();
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](31);
        cuts[0]  = IDiamondCut.FacetCut({facetAddress: address(offerCreateFacet),          action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getOfferCreateFacetSelectors()});
        cuts[17] = IDiamondCut.FacetCut({
            facetAddress: address(offerAcceptFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferAcceptFacetSelectors()
        });
        // #1835 — the borrower-LIF charge `_acceptOffer` self-calls, split off
        // OfferAcceptFacet for EIP-170 headroom. Same selector, its own host:
        // cut it or every ERC-20 accept reverts FunctionDoesNotExist at the
        // self-call, with the accept facet itself looking perfectly fine.
        cuts[20] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OfferAcceptFeeFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferAcceptFeeFacetSelectors()
        });
        cuts[1]  = IDiamondCut.FacetCut({facetAddress: address(profileFacet),        action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getProfileFacetSelectors()});
        cuts[2]  = IDiamondCut.FacetCut({facetAddress: address(oracleFacet),         action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getOracleFacetSelectors()});
        cuts[3]  = IDiamondCut.FacetCut({facetAddress: address(nftFacet),            action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getVaipakamNFTFacetSelectors()});
        cuts[4]  = IDiamondCut.FacetCut({facetAddress: address(vaultFacet),         action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getVaultFactoryFacetSelectors()});
        cuts[5]  = IDiamondCut.FacetCut({facetAddress: address(loanFacet),           action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getLoanFacetSelectors()});
        cuts[6]  = IDiamondCut.FacetCut({facetAddress: address(riskFacet),           action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getRiskFacetSelectors()});
        cuts[7]  = IDiamondCut.FacetCut({facetAddress: address(repayFacet),          action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getRepayFacetSelectors()});
        cuts[8]  = IDiamondCut.FacetCut({facetAddress: address(adminFacet),          action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getAdminFacetSelectors()});
        cuts[9]  = IDiamondCut.FacetCut({facetAddress: address(defaultFacet),        action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getDefaultedFacetSelectors()});
        cuts[10] = IDiamondCut.FacetCut({facetAddress: address(claimFacet),          action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getClaimFacetSelectors()});
        cuts[11] = IDiamondCut.FacetCut({facetAddress: address(addCollateralFacet),  action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getAddCollateralFacetSelectors()});
        cuts[12] = IDiamondCut.FacetCut({facetAddress: address(precloseFacet),       action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getPrecloseFacetSelectors()});
        // #3410 — split out of PrecloseFacet.
        cuts[29] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(PrecloseOffsetFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getPrecloseOffsetFacetSelectors()
        });
        cuts[13] = IDiamondCut.FacetCut({facetAddress: address(accessControlFacet),  action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getAccessControlFacetSelectors()});
        cuts[14] = IDiamondCut.FacetCut({facetAddress: address(testMutatorFacet),    action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getTestMutatorFacetSelectors()});
        cuts[15] = IDiamondCut.FacetCut({facetAddress: address(offerCancelFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getOfferCancelFacetSelectors()});
        cuts[16] = IDiamondCut.FacetCut({facetAddress: ArtifactDeploy.deploy(type(RiskMatchLiquidationFacet).name), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getRiskMatchLiquidationFacetSelectors()});
        // #407 PR 4 (T-407-B, 2026-06-12) — encumbrance mutate facet,
        // required so the loan-lifecycle terminals' cross-facet
        // release call (e.g. {RepayFacet.repayLoan}) resolves
        // in this scenario's minimal diamond cut.
        EncumbranceMutateFacet encumbranceMutateFacet = EncumbranceMutateFacet(ArtifactDeploy.deploy(type(EncumbranceMutateFacet).name));
        cuts[18] = IDiamondCut.FacetCut({
            facetAddress: address(encumbranceMutateFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getEncumbranceMutateFacetSelectors()
        });
        // #969 / S5 (Codex #1061 P2) — the obligation-transfer + offset paths now
        // eagerly consolidate position holders, so this diamond must cut
        // ConsolidationFacet (previously only precloseDirect used it).
        cuts[19] = IDiamondCut.FacetCut({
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

        // #2739 - the preclose / offset terminals close their reward entries
        // and the obligation transfer splits them by a BUBBLING self-call into
        // InteractionRewardsFacet, so this diamond must cut that host too.
        cuts[25] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(InteractionRewardsFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getInteractionRewardsFacetSelectors()
        });

        // #3360 - every ERC-20 accept stamps the loan's fee-entitlement record
        // (its loan-side reward cap) through a self-call to FeeEntitlementFacet.
        cuts[28] = IDiamondCut.FacetCut({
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
        cuts = LibTestCadenceAdmissionCut.withCadenceHost(cuts); // #4475
        cuts = LibTestLoanOpenRecordCut.withLoanOpenRecordHost(LibTestAcceptTermsCut.withAcceptTermsHost(
            LibTestRateLinkCut.withRateLinkHost(LibTestTermsCut.withTermsHost(cuts))
        )); // #3734, #3635 A
        cuts = LibTestClaimViewCut.withClaimView(cuts); // the claim reads
        IDiamondCut(address(diamond)).diamondCut(LibTestProtectedCut.withProtected(cuts), address(0), "");
        LibTestSettlementLeg.install(address(diamond)); // #3669
        // #3242 — wei-sized offers below the $10 floor; see {TestOfferFloor}.
        TestOfferFloor.lower(address(diamond));
        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();

        LibTestVaultBeacon.install(address(diamond), address(this));
        // The obligation handover reads the incoming borrower's free balance
        // from the depository facet.
        LibTestVaultBeacon.installDepository(address(diamond));
        LibTestPositionNFT.install(address(diamond), address(this));
        LibTestVaultBeacon.setTreasury(address(diamond), address(diamond));
        AdminFacet(address(diamond)).setZeroExProxy(mockZeroExProxy);
        AdminFacet(address(diamond)).setallowanceTarget(mockZeroExProxy);

        vm.prank(lender);      ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);    ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(newBorrower); ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(lender);      ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);    ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(newBorrower); ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);

        vm.prank(owner);
        ProfileFacet(address(diamond)).setTradeAllowance("US", "US", true);
        vm.prank(lender);      ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(borrower);    ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(newBorrower); ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier2);
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(borrower, LibVaipakam.KYCTier.Tier2);
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(newBorrower, LibVaipakam.KYCTier.Tier2);

        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(mockERC20, 8000);
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(mockCollateralERC20, 8000);
        TestMutatorFacet(address(diamond)).setTierLiquidationLtvBpsAllRaw(8500, 8500, 8500);

        mockLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockPrice(mockERC20, 1e8, 8);
        mockLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockPrice(mockCollateralERC20, 1e8, 8);

        // Create vaults and approve
        lenderVault      = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        borrowerVault    = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        newBorrowerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(newBorrower);
        vm.prank(lender);      ERC20(mockERC20).approve(lenderVault, type(uint256).max);
        vm.prank(borrower);    ERC20(mockERC20).approve(borrowerVault, type(uint256).max);
        vm.prank(newBorrower); ERC20(mockERC20).approve(newBorrowerVault, type(uint256).max);
        vm.prank(lender);      ERC20(mockCollateralERC20).approve(lenderVault, type(uint256).max);
        vm.prank(borrower);    ERC20(mockCollateralERC20).approve(borrowerVault, type(uint256).max);
        vm.prank(newBorrower); ERC20(mockCollateralERC20).approve(newBorrowerVault, type(uint256).max);

        // Set diamond's country and KYC (needed for cross-facet offer creation in Option 3)
        vm.prank(address(diamond));
        ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(address(diamond), LibVaipakam.KYCTier.Tier2);

        // Create active loan: lender creates Lender offer, borrower accepts
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: 500,
                collateralAsset: mockCollateralERC20,
                collateralAmount: COLLATERAL,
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
                amountMax: PRINCIPAL,
                interestRateBpsMax: 500,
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
        activeLoanId = LibAcceptTestSigner.signAndAccept(address(diamond), borrower, borrowerPk, offerId);

        // Give diamond some ERC20 for internal transfers (treasury fee etc.)
        ERC20Mock(mockERC20).mint(address(diamond), 100000 ether);
    }

    // ─── Scenario 8a: Transfer Obligation Via Borrower Offer (Option 2) ──────

    function test_Scenario8a_TransferObligationViaOffer() public {
        // Warp 1 day so there is accrued interest
        vm.warp(block.timestamp + 1 days);

        // newBorrower creates a Borrower offer (matching loan terms)
        vm.prank(newBorrower);
        uint256 borrowerOfferId = LibTestOfferPost.poster().createTakeoverOffer(address(diamond), 
            activeLoanId,
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: 500,
                collateralAsset: mockCollateralERC20,
                collateralAmount: COLLATERAL,
                durationDays: 29,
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
                amountMax: PRINCIPAL,
                interestRateBpsMax: 500,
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

        // Record balances before transfer
        uint256 borrowerBalBefore = ERC20(mockERC20).balanceOf(borrower);

        // Mock cross-facet calls for vault withdraw (collateral release) and NFT operations
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.retirePosition.selector), "");
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.mintNFT.selector), "");
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        // Mock HF check to return healthy value
        mockHealthFactor(activeLoanId, 2e18);

        // Expect LoanObligationTransferred event
        LibTestTiming.backdateTerms(address(diamond), borrowerOfferId); // #3443
        vm.expectEmit(true, true, true, false);
        // Topic-only check (data=false in expectEmit above); zero placeholders.
        // (loanId, origBorrower, newBorrower, shortfall, newBorrowerTokenId,
        //  newCollateralAmount, newInterestRateBps, newDurationDays,
        //  newDueTimestamp, newHealthFactor)
        emit PrecloseFacet.LoanObligationTransferred(activeLoanId, borrower, newBorrower, 0, 0, 0, 0, 0, 0, 0);

        // Original borrower transfers obligation
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(activeLoanId, borrowerOfferId, type(uint64).max);

        // Verify: loan.borrower is now newBorrower
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(activeLoanId);
        assertEq(loan.borrower, newBorrower, "Loan borrower should be newBorrower");

        // Verify: loan collateral updated to newBorrower's collateral amount
        assertEq(loan.collateralAmount, COLLATERAL, "Collateral amount should match newBorrower's offer");

        // Verify: loan duration updated to newBorrower's offer duration
        assertEq(loan.durationDays, 29, "Duration should be updated to offer's duration");

        // Verify: loan start time reset to current block
        assertEq(loan.startTime, block.timestamp, "Start time should be reset");

        // Verify: borrower offer is marked accepted
        LibVaipakam.Offer memory offer = OfferCancelFacet(address(diamond)).getOffer(borrowerOfferId);
        assertTrue(offer.accepted, "Borrower offer should be marked accepted");

        // Verify: original borrower paid accrued interest (balance decreased)
        uint256 borrowerBalAfter = ERC20(mockERC20).balanceOf(borrower);
        assertLt(borrowerBalAfter, borrowerBalBefore, "Borrower should have paid accrued interest");

        vm.clearMockedCalls();
    }

    // ─── Scenario 8b: Offset With New Offer, Then Accept (Option 3) ──────────

    function test_Scenario8b_OffsetWithNewOffer_ThenAccept() public {
        // Warp 1 day
        vm.warp(block.timestamp + 1 days);

        // Record borrower balance before offset
        uint256 borrowerBalBefore = ERC20(mockERC20).balanceOf(borrower);

        // Step 1: borrower calls offsetWithNewOffer to create a Lender offer
        // It posts the lender offer; the old lender is paid when it is accepted
        // Mock the cross-facet createOffer call to return a known offerId
        uint256 expectedNewOfferId = 3;
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OfferCreateFacet.createOfferInternal.selector),
            abi.encode(expectedNewOfferId)
        );

        vm.expectEmit(true, true, true, false);
        emit PrecloseOffsetFacet.OffsetOfferCreated(activeLoanId, expectedNewOfferId, borrower);

        vm.prank(borrower);
        uint256 newOfferId = PrecloseOffsetFacet(address(diamond)).offsetWithNewOffer(
            activeLoanId, 500, 29, mockCollateralERC20, COLLATERAL, true, mockERC20,
            false,
            type(uint64).max
        );
        assertEq(newOfferId, expectedNewOfferId, "Returned offerId should match expected");

        vm.clearMockedCalls();

        // Re-apply oracle mocks after clearMockedCalls
        mockLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockPrice(mockERC20, 1e8, 8);
        mockLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockPrice(mockCollateralERC20, 1e8, 8);

        // #1001 (S3, Codex #1070 redesign) — posting settles NOTHING. The old
        // lender's payoff is paid at COMPLETION, not here, so the borrower's
        // balance is unchanged by posting (only her separate new-offer principal
        // moves, and that path is mocked here). This is the property that makes
        // the offset inert to interleaving paths until it fires.
        assertEq(
            ERC20(mockERC20).balanceOf(borrower),
            borrowerBalBefore,
            "posting must not move any settlement funds (settle-at-completion)"
        );

        // Step 2: Verify completeOffset requires the offer to be accepted
        // First, it should revert with OffsetOfferNotAccepted
        // (the accept reaches the completion through its self-call)
        vm.expectRevert(PrecloseOffsetFacet.OffsetOfferNotAccepted.selector);
        vm.prank(address(diamond));
        PrecloseOffsetFacet(address(diamond)).completeOffsetInternal(activeLoanId);

        // Step 3: Simulate offer acceptance by writing offer.accepted = true
        // and creator = borrower via the layout-resilient mutator (the
        // pre-T-048 path used hand-packed vm.store on a slot offset that
        // shifted under the PAD storage extension; routing through the
        // named-field setter on TestMutatorFacet keeps this stable).
        // The completion runs inside the accept, as the Diamond (K1
        // retired the external completeOffset).
        LibVaipakam.Offer memory acceptedOffer;
        acceptedOffer.creator = borrower;
        acceptedOffer.accepted = true;
        TestMutatorFacet(address(diamond)).setOffer(expectedNewOfferId, acceptedOffer);

        // Mock cross-facet NFT calls for completeOffset
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        // Expect OffsetCompleted event — (originalLoanId, newOfferId,
        // borrower, newStatus). data=false, so newStatus is a placeholder.
        vm.expectEmit(true, true, true, false);
        emit PrecloseOffsetFacet.OffsetCompleted(activeLoanId, expectedNewOfferId, borrower, 0);

        // Complete the offset as the accept's self-call does
        address lenderVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        uint256 lenderVaultBeforeComplete = ERC20(mockERC20).balanceOf(lenderVault);
        uint256 borrowerBalBeforeComplete = ERC20(mockERC20).balanceOf(borrower);

        vm.prank(address(diamond));
        PrecloseOffsetFacet(address(diamond)).completeOffsetInternal(activeLoanId);

        // Verify: original loan is now Repaid
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(activeLoanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Repaid), "Original loan should be Repaid");

        // #1001 (S3, Codex #1070 redesign) — the settlement lands HERE: the
        // borrower pays the old lender's payoff (>= principal) at completion, and
        // it is deposited into the old lender's vault (claimed later via
        // claimAsLender). This is the single point the offset touches the loan's
        // settlement state.
        assertLt(
            ERC20(mockERC20).balanceOf(borrower),
            borrowerBalBeforeComplete - PRINCIPAL,
            "borrower pays >= principal at COMPLETION, not at posting"
        );
        assertGt(
            ERC20(mockERC20).balanceOf(lenderVault),
            lenderVaultBeforeComplete,
            "old lender's payoff is deposited into their vault at completion"
        );

        vm.clearMockedCalls();
    }
}
