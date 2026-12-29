// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestSplit3902Cut} from "../helpers/LibTestSplit3902Cut.sol";
import {BorrowingFacet} from "../../src/facets/BorrowingFacet.sol";
import {LibTestAutoExtendChargeCut} from "../helpers/LibTestAutoExtendChargeCut.sol";
import {LibTestProtectedCut} from "../helpers/LibTestProtectedCut.sol";
import {LibTestTermsCut} from "../helpers/LibTestTermsCut.sol";
import {LibTestLoanClockCut} from "../helpers/LibTestLoanClockCut.sol";
import {LibTestAcceptTermsCut} from "../helpers/LibTestAcceptTermsCut.sol";
import {LibTestLoanOpenRecordCut} from "../helpers/LibTestLoanOpenRecordCut.sol"; // #3851
import {LibTestCadenceAdmissionCut} from "../helpers/LibTestCadenceAdmissionCut.sol"; // #4475
import {LibTestLiquidationFormCut} from "../helpers/LibTestLiquidationFormCut.sol";
import {LibTestRateLinkCut} from "../helpers/LibTestRateLinkCut.sol";
import {LibTestClaimViewCut} from "../helpers/LibTestClaimViewCut.sol";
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
import {OracleFacet} from "../../src/facets/OracleFacet.sol";
import {VaipakamNFTFacet} from "../../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {LoanFacet} from "../../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../../src/facets/ProfileFacet.sol";
import {RiskFacet} from "../../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../../src/facets/RiskMatchLiquidationFacet.sol";
import {RepayFacet} from "../../src/facets/RepayFacet.sol";
import {EarlyWithdrawalDirectFacet} from "../../src/facets/EarlyWithdrawalDirectFacet.sol";
import {EarlyWithdrawalFacet} from "../../src/facets/EarlyWithdrawalFacet.sol";
import {SaleExitVerdictFacet} from "../../src/facets/SaleExitVerdictFacet.sol";
import {SellerClaimFacet} from "../../src/facets/SellerClaimFacet.sol";
import {LenderRecoveryFacet} from "../../src/facets/LenderRecoveryFacet.sol";
import {RiskPreviewFacet} from "../../src/facets/RiskPreviewFacet.sol";
import {SaleAdmissionFacet} from "../../src/facets/SaleAdmissionFacet.sol";
import {LenderIntentFacet} from "../../src/facets/LenderIntentFacet.sol";
import {PrecloseFacet} from "../../src/facets/PrecloseFacet.sol";
import {PrecloseOffsetFacet} from "../../src/facets/PrecloseOffsetFacet.sol";
import {ConsolidationFacet} from "../../src/facets/ConsolidationFacet.sol";
import {EncumbranceMutateFacet} from "../../src/facets/EncumbranceMutateFacet.sol";
import {DefaultedFacet} from "../../src/facets/DefaultedFacet.sol";
import {AdminFacet} from "../../src/facets/AdminFacet.sol";
import {ClaimFacet} from "../../src/facets/ClaimFacet.sol";
import {AddCollateralFacet} from "../../src/facets/AddCollateralFacet.sol";
import {DiamondCutFacet} from "../../src/facets/DiamondCutFacet.sol";
import {AccessControlFacet} from "../../src/facets/AccessControlFacet.sol";
import {MetricsFacet} from "../../src/facets/MetricsFacet.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {FallbackCustodyFacet} from "../../src/facets/FallbackCustodyFacet.sol";
import {SwapAttemptFacet} from "../../src/facets/SwapAttemptFacet.sol";
import {TreasuryFeeFacet} from "../../src/facets/TreasuryFeeFacet.sol";
import {NumeraireValueFacet} from "../../src/facets/NumeraireValueFacet.sol";
import {OfferPreviewFacet} from "../../src/facets/OfferPreviewFacet.sol";
import {OfferBookFacet} from "../../src/facets/OfferBookFacet.sol";
import {TestOfferFloor} from "../helpers/TestOfferFloor.sol";
import {ForcedSaleFacet} from "../../src/facets/ForcedSaleFacet.sol";
import {RepayPeriodicFacet} from "../../src/facets/RepayPeriodicFacet.sol";
import {NumeraireConfigFacet} from "../../src/facets/NumeraireConfigFacet.sol";
import {FeeLevelsFacet} from "../../src/facets/FeeLevelsFacet.sol";
import {BorrowingFacet} from "../../src/facets/BorrowingFacet.sol";
import {ConfigFacet} from "../../src/facets/ConfigFacet.sol";
import {LibTestLoanFiguresCut} from "../helpers/LibTestLoanFiguresCut.sol";
import {CollateralConcentrationFacet} from "../../src/facets/CollateralConcentrationFacet.sol";
import {CollateralLienFacet} from "../../src/facets/CollateralLienFacet.sol";
import {StandingInstructionFacet} from "../../src/facets/StandingInstructionFacet.sol";
import {StandingInstructionStepFacet} from "../../src/facets/StandingInstructionStepFacet.sol";
import {SaleFloorFacet} from "../../src/facets/SaleFloorFacet.sol";
import {HelperTest} from "../HelperTest.sol";
import {MockSwapAdapter} from "../mocks/MockSwapAdapter.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {TestMutatorFacet} from "../mocks/TestMutatorFacet.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {VPFIDiscountAccumulatorFacet} from "../../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {InteractionRewardsFacet} from "../../src/facets/InteractionRewardsFacet.sol";
import {LibTestForcedSalePreview} from "../helpers/LibTestForcedSalePreview.sol";
import {RefinanceFacet} from "../../src/facets/RefinanceFacet.sol";
import {RefinancePayoffFacet} from "../../src/facets/RefinancePayoffFacet.sol";
import {AutoLifecycleFacet} from "../../src/facets/AutoLifecycleFacet.sol";
import {AutoLifecycleSettingsFacet} from "../../src/facets/AutoLifecycleSettingsFacet.sol";
import {StandingInstructionPlanFacet} from "../../src/facets/StandingInstructionPlanFacet.sol";
import {RefinancePayoffPermitHelper} from "../helpers/RefinancePayoffPermitHelper.sol";
import {MockRentableNFT721} from "../mocks/MockRentableNFT721.sol";
import {LibTestPriceGuard} from "../helpers/LibTestPriceGuard.sol";

