// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibTestPayout} from "./helpers/LibTestPayout.sol";
import {LenderIntentViewFacet} from "../src/facets/LenderIntentViewFacet.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {VaultPayoutFacet} from "../src/facets/VaultPayoutFacet.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {OfferMatchIntentFacet} from "../src/facets/OfferMatchIntentFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibMetricsTypes} from "../src/libraries/LibMetricsTypes.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {SettlementLegFacet} from "../src/facets/SettlementLegFacet.sol";
import {CollateralLienFacet} from "../src/facets/CollateralLienFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibTestOutflowLimit} from "./helpers/LibTestOutflowLimit.sol";
import {OutflowLimitViewFacet} from "../src/facets/OutflowLimitViewFacet.sol";
import {LibOutflowLimiter} from "../src/libraries/LibOutflowLimiter.sol";
import {LibOutflowRule} from "../src/libraries/LibOutflowRule.sol";
import {LibTestListCase} from "./helpers/LibTestListCase.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title  LenderIntentCapitalTest
 * @notice #393 v1-d / #3811 — the lending balance's lifecycle:
 *         `addLendingBalance` (vault free balance first, then wallet → vault,
 *         under the balance's lien) and `withdrawLendingBalance` (the
 *         `cancelOffer`-style exit). The balance is held as a lien (mirroring
 *         an offer's principal), so `matchIntent` draws fill slices from it
 *         and the exit returns the un-lent remainder — and repaid proceeds
 *         (separate free balance + a Position-NFT claim) can NEVER be
 *         double-spent through the exit door.
 *
 * @dev    Same setup posture as `LenderIntentMatchTest`: $1/token 18-dec
 *         oracle, partial-fill + lenderIntentEnabled ON, intent maxInitLtv=50%
 *         (collateral = 2x principal) so the materialized lender slice clears
 *         the HF gate. `lender` is the inherited SetupTest actor (User1).
 */
contract LenderIntentCapitalTest is SetupTest {
    address internal solver;

    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal constant MAX_EXPOSURE = 10_000 ether;
    uint256 internal constant MIN_RATE_BPS = 500;
    uint16 internal constant MAX_INIT_LTV_BPS = 5000; // 50% ⇒ reqColl = 2x
    uint32 internal constant MAX_DURATION = 30;
    uint256 internal constant MIN_FILL = 100 ether;

    function setUp() public {
        setupHelper();
        solver = makeAddr("intentSolver");

        vm.startPrank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        vm.stopPrank();
        vm.prank(owner);
        LenderIntentFacet(address(diamond)).setLenderIntentEnabled(true);
        // Intent fills run the calm-price check: two hourly checkpoints.
        LibTestCalmPair.checkpoint(address(diamond), mockCollateralERC20, mockERC20);
    }

    // ─── helpers ────────────────────────────────────────────────────────────

    function _setIntent() internal {
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, MAX_EXPOSURE, MIN_RATE_BPS,
            MAX_INIT_LTV_BPS, MAX_DURATION, MIN_FILL, false, 0, false, true,
            LibVaipakam.IntentRateTerms(0, 0, false),
            type(uint64).max
        );
        LibTestTiming.waitOutIntentAge(address(diamond), lender, mockERC20, mockCollateralERC20); // #3443
    }

    /// @dev Mint wallet balance + approve the Diamond for exactly `amount`,
    ///      then fund the (already-active) intent.
    function _fund(uint256 amount) internal {
        ERC20Mock(mockERC20).mint(lender, amount);
        vm.prank(lender);
        ERC20(mockERC20).approve(address(diamond), amount);
        vm.prank(lender);
        LibTestOfferPost.addLendingBalanceRenewing(address(diamond), mockERC20, amount);
    }

    function _capital() internal view returns (uint256) {
        return LendingBalanceFacet(address(diamond)).getLendingBalance(lender, mockERC20);
    }

    function _livePrincipal() internal view returns (uint256) {
        return LenderIntentViewFacet(address(diamond)).getLenderIntentLivePrincipal(
            lender, mockERC20, mockCollateralERC20, 0
        );
    }

    /// @dev The borrower from the most recent `_fillAndRepay` (for tests that
    ///      need to drive the borrower-side claim).
    address internal lastBorrower;

    /// @dev Fund → fill an intent against a fresh borrower → borrower repays in
    ///      full. Returns the repaid loan id (status Repaid, lender claim set).
    function _fillAndRepay() internal returns (uint256 loanId) {
        _setIntent();
        _fund(PRINCIPAL);
        address b = _newBorrower("rollB");
        lastBorrower = b;
        uint256 cp = _postBorrower(b);
        vm.prank(solver);
        loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
        vm.prank(b);
        RepayFacet(address(diamond)).repayLoan(loanId);
    }

    function _newBorrower(string memory name) internal returns (address b) {
        b = makeAddr(name);
        ERC20Mock(mockERC20).mint(b, 1_000_000 ether);
        ERC20Mock(mockCollateralERC20).mint(b, 1_000_000 ether);
        vm.prank(b);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(b);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(b);
        ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(b, LibVaipakam.KYCTier.Tier2);
    }

    function _postBorrower(address creator) internal returns (uint256 offerId) {
        vm.prank(creator);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: MIN_RATE_BPS,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 2 * PRINCIPAL,
                durationDays: MAX_DURATION,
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
                interestRateBpsMax: MIN_RATE_BPS + 100,
                collateralAmountMax: 2 * PRINCIPAL,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: true,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), offerId); // #3443
    }

    // ─── 1. Fund — increments capital + moves wallet → vault ─────────────────

    function test_fund_incrementsCapital_andPullsFromWallet() public {
        _setIntent();
        ERC20Mock(mockERC20).mint(lender, PRINCIPAL);
        uint256 walletBefore = ERC20(mockERC20).balanceOf(lender);
        vm.prank(lender);
        ERC20(mockERC20).approve(address(diamond), PRINCIPAL);
        vm.prank(lender);
        LibTestOfferPost.addLendingBalanceRenewing(address(diamond), mockERC20, PRINCIPAL);
        assertEq(_capital(), PRINCIPAL, "capital == funded");
        assertEq(
            ERC20(mockERC20).balanceOf(lender),
            walletBefore - PRINCIPAL,
            "pulled exactly from wallet"
        );
    }

    function test_fund_topUp_accumulates() public {
        _setIntent();
        _fund(PRINCIPAL);
        _fund(PRINCIPAL);
        assertEq(_capital(), 2 * PRINCIPAL, "top-up accumulates");
    }

    // ─── 2. Fund — guards ───────────────────────────────────────────────────

    /// @dev #3811 — no slot has to exist first: the money is set aside to
    ///      lend, and a slot lends it. With no active slot it is not in the
    ///      keeper feed.
    function test_fund_needsNoSlot() public {
        _fund(PRINCIPAL);
        assertEq(_capital(), PRINCIPAL, "set aside without a slot");
        (, uint256 total) = LenderIntentViewFacet(address(diamond)).getFundedBalances(0, 10);
        assertEq(total, 0, "no active slot: not offered to keepers");
        _setIntent();
        (, total) = LenderIntentViewFacet(address(diamond)).getFundedBalances(0, 10);
        assertEq(total, 1, "a slot set on the asset lists the balance");
    }

    function test_fund_zeroAmount_reverts() public {
        _setIntent();
        vm.prank(lender);
        vm.expectRevert(LendingBalanceFacet.LendingBalanceInvalidAmount.selector);
        LibTestOfferPost.addLendingBalanceRenewing(address(diamond), mockERC20, 0);
    }

    // ─── 3. Withdraw — the owner's own money, through the owner door ──────

    /// @dev The lending balance is the owner's own money, so its withdrawal
    ///      is the owner's Withdraw: one call through the outflow policy's
    ///      owner door. Without protected mode it reaches the wallet at once;
    ///      the depository holding is not touched (it was never credited).
    function test_withdraw_paysTheOwnerDoor_andDecrements() public {
        _setIntent();
        _fund(PRINCIPAL);
        uint256 walletBefore = ERC20(mockERC20).balanceOf(lender);
        uint256 freeBefore = _depository(lender);
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);
        assertEq(_capital(), 0, "capital drained");
        assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore + PRINCIPAL, "paid to the wallet");
        assertEq(_depository(lender), freeBefore, "no free balance credited");
    }

    /// @dev Protected account mode — once a signer majority has replaced the
    ///      lender's wallet, the old wallet can no longer withdraw the intent's
    ///      capital, and the controller can: the owner door queues the payout
    ///      to the controller behind the account's delay.
    function test_withdraw_byControllerAfterReplacement() public {
        _setIntent();
        _fund(PRINCIPAL);
        address nominee = makeAddr("intentNominee");
        _replaceLender(nominee);

        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(LibProtectedAccount.NotAccountManager.selector, lender, lender)
        );
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);

        vm.prank(nominee);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, nominee, PRINCIPAL);
        assertEq(_capital(), 0, "capital withdrawn");
        assertEq(ERC20(mockERC20).balanceOf(nominee), 0, "queued, not paid");
        uint256[] memory ids = VaultPayoutFacet(address(diamond)).getPendingPayoutIds(lender);
        assertEq(ids.length, 1, "one queued payout");
        assertEq(VaultPayoutFacet(address(diamond)).getPendingPayout(ids[0]).recipient, nominee, "to the controller");
        vm.warp(vm.getBlockTimestamp() + 2 days);
        VaultPayoutFacet(address(diamond)).releasePayout(ids[0]);
        assertEq(ERC20(mockERC20).balanceOf(nominee), PRINCIPAL, "paid to the controller");
    }

    function _depository(address who) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, mockERC20, 0);
    }

    /// @dev Protected mode on: the withdrawal leaves the lending balance at
    ///      once and waits the account's delay in the payout queue; the
    ///      release pays the owner's wallet.
    function test_withdraw_protected_queuedThenReleased() public {
        _setIntent();
        _fund(PRINCIPAL);
        LibTestProtection.enable(address(diamond), lender, 2 days);
        uint256 walletBefore = ERC20(mockERC20).balanceOf(lender);

        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);
        assertEq(_capital(), 0, "left the balance");
        assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore, "queued, not paid");
        uint256[] memory ids = VaultPayoutFacet(address(diamond)).getPendingPayoutIds(lender);
        assertEq(ids.length, 1, "one queued payout");
        LibVaipakam.PendingPayout memory p = VaultPayoutFacet(address(diamond)).getPendingPayout(ids[0]);
        assertEq(p.recipient, lender, "to the owner's wallet");
        assertEq(p.amount, PRINCIPAL, "the whole amount");

        vm.expectRevert();
        VaultPayoutFacet(address(diamond)).releasePayout(ids[0]);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        VaultPayoutFacet(address(diamond)).releasePayout(ids[0]);
        assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore + PRINCIPAL, "released to the wallet");
    }

    /// @dev A locked account: the withdrawal leaves the lending balance but
    ///      is held in the vault, free for the owner's later Withdraw; no row
    ///      is queued and nothing reaches a wallet.
    function test_withdraw_locked_heldInTheVault() public {
        _setIntent();
        _fund(PRINCIPAL);
        LibTestProtection.enable(address(diamond), lender, 2 days);
        LibTestProtection.lock(address(diamond), lender, lender);
        uint256 walletBefore = ERC20(mockERC20).balanceOf(lender);

        uint256 freeBefore = _depository(lender);

        assertEq(_payableNow(), 0, "nothing is payable while locked");
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LendingBalanceFacet.LendingBalanceWithdrawn(
            lender, mockERC20, lender, PRINCIPAL, 0, LendingBalanceFacet.LendingWithdrawal.KeptInVault, 0
        );
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);
        assertEq(_depository(lender), freeBefore + PRINCIPAL, "free for the later Withdraw");
        assertEq(_capital(), 0, "left the balance");
        assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore, "held, not paid");
        assertEq(VaultPayoutFacet(address(diamond)).getPendingPayoutIds(lender).length, 0, "nothing queued");
    }

    function _payableNow() internal view returns (uint256) {
        return LendingBalanceFacet(address(diamond)).lendingBalancePayableNow(lender, mockERC20);
    }

    /// @notice The lending balance leaves by the one Withdraw, so an account
    ///         without protected mode waits for the platform's withdrawal
    ///         limit like any other withdrawal: the whole amount is queued,
    ///         and the release pays it.
    function test_withdraw_pastTheLimit_isQueuedWhole_thenReleased() public {
        _setIntent();
        _fund(PRINCIPAL);
        LibTestOutflowLimit.set(address(diamond), 600e18, 1_000_000e18, 1_000_000e18);
        uint256 walletBefore = ERC20(mockERC20).balanceOf(lender);
        uint256 freeBefore = _depository(lender);
        assertEq(_payableNow(), 600 ether, "what is left under the threshold");

        vm.prank(lender);
        (LendingBalanceFacet.LendingWithdrawal outcome, uint256 id) =
            LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);
        assertEq(uint8(outcome), uint8(LendingBalanceFacet.LendingWithdrawal.Queued), "queued");
        assertEq(_capital(), 0, "left the balance");
        assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore, "not paid yet");
        assertEq(_depository(lender), freeBefore, "held for the payout, not free");
        LibVaipakam.PendingPayout memory p = VaultPayoutFacet(address(diamond)).getPendingPayout(id);
        assertEq(p.amount, PRINCIPAL, "the whole amount");
        assertEq(p.recipient, lender, "to the owner's wallet");
        assertEq(p.limitReason, LibOutflowRule.REASON_THRESHOLD, "the limit's reason");

        vm.warp(vm.getBlockTimestamp() + 24 hours);
        VaultPayoutFacet(address(diamond)).releasePayout(id);
        assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore + PRINCIPAL, "released to the wallet");
    }

    /// @notice {lendingBalancePayableNow} is exact: that amount is paid at
    ///         once and counted, and one more unit would have waited.
    function test_payableNow_isTheMostThatIsPaidAtOnce() public {
        _setIntent();
        _fund(PRINCIPAL);
        LibTestOutflowLimit.set(address(diamond), 600e18, 1_000_000e18, 1_000_000e18);
        uint256 snap = vm.snapshotState();
        vm.prank(lender);
        (, uint256 id) = LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, 600 ether + 1, lender, 600 ether + 1);
        assertGt(id, 0, "one unit more waits");
        vm.revertToState(snap);

        uint256 walletBefore = ERC20(mockERC20).balanceOf(lender);
        vm.prank(lender);
        (LendingBalanceFacet.LendingWithdrawal outcome, uint256 none) =
            LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, 600 ether, lender, 600 ether);
        assertEq(uint8(outcome), uint8(LendingBalanceFacet.LendingWithdrawal.Paid), "paid");
        assertEq(none, 0, "no payout id");
        assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore + 600 ether, "in the wallet");
        assertEq(_payableNow(), 0, "counted: nothing is left today");
    }

    /// @notice A queued lending-balance withdrawal the owner cancels is free
    ///         vault balance, credited once.
    function test_withdraw_queuedThenCancelled_isFreeOnce() public {
        _setIntent();
        _fund(PRINCIPAL);
        LibTestOutflowLimit.set(address(diamond), 1e18, 1_000_000e18, 1_000_000e18);
        uint256 freeBefore = _depository(lender);
        vm.startPrank(lender);
        (, uint256 id) = LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);
        VaultPayoutFacet(address(diamond)).cancelPayout(id);
        vm.stopPrank();
        assertEq(_depository(lender), freeBefore + PRINCIPAL, "free again, once");
        assertEq(_capital(), 0, "not back in the lending balance");
    }

    /// @notice Money put into the lending balance and taken out again asks
    ///         the limit as it would from the free balance: also when an
    ///         earlier waiting withdrawal of it was cancelled first.
    function test_withdraw_afterACancelledWait_waitsAgain() public {
        _setIntent();
        _fund(PRINCIPAL);
        LibTestOutflowLimit.set(address(diamond), 1e18, 1_000_000e18, 1_000_000e18);
        uint256 walletBefore = ERC20(mockERC20).balanceOf(lender);
        vm.startPrank(lender);
        (, uint256 id) = LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);
        VaultPayoutFacet(address(diamond)).cancelPayout(id);
        vm.stopPrank();
        uint256 freed = _depository(lender);
        _fund(PRINCIPAL);
        assertEq(_depository(lender), freed - PRINCIPAL, "the cancelled amount is set aside again first");
        LendingBalanceFacet.LendingWithdrawal outcome;
        vm.prank(lender);
        (outcome, id) = LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);
        assertEq(uint8(outcome), uint8(LendingBalanceFacet.LendingWithdrawal.Queued), "queued again");
        assertGt(id, 0, "with its own row");
        assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore + PRINCIPAL, "only the new money is there: nothing reached the wallet");
    }

    /// @notice The escape is counted by the limit and never waits for it.
    function test_withdraw_escape_isCountedAndNeverWaits() public {
        _setIntent();
        _fund(PRINCIPAL);
        LibTestOutflowLimit.set(address(diamond), 600e18, 1_000_000e18, 1_000_000e18);
        vm.prank(owner);
        AdminFacet(address(diamond)).pause();
        assertEq(_payableNow(), 0, "nothing before the escape opens");
        vm.warp(vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT);
        assertEq(_payableNow(), PRINCIPAL, "everything once it is open");
        vm.prank(lender);
        (LendingBalanceFacet.LendingWithdrawal outcome,) =
            LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);
        assertEq(uint8(outcome), uint8(LendingBalanceFacet.LendingWithdrawal.Paid), "paid");
        (uint256 used,,,) = OutflowLimitViewFacet(address(diamond)).withdrawWindow(lender);
        assertEq(used, 1000, "counted");
    }

    /// @notice Only the account's manager withdraws, and never past the
    ///         balance.
    function test_withdraw_refusesAStrangerAndTooMuch() public {
        _setIntent();
        _fund(PRINCIPAL);
        vm.prank(solver);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.NotAccountManager.selector, lender, solver));
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibEncumbrance.LendingBalanceInsufficient.selector, lender, mockERC20, PRINCIPAL + 1, PRINCIPAL
            )
        );
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL + 1, lender, PRINCIPAL + 1);
    }

    /// @dev The gate holds EVERY unbound owner payout to an allowlisted
    ///      address, not only one to the owner's wallet: it is queued to that
    ///      address behind the delay, and kept in the vault while locked. A
    ///      payout outside that class to the same address passes.
    function test_gate_holdsAnUnboundAllowlistedPayout() public {
        _setIntent();
        _fund(PRINCIPAL);
        address dest = makeAddr("allowlistedDest");
        LibTestProtection.enable(address(diamond), lender, 2 days);
        LibTestProtection.allow(address(diamond), lender, lender, dest, 2 days);

        vm.prank(address(diamond));
        bool held = VaultPayoutFacet(address(diamond)).applyPayoutGate(lender, 0, mockERC20, 0, 1 ether, dest, false);
        assertFalse(held, "not the owner class: passes");

        vm.prank(address(diamond));
        held = VaultPayoutFacet(address(diamond)).applyPayoutGate(lender, 0, mockERC20, 0, 1 ether, dest, true);
        assertTrue(held, "allowlisted: held");
        uint256[] memory ids = VaultPayoutFacet(address(diamond)).getPendingPayoutIds(lender);
        assertEq(ids.length, 1, "queued");
        assertEq(VaultPayoutFacet(address(diamond)).getPendingPayout(ids[0]).recipient, dest, "to the allowlisted address");

        LibTestProtection.lock(address(diamond), lender, lender);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit LibProtectedAccount.PayoutHeldInVault(lender, mockERC20, 0, 1 ether);
        vm.prank(address(diamond));
        held = VaultPayoutFacet(address(diamond)).applyPayoutGate(lender, 0, mockERC20, 0, 1 ether, dest, true);
        assertTrue(held, "locked: kept in the vault");
    }

    /// @dev A manual pause refuses the withdrawal until the escape route
    ///      opens, then allows it, as the owner's ordinary Withdraw does.
    function test_withdraw_duringPause_onlyOnceTheEscapeOpens() public {
        _setIntent();
        _fund(PRINCIPAL);
        vm.prank(owner);
        AdminFacet(address(diamond)).pause();
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibProtectedAccount.PausedUntilEscape.selector, vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT
            )
        );
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);

        vm.warp(vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT);
        uint256 walletBefore = ERC20(mockERC20).balanceOf(lender);
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);
        assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore + PRINCIPAL, "paid through the escape");
        assertEq(_capital(), 0, "left the balance");
    }

    /// @dev VLT-091 twin of the test above on the owner's ordinary Withdraw:
    ///      an account without protected mode is held by the pause until the
    ///      escape opens, then paid to its own wallet.
    function test_ordinaryWithdraw_duringPause_unprotected_onlyOnceTheEscapeOpens() public {
        ERC20Mock(mockERC20).mint(lender, PRINCIPAL);
        vm.startPrank(lender);
        ERC20(mockERC20).approve(address(diamond), PRINCIPAL);
        VaultDepositoryFacet(address(diamond)).depositToVault(0, mockERC20, 0, PRINCIPAL);
        vm.stopPrank();
        assertFalse(ProtectedAccountFacet(address(diamond)).isProtectionOn(lender), "not protected");
        vm.prank(owner);
        AdminFacet(address(diamond)).pause();
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibProtectedAccount.PausedUntilEscape.selector, vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT
            )
        );
        VaultDepositoryFacet(address(diamond)).withdrawFromVault(lender, 0, mockERC20, 0, PRINCIPAL, lender, PRINCIPAL);

        vm.warp(vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT);
        uint256 walletBefore = ERC20(mockERC20).balanceOf(lender);
        vm.prank(lender);
        uint256 queued =
            VaultDepositoryFacet(address(diamond)).withdrawFromVault(lender, 0, mockERC20, 0, PRINCIPAL, lender, PRINCIPAL);
        assertEq(queued, 0, "paid at once");
        assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore + PRINCIPAL, "paid through the escape");
    }

    /// @dev VLT-091 — a protected account with a recovery address in force:
    ///      the escape on the lending route pays that address, not the owner.
    function test_withdraw_duringEscape_protectedWithRecovery_paysTheRecoveryAddress() public {
        address recovery = LibTestProtection.recoveryOf(lender);
        LibTestProtection.requestRecovery(
            address(diamond), lender, lender, LibTestProtection.recoveryKey(lender)
        );
        vm.warp(vm.getBlockTimestamp() + 2 * 2 days);
        LibTestProtection.enable(address(diamond), lender, 2 days);
        assertTrue(ProtectedAccountFacet(address(diamond)).isProtectionOn(lender), "protected");
        _setIntent();
        _fund(PRINCIPAL);
        vm.prank(owner);
        AdminFacet(address(diamond)).pause();
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibProtectedAccount.PausedUntilEscape.selector, vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT
            )
        );
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);

        vm.warp(vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT);
        uint256 walletBefore = ERC20(mockERC20).balanceOf(lender);
        uint256 recoveryBefore = ERC20(mockERC20).balanceOf(recovery);
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, recovery, PRINCIPAL);
        assertEq(ERC20(mockERC20).balanceOf(recovery), recoveryBefore + PRINCIPAL, "recovery address paid");
        assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore, "owner wallet not paid");
        assertEq(_capital(), 0, "left the balance");
    }

    /// @dev A locked account's amount only comes free in its own vault while
    ///      the escape is open too, with a recovery address in force and
    ///      without one, and the view promises nothing (VLT-422).
    function test_withdraw_duringEscape_locked_staysInTheVault() public {
        address recovery = LibTestProtection.recoveryOf(lender);
        for (uint256 i; i < 2; ++i) {
            uint256 snap = vm.snapshotState();
            if (i == 1) {
                LibTestProtection.requestRecovery(
                    address(diamond), lender, lender, LibTestProtection.recoveryKey(lender)
                );
                vm.warp(vm.getBlockTimestamp() + 2 * 2 days);
            }
            // With none in force, the lock ends the one that waits.
            LibTestProtection.enable(address(diamond), lender, 2 days);
            _setIntent();
            _fund(PRINCIPAL);
            LibTestProtection.lock(address(diamond), lender, lender);
            vm.prank(owner);
            AdminFacet(address(diamond)).pause();
            vm.warp(vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT);
            address inForce = LibTestProtection.namedRecovery(LibTestProtection.vaultOf(address(diamond), lender));
            assertEq(inForce, i == 1 ? recovery : address(0), "the recovery address");
            assertEq(_payableNow(), 0, "nothing is payable while locked");

            uint256 freeBefore = _depository(lender);
            uint256 walletBefore = ERC20(mockERC20).balanceOf(lender);
            uint256 recoveryBefore = ERC20(mockERC20).balanceOf(recovery);
            vm.prank(lender);
            (LendingBalanceFacet.LendingWithdrawal outcome, uint256 payoutId) = LendingBalanceFacet(address(diamond))
                .withdrawLendingBalance(lender, mockERC20, PRINCIPAL, i == 1 ? recovery : lender, PRINCIPAL);
            assertEq(uint8(outcome), uint8(LendingBalanceFacet.LendingWithdrawal.KeptInVault), "kept in the vault");
            assertEq(payoutId, 0, "nothing queued");
            assertEq(_capital(), 0, "out of the lending balance");
            assertEq(_depository(lender), freeBefore + PRINCIPAL, "free in the vault");
            assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore, "no wallet is paid");
            assertEq(ERC20(mockERC20).balanceOf(recovery), recoveryBefore, "nor the recovery address");
            vm.revertToState(snap);
        }
    }

    /// @notice The balance is withdrawn under the screen of every other
    ///         withdrawal: a wallet confirmed listed is not paid while the list
    ///         cannot be read, any other is.
    /// @custom:spec PLT-065 functional
    function test_withdraw_confirmedFlagRemembered() public {
        _setIntent();
        _fund(PRINCIPAL);
        uint256 walletBefore = ERC20(mockERC20).balanceOf(lender);
        for (uint8 c; c < LibTestListCase.COUNT; ++c) {
            uint256 snap = vm.snapshotState();
            bool barred = LibTestListCase.put(address(diamond), lender, LibTestListCase.Case(c));
            if (barred) vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender));
            vm.prank(lender);
            LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);
            assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore + (barred ? 0 : PRINCIPAL), "the wallet");
            assertEq(_capital(), barred ? PRINCIPAL : 0, "the balance");
            vm.revertToState(snap);
        }
    }

    /// @notice During the escape, with a recovery address in force, the owner
    ///         is read on its own listing, as the ordinary escape reads it: its
    ///         own confirmation refuses, a declared source's does not, since
    ///         the recovery address is the one paid.
    /// @custom:spec PLT-065 functional
    /// @custom:spec VLT-091 functional
    function test_withdraw_escapeToRecovery_readsTheOwnersOwnListing() public {
        address recovery = LibTestProtection.recoveryOf(lender);
        LibTestProtection.requestRecovery(address(diamond), lender, lender, LibTestProtection.recoveryKey(lender));
        vm.warp(vm.getBlockTimestamp() + 2 * 2 days);
        LibTestProtection.enable(address(diamond), lender, 2 days);
        _setIntent();
        _fund(PRINCIPAL);
        vm.prank(owner);
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT);
        uint256 recoveryBefore = ERC20(mockERC20).balanceOf(recovery);
        for (uint8 c; c < LibTestListCase.COUNT; ++c) {
            uint256 snap = vm.snapshotState();
            LibTestListCase.put(address(diamond), lender, LibTestListCase.Case(c));
            bool refused = LibTestListCase.Case(c) == LibTestListCase.Case.ConfirmedListed;
            if (refused) vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender));
            vm.prank(lender);
            LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, recovery, PRINCIPAL);
            assertEq(
                ERC20(mockERC20).balanceOf(recovery), recoveryBefore + (refused ? 0 : PRINCIPAL), "the recovery address"
            );
            vm.revertToState(snap);
        }
    }

    function _replaceLender(address nominee) internal {
        LibTestProtection.enableWithNfts(address(diamond), lender, 2 days);
        address[3] memory signers = [makeAddr("is1"), makeAddr("is2"), makeAddr("is3")];
        for (uint256 i; i < 3; ++i) {
            LibTestProtection.addSigner(address(diamond), lender, lender, signers[i], 2 days);
        }
        LibTestProtection.propose(address(diamond), lender, signers[0], nominee);
        LibTestProtection.approve(address(diamond), lender, signers[1], nominee);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        LibTestProtection.completeReplacement(address(diamond), lender);
    }

    function test_withdraw_partial_thenRemainder() public {
        _setIntent();
        _fund(PRINCIPAL);
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL / 4, lender, PRINCIPAL / 4);
        assertEq(_capital(), 3 * PRINCIPAL / 4, "partial withdraw");
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, 3 * PRINCIPAL / 4, lender, 3 * PRINCIPAL / 4);
        assertEq(_capital(), 0, "remainder withdrawn");
    }

    function test_withdraw_exceedsCapital_reverts() public {
        _setIntent();
        _fund(PRINCIPAL);
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibEncumbrance.LendingBalanceInsufficient.selector,
                lender, mockERC20, PRINCIPAL + 1, PRINCIPAL
            )
        );
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL + 1, lender, PRINCIPAL + 1);
    }

    function test_withdraw_zeroAmount_reverts() public {
        _setIntent();
        _fund(PRINCIPAL);
        vm.prank(lender);
        vm.expectRevert(LendingBalanceFacet.LendingBalanceInvalidAmount.selector);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, 0, lender, 0);
    }

    /// @dev A cancelled intent's residual capital must remain withdrawable so a
    ///      lender can fully wind down (the exit is NOT gated on active).
    function test_withdraw_afterCancel_succeeds() public {
        _setIntent();
        _fund(PRINCIPAL);
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).cancelLenderIntent(
            mockERC20, mockCollateralERC20, 0
        );
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);
        assertEq(_capital(), 0, "residual withdrawable after cancel");
    }

    // ─── 3b. Per-asset pause — blocks the on-ramp, NOT the exit (#393 v1-d.1) ─

    function test_fund_lendingAssetPaused_reverts() public {
        _setIntent();
        vm.prank(owner);
        AdminFacet(address(diamond)).pauseAsset(mockERC20, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        ERC20Mock(mockERC20).mint(lender, PRINCIPAL);
        vm.prank(lender);
        ERC20(mockERC20).approve(address(diamond), PRINCIPAL);
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, mockERC20)
        );
        LibTestOfferPost.addLendingBalanceRenewing(address(diamond), mockERC20, PRINCIPAL);
    }

    /// @dev #3811 — the balance serves every pair, so a collateral asset's
    ///      pause does not block adding to it; that pause is a matter for the
    ///      slot and the fill.
    function test_fund_collateralAssetPaused_doesNotBlock() public {
        _setIntent();
        vm.prank(owner);
        AdminFacet(address(diamond)).pauseAsset(mockCollateralERC20, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        _fund(PRINCIPAL);
        assertEq(_capital(), PRINCIPAL, "added while the collateral is paused");
    }

    /// @dev Exit stays OPEN during a pause: a lender must always be able to
    ///      wind down standing capital (block-new / allow-exit posture).
    function test_withdraw_notBlockedByAssetPause() public {
        _setIntent();
        _fund(PRINCIPAL); // fund BEFORE the pause
        vm.prank(owner);
        AdminFacet(address(diamond)).pauseAsset(mockERC20, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);
        assertEq(_capital(), 0, "exit succeeds despite asset pause");
    }

    /// @dev #2860 — VPFI is an ordinary intent lending asset. Funding moves
    ///      it into the lender's vault and the tier record follows it there
    ///      (#1820); withdrawing the un-lent capital takes it back out.
    function test_vpfiIntent_fundAndWithdraw_tierRecordFollowsCapital() public {
        vm.prank(owner);
        VPFITokenFacet(address(diamond)).setVPFIToken(mockERC20);
        vm.prank(owner);
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true); // #4184: the tier record lives on Base only
        _setIntent();
        _fund(PRINCIPAL);
        assertEq(_capital(), PRINCIPAL, "VPFI capital funded");
        assertEq(_tierDayClose(lender), PRINCIPAL, "tier record carries the funded VPFI");

        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);
        assertEq(_capital(), 0, "VPFI capital withdrawn");
        // The owner door pays the wallet at once, so the VPFI leaves the
        // vault and the tier record follows it out in the same call.
        assertEq(_tierDayClose(lender), 0, "tier record follows the withdrawal");
    }

    /// @dev #2860 — a funded intent whose lending asset becomes VPFI after
    ///      funding keeps working: a top-up is accepted like any other.
    function test_fund_acceptedAfterAssetBecomesVPFI() public {
        _setIntent();
        _fund(PRINCIPAL);
        vm.prank(owner);
        VPFITokenFacet(address(diamond)).setVPFIToken(mockERC20);
        vm.prank(owner);
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true); // #4184: the tier record lives on Base only
        _fund(PRINCIPAL);
        assertEq(_capital(), 2 * PRINCIPAL, "top-up accepted after the rotation");
    }

    function _tierDayClose(address who) internal view returns (uint256) {
        (,, uint120 dayClose,) =
            TestMutatorFacet(address(diamond)).getStakeRollupStateRaw(who);
        return uint256(dayClose);
    }

    // ─── 4. matchIntent draws from the lien (under-funding reverts) ─────────

    function test_matchIntent_underfunded_reverts() public {
        _setIntent();
        _fund(PRINCIPAL / 2); // funded less than the fill needs
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b);
        vm.prank(solver);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibEncumbrance.LendingBalanceInsufficient.selector,
                lender, mockERC20, PRINCIPAL, PRINCIPAL / 2
            )
        );
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    /// @dev #2860 — an intent lending VPFI fills like any other: the
    ///      principal leaves the lender's vault for the borrower and the
    ///      lender's tier record drops with it (#1820).
    function test_matchIntent_vpfiLending_fills() public {
        vm.prank(owner);
        VPFITokenFacet(address(diamond)).setVPFIToken(mockERC20);
        vm.prank(owner);
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true); // #4184: the tier record lives on Base only
        _setIntent();
        _fund(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b);
        vm.prank(solver);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
        LibVaipakam.Loan memory loan =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.lender, lender, "intent owner is lender of record");
        assertEq(loan.principalAsset, mockERC20, "VPFI principal");
        assertEq(_capital(), 0, "capital drawn by the fill");
        assertEq(_tierDayClose(lender), 0, "tier record follows the disbursement");
    }

    // ─── 5. The crux — repaid proceeds can't be double-spent via the exit ───

    function test_doubleSpend_repaidProceedsNotWithdrawableAsCapital() public {
        _setIntent();
        _fund(PRINCIPAL);
        assertEq(_capital(), PRINCIPAL, "funded");

        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b);
        vm.prank(solver);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
        // The fill consumed the whole capital lien.
        assertEq(_capital(), 0, "capital drawn to zero by the fill");

        // Borrower repays → principal + interest now sits in the lender's vault
        // as a Position-NFT claim (a SEPARATE bucket from the intent lien).
        vm.prank(b);
        RepayFacet(address(diamond)).repayLoan(loanId);

        // The exit door can NOT reach those proceeds: intent capital is 0, so a
        // withdraw of even 1 wei reverts. The repaid proceeds are claimable
        // ONLY through the Position-NFT claim path — no double-spend.
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibEncumbrance.LendingBalanceInsufficient.selector,
                lender, mockERC20, uint256(1), uint256(0)
            )
        );
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, 1, lender, 1);

        // The legitimate exit for the proceeds is the NFT claim → to wallet.
        uint256 walletBefore = _owned(lender, mockERC20);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertGt(
            _owned(lender, mockERC20),
            walletBefore,
            "proceeds claimed via NFT to wallet (the only path)"
        );
    }

    // ─── 6. v1-d.2 — zero-gap auto-roll (rollIntentLoan) ────────────────────

    function test_rollIntentLoan_compoundsAndReLiens() public {
        uint256 loanId = _fillAndRepay();
        assertEq(_capital(), 0, "capital drawn down by the fill");
        assertEq(_livePrincipal(), 0, "#3714: a repaid loan is not outstanding, live fell at repay");
        (,, uint256 finalClaim,,,,,) = CollateralLienFacet(address(diamond)).getLoanReservations(loanId);
        assertGt(finalClaim, PRINCIPAL, "the repayment is reserved for the claim");

        // Owner rolls their own repaid loan (no keeper needed for self).
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);

        // Proceeds (principal + interest) re-liened as capital; exposure freed.
        assertGt(_capital(), PRINCIPAL, "compounded: principal + interest re-liened");
        assertEq(_livePrincipal(), 0, "the roll releases nothing more");
        uint256 left;
        (,, left,,,,,) = CollateralLienFacet(address(diamond)).getLoanReservations(loanId);
        assertEq(left, 0, "the claim's reservation ends with the roll");
        assertEq(_capital(), finalClaim, "the whole claim is lending balance now");
        assertEq(
            MetricsFacet(address(diamond)).getEncumbered(lender, mockERC20, 0),
            _capital(),
            "and nothing else is reserved"
        );
    }

    /// @dev #3669 — a repayment whose delivery to the lender's vault was
    ///      refused parks the lender leg in the borrower's vault. The roll
    ///      moves it to the lender's vault first, as the claim does, so it
    ///      re-liens the proceeds the lender actually holds and the parked row
    ///      is gone.
    function test_rollIntentLoan_releasesAParkedLenderLegFirst() public {
        _setIntent();
        _fund(PRINCIPAL);
        address b = _newBorrower("parkB");
        uint256 cp = _postBorrower(b);
        vm.prank(solver);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(VaultFactoryFacet.vaultDepositERC20From.selector),
            "refused"
        );
        vm.prank(b);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.clearMockedCalls();
        LibVaipakam.ParkedLeg memory leg = SettlementLegFacet(address(diamond)).getParkedLenderLeg(loanId);
        assertEq(leg.payer, b, "the lender leg parked with the borrower");
        assertGt(leg.amount, PRINCIPAL, "principal and interest parked");

        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);

        assertEq(
            SettlementLegFacet(address(diamond)).getParkedLenderLeg(loanId).payer, address(0), "parked row released"
        );
        assertEq(_capital(), leg.amount, "the released leg re-liened as capital");
    }

    /// @dev The headline: rolled capital is immediately re-lendable with NO
    ///      wallet round-trip (true zero-gap).
    function test_rollIntentLoan_thenReMatch() public {
        uint256 loanId = _fillAndRepay();
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
        uint256 capAfterRoll = _capital();
        assertGt(capAfterRoll, PRINCIPAL, "rolled capital available");

        // A fresh fill consumes the rolled capital directly — no re-funding.
        address b2 = _newBorrower("reB");
        uint256 cp2 = _postBorrower(b2);
        vm.prank(solver);
        uint256 loan2 = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp2, PRINCIPAL
        );
        assertGt(loan2, 0, "re-matched from rolled capital");
        assertEq(_capital(), capAfterRoll - PRINCIPAL, "rolled capital drawn by re-fill");
        assertEq(_livePrincipal(), PRINCIPAL, "re-fill live");
    }

    /// @dev #3934 (K3) — a slot with no end date lends again what comes back
    ///      by default, so ANYONE may run the roll; no keeper approval, no
    ///      capacity charge, and the money goes only into the owner's lending
    ///      balance.
    function test_rollIntentLoan_anyoneWhenRelendOn() public {
        uint256 loanId = _fillAndRepay();
        (bool on, bool chosen) = LenderIntentViewFacet(address(diamond)).getRelendReturns(
            lender, mockERC20, mockCollateralERC20, 0
        );
        assertTrue(on, "no end date: on by default");
        assertFalse(chosen, "the default, not a choice");
        address stranger = makeAddr("anyRoller");
        vm.prank(stranger);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
        assertGt(_capital(), PRINCIPAL, "rolled into the owner's lending balance");
        assertEq(ERC20(mockERC20).balanceOf(stranger), 0, "the runner receives nothing");
        // Once per repaid loan: the claim is consumed.
        vm.prank(stranger);
        vm.expectRevert(LenderIntentFacet.LenderIntentLoanNotRollable.selector);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
    }

    /// @dev #3934 (K3) — with the setting off only the owner may roll; even a
    ///      keeper the owner approved for AUTO_ROLL is refused.
    function test_rollIntentLoan_onlyOwnerWhenRelendOff() public {
        uint256 loanId = _fillAndRepay();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LendingBalanceFacet.RelendReturnsSet(lender, mockERC20, mockCollateralERC20, 0, false);
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).setRelendReturns(mockERC20, mockCollateralERC20, 0, false);
        (bool on, bool chosen) = LenderIntentViewFacet(address(diamond)).getRelendReturns(
            lender, mockERC20, mockCollateralERC20, 0
        );
        assertFalse(on, "off");
        assertTrue(chosen, "chosen");

        vm.prank(lender);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
        vm.prank(lender);
        ProfileFacet(address(diamond)).approveKeeper(solver, LibVaipakam.KEEPER_ACTION_SIGNED_FILL);
        vm.prank(solver);
        vm.expectRevert(abi.encodeWithSelector(
            LenderIntentFacet.RelendReturnsOff.selector, lender, mockERC20, mockCollateralERC20, uint8(0)
        ));
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);

        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
        assertGt(_capital(), PRINCIPAL, "the owner always may");
    }

    /// @dev #3934 (K3), PLT-065 — turning "lend again what comes back" on
    ///      widens the slot's standing commitment, so it asks the strict
    ///      screen; turning it off narrows it and stays open while the screen
    ///      cannot be read.
    function test_relendReturns_onAsksTheStrictScreen() public {
        _setIntent();
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setRevertOnRead(true);

        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).setRelendReturns(mockERC20, mockCollateralERC20, 0, false);
        (bool on,) = LenderIntentViewFacet(address(diamond)).getRelendReturns(lender, mockERC20, mockCollateralERC20, 0);
        assertFalse(on, "off is set while the screen is unreadable");

        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        LendingBalanceFacet(address(diamond)).setRelendReturns(mockERC20, mockCollateralERC20, 0, true);

        m.setRevertOnRead(false);
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).setRelendReturns(mockERC20, mockCollateralERC20, 0, true);
        (on,) = LenderIntentViewFacet(address(diamond)).getRelendReturns(lender, mockERC20, mockCollateralERC20, 0);
        assertTrue(on, "on is set once the screen reads clean");
    }

    /// @dev #3934 (K3) — the choice survives a terms change and is cleared by
    ///      a cancel; it can only be set on a live slot.
    function test_relendReturns_keptBySetIntent_clearedByCancel() public {
        vm.prank(lender);
        vm.expectRevert(LenderIntentFacet.LenderIntentNotActive.selector);
        LendingBalanceFacet(address(diamond)).setRelendReturns(mockERC20, mockCollateralERC20, 0, true);

        _setIntent();
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).setRelendReturns(mockERC20, mockCollateralERC20, 0, false);
        _setIntent(); // a terms change keeps the explicit choice
        (bool on, bool chosen) = LenderIntentViewFacet(address(diamond)).getRelendReturns(
            lender, mockERC20, mockCollateralERC20, 0
        );
        assertFalse(on, "kept off");
        assertTrue(chosen, "still chosen");

        vm.prank(lender);
        LenderIntentFacet(address(diamond)).cancelLenderIntent(mockERC20, mockCollateralERC20, 0);
        (on, chosen) = LenderIntentViewFacet(address(diamond)).getRelendReturns(
            lender, mockERC20, mockCollateralERC20, 0
        );
        assertFalse(chosen, "cancel clears the choice");
        assertTrue(on, "back to the default");
    }

    /// @dev #3934 (K3) — a sold position never rolls, whoever runs it.
    function test_rollIntentLoan_positionSold_strangerRefused() public {
        uint256 loanId = _fillAndRepay();
        uint256 lenderTok = LoanFacet(address(diamond)).getLoanDetails(loanId).lenderTokenId;
        LibTestPositionNFT.mockHolder(address(diamond), lenderTok, makeAddr("positionBuyer2"));
        vm.prank(makeAddr("anyRoller2"));
        vm.expectRevert(LenderIntentFacet.LenderIntentPositionTransferred.selector);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
        vm.clearMockedCalls();
    }

    /// @dev If the lender SOLD their position, the buyer is owed the proceeds —
    ///      auto-roll must NOT redirect them into the original owner's intent.
    ///      The position NFT is lock-restricted (transfers route through the
    ///      controlled sale flow, not raw `transferFrom` — which SetupTest's
    ///      diamond doesn't even cut), so we mock the post-sale `ownerOf` to
    ///      exercise the guard directly: current holder != originating owner.
    function test_rollIntentLoan_positionSold_reverts() public {
        uint256 loanId = _fillAndRepay();
        uint256 lenderTok =
            LoanFacet(address(diamond)).getLoanDetails(loanId).lenderTokenId;
        address buyer = makeAddr("positionBuyer");
        // The position's ownership lives in the PositionNFT core (#3318).
        LibTestPositionNFT.mockHolder(address(diamond), lenderTok, buyer);
        // Even the original owner can't roll a sold position.
        vm.prank(lender);
        vm.expectRevert(LenderIntentFacet.LenderIntentPositionTransferred.selector);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
        vm.clearMockedCalls();
    }

    function test_rollIntentLoan_notRepaid_reverts() public {
        // Fill but DON'T repay → loan is Active, not rollable.
        _setIntent();
        _fund(PRINCIPAL);
        address b = _newBorrower("activeB");
        uint256 cp = _postBorrower(b);
        vm.prank(solver);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
        vm.prank(lender);
        vm.expectRevert(LenderIntentFacet.LenderIntentLoanNotRollable.selector);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
    }

    function test_rollIntentLoan_nonIntentLoan_reverts() public {
        // A loanId with no intent origin (never matched) is not rollable.
        vm.prank(lender);
        vm.expectRevert(LenderIntentFacet.LenderIntentLoanNotRollable.selector);
        LenderIntentFacet(address(diamond)).rollIntentLoan(999_999);
    }

    function test_rollIntentLoan_doubleRoll_reverts() public {
        uint256 loanId = _fillAndRepay();
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
        // The origin marker is cleared on the first roll → second is not rollable.
        vm.prank(lender);
        vm.expectRevert(LenderIntentFacet.LenderIntentLoanNotRollable.selector);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
    }

    // ─── 6b. Codex #623 round-1 — reject edge cases to the normal claim ─────

    /// @dev #623 P2 — VPFI rotated onto the lending asset post-match: the roll
    ///      refuses a VPFI loan (its proceeds settle through the normal claim).
    function test_rollIntentLoan_vpfiRotated_reverts() public {
        uint256 loanId = _fillAndRepay();
        vm.prank(owner);
        VPFITokenFacet(address(diamond)).setVPFIToken(mockERC20);
        vm.prank(owner);
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true); // #4184: the tier record lives on Base only
        vm.prank(lender);
        vm.expectRevert(
            LenderIntentFacet.LenderIntentVpfiRollUnsupported.selector
        );
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
    }

    /// @dev #2860 — a VPFI loan filled from an intent and repaid: RepayFacet
    ///      reserves the proceeds until the position holder claims them, which
    ///      the roll cannot release, so the roll refuses it and the normal
    ///      claim pays the lender.
    function test_rollIntentLoan_vpfiLoan_refusedThenClaimed() public {
        vm.prank(owner);
        VPFITokenFacet(address(diamond)).setVPFIToken(mockERC20);
        vm.prank(owner);
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true); // #4184: the tier record lives on Base only
        uint256 loanId = _fillAndRepay();
        vm.prank(lender);
        vm.expectRevert(
            LenderIntentFacet.LenderIntentVpfiRollUnsupported.selector
        );
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);

        uint256 walletBefore = _owned(lender, mockERC20);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertGt(
            _owned(lender, mockERC20),
            walletBefore,
            "VPFI proceeds paid by the normal claim"
        );
    }

    /// @dev #623 round-3 P2 — a CANCELLED intent routes its outstanding loans to
    ///      the normal claim, not auto-roll (honours cancelLenderIntent).
    function test_rollIntentLoan_intentCancelled_reverts() public {
        uint256 loanId = _fillAndRepay();
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).cancelLenderIntent(
            mockERC20, mockCollateralERC20, 0
        );
        vm.prank(lender);
        vm.expectRevert(LenderIntentFacet.LenderIntentLoanNotRollable.selector);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
    }

    /// @dev #623 round-3 P2 — a paused asset blocks the roll (new capital
    ///      commitment); the lender exits via the normal claim instead.
    function test_rollIntentLoan_assetPaused_reverts() public {
        uint256 loanId = _fillAndRepay();
        vm.prank(owner);
        AdminFacet(address(diamond)).pauseAsset(mockCollateralERC20, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.AssetPaused.selector, mockCollateralERC20
            )
        );
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
    }

    /// @dev #623 P3 — when the borrower has already claimed, the roll settles the
    ///      loan AND emits LoanSettled (parity with the claim path's indexing).
    function test_rollIntentLoan_settlesAndEmitsWhenBorrowerClaimed() public {
        uint256 loanId = _fillAndRepay();
        // Borrower claims their collateral back first.
        vm.prank(lastBorrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);

        // Now the lender roll should settle the loan and emit LoanSettled.
        vm.expectEmit(true, false, false, false, address(diamond));
        emit LenderIntentFacet.LoanSettled(loanId);
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);

        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Settled),
            "loan settled by roll"
        );
    }

    // ─── #755 per-owner intent view (`getLenderIntentsByOwner`) ──────────────

    function _byOwner(address who)
        internal
        view
        returns (
            LibMetricsTypes.OwnerLenderIntentSummary[] memory rows,
            uint256 total
        )
    {
        return
            LenderIntentViewFacet(address(diamond)).getLenderIntentsByOwner(
                who, 0, 50
            );
    }

    /// An active slot is listed with what it could fill from the balance; a
    /// PAUSED slot (cancelled) leaves the owner view at once, since a slot
    /// holds no money (#3811), and the balance stays set aside.
    function test_byOwner_listsActive_dropsPaused() public {
        _setIntent();
        (LibMetricsTypes.OwnerLenderIntentSummary[] memory rows, uint256 total) =
            _byOwner(lender);
        assertEq(total, 1, "registered intent listed");
        assertEq(rows[0].intent.owner, lender);
        assertEq(rows[0].intent.lendingAsset, mockERC20);
        assertEq(rows[0].intent.collateralAsset, mockCollateralERC20);
        assertTrue(rows[0].active, "active");
        assertEq(rows[0].intent.couldFill, 0, "unfunded");
        assertEq(rows[0].intent.maxExposure, MAX_EXPOSURE, "bounds surfaced");

        _fund(PRINCIPAL);
        (rows, total) = _byOwner(lender);
        assertEq(total, 1);
        assertEq(rows[0].intent.couldFill, PRINCIPAL, "could fill the balance");

        // Cancel ⇒ the slot leaves the owner view; the balance stays.
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).cancelLenderIntent(
            mockERC20, mockCollateralERC20, 0
        );
        (, total) = _byOwner(lender);
        assertEq(total, 0, "a paused slot is not listed");
        assertEq(_capital(), PRINCIPAL, "the balance stays set aside");
        (address[] memory assets, uint256[] memory balances,, uint256 n) =
            LendingBalanceFacet(address(diamond)).getOwnerLendingAssets(lender, 0, 10);
        assertEq(n, 1, "the asset stays in the owner's list while it holds a balance");
        assertEq(assets[0], mockERC20);
        assertEq(balances[0], PRINCIPAL);

        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, PRINCIPAL, lender, PRINCIPAL);
        (,,, n) = LendingBalanceFacet(address(diamond)).getOwnerLendingAssets(lender, 0, 10);
        assertEq(n, 0, "no balance and no slot: the asset leaves the owner's list");
    }

    /// An active slot whose balance a fill drew down (balance 0, live
    /// principal out) stays in the OWNER feed — unlike the funded feed.
    function test_byOwner_reflectsLivePrincipalAfterFill() public {
        _setIntent();
        _fund(PRINCIPAL);
        address b = _newBorrower("byOwnerLP");
        uint256 cp = _postBorrower(b);
        vm.prank(solver);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
        (LibMetricsTypes.OwnerLenderIntentSummary[] memory rows, uint256 total) =
            _byOwner(lender);
        assertEq(total, 1, "active intent stays listed even fully drawn down");
        assertTrue(rows[0].active);
        assertEq(rows[0].intent.couldFill, 0, "balance drawn by the fill");
        assertEq(
            rows[0].intent.livePrincipal, PRINCIPAL, "live principal reflected"
        );
    }

    function test_byOwner_multiplePairs_andOwnerIsolation() public {
        _setIntent(); // pair A: (mockERC20, mockCollateralERC20)
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockCollateralERC20, mockERC20, 0, MAX_EXPOSURE, MIN_RATE_BPS,
            MAX_INIT_LTV_BPS, MAX_DURATION, MIN_FILL, false, 0, false, true,
            LibVaipakam.IntentRateTerms(0, 0, false),
            type(uint64).max
        ); // pair B: (mockCollateralERC20, mockERC20)
        (, uint256 total) = _byOwner(lender);
        assertEq(total, 2, "both pairs listed for the owner");

        (, uint256 otherTotal) = _byOwner(makeAddr("strangerLender"));
        assertEq(otherTotal, 0, "owner-scoped: a different lender sees none");
    }

    function test_byOwner_pagination() public {
        _setIntent();
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockCollateralERC20, mockERC20, 0, MAX_EXPOSURE, MIN_RATE_BPS,
            MAX_INIT_LTV_BPS, MAX_DURATION, MIN_FILL, false, 0, false, true,
            LibVaipakam.IntentRateTerms(0, 0, false),
            type(uint64).max
        );
        (
            LibMetricsTypes.OwnerLenderIntentSummary[] memory p0,
            uint256 total
        ) = LenderIntentViewFacet(address(diamond)).getLenderIntentsByOwner(
            lender, 0, 1
        );
        assertEq(total, 2, "total is the full count");
        assertEq(p0.length, 1, "page window respected");
        (LibMetricsTypes.OwnerLenderIntentSummary[] memory p1, ) =
            LenderIntentViewFacet(address(diamond)).getLenderIntentsByOwner(
                lender, 1, 1
            );
        assertEq(p1.length, 1);
        (LibMetricsTypes.OwnerLenderIntentSummary[] memory pEnd, ) =
            LenderIntentViewFacet(address(diamond)).getLenderIntentsByOwner(
                lender, 2, 10
            );
        assertEq(pEnd.length, 0, "offset >= total returns empty");
        (p1, ) = LenderIntentViewFacet(address(diamond)).getLenderIntentsByOwner(lender, 1, type(uint256).max);
        assertEq(p1.length, 1, "the largest limit reads the rest");
    }
}
