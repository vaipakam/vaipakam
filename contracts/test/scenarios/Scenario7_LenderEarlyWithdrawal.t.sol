// test/Scenario7_LenderEarlyWithdrawal.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {RiskAccessFacet} from "../../src/facets/RiskAccessFacet.sol";
import {LibTestSplit3902Cut} from "../helpers/LibTestSplit3902Cut.sol";
import {LibTestCollateralCut} from "../helpers/LibTestCollateralCut.sol";
import {LibTestTermsCut} from "../helpers/LibTestTermsCut.sol";
import {LibTestLoanClockCut} from "../helpers/LibTestLoanClockCut.sol";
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
import {EarlyWithdrawalFacet} from "../../src/facets/EarlyWithdrawalFacet.sol";
import {EarlyWithdrawalSettleFacet} from "../../src/facets/EarlyWithdrawalSettleFacet.sol";
import {SaleExitVerdictFacet} from "../../src/facets/SaleExitVerdictFacet.sol";
import {EarlyWithdrawalDirectFacet} from "../../src/facets/EarlyWithdrawalDirectFacet.sol";
import {SellerClaimFacet} from "../../src/facets/SellerClaimFacet.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {OracleFacet} from "../../src/facets/OracleFacet.sol";
import {VaipakamNFTFacet} from "../../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {OfferCreateFacet} from "../../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../../src/facets/OfferAcceptFacet.sol";
import {FeeEntitlementFacet} from "../../src/facets/FeeEntitlementFacet.sol";
import {OfferAcceptFeeFacet} from "../../src/facets/OfferAcceptFeeFacet.sol";
import {OfferCancelFacet} from "../../src/facets/OfferCancelFacet.sol";
import {LoanFacet} from "../../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../../src/facets/ProfileFacet.sol";
import {RiskFacet} from "../../src/facets/RiskFacet.sol";
import {RiskPreviewFacet} from "../../src/facets/RiskPreviewFacet.sol";
import {SaleAdmissionFacet} from "../../src/facets/SaleAdmissionFacet.sol";
import {RiskMatchLiquidationFacet} from "../../src/facets/RiskMatchLiquidationFacet.sol";
import {RepayFacet} from "../../src/facets/RepayFacet.sol";
import {DefaultedFacet} from "../../src/facets/DefaultedFacet.sol";
import {AdminFacet} from "../../src/facets/AdminFacet.sol";
import {ClaimFacet} from "../../src/facets/ClaimFacet.sol";
import {AddCollateralFacet} from "../../src/facets/AddCollateralFacet.sol";
import {DiamondCutFacet} from "../../src/facets/DiamondCutFacet.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {FallbackCustodyFacet} from "../../src/facets/FallbackCustodyFacet.sol";
import {ConsolidationFacet} from "../../src/facets/ConsolidationFacet.sol";
import {SwapAttemptFacet} from "../../src/facets/SwapAttemptFacet.sol";
import {TreasuryFeeFacet} from "../../src/facets/TreasuryFeeFacet.sol";
import {NumeraireValueFacet} from "../../src/facets/NumeraireValueFacet.sol";
import {OfferPreviewFacet} from "../../src/facets/OfferPreviewFacet.sol";
import {OfferBookFacet} from "../../src/facets/OfferBookFacet.sol";
import {TestOfferFloor} from "../helpers/TestOfferFloor.sol";
import {HelperTest} from "../HelperTest.sol";
import {AccessControlFacet} from "../../src/facets/AccessControlFacet.sol";
import {EncumbranceMutateFacet} from "../../src/facets/EncumbranceMutateFacet.sol";
import {InteractionRewardsFacet} from "../../src/facets/InteractionRewardsFacet.sol";
import {TestMutatorFacet} from "../mocks/TestMutatorFacet.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {LibAcceptTestSigner} from "../helpers/LibAcceptTestSigner.sol";
import {MockVaultWithdraw} from "../helpers/MockVaultWithdraw.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {VPFIDiscountAccumulatorFacet} from "../../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {LibTestPriceGuard} from "../helpers/LibTestPriceGuard.sol";
import {LibTestTiming} from "../helpers/LibTestTiming.sol";
import {LibTestOfferPost} from "../helpers/TestOfferPoster.sol";

