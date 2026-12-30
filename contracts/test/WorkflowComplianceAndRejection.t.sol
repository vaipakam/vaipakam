// test/WorkflowComplianceAndRejection.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestSplit3902Cut} from "./helpers/LibTestSplit3902Cut.sol";
import {LibTestCollateralCut} from "./helpers/LibTestCollateralCut.sol";
import {LibTestTermsCut} from "./helpers/LibTestTermsCut.sol";
import {LibTestLoanClockCut} from "./helpers/LibTestLoanClockCut.sol";
import {LibTestAcceptTermsCut} from "./helpers/LibTestAcceptTermsCut.sol";
import {LibTestLoanOpenRecordCut} from "./helpers/LibTestLoanOpenRecordCut.sol"; // #3851
import {LibTestCadenceAdmissionCut} from "./helpers/LibTestCadenceAdmissionCut.sol"; // #4475
import {LibTestRateLinkCut} from "./helpers/LibTestRateLinkCut.sol";
import {LibTestClaimViewCut} from "./helpers/LibTestClaimViewCut.sol";
import {LibTestProtectedCut} from "./helpers/LibTestProtectedCut.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestSettlementLeg} from "./helpers/LibTestSettlementLeg.sol";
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
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {EarlyWithdrawalFacet} from "../src/facets/EarlyWithdrawalFacet.sol";
import {SaleExitVerdictFacet} from "../src/facets/SaleExitVerdictFacet.sol";
import {EarlyWithdrawalDirectFacet} from "../src/facets/EarlyWithdrawalDirectFacet.sol";
import {SellerClaimFacet} from "../src/facets/SellerClaimFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {PrecloseOffsetFacet} from "../src/facets/PrecloseOffsetFacet.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {EncumbranceMutateFacet} from "../src/facets/EncumbranceMutateFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {LibAutoRefinanceCheck} from "../src/libraries/LibAutoRefinanceCheck.sol";
import {RefinanceFacet} from "../src/facets/RefinanceFacet.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {FallbackCustodyFacet} from "../src/facets/FallbackCustodyFacet.sol";
import {SwapAttemptFacet} from "../src/facets/SwapAttemptFacet.sol";
import {TreasuryFeeFacet} from "../src/facets/TreasuryFeeFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {OfferBookFacet} from "../src/facets/OfferBookFacet.sol";
import {TestOfferFloor} from "./helpers/TestOfferFloor.sol";
import {HelperTest} from "./HelperTest.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {MockVaultWithdraw} from "./helpers/MockVaultWithdraw.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {VPFIDiscountAccumulatorFacet} from "../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

contract MockRentableNFT721Test is ERC721 {
    mapping(uint256 => address) private _users;
    mapping(uint256 => uint64) private _expires;

    constructor() ERC721("MockRentableNFT", "MRNFT") {}

    function mint(address to, uint256 tokenId) external {
        _mint(to, tokenId);
    }

    function setUser(uint256 tokenId, address user, uint64 expires_) external {
        _users[tokenId] = user;
        _expires[tokenId] = expires_;
    }

    function userOf(uint256 tokenId) external view returns (address) {
        if (_expires[tokenId] < block.timestamp) return address(0);
        return _users[tokenId];
    }

    function userExpires(uint256 tokenId) external view returns (uint256) {
        return _expires[tokenId];
    }
}

/**
 * @title WorkflowComplianceAndRejection
 * @notice Tests compliance (sanctions/KYC), ERC20-only rejection for NFT rentals,
 *         option 3 wait-to-maturity, and vault upgrade workflows.
 */
