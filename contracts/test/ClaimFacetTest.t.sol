// test/ClaimFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoan} from "../src/libraries/LibLoan.sol";
import {LibTestCollateralCut} from "./helpers/LibTestCollateralCut.sol";
import {LibTestLiquidationFormCut} from "./helpers/LibTestLiquidationFormCut.sol";
import {LibTestTermsCut} from "./helpers/LibTestTermsCut.sol";
import {LibTestAcceptTermsCut} from "./helpers/LibTestAcceptTermsCut.sol";
import {LibTestLoanOpenRecordCut} from "./helpers/LibTestLoanOpenRecordCut.sol"; // #3851
import {LibTestCadenceAdmissionCut} from "./helpers/LibTestCadenceAdmissionCut.sol"; // #4475
import {LibTestRateLinkCut} from "./helpers/LibTestRateLinkCut.sol";
import {LibTestClaimViewCut} from "./helpers/LibTestClaimViewCut.sol";
import {LibTestProtectedCut} from "./helpers/LibTestProtectedCut.sol";
import {VaultOutflowTypes} from "../src/vault/VaultOutflowTypes.sol";
import {LibTestSettlementLeg} from "./helpers/LibTestSettlementLeg.sol";
import {LibTestVaultEndpoints} from "./helpers/LibTestVaultEndpoints.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {ClaimPartsFacet} from "../src/facets/ClaimPartsFacet.sol";
import {ClaimPart, ClaimPartView} from "../src/interfaces/IClaimPartsHost.sol";
import {MockVaultWithdraw} from "./helpers/MockVaultWithdraw.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {Test} from "forge-std/Test.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {FeeEntitlementFacet} from "../src/facets/FeeEntitlementFacet.sol";
import {OfferAcceptFeeFacet} from "../src/facets/OfferAcceptFeeFacet.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibGraceSchedule} from "../src/libraries/LibGraceSchedule.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {InteractionRewardsFacet} from "../src/facets/InteractionRewardsFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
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
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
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
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {SaleFloorFacet} from "../src/facets/SaleFloorFacet.sol";
import {HelperTest} from "./HelperTest.sol";
import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ZeroExProxyMock} from "./mocks/ZeroExProxyMock.sol";
import {MockZeroExLegacyAdapter} from "./mocks/MockZeroExLegacyAdapter.sol";
import {MockRentableNFT721} from "./mocks/MockRentableNFT721.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {VPFIDiscountAccumulatorFacet} from "../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {defaultQuote} from "./helpers/ForcedSaleQuote.sol";
import {LibTestForcedSalePreview} from "./helpers/LibTestForcedSalePreview.sol";
import {LibHolderClaim} from "../src/libraries/LibHolderClaim.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/// @dev Moves one side of a loan to another wallet the way a sale (lender) or
///      a handover (borrower) does: the old token retires, a new one is minted.
contract PositionMoveHost {
    function moveSide(uint256 loanId, bool borrowerSide, address to, address from) external {
        if (borrowerSide) LibLoan.migrateBorrowerPosition(loanId, to, from);
        else LibLoan.migrateLenderPosition(loanId, to, from);
    }
}

/**
 * @title ClaimFacetTest
 * @notice Tests the claim-based fund distribution model: lender and borrower
 *         must present their Vaipakam NFT after loan resolution to collect funds.
 */
/// @dev A contract position holder (as the backstop vault and an aggregator
///      adapter are) that claims through the one holder-claim rule.
contract HolderClaimHarness {
    address internal immutable diamond;
    LibHolderClaim.Recovered public last;

    constructor(address diamond_) {
        diamond = diamond_;
    }

    function claim(uint256 loanId, LibSwap.AdapterCall[] calldata calls) external {
        last = LibHolderClaim.claimAsLender(diamond, loanId, 0, calls);
    }
}