/**
 * @title InvariantBase
 * @notice Shared deploy + mock ceremony for invariant / property test suites.
 *         Mirrors the Scenario1 setup (two liquid ERC-20s, mocked oracle,
 *         mocked HF/LTV), but exposes the deployed diamond + assets for use
 *         by a Handler or direct invariant assertions.
 *
 *         This is NOT an abstract base the invariant suites inherit as a
 *         Test — each suite instantiates it directly, keeps a reference, and
 *         adds its own `targetContract` bindings.
 */
contract InvariantBase is Test {
    VaipakamDiamond public diamond;
    address public owner;
    address public mockUsdc;
    address public mockWeth;

    HelperTest public helperTest;

    // Pre-funded actor pool — invariant suites pull from these rather than
    // spraying calls from `msg.sender` (which would churn vault creation
    // and leave most calls reverting on KYC / country checks).
    address[3] public lenders;
    address[3] public borrowers;

    // #662 — the accept entries now require an acceptor-signed `AcceptTerms`,
    // so the invariant handlers must sign as the chosen actor. Keep the actor
    // private keys alongside the addresses (yielded by `makeAddrAndKey`, which
    // produces the SAME deterministic address as `makeAddr`) so handlers can
    // build + sign the typed accept payload via `LibAcceptTestSigner`.
    uint256[3] public lenderPks;
    uint256[3] public borrowerPks;

    uint256 public constant MINT_AMOUNT = 1_000_000 ether;
    /// @dev #3241: the working venue's principal-asset float (it pays sale proceeds from it).
    uint256 public constant VENUE_FLOAT = 100_000_000 ether;
    /// @dev #3241: the venue at adapter index 1, which fills at the oracle's prices.
    MockSwapAdapter public workingVenue;
    /// @dev #3241: a rentable (ERC-4907) NFT. Lender `i` owns tokens `i * 1000 + 1` to
    ///      `i * 1000 + RENTAL_TOKENS_PER_LENDER`; the oracle reads it as illiquid.
    address public mockNft;
    uint256 public constant RENTAL_TOKENS_PER_LENDER = 5;

    function deploy() public {
        owner = address(this);

        mockUsdc = address(new ERC20Mock("MockUSDC", "USDC", 18));
        mockWeth = address(new ERC20Mock("MockWETH", "WETH", 18));

        for (uint256 i = 0; i < 3; i++) {
            (lenders[i], lenderPks[i]) =
                makeAddrAndKey(string.concat("lender", vm.toString(i)));
            (borrowers[i], borrowerPks[i]) =
                makeAddrAndKey(string.concat("borrower", vm.toString(i)));
            ERC20Mock(mockUsdc).mint(lenders[i], MINT_AMOUNT);
            ERC20Mock(mockUsdc).mint(borrowers[i], MINT_AMOUNT);
            ERC20Mock(mockWeth).mint(lenders[i], MINT_AMOUNT);
            ERC20Mock(mockWeth).mint(borrowers[i], MINT_AMOUNT);
        }

        mockNft = address(new MockRentableNFT721());
        for (uint256 i = 0; i < 3; i++) {
            for (uint256 t = 1; t <= RENTAL_TOKENS_PER_LENDER; t++) {
                MockRentableNFT721(mockNft).mint(lenders[i], i * 1000 + t);
            }
        }

        DiamondCutFacet cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(owner, address(cutFacet));

        helperTest = new HelperTest();

        _cutAllFacets();

        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();
        LibTestVaultBeacon.install(address(diamond), address(this));
        LibTestPositionNFT.install(address(diamond), address(this));
        LibTestVaultBeacon.setTreasury(address(diamond), address(diamond));
        AdminFacet(address(diamond)).setZeroExProxy(makeAddr("zeroEx"));
        AdminFacet(address(diamond)).setallowanceTarget(makeAddr("zeroExAllowance"));

        // #3241: register one swap venue that always fails. With no venue at all every
        // `triggerDefault` reverts `NoSwapAdaptersConfigured` before the default is booked, and
        // the handler's try/catch hid that as a no-op, so no suite on this base ever defaulted a
        // loan. A failing venue sends the liquid default to the in-kind fallback, which is the
        // path the claim and settlement suites need. Adapter index 0 is the one
        // `defaultAdapterCalls()` names.
        MockSwapAdapter failingVenue = new MockSwapAdapter("invariant-failing-venue");
        failingVenue.setShouldRevert(true);
        AdminFacet(address(diamond)).addSwapAdapter(address(failingVenue));

        // #3241: a second venue that WORKS, at adapter index 1, trading at the oracle's prices
        // ($1 USDC, $2,000 WETH) from its own float. Only the periodic-interest settlement names
        // it (`workingAdapterCalls()`); the default and the HF liquidation keep naming index 0,
        // so their in-kind fallback path is unchanged. The ledger tracks this venue as the
        // market: it may take collateral and pay principal asset, nothing else.
        workingVenue = new MockSwapAdapter("invariant-working-venue");
        workingVenue.setTokenPrice(mockUsdc, 1e8);
        workingVenue.setTokenPrice(mockWeth, 2000e8);
        workingVenue.setRestrictedTo(address(diamond));
        ERC20Mock(mockUsdc).mint(address(workingVenue), VENUE_FLOAT);
        AdminFacet(address(diamond)).addSwapAdapter(address(workingVenue));

        // #3241: periodic interest on, with the finer-cadence threshold at its floor ($1,000), so
        // the handler's offers ($100 to $10,000, at most 365 days) may carry a monthly cadence.
        // Nothing becomes mandatory: the Annual floor binds only past 365 days.
        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(true);
        NumeraireConfigFacet(address(diamond)).setMinPrincipalForFinerCadence(
            LibVaipakam.PERIODIC_MIN_PRINCIPAL_FOR_FINER_CADENCE_FLOOR
        );

        ProfileFacet(address(diamond)).setTradeAllowance("US", "US", true);
        RiskFacet(address(diamond)).updateRiskParams(mockUsdc, 8000);
        RiskFacet(address(diamond)).updateRiskParams(mockWeth, 8000);

        _mockOracle();

        for (uint256 i = 0; i < 3; i++) {
            _onboardActor(lenders[i]);
            _onboardActor(borrowers[i]);
        }
    }

    function _cutAllFacets() internal {
        OfferCreateFacet offerCreateFacet = OfferCreateFacet(ArtifactDeploy.deploy(type(OfferCreateFacet).name));
        OfferAcceptFacet offerAcceptFacet = OfferAcceptFacet(ArtifactDeploy.deploy(type(OfferAcceptFacet).name));
        OfferCancelFacet offerCancelFacet = OfferCancelFacet(ArtifactDeploy.deploy(type(OfferCancelFacet).name));
        ProfileFacet profileFacet = ProfileFacet(ArtifactDeploy.deploy(type(ProfileFacet).name));
        OracleFacet oracleFacet = OracleFacet(ArtifactDeploy.deploy(type(OracleFacet).name));
        VaipakamNFTFacet nftFacet = VaipakamNFTFacet(ArtifactDeploy.deploy(type(VaipakamNFTFacet).name));
        VaultFactoryFacet vaultFacet = VaultFactoryFacet(ArtifactDeploy.deploy(type(VaultFactoryFacet).name));
        LoanFacet loanFacet = LoanFacet(ArtifactDeploy.deploy(type(LoanFacet).name));
        RiskFacet riskFacet = RiskFacet(ArtifactDeploy.deploy(type(RiskFacet).name));
        RepayFacet repayFacet = RepayFacet(ArtifactDeploy.deploy(type(RepayFacet).name));
        DefaultedFacet defaultFacet = DefaultedFacet(ArtifactDeploy.deploy(type(DefaultedFacet).name));
        AdminFacet adminFacet = AdminFacet(ArtifactDeploy.deploy(type(AdminFacet).name));
        ClaimFacet claimFacet = ClaimFacet(ArtifactDeploy.deploy(type(ClaimFacet).name));
        AddCollateralFacet addCollateralFacet = AddCollateralFacet(ArtifactDeploy.deploy(type(AddCollateralFacet).name));
        AccessControlFacet accessControlFacet = AccessControlFacet(ArtifactDeploy.deploy(type(AccessControlFacet).name));
        TestMutatorFacet mutatorFacet = new TestMutatorFacet();
        MetricsFacet metricsFacet = MetricsFacet(ArtifactDeploy.deploy(type(MetricsFacet).name));

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](56);
        cuts[0] = IDiamondCut.FacetCut({facetAddress: address(offerCreateFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getOfferCreateFacetSelectors()});
        cuts[17] = IDiamondCut.FacetCut({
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
        // OfferCancelFacet — cancelOffer + read views, carved out for
        // the EIP-170 split. Same selectors land on the diamond.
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
        cuts[13] = IDiamondCut.FacetCut({facetAddress: address(mutatorFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getTestMutatorFacetSelectors()});
        cuts[14] = IDiamondCut.FacetCut({facetAddress: address(metricsFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getMetricsFacetSelectors()});
        cuts[15] = IDiamondCut.FacetCut({facetAddress: address(offerCancelFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getOfferCancelFacetSelectors()});

        cuts[16] = IDiamondCut.FacetCut({facetAddress: ArtifactDeploy.deploy(type(RiskMatchLiquidationFacet).name), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getRiskMatchLiquidationFacetSelectors()});
        // #407 PR 4 (T-407-B, 2026-06-12) — encumbrance mutate facet,
        // required so the loan-lifecycle terminals' cross-facet release
        // call (e.g. {RepayFacet.repayLoan}) resolves on the invariant
        // suite's minimal diamond cut.
        cuts[18] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(EncumbranceMutateFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getEncumbranceMutateFacetSelectors()
        });
        // #1566 S2a - RiskFacet, DefaultedFacet and ClaimFacet reach the
        // fallback custody flows (entry, retry swap, in-kind distribution)
        // through a Diamond self-call into FallbackCustodyFacet, the one host
        // of those flows. A hand-built Diamond that cuts any of the three must
        // cut this host too, or a failed-swap liquidation or default and the
        // fallback claim revert FunctionDoesNotExist at that self-call.
        cuts[20] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FallbackCustodyFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFallbackCustodyFacetSelectors()
        });
        // #2472 - every failover seller (Risk, Defaulted, RepayPeriodic,
        // Treasury, SwapToRepay, FallbackCustody) runs each swap attempt by a
        // self-call into SwapAttemptFacet. A hand-built Diamond that cuts any
        // of them must cut this host too, or every attempt is refused
        // SwapAttemptHostMissing.
        cuts[21] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SwapAttemptFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSwapAttemptFacetSelectors()
        });
        // #2440 - every fee-charging facet (Repay, Preclose, Refinance,
        // EarlyWithdrawal, Defaulted, RepayPeriodic, OfferAcceptFee) moves a
        // fee into the treasury by a self-call into TreasuryFeeFacet. A
        // hand-built Diamond that cuts any of them must cut this host too, or
        // the fee reverts FunctionDoesNotExist at that self-call.
        cuts[22] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(TreasuryFeeFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getTreasuryFeeFacetSelectors()
        });
        // #2419 - RiskFacet (LTV / HF) and the offer facets value every amount
        // through NumeraireValueFacet by self-call, so a hand-built Diamond
        // that cuts any of them must cut this host too.
        cuts[23] = IDiamondCut.FacetCut({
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
        // #2795 / #2796 - every forced sale runs through a self-call into
        // ForcedSaleFacet, so a hand-built Diamond that cuts a seller must cut
        // this host too.
        cuts[24] = IDiamondCut.FacetCut({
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
        // #2739 - terminal reward closes run by a BUBBLING self-call into
        // InteractionRewardsFacet, so a Diamond without it reverts the claim
        // and default terminals the handlers drive (and their try/catch would
        // hide that as lost coverage, not a failure).
        cuts[25] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(InteractionRewardsFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getInteractionRewardsFacetSelectors()
        });
        // #3241 - the handlers drive the direct preclose, so the borrower's
        // early close-out route must be cut too (its try/catch would
        // otherwise hide every attempt as FunctionDoesNotExist).
        cuts[29] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(PrecloseFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getPrecloseFacetSelectors()
        });
        // ...and the preclose consolidates both sides to their current
        // holders by a self-call into ConsolidationFacet.
        cuts[30] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ConsolidationFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getConsolidationFacetSelectors()
        });

        // #3241 - the handlers drive the lender's direct sale. Both sale
        // facets are one behaviour (their opening checks run through
        // SaleExitVerdictFacet), a sold loan's interest pays the seller's
        // claim first (SellerClaimFacet), the sale's solvency check runs in
        // RiskPreviewFacet, and the buy offer's intent exposure is released
        // through LenderIntentFacet.
        cuts[31] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(EarlyWithdrawalDirectFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getEarlyWithdrawalDirectFacetSelectors()
        });
        cuts[32] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(EarlyWithdrawalFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getEarlyWithdrawalFacetSelectors()
        });
        cuts[33] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SaleExitVerdictFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSaleExitVerdictFacetSelectors()
        });
        cuts[55] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LenderRecoveryFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLenderRecoveryFacetSelectors()
        });
        cuts[34] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SellerClaimFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSellerClaimFacetSelectors()
        });
        cuts[35] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(RiskPreviewFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRiskPreviewFacetSelectors()
        });
        // #3843 — the sale reads, split off RiskPreviewFacet.
        cuts[49] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SaleAdmissionFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSaleAdmissionFacetSelectors()
        });
        cuts[36] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(LenderIntentFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getLenderIntentFacetSelectors()
        });
        // #3241 - the handlers drive the periodic-interest settlement
        // (RepayPeriodicFacet, which sells through ForcedSaleFacet), and the
        // base switches the feature on through NumeraireConfigFacet.
        cuts[37] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(RepayPeriodicFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRepayPeriodicFacetSelectors()
        });
        cuts[38] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(NumeraireConfigFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getNumeraireConfigFacetSelectors()
        });
        // #3241 - the handlers drive a refinance: the borrower sets its refinance caps
        // (AutoLifecycleFacet), posts a refinance request and attaches its payoff permit
        // (RefinancePayoffFacet), and a lender's accept completes it (RefinanceFacet).
        cuts[39] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(RefinanceFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRefinanceFacetSelectors()
        });
        cuts[40] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(RefinancePayoffFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getRefinancePayoffFacetSelectors()
        });
        cuts[41] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(AutoLifecycleFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAutoLifecycleFacetSelectors()
        });
        // #3410 — split out of PrecloseFacet.
        cuts[43] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(PrecloseOffsetFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getPrecloseOffsetFacetSelectors()
        });
        // #3410 — split out of AutoLifecycleFacet.
        cuts[44] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(AutoLifecycleSettingsFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAutoLifecycleSettingsFacetSelectors()
        });

        // #3360 - every ERC-20 accept stamps the loan's fee-entitlement record
        // (its loan-side reward cap) through a self-call to FeeEntitlementFacet.
        cuts[42] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FeeEntitlementFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFeeEntitlementFacetSelectors()
        });
        // #3562 — every lender token's holder is recorded by the accumulator
        // facet, so a Diamond that mints position NFTs must route it.
        cuts[45] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(VPFIDiscountAccumulatorFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVpfiDiscountAccumulatorFacetSelectors()
        });
        // #3685 — loan creation reads its init-LTV cap from this host.
        cuts[46] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(CollateralConcentrationFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getCollateralConcentrationFacetSelectors()
        });
        // #3685 — the collateral-lien entries, split off EncumbranceMutateFacet.
        cuts[47] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(CollateralLienFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getCollateralLienFacetSelectors()
        });
        // #3681 — the loan reserve and the standing instructions.
        cuts[48] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(StandingInstructionFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getStandingInstructionFacetSelectors()
        });
        // Borrowing A — the walks' sizing and the renewal fence, which the
        // extension and the walks self-call. Its own slot: it once shared 49
        // with SaleAdmissionFacet, which dropped the sale reads from this
        // Diamond and refused every direct sale.
        cuts[50] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(StandingInstructionPlanFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getStandingInstructionPlanFacetSelectors()
        });
        // #3649 — the fee settings' reads: the settlement ledger checks the
        // initiation fee, the treasury floor and the matcher rate against
        // the values in force, never against hard-coded constants.
        cuts[51] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FeeLevelsFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFeeLevelsFacetSelectors()
        });
        cuts[52] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ConfigFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getConfigFacetSelectors()
        });
        // Borrowing A — the borrowing reads (`borrowingOf`), which the
        // authority handler uses to record a borrower-side cap write for
        // every loan that counts in the borrowing.
        cuts[53] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(BorrowingFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getBorrowingFacetSelectors()
        });
        // The standing instructions' per-loan steps, split off
        // StandingInstructionFacet (EIP-170).
        cuts[54] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(StandingInstructionStepFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getStandingInstructionStepFacetSelectors()
        });
        cuts = LibTestSplit3902Cut.withEarlyWithdrawalSettle(cuts); // #3902 split
        cuts = LibTestAutoExtendChargeCut.withAutoExtendCharge(cuts); // extension charge split
        cuts = LibTestCadenceAdmissionCut.withCadenceHost(cuts); // #4475
        cuts = LibTestLiquidationFormCut.withLiquidationForm(cuts);
        cuts = LibTestLoanFiguresCut.withLoanFigures(cuts, helperTest.getLoanFiguresFacetSelectors());
        cuts = LibTestLoanClockCut.withLoanClock(cuts);
        IDiamondCut(address(diamond)).diamondCut(
            LibTestLoanOpenRecordCut.withLoanOpenRecordHost(LibTestAcceptTermsCut.withAcceptTermsHost(
                LibTestClaimViewCut.withClaimView(LibTestRateLinkCut.withRateLinkHost(LibTestTermsCut.withTermsHost(LibTestProtectedCut.withProtected(cuts))))
            )), address(0), ""
        ); // #3734
        LibTestSettlementLeg.install(address(diamond)); // #3669
        LibTestForcedSalePreview.install(address(diamond));
        LibTestVaultBeacon.installDepository(address(diamond));
        // The payoff permit is pulled through Permit2; the mock moves tokens on the owner's
        // approval of it and holds nothing itself.
        RefinancePayoffPermitHelper.install();
        // #3242 — wei-sized offers below the $10 floor; see {TestOfferFloor}.
        TestOfferFloor.lower(address(diamond));
    }

    function _mockOracle() internal {
        _mockLiquidity(mockUsdc, LibVaipakam.LiquidityStatus.Liquid);
        _mockLiquidity(mockWeth, LibVaipakam.LiquidityStatus.Liquid);
        _mockLiquidity(mockNft, LibVaipakam.LiquidityStatus.Illiquid);
        _mockPrice(mockUsdc, 1e8, 8);
        _mockPrice(mockWeth, 2000e8, 8);

        // HF 2.0, LTV 50% — comfortably above MIN_HEALTH_FACTOR and max LTV
        // so acceptOffer / initiateLoan succeed without reverts.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(2e18))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector),
            abi.encode(uint256(5000))
        );
    }

    function _mockLiquidity(address asset, LibVaipakam.LiquidityStatus status) internal {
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
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidityOnActiveNetwork.selector, asset),
            abi.encode(status)
        );
    }

    function _mockPrice(address asset, uint256 price, uint8 decs) internal {
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, asset),
            abi.encode(price, decs)
        );
    }

    function _onboardActor(address user) internal {
        vm.prank(user);
        ProfileFacet(address(diamond)).setUserCountry("US");
        ProfileFacet(address(diamond)).updateKYCTier(user, LibVaipakam.KYCTier.Tier2);

        address vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(user);
        vm.startPrank(user);
        ERC20(mockUsdc).approve(address(diamond), type(uint256).max);
        ERC20(mockWeth).approve(address(diamond), type(uint256).max);
        ERC20(mockUsdc).approve(vault, type(uint256).max);
        ERC20(mockWeth).approve(vault, type(uint256).max);
        MockRentableNFT721(mockNft).setApprovalForAll(address(diamond), true);
        MockRentableNFT721(mockNft).setApprovalForAll(vault, true);
        vm.stopPrank();
    }

    // ─── Helpers available to invariant suites ─────────────────────────

    function lenderAt(uint256 i) external view returns (address) {
        return lenders[i % 3];
    }

    function borrowerAt(uint256 i) external view returns (address) {
        return borrowers[i % 3];
    }

    /// @notice Private key for the lender at index `i % 3` (#662 accept signing).
    function lenderPkAt(uint256 i) external view returns (uint256) {
        return lenderPks[i % 3];
    }

    /// @notice Private key for the borrower at index `i % 3` (#662 accept signing).
    function borrowerPkAt(uint256 i) external view returns (uint256) {
        return borrowerPks[i % 3];
    }
}