/**
 * @title Scenario7_LenderEarlyWithdrawal
 * @notice Integration tests for lender early withdrawal (loan sale) workflows.
 *         Scenario 7a: Sell loan via buy offer (Option 1).
 *         Scenario 7b: Create sale offer, new lender accepts (Option 2).
 */
contract Scenario7_LenderEarlyWithdrawal is Test {
    /// @dev The seller's wallet plus its vault: #3629 pays sale proceeds
    ///      into the seller's vault.
    function _ownedBySeller() internal view returns (uint256) {
        address v = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        return ERC20(mockERC20).balanceOf(lender) + (v == address(0) ? 0 : ERC20(mockERC20).balanceOf(v));
    }

    VaipakamDiamond diamond;
    address owner;
    address lender;
    address newLender;
    address borrower;
    uint256 borrowerPk;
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
    EarlyWithdrawalFacet earlyFacet;
    EarlyWithdrawalDirectFacet earlyFacetDirect;
    AccessControlFacet accessControlFacet;
    TestMutatorFacet testMutatorFacet;
    HelperTest helperTest;

    uint256 activeLoanId;
    uint256 constant PRINCIPAL  = 1000 ether;
    uint256 constant COLLATERAL = 1800 ether;

    address lenderVault;
    address newLenderVault;
    address borrowerVault;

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
        owner = address(this);
        lender    = makeAddr("lender");
        newLender = makeAddr("newLender");
        (borrower, borrowerPk) = makeAddrAndKey("borrower");

        mockERC20 = address(new ERC20Mock("Token", "TKN", 18));
        mockCollateralERC20 = address(new ERC20Mock("MockCollateral", "MCK", 18));
        mockZeroExProxy = makeAddr("zeroEx");

        ERC20Mock(mockERC20).mint(lender,    100000 ether);
        ERC20Mock(mockERC20).mint(newLender, 100000 ether);
        ERC20Mock(mockERC20).mint(borrower,  100000 ether);
        ERC20Mock(mockCollateralERC20).mint(lender,    100000 ether);
        ERC20Mock(mockCollateralERC20).mint(newLender, 100000 ether);
        ERC20Mock(mockCollateralERC20).mint(borrower,  100000 ether);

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
        earlyFacet = EarlyWithdrawalFacet(ArtifactDeploy.deploy(type(EarlyWithdrawalFacet).name));
        earlyFacetDirect = EarlyWithdrawalDirectFacet(ArtifactDeploy.deploy(type(EarlyWithdrawalDirectFacet).name));
        accessControlFacet = AccessControlFacet(ArtifactDeploy.deploy(type(AccessControlFacet).name));
        testMutatorFacet = new TestMutatorFacet();
        helperTest = new HelperTest();

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](36);
        // #1503 item 12 — the reward-migration hook is ATOMIC with the sale
        // settlement now, so `transferLenderRewardEntry` must resolve here;
        // unrouted it would bubble as the deploy-drift failure and revert
        // this scenario's sale paths. Unconfigured program → no-op early-return.
        cuts[21] = IDiamondCut.FacetCut({facetAddress: ArtifactDeploy.deploy(type(InteractionRewardsFacet).name), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getInteractionRewardsFacetSelectors()});
        cuts[0]  = IDiamondCut.FacetCut({facetAddress: address(offerCreateFacet),         action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getOfferCreateFacetSelectors()});
        cuts[17] = IDiamondCut.FacetCut({
            facetAddress: address(offerAcceptFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferAcceptFacetSelectors()
        });
        // #1835 — the borrower-LIF charge `_acceptOffer` self-calls, split off
        // OfferAcceptFacet for EIP-170 headroom. Same selector, its own host:
        // cut it or every ERC-20 accept reverts FunctionDoesNotExist at the
        // self-call, with the accept facet itself looking perfectly fine.
        cuts[22] = IDiamondCut.FacetCut({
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
        cuts[12] = IDiamondCut.FacetCut({facetAddress: address(earlyFacet),         action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getEarlyWithdrawalFacetSelectors()});
        // #1780 — the direct lender-exit route lives in its own facet now.
        cuts[20] = IDiamondCut.FacetCut({facetAddress: address(earlyFacetDirect), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getEarlyWithdrawalDirectFacetSelectors()});
        cuts[13] = IDiamondCut.FacetCut({facetAddress: address(accessControlFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getAccessControlFacetSelectors()});
        cuts[14] = IDiamondCut.FacetCut({facetAddress: address(testMutatorFacet),   action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getTestMutatorFacetSelectors()});
        cuts[15] = IDiamondCut.FacetCut({facetAddress: address(offerCancelFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getOfferCancelFacetSelectors()});
        cuts[16] = IDiamondCut.FacetCut({facetAddress: ArtifactDeploy.deploy(type(RiskMatchLiquidationFacet).name), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getRiskMatchLiquidationFacetSelectors()});
        // #1503 PR-E — the sale paths now read `SaleAdmissionFacet.saleAdmission` (on RiskPreviewFacet until #3843)
        // (the admission classification lives there for EIP-170 headroom), so
        // this scenario's diamond must route it or every sale reverts
        // FunctionDoesNotExist.
        cuts[19] = IDiamondCut.FacetCut({facetAddress: ArtifactDeploy.deploy(type(RiskPreviewFacet).name), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getRiskPreviewFacetSelectors()});
        // #3843 — the sale reads, split off RiskPreviewFacet.
        cuts[33] = IDiamondCut.FacetCut({facetAddress: ArtifactDeploy.deploy(type(SaleAdmissionFacet).name), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getSaleAdmissionFacetSelectors()});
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

        // #1566 S2a - RiskFacet, DefaultedFacet and ClaimFacet reach the
        // fallback custody flows (entry, retry swap, in-kind distribution)
        // through a Diamond self-call into FallbackCustodyFacet, the one host
        // of those flows. A hand-built Diamond that cuts any of the three must
        // cut this host too, or a failed-swap liquidation or default and the
        // fallback claim revert FunctionDoesNotExist at that self-call.
        cuts[23] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FallbackCustodyFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFallbackCustodyFacetSelectors()
        });
        // #2472 - every failover seller (Risk, Defaulted, RepayPeriodic,
        // Treasury, SwapToRepay, FallbackCustody) runs each swap attempt by a
        // self-call into SwapAttemptFacet. A hand-built Diamond that cuts any
        // of them must cut this host too, or every attempt is refused
        // SwapAttemptHostMissing.
        cuts[24] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SwapAttemptFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSwapAttemptFacetSelectors()
        });
        // #2440 - every fee-charging facet (Repay, Preclose, Refinance,
        // EarlyWithdrawal, Defaulted, RepayPeriodic, OfferAcceptFee) moves a
        // fee into the treasury by a self-call into TreasuryFeeFacet. A
        // hand-built Diamond that cuts any of them must cut this host too, or
        // the fee reverts FunctionDoesNotExist at that self-call.
        cuts[25] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(TreasuryFeeFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getTreasuryFeeFacetSelectors()
        });
        // #2419 - RiskFacet (LTV / HF) and the offer facets value every amount
        // through NumeraireValueFacet by self-call, so a hand-built Diamond
        // that cuts any of them must cut this host too.
        cuts[26] = IDiamondCut.FacetCut({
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

        // #1841 - both lender-exit entries gate on SaleExitVerdictFacet by
        // self-call (`requireSaleExitOpen`), so a hand-built Diamond that cuts
        // either entry must cut this host too.
        cuts[27] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SaleExitVerdictFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSaleExitVerdictFacetSelectors()
        });

        // #1209 / #1808 - a completed sale leaves the seller a claim on the
        // loan's later interest, and every interest payout and the holder's
        // terminal claim settle open seller claims by a self-call into
        // SellerClaimFacet. A hand-built Diamond that completes a sale must cut
        // this host too.
        cuts[29] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SellerClaimFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSellerClaimFacetSelectors()
        });

        // #3360 - every ERC-20 accept stamps the loan's fee-entitlement record
        // (its loan-side reward cap) through a self-call to FeeEntitlementFacet.
        cuts[31] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FeeEntitlementFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFeeEntitlementFacetSelectors()
        });
        // #3562 — every lender token's holder is recorded by the accumulator
        // facet, so a Diamond that mints position NFTs must route it.
        cuts[32] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(VPFIDiscountAccumulatorFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVpfiDiscountAccumulatorFacetSelectors()
        });
        // #3760 — the sale listing consolidates the lender side through a
        // self-call to ConsolidationFacet, so this Diamond routes it.
        cuts[34] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ConsolidationFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getConsolidationFacetSelectors()
        });
        // #4537 — a direct sale asks RiskAccessFacet whether the buyer may
        // take the position, so this Diamond routes it.
        cuts[35] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(RiskAccessFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRiskAccessFacetSelectors()
        });
        cuts = LibTestCollateralCut.withCollateralHosts(cuts); // #3685
        cuts = LibTestCadenceAdmissionCut.withCadenceHost(cuts); // #4475
        cuts = LibTestLoanClockCut.withLoanClock(cuts);
        cuts = LibTestLoanOpenRecordCut.withLoanOpenRecordHost(LibTestAcceptTermsCut.withAcceptTermsHost(
            LibTestRateLinkCut.withRateLinkHost(LibTestTermsCut.withTermsHost(cuts))
        )); // #3734, #3635 A
        cuts = LibTestClaimViewCut.withClaimView(cuts); // the claim reads
        cuts = LibTestSplit3902Cut.withEarlyWithdrawalSettle(cuts); // #3902 split
        IDiamondCut(address(diamond)).diamondCut(LibTestProtectedCut.withProtected(cuts), address(0), "");
        LibTestSettlementLeg.install(address(diamond)); // #3669
        // #3242 — wei-sized offers below the $10 floor; see {TestOfferFloor}.
        TestOfferFloor.lower(address(diamond));
        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();

        LibTestVaultBeacon.install(address(diamond), address(this));

        LibTestPositionNFT.install(address(diamond), address(this));
        LibTestVaultBeacon.setTreasury(address(diamond), address(diamond));
        AdminFacet(address(diamond)).setZeroExProxy(mockZeroExProxy);
        AdminFacet(address(diamond)).setallowanceTarget(mockZeroExProxy);

        vm.prank(lender);    ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(newLender); ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);  ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(lender);    ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(newLender); ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);  ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);

        vm.prank(owner);
        ProfileFacet(address(diamond)).setTradeAllowance("US", "US", true);
        vm.prank(lender);    ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(newLender); ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(borrower);  ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier2);
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(newLender, LibVaipakam.KYCTier.Tier2);
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(borrower, LibVaipakam.KYCTier.Tier2);

        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(mockERC20, 8000);
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(mockCollateralERC20, 8000);
        TestMutatorFacet(address(diamond)).setTierLiquidationLtvBpsAllRaw(8500, 8500, 8500);

        mockLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockPrice(mockERC20, 1e8, 8);
        mockLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockPrice(mockCollateralERC20, 1e8, 8);

        lenderVault    = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        newLenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(newLender);
        borrowerVault  = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        vm.prank(lender);    ERC20(mockERC20).approve(lenderVault, type(uint256).max);
        vm.prank(newLender); ERC20(mockERC20).approve(newLenderVault, type(uint256).max);
        vm.prank(borrower);  ERC20(mockERC20).approve(borrowerVault, type(uint256).max);
        vm.prank(lender);    ERC20(mockCollateralERC20).approve(lenderVault, type(uint256).max);
        vm.prank(newLender); ERC20(mockCollateralERC20).approve(newLenderVault, type(uint256).max);
        vm.prank(borrower);  ERC20(mockCollateralERC20).approve(borrowerVault, type(uint256).max);

        // Set diamond's country and KYC (needed for cross-facet offer creation in Option 2)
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

        // Mint tokens to diamond for internal transfers (treasury fee etc.)
        ERC20Mock(mockERC20).mint(address(diamond), 100000 ether);
    }

    // ─── Scenario 7a: Sell Loan Via Buy Offer (Option 1) ─────────────────────

    function test_Scenario7a_SellLoanViaBuyOffer() public {
        // Warp 1 day so there is accrued interest
        vm.warp(block.timestamp + 1 days);

        // Record lender balance before sale
        uint256 lenderBalBefore = _ownedBySeller();

        // newLender creates a Lender offer (buy offer) that covers the 29 days left and the day of grace
        vm.prank(newLender);
        uint256 buyOfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: 500,
                collateralAsset: mockCollateralERC20,
                collateralAmount: COLLATERAL,
                durationDays: 31,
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

        // Mock cross-facet NFT calls (vault withdraw works natively)
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.retirePosition.selector), "");
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.mintNFT.selector), "");

        // Expect LoanSold event
        LibTestTiming.waitOutTermsAge(address(diamond), buyOfferId); // #3443
        vm.expectEmit(true, true, true, false);
        // Topic-only check (data=false in expectEmit above); zero placeholders.
        emit EarlyWithdrawalDirectFacet.LoanSold(activeLoanId, lender, newLender, 0, 0, 0, 0, 0);

        // Original lender sells the loan
        vm.prank(lender);
        EarlyWithdrawalDirectFacet(address(diamond)).sellLoanViaBuyOffer(activeLoanId, buyOfferId, 0, type(uint256).max, type(uint64).max);

        // Verify: loan.lender is now newLender
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(activeLoanId);
        assertEq(loan.lender, newLender, "Loan lender should be newLender");

        // Verify: buyOffer is marked accepted
        LibVaipakam.Offer memory offer = OfferCancelFacet(address(diamond)).getOffer(buyOfferId);
        assertTrue(offer.accepted, "Buy offer should be marked accepted");

        // Net settlement: lender receives `principal - liamCost` directly —
        // accrued is netted out of Noah's principal rather than pulled from
        // liam.  vaultWithdrawERC20 is mocked, so the diamond needs tokens
        // to pay liam; that funding happens in the test helper. Here we just
        // assert balance strictly INCREASED by roughly principal - accrued.
        // #3629 — the proceeds land in the seller's vault, not its wallet.
        uint256 lenderBalAfter = _ownedBySeller();
        assertGt(lenderBalAfter, lenderBalBefore, "Lender should have received net principal");

        vm.clearMockedCalls();
    }

    // ─── Scenario 7b: Create Sale Offer, New Lender Accepts (Option 2) ───────

    function test_Scenario7b_CreateSaleOffer_NewLenderAccepts() public {
        // Warp 1 day
        vm.warp(block.timestamp + 1 days);

        // Step 1: Original lender creates a loan sale offer
        // Mock the cross-facet createOffer call to return a known saleOfferId
        uint256 expectedSaleOfferId = 3; // offer 1 = lender offer, offer 2 = this sale
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OfferCreateFacet.createOfferInternal.selector),
            abi.encode(expectedSaleOfferId)
        );

        vm.prank(lender);
        EarlyWithdrawalFacet(address(diamond)).createLoanSaleOffer(activeLoanId, 500, true, 7 days, 0, type(uint256).max, type(uint64).max);

        vm.clearMockedCalls();

        // Re-apply oracle mocks after clearMockedCalls
        mockLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockPrice(mockERC20, 1e8, 8);

        // Verify: loanToSaleOfferId is set (via storage read)
        // The createLoanSaleOffer wrote s.loanToSaleOfferId[activeLoanId] = expectedSaleOfferId
        // We verify this indirectly: calling completeLoanSale should not revert with SaleNotLinked
        // but will revert with SaleOfferNotAccepted since the offer is not yet accepted.

        // Step 2: Simulate completing the sale by calling completeLoanSale
        // To test completeLoanSale, we need:
        //   - s.loanToSaleOfferId[activeLoanId] != 0  (set above)
        //   - s.offers[saleOfferId].accepted = true    (need to mock/set)
        //   - s.offerIdToLoanId[saleOfferId] points to a temp loan with a valid lender

        // Since completeLoanSale requires complex state (temp loan from acceptOffer),
        // we mock the cross-facet calls and verify the key state transitions.

        // First verify SaleOfferNotAccepted revert (proves the link was created)
        vm.expectRevert(EarlyWithdrawalSettleFacet.SaleOfferNotAccepted.selector);
        vm.prank(address(diamond));
        EarlyWithdrawalSettleFacet(address(diamond)).completeLoanSaleInternal(activeLoanId);

        // Now set up state for a successful completeLoanSale:
        // Mark the sale offer accepted and backfill creator=lender. With the
        // native-lock design the auth check is requireLenderNFTOwnerOrKeeper
        // against the *current* lender NFT owner, and mocked cross-facet
        // calls leave the NFT in place as it was before createLoanSaleOffer.
        LibVaipakam.Offer memory saleOffer = OfferCancelFacet(address(diamond)).getOffer(expectedSaleOfferId);
        saleOffer.accepted = true;
        saleOffer.creator = lender;
        TestMutatorFacet(address(diamond)).setOffer(expectedSaleOfferId, saleOffer);

        // offerIdToLoanId is a plain uint=>uint mapping. Use the
        // layout-resilient TestMutatorFacet setter so this stays
        // correct as the Storage struct shifts (e.g. T-048 added 5
        // slots above this mapping).
        uint256 tempLoanId = 999;
        TestMutatorFacet(address(diamond)).setOfferIdToLoanIdRaw(expectedSaleOfferId, tempLoanId);

        // Set temp loan's lender to newLender via mutator (empty Loan with lender populated).
        LibVaipakam.Loan memory tempLoanInit;
        tempLoanInit.lender = newLender;
        TestMutatorFacet(address(diamond)).setLoan(tempLoanId, tempLoanInit);

        // Mock all cross-facet calls that completeLoanSale makes
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.retirePosition.selector), "");
        vm.mockCall(address(diamond), abi.encodeWithSelector(VaipakamNFTFacet.mintNFT.selector), "");
        MockVaultWithdraw.deliversAll(address(diamond));

        // Expect LoanSaleCompleted event
        vm.expectEmit(true, true, true, false);
        emit EarlyWithdrawalSettleFacet.LoanSaleCompleted(activeLoanId, lender, newLender);

        // Complete the sale (the accept's own self-call, #3790 K2)
        vm.prank(address(diamond));
        EarlyWithdrawalSettleFacet(address(diamond)).completeLoanSaleInternal(activeLoanId);

        // Verify: loan.lender is now newLender
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(activeLoanId);
        assertEq(loan.lender, newLender, "Loan lender should be newLender after sale completion");

        // Verify: temp loan status is Repaid (status at offset 13, packed with liquidity)
        LibVaipakam.Loan memory tempLoan = LoanFacet(address(diamond)).getLoanDetails(tempLoanId);
        assertEq(uint8(tempLoan.status), uint8(LibVaipakam.LoanStatus.Repaid), "Temp loan should be Repaid");

        vm.clearMockedCalls();
    }
}