contract ClaimFacetTest is Test {
    VaipakamDiamond diamond;
    address owner;
    address lender;
    address borrower;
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
    OfferCancelFacet offerCancelFacet; // #662 — getOffer view the accept signer reads
    OfferAcceptFacet offerAcceptFacet;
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
    TestMutatorFacet testMutatorFacet;
    HelperTest helperTest;
    VaipakamVaultImplementation vaultImpl;

    function _setLoanAssetType(uint256 loanId, LibVaipakam.AssetType at) internal {
        LibVaipakam.Loan memory ld = LoanFacet(address(diamond)).getLoanDetails(loanId);
        ld.assetType = at;
        TestMutatorFacet(address(diamond)).setLoan(loanId, ld);
    }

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
        offerCancelFacet = OfferCancelFacet(ArtifactDeploy.deploy(type(OfferCancelFacet).name));
        offerAcceptFacet = OfferAcceptFacet(ArtifactDeploy.deploy(type(OfferAcceptFacet).name));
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
        vaultImpl = new VaipakamVaultImplementation(address(0), LibTestVaultEndpoints.treasuryOnly(), LibTestVaultEndpoints.codeSet());

        // Cut all facets
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](30);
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
        cuts[19] = IDiamondCut.FacetCut({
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
        cuts[13] = IDiamondCut.FacetCut({facetAddress: address(testMutatorFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getTestMutatorFacetSelectors()});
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
        // #662 — OfferCancelFacet owns `getOffer`, which the AcceptTerms test
        // signer (LibAcceptTestSigner.buildTerms) reads to construct the typed
        // accept; this minimal fixture didn't previously cut it.
        cuts[18] = IDiamondCut.FacetCut({
            facetAddress: address(offerCancelFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferCancelFacetSelectors()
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
        cuts[25] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OfferPreviewFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOfferPreviewFacetSelectors()
        });
        // #3242 — every creation enters the book through OfferBookFacet.
        cuts[26] = IDiamondCut.FacetCut({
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
        cuts[27] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(SaleFloorFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getSaleFloorFacetSelectors()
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
        cuts[29] = IDiamondCut.FacetCut({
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
        _cutHolderMoveHosts();
        LibTestSettlementLeg.install(address(diamond)); // #3669
        LibTestForcedSalePreview.install(address(diamond));
        // #3242 — wei-sized offers below the $10 floor; see {TestOfferFloor}.
        TestOfferFloor.lower(address(diamond));

        // Initialize access control roles
        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();

        // Init admin state
        LibTestVaultBeacon.install(address(diamond), address(this));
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
        mockOraclePrice(mockERC20, 1e8, 8); // $1 with 8 decimals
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
        TestMutatorFacet(address(diamond)).setTierLiquidationLtvBpsAllRaw(8500, 8500, 8500);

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

    /// @dev Creates a lender offer and borrower accepts it to initiate a loan.
    function _createAndAcceptErc20Loan(
        uint256 principalAmount,
        uint256 collateralAmount,
        uint256 durationDays
    ) internal returns (uint256 loanId) {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: principalAmount,
                interestRateBps: 500,
                collateralAsset: mockCollateralERC20,
                collateralAmount: collateralAmount,
                durationDays: durationDays,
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
                amountMax: principalAmount,
                interestRateBpsMax: 500,
                collateralAmountMax: collateralAmount,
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
        loanId = 1; // First loan
    }

    /// @dev Repays the loan so it transitions to Repaid state, enabling claims.
    function _repayLoan(uint256 loanId) internal {
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        // Provide enough for interest; actual amount calculated by repaymentAmount
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);
    }

    // ─── getClaimableAmount ───────────────────────────────────────────────────

    function testGetClaimableAmountActiveReturnsZero() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        (address asset, uint256 amount, bool claimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertEq(asset, address(0));
        assertEq(amount, 0);
        assertFalse(claimed);
    }

    function testGetClaimableAmountAfterRepay() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Lender should have a claim (principal + interest)
        (, uint256 lenderAmount,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertGt(lenderAmount, 0);

        // Borrower should have a claim (collateral)
        (, uint256 borrowerAmount,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);
        assertGt(borrowerAmount, 0);
    }

    // ─── claimAsLender ────────────────────────────────────────────────────────

    /// @dev #3205 part 2 — a claim pays the holder's VAULT as free money; the
    ///      holder then withdraws it to their own wallet. Returns what the
    ///      wallet received from withdrawing `amount` of `token`.
    function _withdrawToWallet(address who, address token, uint256 amount) internal returns (uint256) {
        uint256 before = IERC20(token).balanceOf(who);
        vm.prank(who);
        VaultDepositoryFacet(address(diamond)).withdrawFromVault(
            who, uint8(LibVaipakam.AssetType.ERC20), token, 0, amount, who, amount
        );
        return IERC20(token).balanceOf(who) - before;
    }

    /// @notice Codex #3387 r2 — a CONTRACT holder's claim is counted: the
    ///         claim pays the holder's vault, and the one holder-claim rule
    ///         withdraws exactly that credit to the holder and measures it.
    function test_holderClaim_contractHolderReceivesTheRepaidPrincipal() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);
        (, uint256 claimAmount,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        HolderClaimHarness h = new HolderClaimHarness(address(diamond));
        LibTestPositionNFT.move(address(diamond), LoanFacet(address(diamond)).getLoanDetails(loanId).lenderTokenId, address(h));

        h.claim(loanId, new LibSwap.AdapterCall[](0));
        (, uint256 principal,,,,) = h.last();
        assertEq(principal, claimAmount, "the recovered principal is counted");
        assertEq(IERC20(mockERC20).balanceOf(address(h)), claimAmount, "and it is in the holder contract");
    }

    /// @notice The same for an in-kind default: the collateral the claim pays
    ///         (into the holder's vault) reaches the holder contract and is
    ///         counted.
    function test_holderClaim_contractHolderReceivesInKindCollateral() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        vm.warp(block.timestamp + 30 days + LibGraceSchedule.period(30, 0) + 1);
        // #4474: a live depth read no longer routes a loan liquid at opening
        // in kind; a collapsed value (LTV above the volatility threshold) does.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId),
            abi.encode(uint256(20_000))
        );
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
        (address claimAsset, uint256 claimAmount,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertEq(claimAsset, mockCollateralERC20, "fixture: an in-kind claim");

        HolderClaimHarness h = new HolderClaimHarness(address(diamond));
        LibTestPositionNFT.move(address(diamond), LoanFacet(address(diamond)).getLoanDetails(loanId).lenderTokenId, address(h));
        h.claim(loanId, new LibSwap.AdapterCall[](0));
        (,,,,, uint256 collateral) = h.last();
        assertEq(collateral, claimAmount, "the in-kind collateral is counted");
        assertEq(IERC20(mockCollateralERC20).balanceOf(address(h)), claimAmount, "and it is in the holder contract");
    }

    function testClaimAsLenderSuccessAfterRepay() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        (, uint256 claimAmount,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);

        uint256 lenderBalBefore = IERC20(mockERC20).balanceOf(lender);
        uint256 lenderFreeBefore = VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, mockERC20, 0);

        vm.prank(lender);
        vm.expectEmit(true, true, false, true);
        emit ClaimFacet.LenderFundsClaimed(loanId, lender, mockERC20, claimAmount, /* newBothClaimed */ false);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        // #3205 part 2 — the claim credits the lender's vault as free money
        // (nothing reaches the wallet yet); the lender withdraws it.
        assertEq(IERC20(mockERC20).balanceOf(lender), lenderBalBefore, "the claim pays the vault, not the wallet");
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, mockERC20, 0) - lenderFreeBefore,
            claimAmount,
            "the lender's vault free balance rose by the claim"
        );
        assertEq(_withdrawToWallet(lender, mockERC20, claimAmount), claimAmount, "and the lender withdraws it");

        // Claim marked as done
        (,, bool claimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertTrue(claimed);
    }

    function testClaimAsLenderRevertsIfActiveLoan() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);

        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.InvalidLoanStatus.selector);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    function testClaimAsLenderRevertsIfAlreadyClaimed() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        vm.prank(lender);
        vm.expectRevert(ClaimFacet.AlreadyClaimed.selector);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    function testClaimAsLenderRevertsIfNotNFTOwner() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // borrower tries to claim as lender
        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    // ─── claimAsBorrower ──────────────────────────────────────────────────────

    function testClaimAsBorrowerSuccessAfterRepay() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        (, uint256 claimAmount,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);

        uint256 borrowerBalBefore = IERC20(mockCollateralERC20).balanceOf(borrower);
        uint256 borrowerFreeBefore =
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, mockCollateralERC20, 0);

        vm.prank(borrower);
        vm.expectEmit(true, true, false, true);
        emit ClaimFacet.BorrowerFundsClaimed(loanId, borrower, mockCollateralERC20, claimAmount, /* newBothClaimed */ false);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);

        assertEq(IERC20(mockCollateralERC20).balanceOf(borrower), borrowerBalBefore, "the claim pays the vault, not the wallet");
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, mockCollateralERC20, 0) - borrowerFreeBefore,
            claimAmount,
            "the borrower's vault free balance rose by the claim"
        );
        assertEq(_withdrawToWallet(borrower, mockCollateralERC20, claimAmount), claimAmount, "and the borrower withdraws it");

        (,, bool claimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);
        assertTrue(claimed);
    }

    /// @notice #569 Codex #572 round-4 P2 — the collateral lien is HELD
    ///         across the proper-close (repay) terminal and released
    ///         ONLY at `claimAsBorrower`, atomically with the claim
    ///         withdrawal. Closes the transferred-borrower-position
    ///         drain: a terminal release would let the stored borrower
    ///         drain the collateral (e.g. VPFI via withdrawVPFIFromVault)
    ///         in the window between the terminal and a transferee
    ///         claimant's claim. Proving the lien stays non-zero after
    ///         repay (so the withdraw guard blocks any drain) and zeroes
    ///         exactly at claim is the structural guarantee.
    function test_collateralLienHeldUntilClaim_notReleasedAtRepayTerminal() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);

        // Lien active while the loan is live.
        assertEq(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(
                borrower, mockCollateralERC20, 0
            ),
            2000 ether,
            "collateral liened while loan active"
        );

        _repayLoan(loanId);

        // Proper-close terminal does NOT release the lien — the
        // borrower's collateral stays encumbered in their vault as the
        // recorded claim row.
        assertEq(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(
                borrower, mockCollateralERC20, 0
            ),
            2000 ether,
            "lien HELD after repay terminal (released only at claim)"
        );

        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);

        // Released atomically at the claim withdrawal.
        assertEq(
            TestMutatorFacet(address(diamond)).getEncumberedRaw(
                borrower, mockCollateralERC20, 0
            ),
            0,
            "lien released at claimAsBorrower"
        );
    }

    function testClaimAsBorrowerRevertsIfNothingToClaim() public {
        // After an in-kind default, the borrower has no claim (all collateral goes to the lender)
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);

        // Warp past grace period
        uint256 endTime = block.timestamp + 30 days;
        vm.warp(endTime + LibGraceSchedule.period(30, 0) + 1);

        // #4474: a live depth read no longer routes a loan liquid at opening
        // in kind; a collapsed value (LTV above the volatility threshold) does.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId),
            abi.encode(uint256(20_000))
        );

        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Borrower has no claim after the in-kind default
        vm.prank(borrower);
        vm.expectRevert(ClaimFacet.NothingToClaim.selector);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
    }

    function testClaimAsBorrowerRevertsIfActiveLoan() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);

        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.InvalidLoanStatus.selector);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
    }

    function testClaimAsBorrowerRevertsIfNotNFTOwner() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // lender tries to claim as borrower
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
    }

    // ─── #803 — the keeper NO-CUSTODY boundary (KEEPER_ACTION_ALL) ────────────
    //
    // The reverts above use a non-keeper non-owner caller. These prove the
    // stronger property the keeper-authority matrix pins: a keeper the position
    // holder has approved with EVERY action bit (`KEEPER_ACTION_ALL`), with the
    // master switch on AND enabled for this specific loan, is STILL rejected on
    // the custody paths — the action bitmask never reaches claim / add-collateral
    // (those gate on `requireLender/BorrowerNftOwner`, not on keeper authority).

    /// @dev Approve `keeper` for `owner` with every action bit + per-loan enable.
    function _fullyApproveKeeper(
        address owner,
        address keeper,
        uint256 loanId
    ) internal {
        vm.startPrank(owner);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
        ProfileFacet(address(diamond)).approveKeeper(
            keeper,
            LibVaipakam.KEEPER_ACTION_ALL
        );
        ProfileFacet(address(diamond)).setLoanKeeperEnabled(loanId, keeper, true);
        vm.stopPrank();
    }

    function test_KeeperActionAll_CannotClaimAsLender() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        address keeper = makeAddr("keeperAll");
        _fullyApproveKeeper(lender, keeper, loanId);

        // KEEPER_ACTION_ALL still cannot claim the lender's funds.
        vm.prank(keeper);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    function test_KeeperActionAll_CannotClaimAsBorrower() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        address keeper = makeAddr("keeperAll");
        _fullyApproveKeeper(borrower, keeper, loanId);

        // KEEPER_ACTION_ALL still cannot claim the borrower's collateral.
        vm.prank(keeper);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
    }

    function test_KeeperActionAll_CannotAddCollateral() public {
        // Active loan (no repay) — add-collateral is a borrower money-in path
        // that is still owner-only; the owner gate reverts before any transfer.
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);

        address keeper = makeAddr("keeperAll");
        _fullyApproveKeeper(borrower, keeper, loanId);

        vm.prank(keeper);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 1 ether);
    }

    // ─── Loan Settled ─────────────────────────────────────────────────────────

    function testLoanSettledAfterBothClaim() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Lender claims
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        // Borrower claims — should settle the loan
        vm.prank(borrower);
        vm.expectEmit(true, false, false, false);
        emit ClaimFacet.LoanSettled(loanId);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Settled));
    }

    function testLoanSettledWhenLenderClaimsAndBorrowerHasNoClaim() public {
        // In-kind default: only the lender has a claim; the borrower has nothing, so the loan settles when the lender claims
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);

        uint256 endTime = block.timestamp + 30 days;
        vm.warp(endTime + LibGraceSchedule.period(30, 0) + 1);
        // #4474: a live depth read no longer routes a loan liquid at opening
        // in kind; a collapsed value (LTV above the volatility threshold) does.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId),
            abi.encode(uint256(20_000))
        );
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        // Loan is Defaulted; borrower has no claim — lender claiming should settle immediately
        vm.prank(lender);
        vm.expectEmit(true, false, false, false);
        emit ClaimFacet.LoanSettled(loanId);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Settled));
    }

    // ─── Additional branch coverage tests ────────────────────────────────────

    /// @dev Tests claimAsLender reverts if loan is Settled (not Repaid/Defaulted).
    function testClaimAsLenderRevertsIfLoanSettled() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Both parties claim to settle the loan
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);

        // Now try to claim again after the loan is Settled
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.InvalidLoanStatus.selector);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    /// @dev Tests claimAsBorrower reverts if already claimed.
    function testClaimAsBorrowerRevertsIfAlreadyClaimed() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);

        vm.prank(borrower);
        vm.expectRevert(ClaimFacet.AlreadyClaimed.selector);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
    }

    /// @dev Tests that claimAsBorrower settles the loan when lender has already claimed.
    function testLoanSettledWhenBorrowerClaimsAndLenderAlreadyClaimed() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Lender claims first
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        // Borrower claims — loan should settle
        vm.prank(borrower);
        vm.expectEmit(true, false, false, false);
        emit ClaimFacet.LoanSettled(loanId);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Settled));
    }

    /// @dev Tests cross-facet call failure in claimAsLender (vault withdraw fails).
    function testClaimAsLenderCrossFacetFails() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Mock vaultWithdrawERC20 to fail
        MockVaultWithdraw.fails(address(diamond), VaultOutflowTypes.AssetKind.ERC20);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(ClaimPartsFacet.ClaimPartsRefused.selector, loanId, mockERC20));
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        vm.clearMockedCalls();
    }

    /// @dev `asset` answers as an NFT held by `owner_`'s vault.
    function _mockNftInVault(address asset, address owner_, uint256 tokenId) internal {
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(owner_);
        vm.mockCall(asset, abi.encodeWithSelector(IERC721.ownerOf.selector, tokenId), abi.encode(vault));
        vm.mockCall(asset, abi.encodeCall(IERC1155.balanceOf, (vault, tokenId)), abi.encode(type(uint256).max));
    }

    /// @dev Tests cross-facet call failure in claimAsBorrower (vault withdraw fails).
    function testClaimAsBorrowerCrossFacetFails() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Mock vaultWithdrawERC20 to fail
        MockVaultWithdraw.fails(address(diamond), VaultOutflowTypes.AssetKind.ERC20);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(ClaimPartsFacet.ClaimPartsRefused.selector, loanId, mockCollateralERC20));
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        vm.clearMockedCalls();
    }

    /// @dev Tests getClaimableAmount for lender with isLender=true after default (covers Defaulted status branch).
    function testGetClaimableAmountAfterDefault() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);

        uint256 endTime = block.timestamp + 30 days;
        vm.warp(endTime + LibGraceSchedule.period(30, 0) + 1);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, mockCollateralERC20),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.liquidityAnswer.selector, mockCollateralERC20),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid, address(0))
        );
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());

        (, uint256 lenderAmount,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertGt(lenderAmount, 0);
    }

    /// @dev Covers CrossFacetCallFailed("Burn lender NFT failed") in claimAsLender.
    function testClaimAsLenderBurnNFTFails() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Allow vault withdraw but fail burnNFT
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.retirePosition.selector),
            "burn failed"
        );
        vm.prank(lender);
        vm.expectRevert(bytes("burn failed"));
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        vm.clearMockedCalls();
    }

    /// @dev Covers CrossFacetCallFailed("Burn borrower NFT failed") in claimAsBorrower.
    function testClaimAsBorrowerBurnNFTFails() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Allow vault withdraw but fail burnNFT
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.retirePosition.selector),
            "burn failed"
        );
        vm.prank(borrower);
        vm.expectRevert(bytes("burn failed"));
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        vm.clearMockedCalls();
    }

    /// @dev Covers line 101: `if (claim.amount == 0) revert NothingToClaim()` in claimAsLender.
    ///      Sets loan to Repaid state with lender claim amount = 0 (before any claim is set).
    function testClaimAsLenderRevertsIfNothingToClaim() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // A claim no close-out wrote: zero amount AND no asset. (#2440 — a
        // recorded claim of zero is not "nothing"; see
        // testZeroRecordedLenderClaimClosesThePosition.)
        TestMutatorFacet(address(diamond)).setLenderClaimAmountRaw(loanId, 0);
        TestMutatorFacet(address(diamond)).setLenderClaimAssetRaw(loanId, address(0));

        vm.prank(lender);
        vm.expectRevert(ClaimFacet.NothingToClaim.selector);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    /// @dev #2440 — a RECORDED lender claim of zero (a forced close-out whose
    ///      token delivered nothing books what arrived, which is zero) still
    ///      runs. A borrower who claims first does not settle the loan over it,
    ///      and the lender's claim then completes: it pays nothing, burns the
    ///      lender NFT and settles. Kills: the claim reverting `NothingToClaim`
    ///      forever, or the borrower's claim settling the loan and skipping the
    ///      lender side's close.
    function testZeroRecordedLenderClaimClosesThePosition() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);
        TestMutatorFacet(address(diamond)).setLenderClaimAmountRaw(loanId, 0);
        (address recordedAsset, , ) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertTrue(recordedAsset != address(0), "fixture: the claim is recorded");
        uint256 lenderTokenId = LoanFacet(address(diamond)).getLoanDetails(loanId).lenderTokenId;

        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "the lender's recorded claim keeps the loan open"
        );

        uint256 lenderBefore = IERC20(mockERC20).balanceOf(lender);
        vm.prank(lender);
        vm.expectEmit(true, false, false, false);
        emit ClaimFacet.LoanSettled(loanId);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        assertEq(IERC20(mockERC20).balanceOf(lender), lenderBefore, "nothing is paid");
        (, , bool claimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertTrue(claimed, "the lender side is closed");
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Settled),
            "and the loan settles"
        );
        // #3205: the core never burns; a closed position is retired.
        assertTrue(VaipakamNFTFacet(address(diamond)).isPositionRetired(lenderTokenId));
    }

    /// @dev Covers heldForLender > 0 path in claimAsLender.
    function testClaimAsLenderWithHeldForLender() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Set heldForLender[loanId] > 0 via vm.store
        TestMutatorFacet(address(diamond)).setHeldForLenderRaw(loanId, 50 ether);

        // Mint enough to lender's vault for the held amount.
        // T-051 — back the direct mint with a counter record so the
        // subsequent claim's vaultWithdrawERC20 doesn't underflow
        // protocolTrackedVaultBalance.
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        ERC20Mock(mockERC20).mint(lenderVault, 50 ether);
        vm.prank(address(diamond));
        VaultFactoryFacet(address(diamond)).recordVaultDepositERC20(lender, mockERC20, 50 ether);

        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        (,, bool claimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertTrue(claimed);
    }

    /// @dev Covers held-for-lender claim failure path.
    function testClaimAsLenderHeldForLenderFails() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Set heldForLender > 0
        TestMutatorFacet(address(diamond)).setHeldForLenderRaw(loanId, 50 ether);

        // Mock first vault withdraw to succeed (claim.amount), second to fail (held)
        // Since we can't easily differentiate, mock all vault withdrawals to fail after
        // the first claim transfer. Use a different approach: set claim.amount = 0 so
        // only held path is taken, then mock it to fail.
        TestMutatorFacet(address(diamond)).setLenderClaimAmountRaw(loanId, 0);

        MockVaultWithdraw.fails(address(diamond), VaultOutflowTypes.AssetKind.ERC20);

        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(ClaimPartsFacet.ClaimPartsRefused.selector, loanId, mockERC20));
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        vm.clearMockedCalls();
    }

    /// @dev Covers hasHeld=true path making NothingToClaim check pass when claim.amount=0
    function testClaimAsLenderWithHeldOnlyNoClaimAmount() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Set claim.amount = 0 but heldForLender > 0
        TestMutatorFacet(address(diamond)).setLenderClaimAmountRaw(loanId, 0);

        TestMutatorFacet(address(diamond)).setHeldForLenderRaw(loanId, 50 ether);

        // T-051 — pair the direct mint with a counter record.
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        ERC20Mock(mockERC20).mint(lenderVault, 50 ether);
        vm.prank(address(diamond));
        VaultFactoryFacet(address(diamond)).recordVaultDepositERC20(lender, mockERC20, 50 ether);

        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        (,, bool claimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertTrue(claimed);
    }

    /// @dev Covers ERC721 return path in claimAsLender.
    function testClaimAsLenderERC721Return() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Override loan assetType to ERC721 to trigger ERC721 return branch
        _setLoanAssetType(loanId, LibVaipakam.AssetType.ERC721);

        // Mock the vault withdraw ERC721 to succeed
        MockVaultWithdraw.stubs(address(diamond), VaultOutflowTypes.AssetKind.ERC721);

        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        (,, bool claimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertTrue(claimed);
        vm.clearMockedCalls();
    }

    /// @dev Covers ERC1155 return path in claimAsLender.
    function testClaimAsLenderERC1155Return() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Override loan assetType to ERC1155
        _setLoanAssetType(loanId, LibVaipakam.AssetType.ERC1155);

        MockVaultWithdraw.stubs(address(diamond), VaultOutflowTypes.AssetKind.ERC1155);

        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        (,, bool claimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertTrue(claimed);
        vm.clearMockedCalls();
    }

    /// @dev Covers ERC721 return failure path.
    function testClaimAsLenderERC721ReturnFails() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        _setLoanAssetType(loanId, LibVaipakam.AssetType.ERC721);

        MockVaultWithdraw.fails(address(diamond), VaultOutflowTypes.AssetKind.ERC721);

        _mockNftInVault(mockERC20, lender, 0);
        // The payment is claimed; the returned asset stays owed.
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        vm.clearMockedCalls();
        ClaimPartView[] memory parts = ClaimPartsFacet(address(diamond)).getClaimParts(loanId, true);
        assertEq(parts.length, 1, "one part is still owed");
        assertEq(uint8(parts[0].part), uint8(ClaimPart.RentalAsset));
    }

    /// @dev Covers ERC1155 return failure path.
    function testClaimAsLenderERC1155ReturnFails() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        _setLoanAssetType(loanId, LibVaipakam.AssetType.ERC1155);

        MockVaultWithdraw.fails(address(diamond), VaultOutflowTypes.AssetKind.ERC1155);

        _mockNftInVault(mockERC20, lender, 0);
        // The payment is claimed; the returned asset stays owed.
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        vm.clearMockedCalls();
        ClaimPartView[] memory parts = ClaimPartsFacet(address(diamond)).getClaimParts(loanId, true);
        assertEq(parts.length, 1, "one part is still owed");
        assertEq(uint8(parts[0].part), uint8(ClaimPart.RentalAsset));
    }

    // ─── Tests A–G: NFT-typed claims and settlement edge cases ─────────

    /// @dev Test A: claimAsLender with ERC721 claim asset type.
    function testClaimAsLenderWithERC721ClaimAsset() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Override lenderClaims[loanId].assetType to ERC721 (=1) via vm.store
        TestMutatorFacet(address(diamond)).setLenderClaimNFTFieldsRaw(loanId, LibVaipakam.AssetType.ERC721, 42, 0);

        // Mock vaultWithdrawERC721 to succeed (for the ERC721 claim transfer)
        MockVaultWithdraw.stubs(address(diamond), VaultOutflowTypes.AssetKind.ERC721);

        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        (,, bool claimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertTrue(claimed);
        vm.clearMockedCalls();
    }

    /// @dev Test B: claimAsLender with ERC1155 claim asset type.
    function testClaimAsLenderWithERC1155ClaimAsset() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        TestMutatorFacet(address(diamond)).setLenderClaimNFTFieldsRaw(loanId, LibVaipakam.AssetType.ERC1155, 42, 10);

        MockVaultWithdraw.stubs(address(diamond), VaultOutflowTypes.AssetKind.ERC1155);

        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        (,, bool claimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertTrue(claimed);
        vm.clearMockedCalls();
    }

    /// @dev Test C: claimAsBorrower with ERC721 claim asset type.
    function testClaimAsBorrowerWithERC721ClaimAsset() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        TestMutatorFacet(address(diamond)).setBorrowerClaimNFTFieldsRaw(loanId, LibVaipakam.AssetType.ERC721, 42, 0);

        MockVaultWithdraw.stubs(address(diamond), VaultOutflowTypes.AssetKind.ERC721);

        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);

        (,, bool claimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);
        assertTrue(claimed);
        vm.clearMockedCalls();
    }

    /// @dev Test D: claimAsBorrower with ERC1155 claim asset type.
    function testClaimAsBorrowerWithERC1155ClaimAsset() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        TestMutatorFacet(address(diamond)).setBorrowerClaimNFTFieldsRaw(loanId, LibVaipakam.AssetType.ERC1155, 42, 10);

        MockVaultWithdraw.stubs(address(diamond), VaultOutflowTypes.AssetKind.ERC1155);

        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);

        (,, bool claimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);
        assertTrue(claimed);
        vm.clearMockedCalls();
    }

    /// @dev Test E: claimAsLender with ERC721 claim asset type, transfer fails.
    function testClaimAsLenderERC721TransferFails() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        TestMutatorFacet(address(diamond)).setLenderClaimNFTFieldsRaw(loanId, LibVaipakam.AssetType.ERC721, 42, 0);

        MockVaultWithdraw.fails(address(diamond), VaultOutflowTypes.AssetKind.ERC721);

        _mockNftInVault(mockERC20, lender, 42);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(ClaimPartsFacet.ClaimPartsRefused.selector, loanId, mockERC20));
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        vm.clearMockedCalls();
    }

    /// @dev Test F: claimAsBorrower with ERC1155 claim asset type, transfer fails.
    function testClaimAsBorrowerERC1155TransferFails() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        TestMutatorFacet(address(diamond)).setBorrowerClaimNFTFieldsRaw(loanId, LibVaipakam.AssetType.ERC1155, 42, 10);

        MockVaultWithdraw.fails(address(diamond), VaultOutflowTypes.AssetKind.ERC1155);

        _mockNftInVault(mockCollateralERC20, borrower, 42);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(ClaimPartsFacet.ClaimPartsRefused.selector, loanId, mockCollateralERC20));
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        vm.clearMockedCalls();
    }

    /// @dev Test G: Loan settles when lender claims and borrower claim amount is 0 with ERC20 type.
    function testLoanSettledWhenBorrowerClaimAmountZero() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Set borrowerClaims[loanId]: amount=0, assetType=ERC20(0), claimed=false
        TestMutatorFacet(address(diamond)).setBorrowerClaimAmountRaw(loanId, 0);
        TestMutatorFacet(address(diamond)).setBorrowerClaimNFTFieldsRaw(
            loanId,
            LibVaipakam.AssetType.ERC20,
            0,
            0
        );
        // The `claimed` field defaults to false on a fresh ClaimInfo;
        // _repayLoan never marks claimed=true, so no setter needed.

        // Lender claims; borrower has nothing to claim (amount=0, ERC20) → loan settles
        vm.prank(lender);
        vm.expectEmit(true, false, false, false);
        emit ClaimFacet.LoanSettled(loanId);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Settled));
    }

    /// @dev Covers lenderClaim.amount == 0 settle path in claimAsBorrower.
    ///      When borrower claims but lender claim amount is 0, loan settles immediately.
    function testClaimAsBorrowerSettlesWhenLenderHasNoClaim() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // A lender claim no close-out wrote (zero amount, no asset). A
        // RECORDED claim of zero keeps the loan open instead (#2440; see
        // testZeroRecordedLenderClaimClosesThePosition).
        TestMutatorFacet(address(diamond)).setLenderClaimAmountRaw(loanId, 0);
        TestMutatorFacet(address(diamond)).setLenderClaimAssetRaw(loanId, address(0));

        vm.prank(borrower);
        vm.expectEmit(true, false, false, false);
        emit ClaimFacet.LoanSettled(loanId);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Settled));
        vm.clearMockedCalls();
    }

    // ─── Additional branch coverage: ERC1155 claim failure, ERC721 borrower claim failure,
    //     lenderHasHeld prevents settle, lenderHasNftCollateralClaim prevents settle ─────

    /// @dev Covers ERC1155 claim transfer failure path in claimAsLender (line 148-149).
    function testClaimAsLenderERC1155ClaimTransferFails() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Override lenderClaims[loanId] to a non-zero ERC1155 NFT claim
        // (assetType=2, tokenId=42, quantity=10), keeping amount = 0
        // so the path under test is the NFT-claim transfer, not the
        // ERC20 amount transfer.
        TestMutatorFacet(address(diamond)).setLenderClaimAmountRaw(loanId, 0);
        TestMutatorFacet(address(diamond)).setLenderClaimNFTFieldsRaw(
            loanId,
            LibVaipakam.AssetType.ERC1155,
            42,
            10
        );

        // Mock vaultWithdrawERC1155 to fail
        MockVaultWithdraw.fails(address(diamond), VaultOutflowTypes.AssetKind.ERC1155);

        _mockNftInVault(mockERC20, lender, 42);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(ClaimPartsFacet.ClaimPartsRefused.selector, loanId, mockERC20));
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        vm.clearMockedCalls();
    }

    /// @dev Covers ERC721 claim transfer failure path in claimAsBorrower (line 273-282).
    function testClaimAsBorrowerERC721ClaimTransferFails() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Override borrowerClaims[loanId].assetType to ERC721 (=1) via vm.store
        TestMutatorFacet(address(diamond)).setBorrowerClaimNFTFieldsRaw(loanId, LibVaipakam.AssetType.ERC721, 42, 0);

        // Mock vaultWithdrawERC721 to fail
        MockVaultWithdraw.fails(address(diamond), VaultOutflowTypes.AssetKind.ERC721);

        _mockNftInVault(mockCollateralERC20, borrower, 42);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(ClaimPartsFacet.ClaimPartsRefused.selector, loanId, mockCollateralERC20));
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        vm.clearMockedCalls();
    }

    /// @dev Covers lenderHasHeld check in claimAsBorrower (line 319): when borrower claims first
    ///      and heldForLender > 0, loan should NOT settle (lender still has unclaimed held funds).
    function testClaimAsBorrowerDoesNotSettleWhenLenderHasHeld() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Set heldForLender[loanId] > 0 so lender still has something to claim
        TestMutatorFacet(address(diamond)).setHeldForLenderRaw(loanId, 50 ether);

        // Borrower claims first
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);

        // Loan should NOT be settled because lender still has held funds
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Repaid), "Loan must not settle when lender has held funds");
    }

    /// @dev Covers lenderHasNftCollateralClaim check in claimAsBorrower (line 321):
    ///      when borrower claims first and lenderClaim.assetType != ERC20, loan should NOT settle.
    function testClaimAsBorrowerDoesNotSettleWhenLenderHasNFTCollateralClaim() public {
        uint256 loanId = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        _repayLoan(loanId);

        // Set lenderClaims[loanId].assetType to ERC721 (=1), but amount=0 and not claimed
        TestMutatorFacet(address(diamond)).setLenderClaimAmountRaw(loanId, 0);
        TestMutatorFacet(address(diamond)).setLenderClaimNFTFieldsRaw(
            loanId,
            LibVaipakam.AssetType.ERC721,
            0,
            0
        );

        // Borrower claims first
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);

        // Loan should NOT be settled because lender has an NFT collateral claim
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Repaid), "Loan must not settle when lender has NFT collateral claim");
    }

    // ─── #4736 — a side's collection run by another ─────────────────────────

    address internal constant RUNNER = address(0xC0FFEE);

    function _runReady() internal returns (uint256 id, ClaimFacet f) {
        id = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        f = ClaimFacet(address(diamond));
        f.setClaimRunEnabled(true);
    }

    function _vaultBal(address who, address asset) internal view returns (uint256) {
        address v = VaultFactoryFacet(address(diamond)).getUserVaultAddress(who);
        return IERC20(asset).balanceOf(v);
    }

    /// Both sides allowed, run by a stranger after repayment: each holder's
    /// own vault receives what its own claim pays, the runner nothing, and the
    /// loan settles. Each allowance is used up.
    function testClaimRun_bothSides_payHoldersVaults() public {
        (uint256 id, ClaimFacet f) = _runReady();
        vm.prank(lender);
        f.setClaimRunConsent(id, false, true);
        vm.prank(borrower);
        f.setClaimRunConsent(id, true, true);
        (address h, bool inForce) = f.getClaimRunConsent(id, false);
        assertEq(h, lender);
        assertTrue(inForce);

        vm.prank(RUNNER);
        vm.expectRevert(abi.encodeWithSelector(ClaimFacet.ClaimRunNotAllowed.selector, id, false));
        f.runClaim(id, false);

        _repayLoan(id);
        // The repayment already left the lender's amount in the lender's
        // vault and the collateral in the borrower's, under liens: a
        // collection releases them there (VLT-035), so the vault balances
        // stay as they are and the claim rows close.
        uint256 lv0 = _vaultBal(lender, mockERC20);
        uint256 bv0 = _vaultBal(borrower, mockCollateralERC20);
        uint256 rw0 = IERC20(mockERC20).balanceOf(RUNNER) + IERC20(mockCollateralERC20).balanceOf(RUNNER);

        vm.expectEmit(true, true, true, true, address(diamond));
        emit ClaimFacet.ClaimRunFor(id, false, lender, RUNNER);
        vm.prank(RUNNER);
        f.runClaim(id, false);
        (,, bool lClaimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(id, true);
        assertTrue(lClaimed, "lender side collected");
        assertEq(_vaultBal(lender, mockERC20), lv0, "stays in the lender's own vault");
        (h, inForce) = f.getClaimRunConsent(id, false);
        assertEq(h, address(0), "used up");

        vm.prank(RUNNER);
        vm.expectRevert(abi.encodeWithSelector(ClaimFacet.ClaimRunNotAllowed.selector, id, false));
        f.runClaim(id, false);

        vm.prank(RUNNER);
        f.runClaim(id, true);
        assertEq(_vaultBal(borrower, mockCollateralERC20), bv0, "stays in the borrower's own vault");
        assertEq(IERC20(mockERC20).balanceOf(RUNNER) + IERC20(mockCollateralERC20).balanceOf(RUNNER), rw0, "runner paid nothing");
        assertEq(uint256(LoanFacet(address(diamond)).getLoanDetails(id).status), uint256(LibVaipakam.LoanStatus.Settled));
    }

    /// No allowance: refused; only the side's manager grants it.
    function testClaimRun_needsTheHoldersAllowance() public {
        (uint256 id, ClaimFacet f) = _runReady();
        vm.prank(RUNNER);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        f.setClaimRunConsent(id, false, true);
        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        f.setClaimRunConsent(id, false, true);
        _repayLoan(id);
        vm.prank(RUNNER);
        vm.expectRevert(abi.encodeWithSelector(ClaimFacet.ClaimRunNotAllowed.selector, id, false));
        f.runClaim(id, false);
        vm.prank(lender);
        f.claimAsLender(id);
    }

    /// Withdrawn: refused, the holder still claims; only the named holder's
    /// manager withdraws; withdrawing works while paused and switched off.
    function testClaimRun_withdrawn_evenPausedAndOff() public {
        (uint256 id, ClaimFacet f) = _runReady();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ClaimFacet.ClaimRunConsentSet(id, false, lender, lender, true);
        vm.prank(lender);
        f.setClaimRunConsent(id, false, true);
        vm.prank(RUNNER);
        vm.expectRevert(abi.encodeWithSelector(ClaimFacet.ClaimRunNotAllowed.selector, id, false));
        f.setClaimRunConsent(id, false, false);
        f.setClaimRunEnabled(false);
        AdminFacet(address(diamond)).pause();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ClaimFacet.ClaimRunConsentSet(id, false, lender, lender, false);
        vm.prank(lender);
        f.setClaimRunConsent(id, false, false);
        AdminFacet(address(diamond)).unpause();
        f.setClaimRunEnabled(true);
        _repayLoan(id);
        vm.prank(RUNNER);
        vm.expectRevert(abi.encodeWithSelector(ClaimFacet.ClaimRunNotAllowed.selector, id, false));
        f.runClaim(id, false);
        vm.prank(lender);
        f.claimAsLender(id);
    }

    /// The switch: off at deploy; off refuses a grant and a run.
    function testClaimRun_switchOff_refusesGrantAndRun() public {
        uint256 id = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        ClaimFacet f = ClaimFacet(address(diamond));
        assertFalse(f.claimRunEnabled(), "off at deploy");
        vm.prank(lender);
        vm.expectRevert(ClaimFacet.ClaimRunDisabled.selector);
        f.setClaimRunConsent(id, false, true);
        vm.expectEmit(false, false, false, true, address(diamond));
        emit ClaimFacet.ClaimRunEnabledSet(true);
        f.setClaimRunEnabled(true);
        assertTrue(f.claimRunEnabled(), "on");
        vm.prank(lender);
        f.setClaimRunConsent(id, false, true);
        _repayLoan(id);
        vm.expectEmit(false, false, false, true, address(diamond));
        emit ClaimFacet.ClaimRunEnabledSet(false);
        f.setClaimRunEnabled(false);
        assertFalse(f.claimRunEnabled(), "off");
        vm.prank(RUNNER);
        vm.expectRevert(abi.encodeWithSelector(ClaimFacet.ClaimRunNotAllowed.selector, id, false));
        f.runClaim(id, false);
        vm.prank(RUNNER);
        vm.expectRevert(abi.encodeWithSelector(LibAccessControl.AccessControlUnauthorizedAccount.selector, RUNNER, LibAccessControl.ADMIN_ROLE));
        f.setClaimRunEnabled(true);
    }

    /// Paused: a grant and a run are refused.
    function testClaimRun_paused_refusesGrantAndRun() public {
        (uint256 id, ClaimFacet f) = _runReady();
        AdminFacet(address(diamond)).pause();
        vm.prank(lender);
        vm.expectRevert();
        f.setClaimRunConsent(id, false, true);
        AdminFacet(address(diamond)).unpause();
        vm.prank(lender);
        f.setClaimRunConsent(id, false, true);
        _repayLoan(id);
        AdminFacet(address(diamond)).pause();
        vm.prank(RUNNER);
        vm.expectRevert();
        f.runClaim(id, false);
    }

    /// A sale or a handover gives the side a new token, whose moves count from
    /// zero again. A holder that sells its side and takes it back has the
    /// allowance of its old token, not one for the new: no run without a new
    /// word, on either side.
    function testClaimRun_lapsesOnASaleAndBuyBack_bothSides() public {
        (uint256 id, ClaimFacet f) = _runReady();
        PositionMoveHost host = new PositionMoveHost();
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = PositionMoveHost.moveSide.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut(address(host), IDiamondCut.FacetCutAction.Add, sel);
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        address other = makeAddr("sideBuyer");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(other);

        for (uint256 i; i < 2; ++i) {
            bool borrowerSide = i == 1;
            address holder = borrowerSide ? borrower : lender;
            vm.prank(holder);
            f.setClaimRunConsent(id, borrowerSide, true);
            PositionMoveHost(address(diamond)).moveSide(id, borrowerSide, other, holder);
            PositionMoveHost(address(diamond)).moveSide(id, borrowerSide, holder, other);
            (address named, bool inForce) = f.getClaimRunConsent(id, borrowerSide);
            assertEq(named, holder, "the old allowance still names the holder");
            assertFalse(inForce, "but not for this token");
        }
        _repayLoan(id);
        for (uint256 i; i < 2; ++i) {
            vm.prank(RUNNER);
            vm.expectRevert(abi.encodeWithSelector(ClaimFacet.ClaimRunNotAllowed.selector, id, i == 1));
            f.runClaim(id, i == 1);
        }
        // A new word for the token held now counts.
        vm.prank(lender);
        f.setClaimRunConsent(id, false, true);
        vm.prank(RUNNER);
        f.runClaim(id, false);
    }

    /// The allowance lapses when the token moves, also away and back.
    function testClaimRun_lapsesOnAMoveAndBack() public {
        (uint256 id, ClaimFacet f) = _runReady();
        vm.prank(lender);
        f.setClaimRunConsent(id, false, true);
        uint256 token = LoanFacet(address(diamond)).getLoanDetails(id).lenderTokenId;
        LibTestPositionNFT.waitOutCooldown(address(diamond), token);
        LibTestPositionNFT.move(address(diamond), token, address(0xFA11));
        LibTestPositionNFT.waitOutCooldown(address(diamond), token);
        LibTestPositionNFT.move(address(diamond), token, lender);
        (address h, bool inForce) = f.getClaimRunConsent(id, false);
        assertEq(h, lender);
        assertFalse(inForce, "lapsed by the move");
        _repayLoan(id);
        vm.prank(RUNNER);
        vm.expectRevert(abi.encodeWithSelector(ClaimFacet.ClaimRunNotAllowed.selector, id, false));
        f.runClaim(id, false);
    }

    /// A flagged runner is refused; a flagged holder is refused.
    function testClaimRun_flaggedRunnerOrHolder_refused() public {
        (uint256 id, ClaimFacet f) = _runReady();
        MockSanctionsList list = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        vm.prank(lender);
        f.setClaimRunConsent(id, false, true);
        _repayLoan(id);
        list.setFlagged(RUNNER, true);
        vm.prank(RUNNER);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, RUNNER));
        f.runClaim(id, false);
        list.setFlagged(RUNNER, false);
        list.setFlagged(lender, true);
        vm.prank(RUNNER);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender));
        f.runClaim(id, false);
        list.setFlagged(lender, false);
        vm.prank(RUNNER);
        f.runClaim(id, false);
    }

    /// While the list cannot be read, a runner or a holder confirmed flagged
    /// earlier is refused and the allowance stands; an unflagged runner runs it.
    function testClaimRun_outage_confirmedFlagRefused() public {
        (uint256 id, ClaimFacet f) = _runReady();
        MockSanctionsList list = new MockSanctionsList();
        ProfileFacet p = ProfileFacet(address(diamond));
        p.setSanctionsOracle(address(list));
        vm.prank(lender);
        f.setClaimRunConsent(id, false, true);
        _repayLoan(id);
        for (uint256 i; i < 2; ++i) {
            address who = i == 0 ? RUNNER : lender;
            list.setFlagged(who, true);
            p.refreshSanctionsFlag(who);
            list.setRevertOnRead(true);
            vm.prank(RUNNER);
            vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, who));
            f.runClaim(id, false);
            (address h, bool inForce) = f.getClaimRunConsent(id, false);
            assertEq(h, lender, "the allowance stands");
            assertTrue(inForce);
            list.setRevertOnRead(false);
            list.setFlagged(who, false);
            p.refreshSanctionsFlag(who);
        }
        list.setRevertOnRead(true);
        vm.prank(RUNNER);
        f.runClaim(id, false);
    }

    /// A loan ended by a default is collected only by its holder (VLT-046).
    function testClaimRun_afterDefault_holderOnly() public {
        (uint256 id, ClaimFacet f) = _runReady();
        vm.prank(lender);
        f.setClaimRunConsent(id, false, true);
        vm.prank(borrower);
        f.setClaimRunConsent(id, true, true);
        vm.warp(block.timestamp + 30 days + LibGraceSchedule.period(30, 0) + 1);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, mockCollateralERC20),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.liquidityAnswer.selector, mockCollateralERC20),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid, address(0))
        );
        uint256 sellQuote = defaultQuote(address(diamond), id);
        DefaultedFacet(address(diamond)).triggerDefault(id, sellQuote, defaultAdapterCalls());
        vm.clearMockedCalls();
        assertTrue(uint256(LoanFacet(address(diamond)).getLoanDetails(id).status) != uint256(LibVaipakam.LoanStatus.Repaid));
        vm.prank(RUNNER);
        vm.expectRevert(abi.encodeWithSelector(ClaimFacet.ClaimRunNotAllowed.selector, id, false));
        f.runClaim(id, false);
        vm.prank(RUNNER);
        vm.expectRevert(abi.encodeWithSelector(ClaimFacet.ClaimRunNotAllowed.selector, id, true));
        f.runClaim(id, true);
    }

    // -- A holder that only received the token (VLT-034) --------------------

    function _noVault(address who) internal view {
        assertEq(VaultFactoryFacet(address(diamond)).getUserVaultAddress(who), address(0), "no vault was made");
    }

    /// @dev The two hosts a side's move to its token holder, and the read of
    ///      what is free in a vault, need beside this suite's own cut.
    function _cutHolderMoveHosts() private {
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](2);
        cuts[0].facetAddress = ArtifactDeploy.deploy(type(InteractionRewardsFacet).name);
        cuts[0].functionSelectors = new bytes4[](1);
        cuts[0].functionSelectors[0] = InteractionRewardsFacet.repointRewardEntryInternal.selector;
        cuts[1].facetAddress = ArtifactDeploy.deploy(type(MetricsFacet).name);
        cuts[1].functionSelectors = new bytes4[](1);
        cuts[1].functionSelectors[0] = MetricsFacet.getFreeBalance.selector;
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    /// Both positions in wallets that have nothing else: the borrower's
    /// partial and full repayments complete, make no vault and keep each
    /// side's amounts waiting; each holder's own claim makes the vault and
    /// collects.
    function testVlt034_repaymentsMakeNoHolderVault_ownClaimDoes() public {
        uint256 id = _createAndAcceptErc20Loan(1000 ether, 2000 ether, 30);
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(id);
        address newLender = makeAddr("tokenOnlyLender");
        address newBorrower = makeAddr("tokenOnlyBorrower");
        LibTestPositionNFT.move(address(diamond), l.lenderTokenId, newLender);
        LibTestPositionNFT.move(address(diamond), l.borrowerTokenId, newBorrower);
        vm.warp(vm.getBlockTimestamp() + 2 days);

        _repayLoan(id);
        _noVault(newLender);
        _noVault(newBorrower);
        (, uint256 lenderDue,) = ClaimViewFacet(address(diamond)).getClaimableAmount(id, true);
        assertGe(lenderDue, 1000 ether, "the lender side's amount waits on record");

        // The collateral waits under the loan's lien, out of the first
        // borrower's reach.
        assertEq(
            MetricsFacet(address(diamond)).getFreeBalance(borrower, mockCollateralERC20, 0, 2000 ether), 0, "nothing free of it"
        );

        vm.prank(newLender);
        ClaimFacet(address(diamond)).claimAsLender(id);
        assertEq(_vaultBal(newLender, mockERC20), lenderDue, "collected into the vault its own claim made");
        vm.prank(newBorrower);
        ClaimFacet(address(diamond)).claimAsBorrower(id);
        assertEq(_vaultBal(newBorrower, mockCollateralERC20), 2000 ether);
        assertEq(uint256(LoanFacet(address(diamond)).getLoanDetails(id).status), uint256(LibVaipakam.LoanStatus.Settled));
    }

    /// Allowing somebody to run the claim is the holder's own step, so it
    /// makes the vault the run needs.
    function testVlt034_allowingARunMakesTheHoldersVault() public {
        (uint256 id, ClaimFacet f) = _runReady();
        address holder = makeAddr("tokenOnlyLender");
        LibTestPositionNFT.move(
            address(diamond), LoanFacet(address(diamond)).getLoanDetails(id).lenderTokenId, holder
        );
        vm.warp(vm.getBlockTimestamp() + 2 days);
        _noVault(holder);
        vm.prank(holder);
        f.setClaimRunConsent(id, false, true);
        assertTrue(VaultFactoryFacet(address(diamond)).getUserVaultAddress(holder) != address(0), "made here");
        _repayLoan(id);
        (, uint256 due,) = ClaimViewFacet(address(diamond)).getClaimableAmount(id, true);
        vm.prank(RUNNER);
        f.runClaim(id, false);
        assertEq(_vaultBal(holder, mockERC20), due, "the run pays into it");
    }
}
