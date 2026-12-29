// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestLienRecord} from "./helpers/LibTestLienRecord.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibInterestLedger} from "../src/libraries/LibInterestLedger.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {EarlyWithdrawalDirectFacet} from "../src/facets/EarlyWithdrawalDirectFacet.sol";
import {SaleExitVerdictFacet} from "../src/facets/SaleExitVerdictFacet.sol";
import {SellerClaimFacet} from "../src/facets/SellerClaimFacet.sol";
import {LenderRecoveryFacet} from "../src/facets/LenderRecoveryFacet.sol";
import {AutoLifecycleFacet} from "../src/facets/AutoLifecycleFacet.sol";
import {AutoLifecycleSettingsFacet} from "../src/facets/AutoLifecycleSettingsFacet.sol";
import {Vm} from "forge-std/Vm.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {VaultRepayFacet} from "../src/facets/VaultRepayFacet.sol";
import {ZeroExProxyMock} from "./mocks/ZeroExProxyMock.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {LenderSideFacet} from "../src/facets/LenderSideFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibTestFallbackGate} from "./helpers/LibTestFallbackGate.sol";
import {liquidationQuote} from "./helpers/ForcedSaleQuote.sol";
import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {VPFIToken} from "../src/token/VPFIToken.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {VPFIDiscountFacet} from "../src/facets/VPFIDiscountFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {SettlementLegFacet} from "../src/facets/SettlementLegFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/// @title SellerInterestClaimTest
/// @notice #1209 + #1808 — a lender who sells keeps the interest they earned,
///         as a claim on the loan. Drives the real Diamond end to end: the
///         ledger prices each stretch at its own principal, the sale records
///         the claim, later interest pays sellers first and net of the fee,
///         the terminal split pays the holder's principal first, a seller
///         withdraws from their vault, and a fifth open claim is refused.
contract SellerInterestClaimTest is SetupTest {
    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal constant COLLATERAL = 2000 ether;
    uint256 internal constant DURATION_DAYS = 60;
    uint256 internal constant RATE_BPS = 500;

    function setUp() public {
        setupHelper();
    }

    // ─── Helpers ─────────────────────────────────────────────────────────────

    function _params(LibVaipakam.OfferType kind, uint256 durationDays)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: kind,
            lendingAsset: mockERC20,
            amount: PRINCIPAL,
            interestRateBps: RATE_BPS,
            collateralAsset: mockCollateralERC20,
            collateralAmount: COLLATERAL,
            durationDays: durationDays,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            creatorRiskAndTermsConsent: true,
            prepayAsset: mockERC20,
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: true,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: PRINCIPAL,
            interestRateBpsMax: RATE_BPS,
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
        });
    }

    function _openLoan() internal returns (uint256 loanId) {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Lender, DURATION_DAYS),
            type(uint64).max
        );
        LibTestTiming.backdateTerms(address(diamond), offerId); // #3443
        loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    /// @dev A fresh buyer posts a buy offer for the loan's remaining term at
    ///      the loan's own rate (no shortfall), and the current holder sells
    ///      into it through the direct route.
    function _sell(uint256 loanId, address seller, string memory buyerName) internal returns (address buyer) {
        buyer = _provisionFundedActor(buyerName, mockERC20, PRINCIPAL * 2);
        _sellTo(loanId, seller, buyer);
    }

    /// @dev The loan's remaining term in whole days, counting a part day as a
    ///      day: the shortest buy-offer duration that covers the live exposure
    ///      (the direct sale refuses one shorter than maturity - now). #3169
    ///      retired the remaining-day counter these sales read.
    function _remainingWholeDays(uint256 loanId) internal view returns (uint256) {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        uint256 end = uint256(l.startTime) + uint256(l.durationDays) * 1 days;
        return end > block.timestamp ? (end - block.timestamp + 1 days - 1) / 1 days : 0;
    }

    function _sellTo(uint256 loanId, address seller, address buyer) internal {
        uint256 remaining = _remainingWholeDays(loanId);
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Lender, remaining);
        // The buyer funds exactly the principal outstanding now.
        p.amount = LoanFacet(address(diamond)).getLoanDetails(loanId).principal;
        p.amountMax = p.amount;
        vm.prank(buyer);
        uint256 buyOfferId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        LibTestTiming.backdateTerms(address(diamond), buyOfferId); // #3443
        vm.prank(seller);
        EarlyWithdrawalDirectFacet(address(diamond)).sellLoanViaBuyOffer(loanId, buyOfferId, 0, type(uint256).max, type(uint64).max);
        // The borrower's vault names the new lender position.
        LibTestLienRecord.follows(address(diamond), loanId);
    }

    /// @dev Advances time from the VM's own clock. Under viaIR a second
    ///      `vm.warp(block.timestamp + dt)` in one test can reuse the first
    ///      read of `block.timestamp`, so the clock would not move.
    function _skip(uint256 dt) internal {
        vm.warp(vm.getBlockTimestamp() + dt);
    }

    function _ledger(uint256 loanId)
        internal
        view
        returns (uint256 holderEarned, uint256 principalOwed, LibVaipakam.SellerInterestClaim[] memory claims)
    {
        (holderEarned, principalOwed,, claims,,) = SellerClaimFacet(address(diamond)).getInterestLedger(loanId);
    }

    function _accrual(uint256 principal, uint256 secs) internal pure returns (uint256) {
        return (principal * RATE_BPS * secs) / (365 days * 10_000);
    }

    function _net(uint256 loanId, uint256 gross) internal view returns (uint256) {
        uint256 fee = LoanFacet(address(diamond)).getLoanDetails(loanId).treasuryFeeBps;
        return (gross * (10_000 - fee)) / 10_000;
    }

    // ─── Ledger (#1808) ──────────────────────────────────────────────────────

    /// @dev Each stretch is priced at the principal in force over it: a
    ///      partial repayment holds the first stretch for the holder (#3629),
    ///      the holder's claim of it leaves nothing owed for it, and the next
    ///      stretch accrues on the smaller principal.
    function test_ledger_eachStretchAtItsOwnPrincipal() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        (uint256 earned,,) = _ledger(loanId);
        assertEq(earned, _accrual(PRINCIPAL, 10 days), "the first stretch, at the full principal");

        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(loanId, PRINCIPAL / 2);
        (uint256 held,,) = _ledger(loanId);
        assertEq(held, earned, "the stretch is held for the holder, not yet paid");
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimHeldForLender(loanId);
        (uint256 afterPay, uint256 owed,) = _ledger(loanId);
        assertEq(afterPay, 0, "the holder's claim paid that stretch");
        assertEq(owed, PRINCIPAL / 2, "the principal owed fell by the principal repaid");

        _skip(10 days);
        (uint256 second,,) = _ledger(loanId);
        assertEq(second, _accrual(PRINCIPAL / 2, 10 days), "the second stretch, at the smaller principal");
    }

    // ─── The sale (#1209) ────────────────────────────────────────────────────

    /// @dev The seller is paid the whole principal (no forfeiture, no treasury
    ///      cut at the sale), and what they earned becomes their claim.
    function test_sale_sellerKeepsAClaimAndThePrincipal() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        uint256 earned = _accrual(PRINCIPAL, 10 days);

        uint256 sellerBefore = _owned(lender, mockERC20);
        address buyer = _sell(loanId, lender, "buyer1");
        // #3629 — into the seller's own vault, never the wallet.
        assertEq(_owned(lender, mockERC20) - sellerBefore, PRINCIPAL, "the seller is paid the whole principal");
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).lender, buyer, "the buyer holds the position");

        (uint256 holderEarned,, LibVaipakam.SellerInterestClaim[] memory claims) = _ledger(loanId);
        assertEq(claims.length, 1, "one seller claim");
        assertEq(claims[0].seller, lender, "the claim is the seller's");
        assertEq(claims[0].grossOwed, earned, "the claim is what the seller earned, to the wei");
        assertEq(holderEarned, 0, "the buyer starts at zero");
    }

    /// @dev Later interest pays the seller first, net of the fee, into the
    ///      seller's vault; the holder gets the rest; the seller withdraws.
    function test_partialRepay_paysTheSellerFirstThenTheHolder() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        uint256 sellerGross = _accrual(PRINCIPAL, 10 days);
        address buyer = _sell(loanId, lender, "buyer1");
        _skip(5 days);

        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(loanId, PRINCIPAL / 2);

        (uint256 holderEarned,, LibVaipakam.SellerInterestClaim[] memory claims) = _ledger(loanId);
        assertEq(claims.length, 0, "the seller's claim was paid in full and closed");
        // The vault's record owes half now, and keeps the interest bound to here.
        assertGt(LibTestLienRecord.follows(address(diamond), loanId).interestBound, 0, "interest bound kept");
        assertEq(holderEarned, _accrual(PRINCIPAL, 5 days), "the holder's own stretch is held for them");
        vm.prank(buyer);
        ClaimFacet(address(diamond)).claimHeldForLender(loanId);
        (holderEarned,,) = _ledger(loanId);
        assertEq(holderEarned, 0, "the holder's claim paid their own stretch");
        uint256 held = _heldFor(loanId, lender);
        assertApproxEqAbs(held, _net(loanId, sellerGross), 2, "the seller's share, net of the fee, waits in their vault");

        uint256 before = _sellerFree();
        vm.prank(lender);
        SellerClaimFacet(address(diamond)).claimAsSeller(loanId);
        assertEq(_sellerFree() - before, held, "the seller collects it into free balance");
        assertEq(
            _heldFor(loanId, lender), 0, "nothing left waiting"
        );
    }

    /// @dev At a full repayment the holder's claim is split once: the holder's
    ///      principal first, then the seller's net claim, then the holder.
    function test_fullRepay_terminalSplitPaysSellerOnce() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        uint256 sellerGross = _accrual(PRINCIPAL, 10 days);
        address buyer = _sell(loanId, lender, "buyer1");
        _skip(5 days);

        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        // The seller claims first: the split runs then, not at the holder's claim.
        uint256 sellerBefore = _sellerFree();
        vm.prank(lender);
        SellerClaimFacet(address(diamond)).claimAsSeller(loanId);
        assertEq(
            _sellerFree() - sellerBefore,
            _net(loanId, sellerGross),
            "the seller is paid their net claim at the terminal"
        );
        (,, LibVaipakam.SellerInterestClaim[] memory claims) = _ledger(loanId);
        assertEq(claims.length, 0, "every claim closed at the terminal");

        uint256 buyerBefore = _owned(buyer, mockERC20);
        vm.prank(buyer);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertGe(_owned(buyer, mockERC20) - buyerBefore, PRINCIPAL, "the holder keeps the principal and the rest");

        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(SellerClaimFacet.NothingToClaimAsSeller.selector, loanId, lender));
        SellerClaimFacet(address(diamond)).claimAsSeller(loanId);
    }

    /// @dev #3669 — a repayment whose lender leg the token refused parks it in
    ///      the payer's vault. A seller's claim moves the parked leg first and
    ///      only then splits, so the sellers are paid out of the recovery, not
    ///      out of the stored lender's own balance (while the token still
    ///      refuses, the leg waits and the claims stay open for it).
    function test_parkedLeg_sellerClaimReleasesItBeforeTheSplit() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        uint256 sellerGross = _accrual(PRINCIPAL, 10 days);
        address buyer = _sell(loanId, lender, "buyer1");
        _skip(5 days);

        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(VaultFactoryFacet.vaultDepositERC20From.selector),
            "frozen"
        );
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);
        assertEq(
            SettlementLegFacet(address(diamond)).getParkedLenderLeg(loanId).payer, borrower, "the leg is parked"
        );

        vm.clearMockedCalls();
        (,, LibVaipakam.SellerInterestClaim[] memory open) = _ledger(loanId);
        assertEq(open.length, 1, "the seller's claim is open");

        uint256 sellerBefore = _sellerFree();
        vm.prank(lender);
        SellerClaimFacet(address(diamond)).claimAsSeller(loanId);
        assertEq(
            SettlementLegFacet(address(diamond)).getParkedLenderLeg(loanId).payer, address(0), "released first"
        );
        assertEq(
            _sellerFree() - sellerBefore, _net(loanId, sellerGross), "the seller's net share"
        );
        (,, open) = _ledger(loanId);
        assertEq(open.length, 0, "the split closed the claims");

        uint256 buyerBefore = _owned(buyer, mockERC20);
        vm.prank(buyer);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertGe(_owned(buyer, mockERC20) - buyerBefore, PRINCIPAL, "the holder is paid the rest");
    }

    /// @dev Codex #3387 r1 — the holder's claim runs the terminal split and
    ///      pays a prior seller who is neither the stored lender (the buyer)
    ///      nor the borrower: the split authorizes that seller's exact share
    ///      before it pays (the seller-claim list is closed first). The share
    ///      waits in the seller's vault; the seller claims it.
    function test_fullRepay_holderClaimRunsTheSplit_paysThePriorSeller() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        uint256 sellerGross = _accrual(PRINCIPAL, 10 days);
        address buyer = _sell(loanId, lender, "buyer1");
        _skip(5 days);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        vm.prank(buyer);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        uint256 held = _heldFor(loanId, lender);
        assertApproxEqAbs(held, _net(loanId, sellerGross), 2, "the prior seller's net share waits in its vault");

        uint256 before = _sellerFree();
        vm.prank(lender);
        SellerClaimFacet(address(diamond)).claimAsSeller(loanId);
        assertEq(_sellerFree() - before, held, "the seller collects it into free balance");
    }

    // ─── The bound ───────────────────────────────────────────────────────────

    /// @dev Four open claims is the most a loan carries: the fifth sale is
    ///      refused, and the sale verdict names the reason first.
    function test_fifthSellerClaimIsRefused() public {
        uint256 loanId = _openLoan();
        address holder = lender;
        string[4] memory names = ["b1", "b2", "b3", "b4"];
        for (uint256 i; i < 4; ++i) {
            _skip(1 days);
            holder = _sell(loanId, holder, names[i]);
        }
        (,, LibVaipakam.SellerInterestClaim[] memory claims) = _ledger(loanId);
        assertEq(claims.length, 4, "four open seller claims");

        _skip(1 days);
        (SaleExitVerdictFacet.SaleRefusal[] memory direct,) =
            SaleExitVerdictFacet(address(diamond)).saleExitVerdict(loanId, holder);
        bytes memory full =
            abi.encodeWithSelector(LibInterestLedger.SellerClaimsFull.selector, loanId, uint256(4));
        bool named;
        for (uint256 i; i < direct.length; ++i) {
            if (keccak256(direct[i].reason) == keccak256(full)) named = true;
        }
        assertTrue(named, "the verdict names the full claim list");

        address buyer = _provisionFundedActor("b5", mockERC20, PRINCIPAL * 2);
        uint256 remaining = _remainingWholeDays(loanId);
        vm.prank(buyer);
        uint256 buyOfferId =
            LibTestOfferPost.poster().createOffer(address(diamond), _params(LibVaipakam.OfferType.Lender, remaining), type(uint64).max);
        LibTestTiming.backdateTerms(address(diamond), buyOfferId); // #3443
        vm.prank(holder);
        vm.expectRevert(full);
        EarlyWithdrawalDirectFacet(address(diamond)).sellLoanViaBuyOffer(loanId, buyOfferId, 0, type(uint256).max, type(uint64).max);
    }

    // ─── Codex #3068 r1 ──────────────────────────────────────────────────────

    /// @dev Interest the borrower paid while the holder was frozen is parked in
    ///      the held balance, not owed by the loan. A sale pays it to the
    ///      seller out of that balance, so the seller is not left with a claim
    ///      only later interest could pay while the buyer keeps the tokens.
    function test_frozenPark_isPaidToTheSellerAtTheSale() public {
        uint256 loanId = _openLoan();
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        _skip(10 days);
        (uint256 earned,,) = _ledger(loanId);
        m.setFlagged(lender, true);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(loanId, PRINCIPAL / 2);
        (uint256 kept,,) = _ledger(loanId);
        assertEq(kept, earned, "a parked share is not paid to the frozen holder");
        (,,,, uint256 heldGross, uint256 heldNet) = SellerClaimFacet(address(diamond)).getInterestLedger(loanId);
        assertEq(heldGross, earned, "the ledger says all of it is paid and waiting");
        assertApproxEqAbs(heldNet, _net(loanId, earned), 2, "after the platform's fee");
        (, uint256 heldNow,,) = ClaimViewFacet(address(diamond)).getHeldForLender(loanId);
        assertLe(heldNet, heldNow, "within the held balance");

        m.setFlagged(lender, false);
        _sell(loanId, lender, "buyer1");
        assertApproxEqAbs(
            _heldFor(loanId, lender),
            heldNet,
            1,
            "the seller is paid the parked interest at the sale"
        );
        (,,,, heldGross, heldNet) = SellerClaimFacet(address(diamond)).getInterestLedger(loanId);
        assertEq(heldGross + heldNet, 0, "none of it waits for the buyer");
        (,, LibVaipakam.SellerInterestClaim[] memory claims) = _ledger(loanId);
        assertEq(claims.length, 0, "nothing the loan no longer owes is left as a claim");
    }

    /// @dev The token refuses that part's way into the seller's vault: the
    ///      sale goes through, the part waits where it is, set aside for the
    ///      seller at the same figure, and moves once the token allows it.
    function test_frozenPark_refusedAtTheSale_waitsForTheSeller() public {
        uint256 loanId = _openLoan();
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        _skip(10 days);
        m.setFlagged(lender, true);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(loanId, PRINCIPAL / 2);
        (,,,,, uint256 heldNet) = SellerClaimFacet(address(diamond)).getInterestLedger(loanId);
        m.setFlagged(lender, false);

        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        vm.mockCallRevert(mockERC20, abi.encodeCall(ERC20.transfer, (vault, heldNet)), "listed vault");
        address buyer = _sell(loanId, lender, "buyer1");
        assertEq(_heldFor(loanId, lender), 0, "it did not reach the seller's vault");
        assertEq(
            SellerClaimFacet(address(diamond)).getParkedSellerShare(loanId, lender, buyer, mockERC20),
            heldNet,
            "it waits in the vault that held it"
        );
        (,, LibVaipakam.SellerInterestClaim[] memory claims) = _ledger(loanId);
        assertEq(claims.length, 0, "and is owed nowhere else");

        _allowAgain();
        SellerClaimFacet(address(diamond)).releaseParkedSellerShare(loanId, lender, buyer, mockERC20);
        assertEq(_heldFor(loanId, lender), heldNet, "moved whole");
    }

    /// @dev Past its terminal the loan owes the lender side its claim row, so
    ///      the ledger reports nothing earned or owed, however long after.
    function test_ledger_readsZeroPastTheTerminal() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);
        _skip(30 days);
        (uint256 earned, uint256 owed,) = _ledger(loanId);
        assertEq(earned, 0, "no interest accrues on a repaid loan");
        assertEq(owed, 0, "a repaid loan owes its claim row, not principal");
    }

    /// @dev A payment frozen for a wallet waits under that wallet's name until
    ///      the position leaves it while the list reads it clean. The next
    ///      holder is asked about itself alone, so listing the former holder
    ///      again later does not refuse the next holder's sale (PLT-064).
    function test_frozenPark_formerHolderMovedWhileClean_saleGoesThrough() public {
        uint256 loanId = _openLoan();
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        _skip(10 days);
        m.setFlagged(lender, true);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(loanId, PRINCIPAL / 2);

        m.setFlagged(lender, false);
        address holder = makeAddr("plainHolder");
        uint256 tokenId = LoanFacet(address(diamond)).getLoanDetails(loanId).lenderTokenId;
        LibTestPositionNFT.waitOutCooldown(address(diamond), tokenId);
        vm.prank(lender);
        LibTestPositionNFT.core(address(diamond)).transferFrom(lender, holder, tokenId);
        m.setFlagged(lender, true);

        bytes memory blocked = abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender);
        (SaleExitVerdictFacet.SaleRefusal[] memory direct,) =
            SaleExitVerdictFacet(address(diamond)).saleExitVerdict(loanId, holder);
        bool named;
        for (uint256 i; i < direct.length; ++i) {
            if (keccak256(direct[i].reason) == keccak256(blocked)) named = true;
        }
        assertFalse(named, "the freeze ended with the wallet it named");

        address buyer = _provisionFundedActor("buyerB", mockERC20, PRINCIPAL * 2);
        LibVaipakam.CreateOfferParams memory p =
            _params(LibVaipakam.OfferType.Lender, _remainingWholeDays(loanId));
        p.amount = LoanFacet(address(diamond)).getLoanDetails(loanId).principal;
        p.amountMax = p.amount;
        vm.prank(buyer);
        uint256 buyOfferId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        LibTestTiming.backdateTerms(address(diamond), buyOfferId); // #3443
        vm.prank(holder);
        EarlyWithdrawalDirectFacet(address(diamond)).sellLoanViaBuyOffer(loanId, buyOfferId, 0, type(uint256).max, type(uint64).max);
        assertEq(LibTestPositionNFT.core(address(diamond)).ownerOf(LoanFacet(address(diamond)).getLoanDetails(loanId).lenderTokenId), buyer, "sold");
    }
    // ─── Codex #3068 r1 (handover, yield fee, confirmation) ──────────────────

    /// @dev An obligation handover pays the open seller claims first, out of
    ///      the interest the exiting borrower pays, before the holder's part
    ///      is credited to the held balance.
    function test_obligationHandover_paysTheSellerFirst() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        uint256 sellerGross = _accrual(PRINCIPAL, 10 days);
        _sell(loanId, lender, "buyer1");
        _skip(5 days);

        address incoming = _provisionFundedActor("incoming-borrower", mockCollateralERC20, COLLATERAL * 2);
        vm.prank(incoming);
        uint256 offerId = LibTestOfferPost.poster().createTakeoverOffer(address(diamond), loanId, _params(LibVaipakam.OfferType.Borrower, 40), type(uint64).max);
        LibTestTiming.backdateTerms(address(diamond), offerId); // #3443
        ERC20Mock(mockERC20).mint(borrower, PRINCIPAL);
        LibTestTiming.backdateTerms(address(diamond), offerId); // #3443
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(loanId, offerId, type(uint64).max);

        (,, LibVaipakam.SellerInterestClaim[] memory claims) = _ledger(loanId);
        assertEq(claims.length, 0, "the handover's interest paid the seller's claim");
        LibTestLienRecord.follows(address(diamond), loanId); // The incoming borrower's vault now.
        assertApproxEqAbs(
            _heldFor(loanId, lender),
            _net(loanId, sellerGross),
            2,
            "the seller's share, net of the fee, waits in their vault"
        );
    }

    /// @dev The holder's yield-fee discount prices only the holder's own part
    ///      of an interest payment: a seller's share pays the loan's own fee,
    ///      and the holder is not charged for it.
    function test_holderDiscount_doesNotPriceTheSellersShare() public {
        address impl = ArtifactDeploy.deploy(type(VPFIToken).name);
        VPFIToken vpfi = VPFIToken(
            ArtifactDeploy.deploy(
                type(ERC1967Proxy).name,
                abi.encode(impl, abi.encodeCall(VPFIToken.initialize, (address(this), address(this), address(this))))
            )
        );
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true);
        VPFITokenFacet(address(diamond)).setVPFIToken(address(vpfi));

        uint256 loanId = _openLoan();
        address buyer = _provisionFundedActor("discounted-buyer", mockERC20, PRINCIPAL * 2);
        vpfi.transfer(buyer, 5_000 ether);
        vm.startPrank(buyer);
        vpfi.approve(address(diamond), 5_000 ether);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(5_000 ether);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
        vm.stopPrank();

        _skip(10 days);
        uint256 sellerGross = _accrual(PRINCIPAL, 10 days);
        _sellTo(loanId, lender, buyer);
        _skip(5 days);
        (, uint16 bps) = VPFIDiscountFacet(address(diamond)).getEffectiveDiscount(buyer);
        assertGt(bps, 0, "the holder's discount is live");

        uint256 holderGross = _accrual(PRINCIPAL, 5 days);
        uint256 buyerBefore = _owned(buyer, mockERC20);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(loanId, PRINCIPAL / 2);
        vm.prank(buyer);
        ClaimFacet(address(diamond)).claimHeldForLender(loanId);

        assertApproxEqAbs(
            _heldFor(loanId, lender),
            _net(loanId, sellerGross),
            2,
            "the seller pays the loan's own fee, undiscounted"
        );
        uint256 holderInterest = _owned(buyer, mockERC20) - buyerBefore - PRINCIPAL / 2;
        assertGt(holderInterest, _net(loanId, holderGross) + 2, "the holder's discount reaches the holder");
        assertLe(holderInterest, holderGross + 2, "and only on the holder's own part");
    }

    /// @dev A seller seen flagged when their share is credited is recorded as
    ///      confirmed, so a later oracle outage cannot release it.
    function test_sellerSeenFlaggedAtCredit_staysFrozenThroughAnOutage() public {
        uint256 loanId = _openLoan();
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        _skip(10 days);
        _sell(loanId, lender, "buyer1");
        _skip(5 days);
        m.setFlagged(lender, true);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(loanId, PRINCIPAL / 2);
        assertGt(_heldFor(loanId, lender), 0);

        m.setRevertOnRead(true);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender));
        SellerClaimFacet(address(diamond)).claimAsSeller(loanId);
    }

    // ─── Codex #3068 r2 ──────────────────────────────────────────────────────

    /// @dev The holder's claim views show what the holder is paid: the row
    ///      less the sellers' part of it, which is what the claim then pays.
    function test_holderClaimView_showsTheRowLessTheSellersPart() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        uint256 sellerGross = _accrual(PRINCIPAL, 10 days);
        address buyer = _sell(loanId, lender, "buyer1");
        _skip(5 days);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        uint256 sellers = LenderRecoveryFacet(address(diamond)).getSellersShareOfLenderClaim(loanId);
        assertEq(sellers, _net(loanId, sellerGross), "the sellers' part is the seller's net claim");
        (, uint256 shown,,,,,,) = ClaimViewFacet(address(diamond)).getClaimable(loanId, true);
        (, uint256 shownAmount,) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertEq(shown, shownAmount, "both claim views agree");

        uint256 before = _owned(buyer, mockERC20);
        vm.prank(buyer);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(_owned(buyer, mockERC20) - before, shown, "the holder is paid what they were shown");
    }

    /// @dev The final claim pays what was held for the position while the loan
    ///      was open and takes it off the books: no view states it afterwards.
    function test_finalClaim_takesWhatWasHeldOffTheBooks() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(loanId, PRINCIPAL / 4);
        (, uint256 held,,) = ClaimViewFacet(address(diamond)).getHeldForLender(loanId);
        assertGt(held, 0, "the part repaid waits for the holder");
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);
        (, uint256 shown,,,,, uint256 shownHeld,) = ClaimViewFacet(address(diamond)).getClaimable(loanId, true);
        assertEq(shownHeld, held);

        uint256 before = _owned(lender, mockERC20);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(_owned(lender, mockERC20) - before, shown + held, "both parts are paid");
        (, held,,) = ClaimViewFacet(address(diamond)).getHeldForLender(loanId);
        assertEq(held, 0);
        (,,,,,, shownHeld,) = ClaimViewFacet(address(diamond)).getClaimable(loanId, true);
        assertEq(shownHeld, 0);
    }

    /// @dev A holder who got the position by plain transfer has no vault. The
    ///      sale opens one while it has the seller screened clean, so a flag
    ///      raised later parks the seller's share instead of blocking the
    ///      borrower's repayment.
    function test_sale_opensTheSellersVault_soALaterFlagCannotBlockRepayment() public {
        uint256 loanId = _openLoan();
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        address holder = makeAddr("transfereeHolder");
        uint256 tokenId = LoanFacet(address(diamond)).getLoanDetails(loanId).lenderTokenId;
        LibTestPositionNFT.waitOutCooldown(address(diamond), tokenId);
        vm.prank(lender);
        LibTestPositionNFT.core(address(diamond)).transferFrom(lender, holder, tokenId);
        assertEq(VaultFactoryFacet(address(diamond)).getUserVaultAddress(holder), address(0), "no vault yet");

        _skip(10 days);
        _sell(loanId, holder, "buyer1");
        assertTrue(
            VaultFactoryFacet(address(diamond)).getUserVaultAddress(holder) != address(0),
            "the sale opened the seller's vault"
        );

        _skip(5 days);
        m.setFlagged(holder, true);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(loanId, PRINCIPAL / 2);
        assertGt(
            _heldFor(loanId, holder),
            0,
            "the flagged seller's share is parked in their vault"
        );
    }

    // ─── A share the token refuses ───────────────────────────────────────────

    /// @dev The token refuses every delivery into `seller`'s vault from the
    ///      Diamond, from `payer`'s wallet or from `fromVault`.
    function _refuseVaultOf(address seller) internal returns (address vault) {
        vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(seller);
        vm.mockCallRevert(mockERC20, abi.encodeWithSelector(ERC20.transfer.selector, vault), "listed vault");
        vm.mockCallRevert(
            mockERC20, abi.encodeWithSelector(ERC20.transferFrom.selector, borrower, vault), "listed vault"
        );
    }

    /// @dev The token moves again: calls reach its own code.
    function _allowAgain() internal {
        vm.clearMockedCalls();
    }

    function _heldFor(uint256 loanId, address seller) internal view returns (uint256 held) {
        (held,) = SellerClaimFacet(address(diamond)).getSellerInterestHeld(loanId, seller, mockERC20);
    }

    function _waitingFor(uint256 loanId, address seller) internal view returns (uint256 waiting) {
        (, waiting) = SellerClaimFacet(address(diamond)).getSellerInterestHeld(loanId, seller, mockERC20);
    }

    function _terms(uint256 loanId, uint256 amount) internal view returns (LibVaipakam.LegTerms memory) {
        return LibVaipakam.LegTerms(
            loanId,
            LoanFacet(address(diamond)).getLoanDetails(loanId).lenderTokenId,
            LibVaipakam.LegPurpose.Repayment,
            mockERC20,
            amount,
            0
        );
    }

    /// @dev A part repayment from the borrower's wallet goes through; the
    ///      refused share waits in the borrower's vault for that seller, moves
    ///      once when the token allows it, and the seller collects it.
    function test_refusedShare_partRepayment_waitsAndIsReleasedOnce() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        uint256 net = _net(loanId, _accrual(PRINCIPAL, 10 days));
        address buyer = _sell(loanId, lender, "buyer1");
        _skip(5 days);

        _refuseVaultOf(lender);
        uint256 ownedBefore = _owned(borrower, mockERC20);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(loanId, PRINCIPAL / 2);

        (uint256 holderEarned,, LibVaipakam.SellerInterestClaim[] memory claims) = _ledger(loanId);
        assertEq(claims.length, 0, "the claim counts as paid");
        assertEq(holderEarned, _accrual(PRINCIPAL, 5 days), "the holder's own stretch is untouched");
        assertEq(_heldFor(loanId, lender), 0, "nothing reached the seller's vault");
        uint256 waiting = _waitingFor(loanId, lender);
        assertApproxEqAbs(waiting, net, 2, "the share waits in full");
        assertEq(
            SellerClaimFacet(address(diamond)).getParkedSellerShare(loanId, lender, borrower, mockERC20),
            waiting,
            "in the payer's vault"
        );
        assertApproxEqAbs(
            ownedBefore - _owned(borrower, mockERC20),
            PRINCIPAL / 2 + _accrual(PRINCIPAL, 15 days),
            2,
            "the whole payment left the payer's own balance, the waiting share included"
        );

        vm.expectRevert();
        SellerClaimFacet(address(diamond)).releaseParkedSellerShare(loanId, lender, borrower, mockERC20);
        assertEq(_waitingFor(loanId, lender), waiting, "a refused release leaves it waiting");

        _allowAgain();
        vm.prank(makeAddr("anyone"));
        uint256 credited =
            SellerClaimFacet(address(diamond)).releaseParkedSellerShare(loanId, lender, borrower, mockERC20);
        assertEq(credited, waiting, "the same figure, not worked out again");
        assertEq(_waitingFor(loanId, lender), 0, "nothing waits");
        assertEq(_heldFor(loanId, lender), waiting, "it is in the seller's vault");

        vm.expectRevert(
            abi.encodeWithSelector(SellerClaimFacet.NoParkedSellerShare.selector, loanId, lender, borrower, mockERC20)
        );
        SellerClaimFacet(address(diamond)).releaseParkedSellerShare(loanId, lender, borrower, mockERC20);

        uint256 before = _sellerFree();
        vm.prank(lender);
        SellerClaimFacet(address(diamond)).claimAsSeller(loanId);
        assertEq(_sellerFree() - before, waiting, "and the seller collects it");
        vm.prank(buyer);
        ClaimFacet(address(diamond)).claimHeldForLender(loanId);
    }

    /// @dev The holder's final claim pays the holder in full while one past
    ///      lender's vault is refused; that share waits in the vault the
    ///      recovery was in.
    function test_refusedShare_finalClaim_paysTheHolderInFull() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        uint256 net = _net(loanId, _accrual(PRINCIPAL, 10 days));
        address buyer = _sell(loanId, lender, "buyer1");
        _skip(5 days);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        uint256 snap = vm.snapshotState();
        uint256 before = _owned(buyer, mockERC20);
        vm.prank(buyer);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        uint256 paidNormally = _free(buyer);
        assertGt(_owned(buyer, mockERC20) + 1, before, "claimed");
        vm.revertToState(snap);

        _refuseVaultOf(lender);
        vm.prank(buyer);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(_free(buyer), paidNormally, "the holder is paid what they would have been");
        assertEq(
            SellerClaimFacet(address(diamond)).getParkedSellerShare(loanId, lender, buyer, mockERC20),
            net,
            "the share waits in the vault the recovery was in"
        );

        _allowAgain();
        SellerClaimFacet(address(diamond)).releaseParkedSellerShare(loanId, lender, buyer, mockERC20);
        assertEq(_heldFor(loanId, lender), net);
        assertEq(_free(buyer), paidNormally, "the release takes nothing of the holder's");
    }

    /// @dev Two past lenders, one refused: the other is paid as usual.
    function test_refusedShare_doesNotTouchTheOtherSeller() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        uint256 firstNet = _net(loanId, _accrual(PRINCIPAL, 10 days));
        address second = _sell(loanId, lender, "buyer1");
        _skip(6 days);
        uint256 secondNet = _net(loanId, _accrual(PRINCIPAL, 6 days));
        _sell(loanId, second, "buyer2");
        _skip(1 days);

        _refuseVaultOf(lender);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(loanId, PRINCIPAL / 2);
        assertApproxEqAbs(_waitingFor(loanId, lender), firstNet, 2, "the refused share waits");
        assertApproxEqAbs(_heldFor(loanId, second), secondNet, 2, "the other is paid");
        assertEq(_waitingFor(loanId, second), 0);
    }

    /// @dev Money the Diamond holds from a sale of the collateral (a periodic
    ///      sale, a part liquidation) and an extension's interest: the refused
    ///      share waits in the vault the caller names, where it came from.
    function test_refusedShare_diamondHeld_waitsWhereTheMoneyCameFrom() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        _sell(loanId, lender, "buyer1");
        _refuseVaultOf(lender);
        ERC20Mock(mockERC20).mint(address(diamond), 2 ether);

        LibVaipakam.LegTerms memory t = _terms(loanId, 1 ether);
        vm.prank(address(diamond));
        uint256 delivered =
            SettlementLegFacet(address(diamond)).holdLenderResidentOrPark(t, borrower, 1 ether, 1 ether);
        assertEq(delivered, 1 ether, "the payment counts in full");
        assertEq(
            SellerClaimFacet(address(diamond)).getParkedSellerShare(loanId, lender, borrower, mockERC20), 1 ether
        );

        t = _terms(loanId, 0.1 ether);
        vm.prank(address(diamond));
        SettlementLegFacet(address(diamond)).payExtensionInterest(t, borrower, 0.1 ether);
        (, uint256 held,,) = ClaimViewFacet(address(diamond)).getHeldForLender(loanId);
        assertEq(held, 0, "the claim takes all of it");
        assertEq(
            SellerClaimFacet(address(diamond)).getParkedSellerShare(loanId, lender, borrower, mockERC20),
            1.1 ether,
            "a second refused share adds to the first"
        );
    }

    /// @dev The borrower and the lender's side both allow an extension of
    ///      `loanId`, its reserve is funded and its window has opened.
    function _readyToExtend(uint256 loanId, address buyer)
        internal
        returns (AutoLifecycleFacet cycle, uint64 opensAt)
    {
        AutoLifecycleSettingsFacet caps = AutoLifecycleSettingsFacet(address(diamond));
        uint64 until = uint64(vm.getBlockTimestamp() + 400 days);
        vm.prank(borrower);
        caps.setAutoExtendBorrowerCaps(0, loanId, true, 0, 1000, until, type(uint256).max);
        vm.prank(buyer);
        caps.setAutoExtendLenderCaps(loanId, true, 0, 1000, until);
        ERC20Mock(mockERC20).mint(borrower, 100 ether);
        vm.startPrank(borrower);
        ERC20(mockERC20).approve(address(diamond), 100 ether);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), 0, loanId, 0, 100 ether);
        vm.stopPrank();
        cycle = AutoLifecycleFacet(address(diamond));
        (opensAt,,) = cycle.getAutoExtendWindow(loanId);
        vm.warp(opensAt);
    }

    /// @dev Charges 10% on every transfer into `seller`'s vault and on no
    ///      other: the token's own code, so every route meets it.
    function _shortVaultOf(address seller) internal {
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(seller);
        vm.etch(mockERC20, address(new FeeOnTransferERC20Mock("FoT", "FOT", 18)).code);
        FeeOnTransferERC20Mock(mockERC20).setFeeBps(1_000);
        FeeOnTransferERC20Mock(mockERC20).setChargedReceiver(vault);
    }

    /// @dev What the Diamond holds for the lender side counts as delivered by
    ///      what arrived for a former lender too, with the holder's part and
    ///      without one. The holder still gets less only by what was sent.
    function test_shortShare_diamondHeld_countsWhatArrived() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        uint256 net = _net(loanId, _accrual(PRINCIPAL, 10 days));
        _sell(loanId, lender, "buyer1");
        ERC20Mock(mockERC20).mint(address(diamond), 10 * net);
        _shortVaultOf(lender);

        // All of it the seller's.
        uint256 part = net / 2;
        LibVaipakam.LegTerms memory t = _terms(loanId, part);
        vm.prank(address(diamond));
        uint256 delivered = SettlementLegFacet(address(diamond)).holdLenderResidentOrPark(t, borrower, part, part);
        assertEq(delivered, _heldFor(loanId, lender), "delivered is what the seller's vault received");
        assertEq(delivered, part - (part * 1_000) / 10_000, "a tenth went to the token");

        // The rest of the claim, and the holder's part after it.
        uint256 before = _heldFor(loanId, lender);
        t = _terms(loanId, 3 * net);
        vm.prank(address(diamond));
        delivered = SettlementLegFacet(address(diamond)).holdLenderResidentOrPark(t, borrower, 3 * net, 3 * net);
        (, uint256 held,,) = ClaimViewFacet(address(diamond)).getHeldForLender(loanId);
        assertGt(held, 0, "fixture: the holder has a part");
        assertEq(delivered, held + _heldFor(loanId, lender) - before, "both parts as they arrived");
        assertLt(delivered, 3 * net, "not what was sent");
    }

    /// @dev A part repayment the borrower pays from their own vault is refused
    ///      when a former lender's share arrives short, and nothing moves.
    function test_shortShare_fromTheVault_isRefused() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        _sell(loanId, lender, "buyer1");
        _skip(5 days);
        ERC20Mock(mockERC20).mint(borrower, PRINCIPAL);
        vm.startPrank(borrower);
        ERC20(mockERC20).approve(address(diamond), PRINCIPAL);
        VaultDepositoryFacet(address(diamond)).depositToVault(0, mockERC20, 0, PRINCIPAL);
        vm.stopPrank();

        uint256 snap = vm.snapshotState();
        vm.prank(borrower);
        VaultRepayFacet(address(diamond)).repayPartialFromVault(loanId, PRINCIPAL / 2);
        assertGt(_heldFor(loanId, lender), 0, "an ordinary token: the seller is paid");
        vm.revertToState(snap);

        _shortVaultOf(lender);
        vm.expectPartialRevert(IVaipakamErrors.TokenDeliveryShort.selector);
        vm.prank(borrower);
        VaultRepayFacet(address(diamond)).repayPartialFromVault(loanId, PRINCIPAL / 2);
        (,, LibVaipakam.SellerInterestClaim[] memory claims) = _ledger(loanId);
        assertEq(claims.length, 1, "the claim is still open");
    }

    /// @dev An extension both sides agreed to is refused as well: its interest
    ///      reaches every payee in full or the term stays as it was.
    function test_shortShare_extension_isRefused() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        address buyer = _sell(loanId, lender, "buyer1");
        (AutoLifecycleFacet cycle,) = _readyToExtend(loanId, buyer);
        _shortVaultOf(lender);
        vm.expectPartialRevert(IVaipakamErrors.TokenDeliveryShort.selector);
        vm.prank(borrower);
        cycle.extendLoanInPlace(loanId);
    }

    /// @dev The same through the extension itself: a former lender whose vault
    ///      the token refuses cannot stop a longer term both sides want. The
    ///      share waits, one event names it, and the term is extended.
    function test_refusedShare_extension_goesThroughAndNamesTheShare() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        uint256 net = _net(loanId, _accrual(PRINCIPAL, 10 days));
        address buyer = _sell(loanId, lender, "buyer1");
        (AutoLifecycleFacet cycle, uint64 opensAt) = _readyToExtend(loanId, buyer);

        _refuseVaultOf(lender);
        vm.recordLogs();
        vm.prank(borrower);
        cycle.extendLoanInPlace(loanId);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 waiting = _waitingFor(loanId, lender);
        assertApproxEqAbs(waiting, net, 2, "the former lender's share waits");
        assertEq(_heldFor(loanId, lender), 0, "and has not moved");
        uint256 named;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != SellerClaimFacet.SellerInterestParked.selector) continue;
            ++named;
            assertEq(address(uint160(uint256(logs[i].topics[2]))), lender);
            (, uint256 amount) = abi.decode(logs[i].data, (address, uint256));
            assertEq(amount, waiting, "the event names the waiting amount");
        }
        assertEq(named, 1, "one event");
        (uint64 opensNext,,) = cycle.getAutoExtendWindow(loanId);
        assertGt(opensNext, opensAt, "the longer term is in place");
        (, uint256 held,,) = ClaimViewFacet(address(diamond)).getHeldForLender(loanId);
        assertGt(held, 0, "the lender position's own part is held for it");
    }

    /// @dev The token refuses the seller's vault and the paying side's too: the
    ///      share waits in the vault of the loan's other side, and is released
    ///      to the seller from there.
    function test_refusedShare_payingVaultRefusesToo_waitsWithTheOtherSide() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        address buyer = _sell(loanId, lender, "buyer1");
        _refuseVaultOf(lender);
        _refuseVaultOf(borrower);
        ERC20Mock(mockERC20).mint(address(diamond), 1 ether);

        LibVaipakam.LegTerms memory t = _terms(loanId, 1 ether);
        vm.prank(address(diamond));
        uint256 delivered =
            SettlementLegFacet(address(diamond)).holdLenderResidentOrPark(t, borrower, 1 ether, 1 ether);
        assertEq(delivered, 1 ether, "the payment counts in full");
        SellerClaimFacet f = SellerClaimFacet(address(diamond));
        assertEq(f.getParkedSellerShare(loanId, lender, borrower, mockERC20), 0, "not with the payer");
        assertEq(f.getParkedSellerShare(loanId, lender, buyer, mockERC20), 1 ether, "with the other side");

        vm.clearMockedCalls();
        f.releaseParkedSellerShare(loanId, lender, buyer, mockERC20);
        (uint256 held, uint256 waiting) = f.getSellerInterestHeld(loanId, lender, mockERC20);
        assertEq(held, 1 ether, "in the seller's own vault");
        assertEq(waiting, 0);
    }

    /// @dev A share that would arrive short from a wallet is no refusal: the
    ///      payment reverts and nothing waits.
    function test_shortShare_fromAWallet_isRefusedNotParked() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        _sell(loanId, lender, "buyer1");
        _skip(5 days);
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        vm.mockCall(
            mockERC20, abi.encodeWithSelector(ERC20.transferFrom.selector, borrower, vault), abi.encode(true)
        );
        vm.prank(borrower);
        vm.expectPartialRevert(IVaipakamErrors.TokenDeliveryShort.selector);
        RepayFacet(address(diamond)).repayPartial(loanId, PRINCIPAL / 2);
        assertEq(_waitingFor(loanId, lender), 0);
    }

    /// @dev Withholding gas never makes a payable share wait: whatever the
    ///      caller gives, the claim either pays the seller or reverts whole.
    function test_tooLittleGas_neverParksAPayableShare() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        address buyer = _sell(loanId, lender, "buyer1");
        _skip(5 days);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        uint256 refused;
        uint256 paid;
        for (uint256 g = 400_000; g <= 6_000_000; g += 200_000) {
            uint256 snap = vm.snapshotState();
            vm.prank(buyer);
            (bool ok,) = address(diamond).call{gas: g}(abi.encodeCall(ClaimFacet.claimAsLender, (loanId)));
            assertEq(_waitingFor(loanId, lender), 0, "never parked");
            if (ok) {
                ++paid;
                assertGt(_heldFor(loanId, lender), 0, "paid");
            } else {
                ++refused;
            }
            vm.revertToState(snap);
        }
        assertGt(refused, 0, "a starved claim reverts");
        assertGt(paid, 0, "a funded one pays");
    }

    /// @dev The attempt and the payout entries are the Diamond's own.
    function test_moveSellerShare_isTheDiamondsOwn() public {
        vm.expectRevert(SellerClaimFacet.OnlyDiamondInternal.selector);
        SellerClaimFacet(address(diamond)).moveSellerShare(1, lender, mockERC20, 1, 0, borrower);
    }

    /// @dev When the claims take all of a payment's interest, they take all of
    ///      its net too: none of it is held for a holder who took no part.
    function test_claimsTakeAllTheInterest_andAllOfItsNet() public {
        uint256 loanId = _openLoan();
        _skip(10 days);
        _sell(loanId, lender, "buyer1");
        ERC20Mock(mockERC20).mint(address(diamond), 1 ether);
        // The platform's fee gave way: 0.99 net of 1 gross.
        assertLt(_net(loanId, 1 ether), 0.99 ether, "the loan's own fee is higher");
        LibVaipakam.LegTerms memory t = _terms(loanId, 0.99 ether);
        vm.prank(address(diamond));
        SettlementLegFacet(address(diamond)).holdLenderResidentOrPark(t, borrower, 1 ether, 0.99 ether);
        assertEq(_heldFor(loanId, lender), 0.99 ether, "the seller has the whole net");
        (, uint256 forHolder,,) = ClaimViewFacet(address(diamond)).getHeldForLender(loanId);
        assertEq(forHolder, 0, "nothing held for the holder");
    }

    /// @dev A payment that does not reach the platform's fee asks for no
    ///      discount on it; one that reaches part of it asks on that part.
    function test_shortPayment_discountsOnlyTheFeeItReached() public {
        (uint256 loanId,) = _loanWithDiscountedHolder();
        uint256 gross = 10 ether;
        uint256 net = _net(loanId, gross);
        ERC20Mock(mockERC20).mint(address(diamond), 20 ether);
        bytes4 resolve = bytes4(keccak256("resolveLenderYieldFeeFor(uint256,address,uint256,uint256)"));

        vm.expectCall(address(diamond), abi.encodeWithSelector(resolve), 0);
        vm.prank(address(diamond));
        RepayPeriodicFacet(address(diamond)).bookInterestPayment(loanId, gross, net, 0, borrower);
    }

    function test_partPayment_asksTheDiscountOnThePartReached() public {
        (uint256 loanId, address holder) = _loanWithDiscountedHolder();
        uint256 gross = 10 ether;
        uint256 cut = gross - _net(loanId, gross);
        ERC20Mock(mockERC20).mint(address(diamond), 20 ether);
        bytes4 resolve = bytes4(keccak256("resolveLenderYieldFeeFor(uint256,address,uint256,uint256)"));
        vm.expectCall(
            address(diamond), abi.encodeWithSelector(resolve, loanId, holder, gross / 2, cut / 2), 1
        );
        vm.prank(address(diamond));
        RepayPeriodicFacet(address(diamond)).bookInterestPayment(loanId, gross, gross - cut / 2, 0, borrower);
    }

    /// @dev A loan whose current holder has a live yield-fee discount.
    function _loanWithDiscountedHolder() internal returns (uint256 loanId, address holder) {
        address impl = ArtifactDeploy.deploy(type(VPFIToken).name);
        VPFIToken vpfi = VPFIToken(
            ArtifactDeploy.deploy(
                type(ERC1967Proxy).name,
                abi.encode(impl, abi.encodeCall(VPFIToken.initialize, (address(this), address(this), address(this))))
            )
        );
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true);
        VPFITokenFacet(address(diamond)).setVPFIToken(address(vpfi));
        loanId = _openLoan();
        holder = lender;
        vpfi.transfer(holder, 5_000 ether);
        vm.startPrank(holder);
        vpfi.approve(address(diamond), 5_000 ether);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(5_000 ether);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
        vm.stopPrank();
        _skip(10 days);
    }

    function _free(address user) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(user, mockERC20, 0);
    }

    /// @dev Payout rule (2026-11-19): a seller's collection lands as free
    ///      balance in the seller's own vault, never in the wallet.
    function _sellerFree() internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, mockERC20, 0);
    }

    // ─── A loan that ends in kind: one recorded rate ─────────────────────────

    /// @dev `n` past lenders in a row, each holding for five days, oldest
    ///      first; `holder` is the last buyer.
    function _soldLoan(uint256 n) internal returns (uint256 loanId, address[] memory sellers, address holder) {
        loanId = _openLoan();
        sellers = new address[](n);
        holder = lender;
        for (uint256 i; i < n; ++i) {
            _skip(5 days);
            sellers[i] = holder;
            holder = _sell(loanId, holder, string.concat("inKindBuyer", vm.toString(i)));
        }
        _skip(5 days);
    }

    /// @dev The collateral's sale routes all fail and the loan enters the
    ///      fallback, whose split records the rate.
    function _enterFallback(uint256 loanId) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode(uint256(0.9e18))
        );
        vm.mockCallRevert(
            address(mockZeroExProxy), abi.encodeWithSelector(ZeroExProxyMock.swap.selector), "no route"
        );
        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 quote = liquidationQuote(address(diamond), loanId);
        RiskFacet(address(diamond)).triggerLiquidation(loanId, quote, defaultAdapterCalls());
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.FallbackPending),
            "in the fallback"
        );
    }

    function _inKindRate(uint256 loanId) internal view returns (bool recorded, uint256 num, uint256 den) {
        return LenderSideFacet(address(diamond)).getInKindRate(loanId, mockCollateralERC20);
    }

    /// @dev What each past lender has set aside in the collateral.
    function _inKindHeld(uint256 loanId, address seller) internal view returns (uint256 held) {
        (held,) = SellerClaimFacet(address(diamond)).getSellerInterestHeld(loanId, seller, mockCollateralERC20);
    }

    /// @dev Both assets answer these prices, 18 decimals each.
    function _price(uint256 collateralPrice) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, mockCollateralERC20),
            abi.encode(OracleFacet.PriceStatus.Priced, collateralPrice, uint8(18))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, mockERC20),
            abi.encode(OracleFacet.PriceStatus.Priced, uint256(1e18), uint8(18))
        );
    }

    /// @dev A loan agreed without a price defaults: its collateral goes whole
    ///      to the lender's side.
    function _defaultUnpriced(uint256 loanId) internal {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Illiquid);
        _skip(uint256(l.durationDays) * 1 days + 30 days);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, 0, new LibSwap.AdapterCall[](0));
    }

    /// @dev The collateral that makes up for each past lender's interest is the
    ///      same whatever the market does between the loan's end and the claim:
    ///      unchanged, halved, without a price, or without liquidity.
    function test_inKind_sellersPartFollowsTheRecordedRate() public {
        (uint256 loanId, address[] memory sellers, address holder) = _soldLoan(2);
        (,, LibVaipakam.SellerInterestClaim[] memory claims) = _ledger(loanId);
        _enterFallback(loanId);
        (bool recorded, uint256 num, uint256 den) = _inKindRate(loanId);
        assertTrue(recorded && num != 0 && den != 0, "the entry recorded its rate");

        uint256[2] memory due;
        for (uint256 i; i < 2; ++i) {
            due[i] = (_net(loanId, claims[i].grossOwed) * num) / den;
            assertGt(due[i], 0, "fixture-live");
        }
        assertEq(
            LenderRecoveryFacet(address(diamond)).getSellersShareOfLenderClaim(loanId), due[0] + due[1], "as shown"
        );

        for (uint256 market; market < 4; ++market) {
            uint256 snap = vm.snapshotState();
            if (market == 1) _price(0.5e18);
            if (market == 2) {
                vm.mockCall(
                    address(diamond),
                    abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector),
                    abi.encode(OracleFacet.PriceStatus.Unavailable, uint256(0), uint8(0))
                );
            }
            if (market == 3) mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Illiquid);
            vm.prank(holder);
            ClaimFacet(address(diamond)).claimAsLender(loanId);
            assertEq(_inKindHeld(loanId, sellers[0]), due[0], "the oldest, at the recorded rate");
            assertEq(_inKindHeld(loanId, sellers[1]), due[1], "the next, at the recorded rate");
            vm.clearMockedCalls();
            vm.revertToState(snap);
        }
    }

    /// @dev A cure ends the record with the fallback; the next end writes its
    ///      own.
    function test_inKind_cureClearsTheRate() public {
        (uint256 loanId,,) = _soldLoan(1);
        _enterFallback(loanId);
        (bool recorded,,) = _inKindRate(loanId);
        assertTrue(recorded);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode(uint256(3e18))
        );
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId), abi.encode(uint256(3_000))
        );
        ERC20Mock(mockCollateralERC20).mint(borrower, 1000 ether);
        vm.startPrank(borrower);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 1000 ether);
        vm.stopPrank();
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Active),
            "cured"
        );
        uint256 den;
        (recorded,, den) = _inKindRate(loanId);
        assertFalse(recorded, "no record while the loan runs");
        assertEq(den, 0);
    }

    /// @dev Four past lenders and collateral worth the principal and two and a
    ///      half of their claims: oldest first, the third in part, the fourth
    ///      nothing. The parts and the holder's add to the whole.
    function test_inKind_shortRecovery_oldestFirst() public {
        (uint256 loanId, address[] memory sellers, address holder) = _soldLoan(4);
        (,, LibVaipakam.SellerInterestClaim[] memory claims) = _ledger(loanId);
        uint256[4] memory net;
        for (uint256 i; i < 4; ++i) net[i] = _net(loanId, claims[i].grossOwed);
        _price(((PRINCIPAL + net[0] + net[1] + net[2] / 2) * 1e18) / COLLATERAL);
        _defaultUnpriced(loanId);
        (bool recorded, uint256 num, uint256 den) = _inKindRate(loanId);
        assertTrue(recorded, "a default in kind records its rate");

        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(_inKindHeld(loanId, sellers[0]), (net[0] * num) / den, "the oldest in full");
        assertEq(_inKindHeld(loanId, sellers[1]), (net[1] * num) / den, "the second in full");
        assertApproxEqRel(_inKindHeld(loanId, sellers[2]), (net[2] * num) / den / 2, 1e12, "the third in part");
        assertEq(_inKindHeld(loanId, sellers[3]), 0, "nothing left for the fourth");
        uint256 toHolder = COLLATERAL - _inKindHeld(loanId, sellers[0]) - _inKindHeld(loanId, sellers[1])
            - _inKindHeld(loanId, sellers[2]);
        assertGe(toHolder * den, PRINCIPAL * num, "the holder's principal is covered first");
    }

    /// @dev Collateral worth less than the principal is the holder's whole.
    function test_inKind_belowThePrincipal_allToTheHolder() public {
        (uint256 loanId, address[] memory sellers, address holder) = _soldLoan(2);
        _price(0.4e18);
        _defaultUnpriced(loanId);
        assertEq(LenderRecoveryFacet(address(diamond)).getSellersShareOfLenderClaim(loanId), 0);
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(_inKindHeld(loanId, sellers[0]) + _inKindHeld(loanId, sellers[1]), 0);
    }

    /// @dev A loan that ends without a rate says so, and a price that appears
    ///      later changes nothing.
    function test_inKind_withoutARate_allToTheHolder() public {
        (uint256 loanId, address[] memory sellers, address holder) = _soldLoan(1);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, mockCollateralERC20),
            abi.encode(OracleFacet.PriceStatus.Unavailable, uint256(0), uint8(0))
        );
        _defaultUnpriced(loanId);
        (bool recorded, uint256 num, uint256 den) = _inKindRate(loanId);
        assertTrue(recorded, "the record stands");
        assertEq(num + den, 0, "and names no rate");
        _price(10e18);
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(_inKindHeld(loanId, sellers[0]), 0);
        (,, LibVaipakam.SellerInterestClaim[] memory left) = _ledger(loanId);
        assertEq(left.length, 0, "the claims are closed");
    }

    /// @dev With nobody but the holder owed a part, no rate is kept.
    function test_inKind_noPastLender_keepsNoRate() public {
        uint256 loanId = _openLoan();
        _enterFallback(loanId);
        (bool recorded,,) = _inKindRate(loanId);
        assertFalse(recorded);
    }
}