contract WorkflowComplianceAndRejection is Test {
    VaipakamDiamond diamond;
    address owner;
    address lender;
    address borrower;
    // #662 — acceptors need a key so the typed `AcceptTerms` can be signed.
    uint256 borrowerPk;
    address sanctionedUser;
    uint256 sanctionedUserPk;
    address newLender;

    ERC20Mock mockUsdc;
    ERC20Mock mockWeth;
    MockRentableNFT721Test mockNft;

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
    PrecloseFacet precloseFacet;
    RefinanceFacet refinanceFacet;
    AccessControlFacet accessControlFacet;
    HelperTest helperTest;

    uint256 activeLoanId;
    uint256 nftLoanId;
    uint256 constant PRINCIPAL = 1000 ether;
    // #998 S15 LibOfferBounds floor: the mUSDC(1000)/mWETH collateral pair's
    // create-time floor lands at 1875; 2000 clears it with margin (was 1800).
    uint256 constant COLLATERAL = 2000 ether;

    function mockLiquidity(address asset, LibVaipakam.LiquidityStatus status) internal {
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

    function mockPrice(address asset, uint256 price, uint8 dec) internal {
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, asset),
            abi.encode(price, dec)
        );
    }

    function setUp() public {
        owner = address(this);
        lender = makeAddr("lender");
        (borrower, borrowerPk) = makeAddrAndKey("borrower");
        (sanctionedUser, sanctionedUserPk) = makeAddrAndKey("sanctionedUser");
        newLender = makeAddr("newLender");

        // Deploy mock tokens
        mockUsdc = new ERC20Mock("MockUSDC", "USDC", 18);
        mockWeth = new ERC20Mock("MockWETH", "WETH", 18);
        mockNft = new MockRentableNFT721Test();

        // Mint tokens to all actors
        mockUsdc.mint(lender, 100000 ether);
        mockUsdc.mint(borrower, 100000 ether);
        mockUsdc.mint(sanctionedUser, 100000 ether);
        mockUsdc.mint(newLender, 100000 ether);
        mockWeth.mint(lender, 100000 ether);
        mockWeth.mint(borrower, 100000 ether);
        mockWeth.mint(sanctionedUser, 100000 ether);
        mockWeth.mint(newLender, 100000 ether);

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
        riskFacet = RiskFacet(ArtifactDeploy.deploy(type(RiskFacet).name));
        repayFacet = RepayFacet(ArtifactDeploy.deploy(type(RepayFacet).name));
        defaultFacet = DefaultedFacet(ArtifactDeploy.deploy(type(DefaultedFacet).name));
        adminFacet = AdminFacet(ArtifactDeploy.deploy(type(AdminFacet).name));
        claimFacet = ClaimFacet(ArtifactDeploy.deploy(type(ClaimFacet).name));
        addCollateralFacet = AddCollateralFacet(ArtifactDeploy.deploy(type(AddCollateralFacet).name));
        earlyFacet = EarlyWithdrawalFacet(ArtifactDeploy.deploy(type(EarlyWithdrawalFacet).name));
        earlyFacetDirect = EarlyWithdrawalDirectFacet(ArtifactDeploy.deploy(type(EarlyWithdrawalDirectFacet).name));
        precloseFacet = PrecloseFacet(ArtifactDeploy.deploy(type(PrecloseFacet).name));
        refinanceFacet = RefinanceFacet(ArtifactDeploy.deploy(type(RefinanceFacet).name));
        accessControlFacet = AccessControlFacet(ArtifactDeploy.deploy(type(AccessControlFacet).name));
        TestMutatorFacet testMutatorFacet = new TestMutatorFacet();
        helperTest = new HelperTest();

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](34);
        cuts[0]  = IDiamondCut.FacetCut({facetAddress: address(offerCreateFacet),          action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getOfferCreateFacetSelectors()});
        cuts[19] = IDiamondCut.FacetCut({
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
        cuts[12] = IDiamondCut.FacetCut({facetAddress: address(earlyFacet),          action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getEarlyWithdrawalFacetSelectors()});
        // #1780 — the direct lender-exit route lives in its own facet now.
        cuts[21] = IDiamondCut.FacetCut({facetAddress: address(earlyFacetDirect), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getEarlyWithdrawalDirectFacetSelectors()});
        cuts[13] = IDiamondCut.FacetCut({facetAddress: address(precloseFacet),       action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getPrecloseFacetSelectors()});
        // #3410 — split out of PrecloseFacet.
        cuts[32] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(PrecloseOffsetFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getPrecloseOffsetFacetSelectors()
        });
        cuts[14] = IDiamondCut.FacetCut({facetAddress: address(refinanceFacet),      action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getRefinanceFacetSelectors()});
        cuts[15] = IDiamondCut.FacetCut({facetAddress: address(accessControlFacet),  action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getAccessControlFacetSelectors()});
        cuts[16] = IDiamondCut.FacetCut({facetAddress: address(testMutatorFacet),    action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getTestMutatorFacetSelectors()});
        cuts[17] = IDiamondCut.FacetCut({facetAddress: address(offerCancelFacet), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getOfferCancelFacetSelectors()});
        cuts[18] = IDiamondCut.FacetCut({facetAddress: ArtifactDeploy.deploy(type(RiskMatchLiquidationFacet).name), action: IDiamondCut.FacetCutAction.Add, functionSelectors: helperTest.getRiskMatchLiquidationFacetSelectors()});
        // #407 PR 3 (2026-06-12) — encumbrance mutate facet.
        EncumbranceMutateFacet encumbranceMutateFacet = EncumbranceMutateFacet(ArtifactDeploy.deploy(type(EncumbranceMutateFacet).name));
        cuts[20] = IDiamondCut.FacetCut({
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
        cuts[33] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(VPFIDiscountAccumulatorFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getVpfiDiscountAccumulatorFacetSelectors()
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

        // Initialize diamond services
        LibTestVaultBeacon.install(address(diamond), address(this));
        // An NFT an owner sends to its vault is booked by the depository.
        LibTestVaultBeacon.installDepository(address(diamond));
        LibTestPositionNFT.install(address(diamond), address(this));
        LibTestVaultBeacon.setTreasury(address(diamond), address(diamond));
        AdminFacet(address(diamond)).setZeroExProxy(makeAddr("zeroEx"));
        AdminFacet(address(diamond)).setallowanceTarget(makeAddr("zeroEx"));

        // Approvals for diamond
        vm.prank(lender);    ERC20(address(mockUsdc)).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);  ERC20(address(mockUsdc)).approve(address(diamond), type(uint256).max);
        vm.prank(sanctionedUser); ERC20(address(mockUsdc)).approve(address(diamond), type(uint256).max);
        vm.prank(newLender); ERC20(address(mockUsdc)).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);  ERC20(address(mockWeth)).approve(address(diamond), type(uint256).max);
        vm.prank(sanctionedUser); ERC20(address(mockWeth)).approve(address(diamond), type(uint256).max);
        vm.prank(newLender); ERC20(address(mockWeth)).approve(address(diamond), type(uint256).max);

        // Trade allowances: US<->US = true, NO US<->IR allowance (default false)
        vm.prank(owner);
        ProfileFacet(address(diamond)).setTradeAllowance("US", "US", true);

        // Set user countries
        vm.prank(lender);          ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(borrower);        ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(newLender);       ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(sanctionedUser);  ProfileFacet(address(diamond)).setUserCountry("IR");

        // KYC: Tier2 for lender, borrower, newLender. sanctionedUser gets Tier2 too (to isolate sanctions testing)
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(lender, LibVaipakam.KYCTier.Tier2);
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(borrower, LibVaipakam.KYCTier.Tier2);
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(newLender, LibVaipakam.KYCTier.Tier2);
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(sanctionedUser, LibVaipakam.KYCTier.Tier2);

        // Risk params for mockUsdc
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(address(mockUsdc), 8000);
        // Risk params for mockWeth (used as distinct collateral asset after SelfCollateralizedOffer invariant)
        vm.prank(owner);
        RiskFacet(address(diamond)).updateRiskParams(address(mockWeth), 8000);

        // Mock oracle: mockUsdc = Liquid, $1 price
        mockLiquidity(address(mockUsdc), LibVaipakam.LiquidityStatus.Liquid);
        mockPrice(address(mockUsdc), 1e8, 8);
        // mockWeth = Liquid, $1 price (for simplicity)
        mockLiquidity(address(mockWeth), LibVaipakam.LiquidityStatus.Liquid);
        mockPrice(address(mockWeth), 1e8, 8);
        // mockNft = Illiquid
        mockLiquidity(address(mockNft), LibVaipakam.LiquidityStatus.Illiquid);

        // Mock HF and LTV for loan initiation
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

        // Create vaults and approve them
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        address borrowerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        address sanctionedVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(sanctionedUser);
        address newLenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(newLender);

        vm.prank(lender);    ERC20(address(mockUsdc)).approve(lenderVault, type(uint256).max);
        vm.prank(borrower);  ERC20(address(mockUsdc)).approve(borrowerVault, type(uint256).max);
        vm.prank(sanctionedUser); ERC20(address(mockUsdc)).approve(sanctionedVault, type(uint256).max);
        vm.prank(newLender); ERC20(address(mockUsdc)).approve(newLenderVault, type(uint256).max);
        vm.prank(borrower);  ERC20(address(mockWeth)).approve(borrowerVault, type(uint256).max);
        vm.prank(sanctionedUser); ERC20(address(mockWeth)).approve(sanctionedVault, type(uint256).max);
        vm.prank(newLender); ERC20(address(mockWeth)).approve(newLenderVault, type(uint256).max);

        // Mint tokens to diamond for internal transfers
        mockUsdc.mint(address(diamond), 100000 ether);

        // ── Create active ERC20 loan (lender creates offer, borrower accepts) ──
        vm.prank(lender);
        uint256 erc20OfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: address(mockUsdc),
                amount: PRINCIPAL,
                interestRateBps: 500,
                collateralAsset: address(mockWeth),
                collateralAmount: COLLATERAL,
                durationDays: 30,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: address(mockUsdc),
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
        activeLoanId = LibAcceptTestSigner.signAndAccept(
            address(diamond), borrower, borrowerPk, erc20OfferId
        );

        // ── Create active NFT rental loan ──
        // Mint NFT to lender, approve to diamond
        mockNft.mint(lender, 1);
        vm.prank(lender);
        mockNft.approve(address(diamond), 1);

        // Approve NFT to lender's vault
        vm.prank(lender);
        mockNft.setApprovalForAll(lenderVault, true);

        // Mock decimals on NFT address (needed for price calculation)
        vm.mockCall(
            address(mockNft),
            abi.encodeWithSelector(bytes4(keccak256("decimals()"))),
            abi.encode(uint8(18))
        );

        // Mock vaultSetRentalUser to succeed
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaultFactoryFacet.vaultSetRentalUser.selector),
            abi.encode(true)
        );

        // Borrower needs mockUsdc approved for prepay (fee * days + buffer)
        // NFT rental: lender creates offer with dailyFee=1 ether, 30 days
        // Prepay = 1 ether * 30 = 30 ether + 5% buffer = 31.5 ether
        vm.prank(lender);
        uint256 nftOfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: address(mockNft),
                amount: 1 ether,
                interestRateBps: 500,
                collateralAsset: address(0),
                collateralAmount: 0,
                durationDays: 30,
                assetType: LibVaipakam.AssetType.ERC721,
                tokenId: 1,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: address(mockUsdc),
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 1 ether,
                interestRateBpsMax: 500,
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

        // Borrower accepts the NFT rental offer (pays prepay from mockUsdc)
        nftLoanId = LibAcceptTestSigner.signAndAccept(
            address(diamond), borrower, borrowerPk, nftOfferId
        );
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Sanctions / Country Tests
    // ═══════════════════════════════════════════════════════════════════════

    /// @notice sanctionedUser (IR) tries to accept lender's ERC20 offer -> reverts CountriesNotCompatible
    function test_Sanctions_AcceptOffer_Blocked() public {
        // PHASE 1: country-pair sanctions disabled at protocol level. Re-enable
        // when a Phase-2 upgrade reactivates pairwise sanctions.
        vm.skip(true);
        // Lender creates a new offer
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: address(mockUsdc),
                amount: PRINCIPAL,
                interestRateBps: 500,
                collateralAsset: address(mockWeth),
                collateralAmount: COLLATERAL,
                durationDays: 30,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: address(mockUsdc),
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

        // sanctionedUser (IR) tries to accept -> CountriesNotCompatible.
        // Build + sign FIRST so the helper's diamond view-calls don't consume
        // the expectRevert.
        LibAcceptTerms.AcceptTerms memory _t = LibAcceptTestSigner.buildTerms(
            address(diamond), sanctionedUser, offerId, true, 0
        );
        bytes memory _sig =
            LibAcceptTestSigner.sign(address(diamond), _t, sanctionedUserPk);
        vm.expectRevert(IVaipakamErrors.CountriesNotCompatible.selector);
        vm.prank(sanctionedUser);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, _t, _sig);
    }

    /// @notice sanctionedUser creates a borrower offer. Borrower tries transferObligationViaOffer -> reverts CountriesNotCompatible
    function test_Sanctions_TransferObligation_Blocked() public {
        // PHASE 1: country-pair sanctions disabled at protocol level.
        vm.skip(true);
        // Allow IR<->IR trade so sanctionedUser can create an offer (createOffer itself does not check country)
        // sanctionedUser creates a Borrower offer
        vm.prank(sanctionedUser);
        uint256 sanctionedOfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: address(mockUsdc),
                amount: PRINCIPAL,
                interestRateBps: 500,
                collateralAsset: address(mockWeth),
                collateralAmount: COLLATERAL,
                durationDays: 30,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: address(mockUsdc),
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

        // Borrower (US) tries to transfer obligation to sanctionedUser (IR) -> CountriesNotCompatible
        // transferObligationViaOffer checks _enforceCountryAndKYC(newBorrower=sanctionedUser, existingParty=loan.lender)
        // sanctionedUser(IR) vs lender(US) -> no trade allowance -> revert
        LibTestTiming.waitOutTermsAge(address(diamond), sanctionedOfferId); // #3443
        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.CountriesNotCompatible.selector);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(activeLoanId, sanctionedOfferId, type(uint64).max);
    }

    /// @notice sanctionedUser creates a lender offer. Original lender tries sellLoanViaBuyOffer -> reverts CountriesNotCompatible
    function test_Sanctions_SellLoan_Blocked() public {
        // PHASE 1: country-pair sanctions disabled at protocol level.
        vm.skip(true);
        // sanctionedUser creates a Lender offer
        vm.prank(sanctionedUser);
        uint256 sanctionedOfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: address(mockUsdc),
                amount: PRINCIPAL,
                interestRateBps: 500,
                collateralAsset: address(mockWeth),
                collateralAmount: COLLATERAL,
                durationDays: 30,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: address(mockUsdc),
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

        // Lender (US) tries to sell to sanctionedUser (IR) -> CountriesNotCompatible
        LibTestTiming.waitOutTermsAge(address(diamond), sanctionedOfferId); // #3443
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.CountriesNotCompatible.selector);
        EarlyWithdrawalDirectFacet(address(diamond)).sellLoanViaBuyOffer(activeLoanId, sanctionedOfferId, 0, type(uint256).max, type(uint64).max);
    }

    // ═══════════════════════════════════════════════════════════════════════
    // KYC Tests
    // ═══════════════════════════════════════════════════════════════════════

    /// @notice A small loan (below $1000) can be accepted by a Tier0 (no KYC) user
    function test_KYC_BelowThreshold_NoKYCRequired() public {
        // Create a new user with Tier0 KYC (default, no explicit tier set needed)
        (address noKycUser, uint256 noKycUserPk) = makeAddrAndKey("noKycUser");
        mockUsdc.mint(noKycUser, 100000 ether);
        mockWeth.mint(noKycUser, 100000 ether);
        vm.prank(noKycUser); ERC20(address(mockUsdc)).approve(address(diamond), type(uint256).max);
        vm.prank(noKycUser); ERC20(address(mockWeth)).approve(address(diamond), type(uint256).max);
        vm.prank(noKycUser); ProfileFacet(address(diamond)).setUserCountry("US");
        // Tier0 is default - no updateKYCTier call needed

        address noKycVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(noKycUser);
        vm.prank(noKycUser); ERC20(address(mockUsdc)).approve(noKycVault, type(uint256).max);
        vm.prank(noKycUser); ERC20(address(mockWeth)).approve(noKycVault, type(uint256).max);

        // Create a small offer: 100 USDC (= $100 at $1 price, well below $1000 threshold)
        vm.prank(lender);
        uint256 smallOfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: address(mockUsdc),
                amount: 100 ether,
                interestRateBps: 500,
                collateralAsset: address(mockWeth),
                collateralAmount: 200 ether,
                durationDays: 30,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: address(mockUsdc),
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 100 ether,
                interestRateBpsMax: 500,
                collateralAmountMax: 200 ether,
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

        // Tier0 user can accept small offer (no KYC required)
        uint256 loanId = LibAcceptTestSigner.signAndAccept(
            address(diamond), noKycUser, noKycUserPk, smallOfferId
        );
        assertTrue(loanId > 0, "Loan should be created for small amount without KYC");
    }

    /// @notice A user with Tier0 KYC tries to accept a $10000+ offer -> reverts KYCRequired
    function test_KYC_AboveThreshold_RequiresTier2() public {
        // README §16 Phase 1 default is pass-through; this test exercises
        // the retained tiered-threshold path, so flip enforcement on.
        AdminFacet(address(diamond)).setKYCEnforcement(true);
        (address noKycUser, uint256 noKycUserPk) = makeAddrAndKey("noKycUser2");
        mockUsdc.mint(noKycUser, 100000 ether);
        vm.prank(noKycUser); ERC20(address(mockUsdc)).approve(address(diamond), type(uint256).max);
        vm.prank(noKycUser); ProfileFacet(address(diamond)).setUserCountry("US");
        // Tier0 is default

        address noKycVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(noKycUser);
        vm.prank(noKycUser); ERC20(address(mockUsdc)).approve(noKycVault, type(uint256).max);

        // Create a large offer: 10000 USDC (= $10000 at $1 price, requires Tier2)
        vm.prank(lender);
        uint256 largeOfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: address(mockUsdc),
                amount: 10000 ether,
                interestRateBps: 500,
                collateralAsset: address(mockWeth),
                collateralAmount: 20000 ether,
                durationDays: 30,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: address(mockUsdc),
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 10000 ether,
                interestRateBpsMax: 500,
                collateralAmountMax: 20000 ether,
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

        // Tier0 user cannot accept large offer -> KYCRequired.
        // Build + sign FIRST so the helper's diamond view-calls don't consume
        // the expectRevert.
        LibAcceptTerms.AcceptTerms memory _t = LibAcceptTestSigner.buildTerms(
            address(diamond), noKycUser, largeOfferId, true, 0
        );
        bytes memory _sig =
            LibAcceptTestSigner.sign(address(diamond), _t, noKycUserPk);
        vm.expectRevert(IVaipakamErrors.KYCRequired.selector);
        vm.prank(noKycUser);
        OfferAcceptFacet(address(diamond)).acceptOffer(largeOfferId, _t, _sig);
    }

    // ═══════════════════════════════════════════════════════════════════════
    // ERC20-Only Rejection Tests (NFT Rental loans blocked from early withdrawal/refinance)
    // ═══════════════════════════════════════════════════════════════════════

    /// @notice NFT rental loan: sellLoanViaBuyOffer reverts InvalidSaleOffer
    function test_EarlyWithdrawal_RejectsNFTRental_Option1() public {
        // Create a buy offer from newLender (Lender type)
        vm.prank(newLender);
        uint256 buyOfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: address(mockUsdc),
                amount: PRINCIPAL,
                interestRateBps: 500,
                collateralAsset: address(mockWeth),
                collateralAmount: COLLATERAL,
                durationDays: 30,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: address(mockUsdc),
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

        // Lender tries to sell NFT rental loan -> InvalidSaleOffer (assetType != ERC20)
        LibTestTiming.waitOutTermsAge(address(diamond), buyOfferId); // #3443
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.InvalidSaleOffer.selector);
        EarlyWithdrawalDirectFacet(address(diamond)).sellLoanViaBuyOffer(nftLoanId, buyOfferId, 0, type(uint256).max, type(uint64).max);
    }

    /// @notice NFT rental loan: createLoanSaleOffer reverts InvalidSaleOffer
    function test_EarlyWithdrawal_RejectsNFTRental_Option2() public {
        // Lender tries to create a sale offer for NFT rental loan -> InvalidSaleOffer
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.InvalidSaleOffer.selector);
        EarlyWithdrawalFacet(address(diamond)).createLoanSaleOffer(nftLoanId, 500, true, 7 days, 0, type(uint256).max, type(uint64).max);
    }

    /// @notice NFT rental loan: a refinance request against it is refused at
    ///         creation (RefinanceTargetIncompatible). #3042 — a refinance is
    ///         only ever the accept of such a request, so this is where an
    ///         NFT rental refinance stops.
    function test_Refinance_RejectsNFTRental() public {
        vm.prank(borrower);
        vm.expectRevert(LibAutoRefinanceCheck.RefinanceTargetIncompatible.selector);
        LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: address(mockUsdc),
                amount: PRINCIPAL,
                interestRateBps: 400,
                collateralAsset: address(mockWeth),
                collateralAmount: COLLATERAL,
                durationDays: 30,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: address(mockUsdc),
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: PRINCIPAL,
                interestRateBpsMax: 400,
                collateralAmountMax: COLLATERAL,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Aon,
                refinanceTargetLoanId: nftLoanId,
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
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Option 3: Wait-to-Maturity Test
    // ═══════════════════════════════════════════════════════════════════════

    /// @notice ERC20 loan: warp to maturity, borrower repays, lender claims. No early withdrawal needed.
    function test_EarlyWithdrawal_Option3_WaitToMaturity() public {
        // Warp to maturity (30 days)
        vm.warp(block.timestamp + 30 days);

        // Mock cross-facet calls for repayLoan
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector),
            ""
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.retirePosition.selector),
            ""
        );

        // Borrower repays the loan at maturity
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(activeLoanId);

        // Verify loan is now Repaid
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(activeLoanId);
        assertEq(uint8(loan.status), uint8(LibVaipakam.LoanStatus.Repaid), "Loan should be Repaid");

        // Lender claims: mock the NFT ownerOf check and vault withdrawal
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(bytes4(keccak256("ownerOf(uint256)")), loan.lenderTokenId),
            abi.encode(lender)
        );

        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(activeLoanId);

        // If no revert, lender claimed successfully without any early-withdrawal action
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Vault Upgrade Test
    // ═══════════════════════════════════════════════════════════════════════

    /// @dev Helper to get lender's vault address directly from storage,
    ///      bypassing the production `getOrCreateUserVault` path's
    ///      mandatory-version check (which would revert in the
    ///      upgrade-required scenario this test exercises). Routes
    ///      through `TestMutatorFacet.getUserVaipakamVaultRaw` so the
    ///      lookup uses the named-field storage path (layout-resilient
    ///      vs the previous hardcoded `vm.load` at slot offset 1, which
    ///      broke when the Storage struct shifted under T-048's PAD
    ///      additions).
    function _getLenderVaultDirect() internal view returns (address) {
        return TestMutatorFacet(address(diamond)).getUserVaipakamVaultRaw(lender);
    }
}
