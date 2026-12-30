// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {RefuseTreasury} from "./helpers/RefuseTreasury.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {Vm} from "forge-std/Vm.sol";
import {SwapToRepayIntentFacet} from "../src/facets/SwapToRepayIntentFacet.sol";
import {IntentDispatchFacet} from "../src/facets/IntentDispatchFacet.sol";
import {IntentConfigFacet} from "../src/facets/IntentConfigFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockEip712Lop} from "./mocks/MockEip712Lop.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IOrderMixin} from "@1inch/limit-order-protocol/contracts/interfaces/IOrderMixin.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {LibPositionNFT} from "../src/libraries/LibPositionNFT.sol";
import {LibOneTxSwapFill} from "./helpers/LibOneTxSwapFill.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";

/**
 * @title SwapToRepayIntentFacetTest
 * @notice T-090 v1.1 (#389) — Sub 1 baseline coverage. Validates the
 *         commit-side surface (eligibility gates + field validation
 *         + revert paths) and the read-only ERC-1271 binding without
 *         simulating a Fusion fill.
 *
 *         Out of scope for this file (lands in a separate fork test
 *         with a real Fusion mock router + EIP-712 signing rig):
 *           - Happy-path commit → cancel teardown
 *           - preInteraction → balance transfer → postInteraction
 *             waterfall (full Fusion fill simulation)
 *           - Force-cancel branches at the 7 liquidation entry points
 *             (need price-feed mutation to drive HF < 1.0 in test)
 *           - cancel + cancelExpired timing paths
 *
 *         The structural correctness of those is guaranteed by the
 *         deploy-sanity SelectorCoverageTest + the compile pass; the
 *         runtime tests follow once the Fusion mock router is built.
 */
contract SwapToRepayIntentFacetTest is SetupTest {
    // ── Tokens + parties ──────────────────────────────────────────
    ERC20Mock internal principalAsset;
    ERC20Mock internal collateralAsset;

    address internal borrowerEoa = address(0xB0B);
    address internal lenderEoa = address(0x1ED4E2);

    address internal borrowerVault;

    // ── Loan parameters ───────────────────────────────────────────
    uint256 internal constant LOAN_ID = 1;
    uint256 internal constant LOAN_PRINCIPAL = 1_000 ether;
    uint256 internal constant LOAN_COLLATERAL = 2_000 ether;
    uint256 internal constant LOAN_DURATION_DAYS = 30;
    uint256 internal constant LOAN_INTEREST_BPS = 500;

    // ── Mock Fusion LOP ───────────────────────────────────────────
    MockFusionLOP internal fusionLOP;

    function setUp() public {
        setupHelper();
        vm.warp(100 days);

        // Tokens
        principalAsset = new ERC20Mock("Principal", "PRIN", 18);
        collateralAsset = new ERC20Mock("Collateral", "COLL", 18);

        // Mock Fusion LOP
        fusionLOP = new MockFusionLOP();

        // Vault setup + collateral seed (same pattern as v1
        // SwapToRepayFacetTest)
        borrowerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrowerEoa);
        collateralAsset.mint(borrowerVault, LOAN_COLLATERAL);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(
            borrowerEoa,
            address(collateralAsset),
            LOAN_COLLATERAL
        );

        // Scaffold an Active ERC20-on-ERC20 loan
        _scaffoldLoan(LOAN_ID);

        // v1.1 config — enable surface + bounds (#4572: no token lists).
        IntentConfigFacet(address(diamond)).setIntentSwapToRepayEnabled(true);
        IntentConfigFacet(address(diamond)).setIntentMinCommitHF(1.2e18);
        IntentConfigFacet(address(diamond)).setIntentMinOutputBufferBps(200);
        IntentConfigFacet(address(diamond)).setIntentAuctionSecondsBounds(60, 600);
        IntentConfigFacet(address(diamond)).setIntentCancelGraceSeconds(86_400);
        IntentConfigFacet(address(diamond)).setFusionLimitOrderProtocol(address(fusionLOP));
        // #3431 — the vault code fixes the 1inch order protocol it signs for
        // and approves: bring it to the Diamond's (test convenience).
        LibTestVaultBeacon.sync(address(diamond));
    }

    // ══════════════════════════════════════════════════════════════
    //  Config surface — happy-path reads
    // ══════════════════════════════════════════════════════════════

    /// @notice #5058: the lowest health factor for an order stays within 1.0
    ///         to 2.0; both ends are allowed and zero means the default.
    function test_setIntentMinCommitHF_range() public {
        IntentConfigFacet cfg = IntentConfigFacet(address(diamond));
        cfg.setIntentMinCommitHF(1e18);
        assertEq(cfg.getIntentMinCommitHF(), 1e18);
        cfg.setIntentMinCommitHF(2e18);
        assertEq(cfg.getIntentMinCommitHF(), 2e18);
        bytes32 name = "intentMinCommitHF";
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.ParameterOutOfRange.selector, name, 1e18 - 1, 1e18, 2e18)
        );
        cfg.setIntentMinCommitHF(1e18 - 1);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.ParameterOutOfRange.selector, name, 2e18 + 1, 1e18, 2e18)
        );
        cfg.setIntentMinCommitHF(2e18 + 1);
        cfg.setIntentMinCommitHF(0);
        assertEq(cfg.getIntentMinCommitHF(), 1.2e18);
    }

    function test_Config_MasterSwitchPersisted() public view {
        assertTrue(
            IntentConfigFacet(address(diamond)).getIntentSwapToRepayEnabled(),
            "master switch should be ON after setUp"
        );
    }

    function test_Config_FusionLOPPersisted() public view {
        assertEq(
            IntentConfigFacet(address(diamond)).getFusionLimitOrderProtocol(),
            address(fusionLOP)
        );
    }

    // ══════════════════════════════════════════════════════════════
    //  Commit-side revert coverage
    // ══════════════════════════════════════════════════════════════

    function test_Commit_RevertWhen_MasterSwitchOff() public {
        IntentConfigFacet(address(diamond)).setIntentSwapToRepayEnabled(false);
        SwapToRepayIntentFacet.FusionOrderParams memory params = _validParams();
        vm.prank(borrowerEoa);
        vm.expectRevert(SwapToRepayIntentFacet.IntentSurfaceDisabled.selector);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
    }

    /// @dev #2322 — the preview refuses on the deployment's master switch
    ///      exactly as the commit does, so it never quotes a lot for a
    ///      capability this deployment has turned off.
    function test_Preview_RevertWhen_MasterSwitchOff() public {
        _armHappyCommit(); // prices, so the switch is the only gate left
        (uint256 lot,) = SwapToRepayIntentFacet(address(diamond)).previewSwapToRepayIntentLot(LOAN_ID);
        assertGt(lot, 0, "precondition: the preview quotes while the switch is on");
        IntentConfigFacet(address(diamond)).setIntentSwapToRepayEnabled(false);
        vm.expectRevert(SwapToRepayIntentFacet.IntentSurfaceDisabled.selector);
        SwapToRepayIntentFacet(address(diamond)).previewSwapToRepayIntentLot(LOAN_ID);
    }

    function test_Commit_RevertWhen_DeadlineBeyondAuctionMax() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _validParams();
        params.deadline = uint64(block.timestamp + 6 hours); // > maxAuctionSeconds (600s)
        vm.prank(borrowerEoa);
        vm.expectRevert(
            abi.encodeWithSelector(
                SwapToRepayIntentFacet.IntentOrderFieldsMismatch.selector,
                keccak256("deadline")
            )
        );
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
    }

    function test_Commit_RevertWhen_MakerTraitsMissingHasExtension() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _validParams();
        params.makerTraits = params.makerTraits & ~uint256(1 << 249); // strip HAS_EXTENSION
        vm.prank(borrowerEoa);
        vm.expectRevert(
            abi.encodeWithSelector(
                SwapToRepayIntentFacet.IntentMakerTraitsMismatch.selector,
                keccak256("hasExtension")
            )
        );
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
    }

    function test_Commit_RevertWhen_MakerTraitsUsePermit2Set() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _validParams();
        params.makerTraits = params.makerTraits | uint256(1 << 248); // set USE_PERMIT2
        vm.prank(borrowerEoa);
        vm.expectRevert(
            abi.encodeWithSelector(
                SwapToRepayIntentFacet.IntentMakerTraitsMismatch.selector,
                keccak256("usePermit2")
            )
        );
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
    }

    function test_Commit_RevertWhen_MakerTraitsAllowPartialFills() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _validParams();
        // Clear NO_PARTIAL_FILLS bit ⇒ partial fills now allowed.
        params.makerTraits = params.makerTraits & ~uint256(1 << 255);
        vm.prank(borrowerEoa);
        vm.expectRevert(
            abi.encodeWithSelector(
                SwapToRepayIntentFacet.IntentMakerTraitsMismatch.selector,
                keccak256("allowPartialFills")
            )
        );
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
    }

    function test_Commit_RevertWhen_SaltExtensionBindingMismatch() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _validParams();
        params.salt = 0xDEADBEEF; // breaks the low-160 extensionHash binding
        vm.prank(borrowerEoa);
        vm.expectRevert(
            abi.encodeWithSelector(
                SwapToRepayIntentFacet.IntentOrderFieldsMismatch.selector,
                keccak256("salt-extension-binding")
            )
        );
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
    }

    // ══════════════════════════════════════════════════════════════
    //  ERC-1271 binding — pure read
    // ══════════════════════════════════════════════════════════════

    function test_IsValidSignature_ReturnsInvalidForUnregisteredHash() public view {
        // T-087 Sub 3.B — the 1inch hooks moved to IntentDispatchFacet;
        // an unregistered orderHash has no stamped kind so the
        // dispatcher returns 0xffffffff.
        bytes4 ret = IntentDispatchFacet(address(diamond))
            .isValidSignature(bytes32(uint256(0xDEAD)), bytes(""));
        assertEq(ret, bytes4(0xffffffff), "unregistered orderHash should be invalid");
    }

    // ══════════════════════════════════════════════════════════════
    //  Read-back projection — no commit ⇒ IntentNoCommit
    // ══════════════════════════════════════════════════════════════

    function test_GetIntentCommit_RevertWhen_NoLiveCommit() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                SwapToRepayIntentFacet.IntentNoCommit.selector,
                LOAN_ID
            )
        );
        SwapToRepayIntentFacet(address(diamond)).getIntentCommit(LOAN_ID);
    }

    // ══════════════════════════════════════════════════════════════
    //  Force-cancel surface — onlyDiamondInternal guard
    // ══════════════════════════════════════════════════════════════

    function test_ForceCancelIntentFor_RevertWhen_DirectCall() public {
        // External callers (anyone except the diamond itself) must
        // be rejected — the force-cancel surface is for cross-facet
        // calls from the forced close-outs, whatever reason is named.
        vm.expectRevert(SwapToRepayIntentFacet.OnlyDiamondInternal.selector);
        SwapToRepayIntentFacet(address(diamond)).forceCancelIntentFor(
            LOAN_ID, SwapToRepayIntentFacet.ForceCancelReason.HFBelowLiquidationThreshold
        );
        vm.expectRevert(SwapToRepayIntentFacet.OnlyDiamondInternal.selector);
        SwapToRepayIntentFacet(address(diamond)).forceCancelIntentFor(
            LOAN_ID, SwapToRepayIntentFacet.ForceCancelReason.TimeDefaultDue
        );
        vm.expectRevert(SwapToRepayIntentFacet.OnlyDiamondInternal.selector);
        SwapToRepayIntentFacet(address(diamond)).forceCancelIntentFor(
            LOAN_ID, SwapToRepayIntentFacet.ForceCancelReason.PeriodicShortfallDue
        );
    }

    /// @dev A loan with an open limit order is a leg of a match only where
    ///      the match would cancel that order first.
    function test_matchLeg_openOrder_onlyWhereTheMatchCancelsIt() public {
        vm.prank(owner);
        ConfigFacet(address(diamond)).setInternalMatchEnabled(true);
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector, LOAN_ID), abi.encode(uint256(9_900)));

        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, LOAN_ID));
        RiskMatchLiquidationFacet(address(diamond)).requireInternalMatchLeg(LOAN_ID);

        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, LOAN_ID), abi.encode(uint256(0.9e18))
        );
        RiskMatchLiquidationFacet(address(diamond)).requireInternalMatchLeg(LOAN_ID);
    }

    /// @dev #2732 — puts the scaffold loan on a Monthly cadence over 60
    ///      days with periodic interest switched on, commits a live intent
    ///      while the loan is healthy, and returns the moment the first
    ///      period's settlement grace ends (well before maturity).
    function _commitOnCadence() internal returns (uint256 settleFrom) {
        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(true);
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(LOAN_ID);
        loan.durationDays = 60;
        loan.periodicInterestCadence = LibVaipakam.PeriodicInterestCadence.Monthly;
        loan.lastPeriodicInterestSettledAt = loan.startTime;
        TestMutatorFacet(address(diamond)).setLoan(LOAN_ID, loan);
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
        (, , settleFrom, , , , ) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(LOAN_ID);
        assertLt(settleFrom, uint256(loan.startTime) + 60 days, "precondition: the period's grace ends in term");
    }

    /// @dev #2732 — a missed periodic payment past its grace cancels a live
    ///      intent on its OWN trigger, while the loan is healthy: the HF gate
    ///      the periodic sale used to borrow would have refused, letting the
    ///      borrower hold the sale off indefinitely. Kills: routing the
    ///      periodic sale through the HF-only cancel.
    function test_ForceCancelIntentFor_PeriodicShortfallDue_CancelsAHealthyLoansIntent() public {
        uint256 settleFrom = _commitOnCadence();
        vm.warp(settleFrom);
        assertGe(RiskFacet(address(diamond)).calculateHealthFactor(LOAN_ID), 1.2e18, "precondition: healthy");

        vm.recordLogs();
        vm.prank(address(diamond));
        SwapToRepayIntentFacet(address(diamond)).forceCancelIntentFor(
            LOAN_ID, SwapToRepayIntentFacet.ForceCancelReason.PeriodicShortfallDue
        );
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == SwapToRepayIntentFacet.SwapToRepayIntentForceCancelled.selector) {
                (SwapToRepayIntentFacet.ForceCancelReason reason) =
                    abi.decode(logs[i].data, (SwapToRepayIntentFacet.ForceCancelReason));
                assertEq(uint8(reason), uint8(SwapToRepayIntentFacet.ForceCancelReason.PeriodicShortfallDue));
                seen = true;
            }
        }
        assertTrue(seen, "the cancel names the periodic trigger");
        vm.expectRevert(abi.encodeWithSelector(SwapToRepayIntentFacet.IntentNoCommit.selector, LOAN_ID));
        SwapToRepayIntentFacet(address(diamond)).getIntentCommit(LOAN_ID);
    }

    /// @dev #2732 — before the period's grace ends there is no shortfall to
    ///      sell for, so the borrower keeps the intent window.
    function test_ForceCancelIntentFor_PeriodicShortfallDue_RevertsBeforeGrace() public {
        uint256 settleFrom = _commitOnCadence();
        vm.warp(settleFrom - 1);
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, LOAN_ID));
        SwapToRepayIntentFacet(address(diamond)).forceCancelIntentFor(
            LOAN_ID, SwapToRepayIntentFacet.ForceCancelReason.PeriodicShortfallDue
        );
    }

    /// @dev #2732 — the facet checks the trigger the caller names, never
    ///      another one: with the periodic shortfall due but the loan
    ///      healthy and in term, neither the HF reason nor the time-default
    ///      reason may cancel the intent.
    function test_ForceCancelIntentFor_ChecksTheNamedTriggerOnly() public {
        uint256 settleFrom = _commitOnCadence();
        vm.warp(settleFrom);
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, LOAN_ID));
        SwapToRepayIntentFacet(address(diamond)).forceCancelIntentFor(
            LOAN_ID, SwapToRepayIntentFacet.ForceCancelReason.HFBelowLiquidationThreshold
        );
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, LOAN_ID));
        SwapToRepayIntentFacet(address(diamond)).forceCancelIntentFor(
            LOAN_ID, SwapToRepayIntentFacet.ForceCancelReason.TimeDefaultDue
        );
    }

    // ══════════════════════════════════════════════════════════════
    //  Setup helper (mirrors v1 SwapToRepayFacetTest pattern)
    // ══════════════════════════════════════════════════════════════

    // ══════════════════════════════════════════════════════════════
    //  #2322 — the auction lot is sized to what the order asks; the rest
    //  of the collateral stays in the vault, pledged
    // ══════════════════════════════════════════════════════════════

    /// @dev Everything a successful commit needs beyond `setUp`: 1:1 oracle
    ///      prices (8-decimal feeds), a healthy HF, the loan's collateral
    ///      lien as loan initiation would have written it, and params
    ///      carrying the canonical extension the commit gate requires.
    function _armHappyCommit()
        internal
        returns (SwapToRepayIntentFacet.FusionOrderParams memory params)
    {
        vm.mockCall(LibTestPriceGuard.guardOf(address(diamond)), abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, address(principalAsset)), abi.encode(uint256(1e8), uint8(8)));
        vm.mockCall(LibTestPriceGuard.guardOf(address(diamond)), abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, address(collateralAsset)), abi.encode(uint256(1e8), uint8(8)));
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, LOAN_ID), abi.encode(uint256(2e18)));
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(
            LOAN_ID, borrowerEoa, address(collateralAsset), 0, LOAN_COLLATERAL, LibVaipakam.AssetType.ERC20
        );
        params = _validParams();
        params.extension = SwapToRepayIntentFacet(address(diamond)).canonicalExtension();
        params.salt = uint256(uint160(uint256(keccak256(params.extension))));
    }

    function _lien() internal view returns (uint256 amount) {
        (amount, ) = TestMutatorFacet(address(diamond)).getLoanCollateralLienAmount(LOAN_ID);
    }

    /// @dev The worst-case (slippage-capped) value of `amount` collateral at
    ///      the 1:1 test oracle — restated, not read from the code under test.
    function _floorAtParity(uint256 amount) internal view returns (uint256) {
        return (amount * (10_000 - ConfigFacet(address(diamond)).getMaxSwapToRepaySlippageBps())) / 10_000;
    }

    /// @dev The commit puts up only the lot the DEBT needs — the least
    ///      collateral whose slippage-capped oracle value covers the commit's
    ///      minimum output (the debt floor plus the auction buffer) — not the
    ///      loan's whole collateral. The rest never leaves the vault and stays
    ///      liened for the whole auction.
    function test_Commit_SizesTheLotToTheDebt() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        (uint256 lot, uint256 minTaker) = SwapToRepayIntentFacet(address(diamond)).previewSwapToRepayIntentLot(LOAN_ID);

        assertGe(_floorAtParity(lot), minTaker, "the lot covers the debt floor at the worst case");
        assertLt(_floorAtParity(lot - 1), minTaker, "and no more than the debt needs");
        assertLt(lot, LOAN_COLLATERAL, "the lot is not the whole collateral");
        assertGt(params.takerAmount, minTaker, "the fixture asks more than the minimum");

        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);

        assertEq(SwapToRepayIntentFacet(address(diamond)).getIntentCommit(LOAN_ID).makerAmount, lot, "the order carries the lot");
        // #1566 slice 3 — the commit moves nothing: the lot leaves the vault only
        // inside its own fill.
        assertEq(collateralAsset.balanceOf(address(diamond)), 0, "nothing rests in the Diamond");
        assertEq(collateralAsset.balanceOf(borrowerVault), LOAN_COLLATERAL, "the whole collateral stays in the vault");
        assertEq(_lien(), LOAN_COLLATERAL, "and all of it stays pledged");
    }

    /// @dev The borrower sets the PRICE with `takerAmount`; the lot does not
    ///      move with it. Two identical loans committed at the minimum and at
    ///      a higher ask put up the same lot — so asking more prices it higher
    ///      rather than selling more collateral.
    function test_Commit_TakerAmountSetsThePriceNotTheLot() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        (uint256 lot, uint256 minTaker) = SwapToRepayIntentFacet(address(diamond)).previewSwapToRepayIntentLot(LOAN_ID);
        params.takerAmount = minTaker * 3 / 2;
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
        assertEq(SwapToRepayIntentFacet(address(diamond)).getIntentCommit(LOAN_ID).makerAmount, lot, "a higher ask does not enlarge the lot");
        assertEq(SwapToRepayIntentFacet(address(diamond)).getIntentCommit(LOAN_ID).takerAmount, minTaker * 3 / 2, "it prices it higher");
    }

    /// @dev A fill closes the loan; what the order raised above the debt is
    ///      the borrower's surplus principal, and the borrower's collateral
    ///      claim — the part the commit never took — stays in the vault,
    ///      liened for exactly the claim (not the claim on top of the part
    ///      that was never unliened).
    function test_Fill_LeavesTheUntakenCollateralClaimableAndLienedExactlyOnce() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        vm.recordLogs();
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
        bytes32 orderHash = _committedOrderHash();
        uint256 lot = SwapToRepayIntentFacet(address(diamond)).getIntentCommit(LOAN_ID).makerAmount;
        uint256 eoaBefore = principalAsset.balanceOf(borrowerEoa);
        uint256 payoff = RepayFacet(address(diamond)).calculateRepaymentAmount(LOAN_ID);

        // #1566 slice 3 — the whole fill in ONE call, as the pinned LOP runs it
        // (LibOneTxSwapFill): the pre-hook takes the fill lock and records the
        // lot leaving the vault, the LOP moves it from the vault (the order's
        // maker, S3e) to the taker and the taker's principal in, and the
        // post-hook releases the lock and settles. Two separate top-level
        // calls cannot carry the lock between the hooks.
        principalAsset.mint(address(fusionLOP), params.takerAmount);
        LibOneTxSwapFill.fill(
            address(fusionLOP), address(diamond), borrowerVault, orderHash, address(collateralAsset), lot,
            address(0xF111), address(principalAsset), params.takerAmount
        );

        assertEq(uint256(LoanFacet(address(diamond)).getLoanDetails(LOAN_ID).status), uint256(LibVaipakam.LoanStatus.Repaid), "the fill closes the loan");
        // #3629 — the ask above the debt is the borrower's surplus, held for the
        // borrower position on its surplus row (in the borrower's vault) for the
        // borrower claim; no wallet is paid by the fill.
        assertEq(principalAsset.balanceOf(borrowerEoa), eoaBefore, "the fill pays no wallet");
        (, uint256 surplusAmt, bool surplusClaimed) = ClaimViewFacet(address(diamond)).getBorrowerSurplusClaim(LOAN_ID);
        assertEq(surplusAmt, params.takerAmount - payoff, "the ask above the debt is the borrower's surplus, held for the claim");
        assertFalse(surplusClaimed, "and not yet claimed");
        (, uint256 claimAmt, , , , , , ) = ClaimViewFacet(address(diamond)).getClaimable(LOAN_ID, false);
        assertEq(claimAmt, LOAN_COLLATERAL - lot, "the borrower can claim every unit the fill did not take");
        assertEq(collateralAsset.balanceOf(borrowerVault), LOAN_COLLATERAL - lot, "and it is all in the vault");
        assertEq(_lien(), LOAN_COLLATERAL - lot, "liened exactly once, for exactly the claim");
        assertEq(uint256(_borrowerLock()), uint256(LibPositionNFT.RouteReason.None), "the fill releases the position lock");
    }

    /// @dev #3396 second treasury-legs ruling — a filled intent's treasury
    ///      share, refused by the treasury, waits in the stored borrower's
    ///      vault; the fill still closes the loan.
    function test_Fill_TreasuryRefuses_ShareParksInBorrowerVault() public {
        vm.warp(block.timestamp + 10 days);
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        vm.recordLogs();
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
        bytes32 orderHash = _committedOrderHash();
        uint256 lot = SwapToRepayIntentFacet(address(diamond)).getIntentCommit(LOAN_ID).makerAmount;
        principalAsset.mint(address(fusionLOP), params.takerAmount);
        RefuseTreasury.refuse(address(diamond));
        LibOneTxSwapFill.fill(
            address(fusionLOP), address(diamond), borrowerVault, orderHash, address(collateralAsset), lot,
            address(0xF111), address(principalAsset), params.takerAmount
        );
        vm.clearMockedCalls();
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN_ID);
        assertEq(uint256(l.status), uint256(LibVaipakam.LoanStatus.Repaid), "the fill closes the loan");
        assertGt(RefuseTreasury.parked(address(diamond), l.borrower, address(principalAsset)), 0, "the treasury share parked");
    }

    function _borrowerLock() internal view returns (LibPositionNFT.RouteReason) {
        return VaipakamNFTFacet(address(diamond)).positionRoute(LOAN_ID * 2);
    }

    /// @dev Rewrite the borrower position's stored lock reason in place. The
    ///      `locks` mapping's slot is found by scanning the ERC-7201 namespace
    ///      for the entry currently holding the live reason (asserted unique),
    ///      so the helper does not hard-code the struct's field offset.
    function _overwriteBorrowerLock(LibPositionNFT.RouteReason to) internal {
        bytes32 base = 0xffc14e8dfa13b7ea215d815404bdf757f7212df791bac9ce070c8e8dcd574f00;
        uint256 current = uint256(_borrowerLock());
        require(current != 0, "helper needs a live lock to locate the slot");
        bytes32 found;
        uint256 hits;
        for (uint256 i; i < 64; ++i) {
            bytes32 slot = keccak256(abi.encode(LOAN_ID * 2, uint256(base) + i));
            if (uint256(vm.load(address(diamond), slot)) == current) { found = slot; ++hits; }
        }
        require(hits == 1, "lock slot not uniquely located");
        vm.store(address(diamond), found, bytes32(uint256(to)));
        assertEq(uint256(_borrowerLock()), uint256(to), "lock rewritten");
    }

    /// @dev Codex #2341 r11 — a commit made before the intent flow took its
    ///      own lock can still be live across an in-place facet refresh, and it
    ///      could coexist with another flow's lock (a prepay listing's). Its
    ///      teardown must leave that lock alone. Modelled by rewriting the
    ///      commit's lock to `PrepayCollateralListing`, as if another flow held
    ///      the position when the pre-lock commit was made.
    function test_Cancel_PreLockCommit_LeavesAnotherFlowsLockInPlace() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
        _overwriteBorrowerLock(LibPositionNFT.RouteReason.PrepayCollateralListing);

        vm.warp(params.deadline + 1);
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).cancelSwapToRepayIntent(LOAN_ID);
        assertEq(uint256(_borrowerLock()), uint256(LibPositionNFT.RouteReason.PrepayCollateralListing), "the listing keeps its lock");
    }

    /// @dev #3205 — a commit whose route another flow now holds is dead and
    ///      can never fill. (Before #3205 this cohort was a pre-lock commit
    ///      carried across an in-place refresh and its fill was tolerated; #3205
    ///      reaches a chain only by fresh deploy, and every commit opens its
    ///      route, so a route that is not the commit's means the position moved
    ///      and another flow replaced the dead route — the fill must refuse,
    ///      or the old holder's order would sell the new holder's collateral.)
    function test_Fill_RefusedWhenAnotherFlowHoldsTheRoute() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        vm.recordLogs();
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
        bytes32 orderHash = _committedOrderHash();
        uint256 lot = SwapToRepayIntentFacet(address(diamond)).getIntentCommit(LOAN_ID).makerAmount;
        _overwriteBorrowerLock(LibPositionNFT.RouteReason.PrepayCollateralListing);

        principalAsset.mint(address(fusionLOP), params.takerAmount);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibPositionNFT.RouteNotOpen.selector,
                LOAN_ID * 2,
                LibPositionNFT.RouteReason.SwapToRepayIntent,
                LibPositionNFT.RouteReason.PrepayCollateralListing
            )
        );
        LibOneTxSwapFill.fill(
            address(fusionLOP), address(diamond), borrowerVault, orderHash, address(collateralAsset), lot,
            address(0xF111), address(principalAsset), params.takerAmount
        );

        assertEq(uint256(LoanFacet(address(diamond)).getLoanDetails(LOAN_ID).status), uint256(LibVaipakam.LoanStatus.Active), "the loan is untouched");
        assertEq(uint256(_borrowerLock()), uint256(LibPositionNFT.RouteReason.PrepayCollateralListing), "the listing keeps its lock");
    }

    /// @dev The borrower position is locked for the life of the commit, so the
    ///      holder the commit consolidated to — whose vault keeps the untaken
    ///      remainder, liened — cannot change before settlement. A cancel
    ///      releases it.
    function test_Commit_LocksTheBorrowerPositionUntilCancel() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        assertEq(uint256(_borrowerLock()), uint256(LibPositionNFT.RouteReason.None), "precondition: unlocked");
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
        assertEq(uint256(_borrowerLock()), uint256(LibPositionNFT.RouteReason.SwapToRepayIntent), "locked for the auction");

        vm.warp(params.deadline + 1);
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).cancelSwapToRepayIntent(LOAN_ID);
        assertEq(uint256(_borrowerLock()), uint256(LibPositionNFT.RouteReason.None), "released on cancel");
    }

    /// @dev #3779 — every wallet repayment, the interest-only payment
    ///      included, is refused while a swap order commit is live: the
    ///      commit sized its lot to the debt it read.
    function test_WalletRepaymentsRefusedWhileCommitted() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
        vm.startPrank(borrowerEoa);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, LOAN_ID));
        RepayPeriodicFacet(address(diamond)).payInterest(LOAN_ID, 1 ether);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, LOAN_ID));
        RepayFacet(address(diamond)).repayPartial(LOAN_ID, 1 ether);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, LOAN_ID));
        RepayFacet(address(diamond)).repayLoan(LOAN_ID);
        vm.stopPrank();
    }

    /// @dev Codex #2341 r3 — with coarse collateral the smallest lot that
    ///      covers the debt can be worth far more than the debt. Here one unit
    ///      of a 0-decimal, $2,000 collateral is the least lot covering a
    ///      ~$1,020 debt floor, and its own worst-case value is $1,940: the
    ///      commit must refuse an ask at the debt floor (which would sell that
    ///      unit ~$920 below the cap's worst case) and accept the lot's floor.
    function test_Commit_CoarseLot_MinimumAskIsTheLotsOwnFloor() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        // Re-seat the loan on a 0-decimal collateral priced at $2,000, two units.
        ERC20Mock coarse = new ERC20Mock("Coarse", "CRS", 0);
        coarse.mint(borrowerVault, 2);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(borrowerEoa, address(coarse), 2);
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN_ID);
        l.collateralAsset = address(coarse);
        l.collateralAmount = 2;
        TestMutatorFacet(address(diamond)).setLoan(LOAN_ID, l);
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(LOAN_ID, borrowerEoa, address(coarse), 0, 2, LibVaipakam.AssetType.ERC20);
        vm.mockCall(LibTestPriceGuard.guardOf(address(diamond)), abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, address(coarse)), abi.encode(uint256(2_000e8), uint8(8)));

        (uint256 lot, uint256 minTaker) = SwapToRepayIntentFacet(address(diamond)).previewSwapToRepayIntentLot(LOAN_ID);
        assertEq(lot, 1, "one unit is the least lot that covers the debt");
        uint256 unitFloor = _floorAtParity(2_000e18);
        assertEq(minTaker, unitFloor, "the minimum ask is that unit's worst-case value, not the debt floor");

        params.takerAmount = 1_100e18; // above the debt floor, below the unit's floor
        vm.prank(borrowerEoa);
        vm.expectRevert(abi.encodeWithSelector(SwapToRepayIntentFacet.IntentMinOutputBelowFloor.selector, uint256(1_100e18), unitFloor));
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);

        params.takerAmount = unitFloor;
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
        assertEq(SwapToRepayIntentFacet(address(diamond)).getIntentCommit(LOAN_ID).makerAmount, 1, "the one-unit lot is committed at its floor");
    }

    /// @dev A cancel leaves the whole collateral in the vault and pledged — the
    ///      loan is exactly as it was before the commit (#1566 slice 3: the
    ///      commit never moved the lot, so the cancel has nothing to return).
    function test_Cancel_RestoresTheWholeCollateralAndLien() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
        vm.warp(params.deadline + 1);
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).cancelSwapToRepayIntent(LOAN_ID);

        assertEq(collateralAsset.balanceOf(borrowerVault), LOAN_COLLATERAL, "the whole collateral is back in the vault");
        assertEq(_lien(), LOAN_COLLATERAL, "and the whole of it is pledged again");
        assertEq(collateralAsset.balanceOf(address(diamond)), 0, "nothing left in custody");
    }

    /// @dev #3336 — once the borrower position moves, the committed order can
    ///      never fill, so anyone may cancel it at once, before its deadline.
    ///      Before the move a stranger must wait for the deadline and its
    ///      cancel grace. The cancel moves nothing to the cleaner and leaves
    ///      nothing in the Diamond; the collateral stays pledged to the loan.
    function test_CancelExpired_MovedPosition_AnyoneCancelsAtOnce() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
        address cleaner = makeAddr("intentCleaner");

        vm.prank(cleaner);
        vm.expectRevert(SwapToRepayIntentFacet.IntentNotPastCancelGrace.selector);
        SwapToRepayIntentFacet(address(diamond)).cancelExpiredIntent(LOAN_ID);

        LibTestPositionNFT.move(address(diamond), LOAN_ID * 2, makeAddr("intentNewHolder"));
        assertLt(block.timestamp, params.deadline, "still before the order's deadline");

        vm.prank(cleaner);
        SwapToRepayIntentFacet(address(diamond)).cancelExpiredIntent(LOAN_ID);

        vm.expectRevert(abi.encodeWithSelector(SwapToRepayIntentFacet.IntentNoCommit.selector, LOAN_ID));
        SwapToRepayIntentFacet(address(diamond)).getIntentCommit(LOAN_ID); // the commit is gone
        assertEq(collateralAsset.balanceOf(cleaner), 0, "the cleaner receives nothing");
        assertEq(collateralAsset.balanceOf(address(diamond)), 0, "nothing left in custody");
        assertEq(_lien(), LOAN_COLLATERAL, "the whole collateral is still pledged to the loan");
    }

    /// @dev When even the whole collateral, at the slippage floor, cannot
    ///      cover the debt floor, no lot can back a repayment: refused before
    ///      anything moves.
    function test_Commit_RevertWhen_WholeCollateralCannotCoverTheDebtFloor() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        // Collateral repriced to $0.50: 2,000 collateral is worth 970 at the
        // 3% floor, below the ~1,020 debt floor plus buffer.
        vm.mockCall(LibTestPriceGuard.guardOf(address(diamond)), abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, address(collateralAsset)), abi.encode(uint256(0.5e8), uint8(8)));
        vm.prank(borrowerEoa);
        vm.expectPartialRevert(SwapToRepayIntentFacet.IntentCollateralCannotCoverDebtFloor.selector);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
    }

    /// @dev A match cancels a named loan's open order when the loan is past
    ///      its grace end, whatever its health: the same clock and the same
    ///      reason as the time-based default. Before the grace end a healthy
    ///      loan's order stands and the match is refused.
    function test_match_cancelsTheOrderOfAnOverdueLoan() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        address borrower2 = makeAddr("borrower2");
        address vault2 = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower2);
        principalAsset.mint(vault2, 3 * LOAN_PRINCIPAL);
        LibVaipakam.Loan memory a = LoanFacet(address(diamond)).getLoanDetails(LOAN_ID);
        // The match pays both lenders into the vault they already have.
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(a.lender);
        a.id = LOAN_ID;
        a.liquidationLtvBpsAtInit = 8_500;
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(LOAN_ID, a);
        a.id = 2;
        a.borrower = borrower2;
        a.principalAsset = address(collateralAsset);
        a.collateralAsset = address(principalAsset);
        a.principal = 2 * LOAN_PRINCIPAL;
        a.collateralAmount = 3 * LOAN_PRINCIPAL;
        a.lenderTokenId = 203;
        a.borrowerTokenId = 204;
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(2, a);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(
            borrower2, address(principalAsset), 3 * LOAN_PRINCIPAL
        );
        LibTestPositionNFT.mockHolder(address(diamond), 203, a.lender);
        LibTestPositionNFT.mockHolder(address(diamond), 204, borrower2);
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector, 1), abi.encode(uint256(5_000)));
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector, 2), abi.encode(uint256(9_000)));
        ConfigFacet(address(diamond)).setInternalMatchEnabled(true);

        vm.recordLogs();
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
        bytes32 orderHash = _committedOrderHash();

        (,,, uint256 graceEnd) = LoanClockFacet(address(diamond)).getLoanDeadlines(LOAN_ID);
        vm.warp(graceEnd);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, LOAN_ID));
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_ID, 2, 0);

        vm.warp(graceEnd + 1);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit SwapToRepayIntentFacet.SwapToRepayIntentForceCancelled(
            LOAN_ID, orderHash, SwapToRepayIntentFacet.ForceCancelReason.TimeDefaultDue, address(diamond)
        );
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_ID, 2, 0);
        vm.expectRevert(abi.encodeWithSelector(SwapToRepayIntentFacet.IntentNoCommit.selector, LOAN_ID));
        SwapToRepayIntentFacet(address(diamond)).getIntentCommit(LOAN_ID);
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(LOAN_ID).status),
            uint8(LibVaipakam.LoanStatus.InternalMatched),
            "and the loan is matched"
        );
    }

    // ══════════════════════════════════════════════════════════════
    //  Nonce uniqueness is per maker, as 1inch keys it (2026-11-11 review)
    // ══════════════════════════════════════════════════════════════

    /// @dev A second borrower with its own vault and an Active loan
    ///      `loanId`, armed for a commit like `_armHappyCommit` arms loan 1.
    function _armSecondBorrower(uint256 loanId, address eoa) internal {
        address vault2 = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(eoa);
        collateralAsset.mint(vault2, LOAN_COLLATERAL);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(
            eoa, address(collateralAsset), LOAN_COLLATERAL
        );
        // Minted a day back, as {_scaffoldLoan} does: the side is past its wait.
        uint256 nowTs = vm.getBlockTimestamp();
        vm.warp(nowTs - 1 days);
        TestMutatorFacet(address(diamond)).mintNFTRaw(lenderEoa, loanId * 2 - 1);
        TestMutatorFacet(address(diamond)).mintNFTRaw(eoa, loanId * 2);
        vm.warp(nowTs);
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(LOAN_ID);
        loan.id = loanId;
        loan.borrower = eoa;
        loan.lenderTokenId = uint128(loanId * 2 - 1);
        loan.borrowerTokenId = uint128(loanId * 2);
        TestMutatorFacet(address(diamond)).setLoan(loanId, loan);
        TestMutatorFacet(address(diamond)).setLoanCollateralLienRaw(
            loanId, eoa, address(collateralAsset), 0, LOAN_COLLATERAL, LibVaipakam.AssetType.ERC20
        );
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId), abi.encode(uint256(2e18)));
    }

    /// @dev Two borrowers' orders have different makers (each borrower's
    ///      vault), so 1inch puts them in different bit-slots: the same
    ///      nonce must not refuse the second borrower's commit.
    function test_Commit_SameNonceDifferentMakers_BothCommit() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        address borrower2 = makeAddr("secondBorrower");
        _armSecondBorrower(2, borrower2);

        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
        vm.prank(borrower2);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(2, params);

        assertEq(SwapToRepayIntentFacet(address(diamond)).getIntentCommit(LOAN_ID).maker, borrowerVault, "first order's maker is the first vault");
        assertEq(
            SwapToRepayIntentFacet(address(diamond)).getIntentCommit(2).maker,
            VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower2),
            "second order's maker is the second vault"
        );
    }

    /// @dev One maker reusing a nonce is still refused (its two orders would
    ///      share a bit-slot), even after the first order is cancelled; a
    ///      fresh nonce commits.
    function test_Commit_SameMakerReusedNonce_Refused() public {
        SwapToRepayIntentFacet.FusionOrderParams memory params = _armHappyCommit();
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
        vm.warp(params.deadline + 1);
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).cancelSwapToRepayIntent(LOAN_ID);

        params = _armHappyCommit(); // fresh deadline, same nonce (0)
        vm.prank(borrowerEoa);
        vm.expectRevert(
            abi.encodeWithSelector(
                SwapToRepayIntentFacet.IntentMakerTraitsMismatch.selector,
                keccak256("makerTraits-nonce-reused")
            )
        );
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);

        params.makerTraits |= (uint256(1) << 120); // nonce 1
        vm.prank(borrowerEoa);
        SwapToRepayIntentFacet(address(diamond)).commitSwapToRepayIntent(LOAN_ID, params);
    }

    /// @dev The committed order's hash, read from the commit event
    ///      (`topics[2]` — `orderHash` is the second indexed parameter). Requires `vm.recordLogs()` before
    ///      the commit.
    function _committedOrderHash() internal returns (bytes32) {
        bytes32 sig = SwapToRepayIntentFacet.SwapToRepayIntentCommitted.selector;
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length > 1 && logs[i].topics[0] == sig) return logs[i].topics[2];
        }
        revert("no SwapToRepayIntentCommitted event");
    }

    function _scaffoldLoan(uint256 loanId) internal {
        // #4211: minted a day back, so the borrower side has been held past
        // the holder-step wait when the fill draws the lot.
        uint256 nowTs = vm.getBlockTimestamp();
        vm.warp(nowTs - 1 days);
        TestMutatorFacet(address(diamond)).mintNFTRaw(
            lenderEoa, /* tokenId */ loanId * 2 - 1
        );
        TestMutatorFacet(address(diamond)).mintNFTRaw(
            borrowerEoa, /* tokenId */ loanId * 2
        );
        vm.warp(nowTs);

        LibVaipakam.Loan memory loan;
        loan.id = loanId;
        loan.treasuryFeeBps = 200;
        loan.principal = LOAN_PRINCIPAL;
        loan.principalAsset = address(principalAsset);
        loan.collateralAmount = LOAN_COLLATERAL;
        loan.collateralAsset = address(collateralAsset);
        loan.lender = lenderEoa;
        loan.borrower = borrowerEoa;
        loan.startTime = uint64(block.timestamp - 1 days);
        loan.durationDays = uint16(LOAN_DURATION_DAYS);
        loan.interestRateBps = uint16(LOAN_INTEREST_BPS);
        loan.lenderTokenId = uint128(loanId * 2 - 1);
        loan.borrowerTokenId = uint128(loanId * 2);
        loan.status = LibVaipakam.LoanStatus.Active;
        loan.assetType = LibVaipakam.AssetType.ERC20;
        loan.collateralAssetType = LibVaipakam.AssetType.ERC20;
        loan.principalLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        loan.collateralLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        TestMutatorFacet(address(diamond)).setLoan(loanId, loan);
    }

    /// @dev Builds a `FusionOrderParams` that passes every field +
    ///      bit check the facet enforces at commit. Tests mutate
    ///      individual fields to exercise specific reverts.
    function _validParams()
        internal
        view
        returns (SwapToRepayIntentFacet.FusionOrderParams memory params)
    {
        uint64 deadline = uint64(block.timestamp + 300);
        bytes memory extension = abi.encodePacked(address(diamond));
        bytes32 extHash = keccak256(extension);
        uint256 salt = uint256(uint160(uint256(extHash)));
        uint256 mt = (1 << 249)   // HAS_EXTENSION
            | (1 << 252)          // PRE_INTERACTION_CALL
            | (1 << 251)          // POST_INTERACTION_CALL
            | (1 << 255);         // NO_PARTIAL_FILLS
        mt |= (uint256(deadline) << 80); // expiration sub-field

        uint256 takerAmount = (LOAN_PRINCIPAL * 12_000) / 10_000;

        params = SwapToRepayIntentFacet.FusionOrderParams({
            takerAmount: takerAmount,
            deadline: deadline,
            salt: salt,
            makerTraits: mt,
            extension: extension
        });
    }
}

// ══════════════════════════════════════════════════════════════════
//  Minimal Fusion LOP mock — answers the calls the facet makes
//  during commit + cancel paths
// ══════════════════════════════════════════════════════════════════

contract MockFusionLOP is MockEip712Lop {
    // #2449 -- a declared domain (ERC-5267), as the Diamond reads it.
    function _lopName() internal pure override returns (string memory) { return "MockFusionLOP"; }
    function _lopVersion() internal pure override returns (string memory) { return "1"; }
    /// @dev Like the deployed v4 LOP (inside the Aggregation Router v6): no `DOMAIN_SEPARATOR()`, so a
    ///      commit that went back to that getter fails this suite (#2449).
    function DOMAIN_SEPARATOR() public pure override returns (bytes32) {
        revert("MockFusionLOP: no DOMAIN_SEPARATOR(), as deployed");
    }

    /// @dev #1566 slice 3 — the teardown's already-filled check reads the
    ///      order's nonce bit. Never filled here.
    function bitInvalidatorForOrder(
        address /* maker */, uint256 /* slot */
    ) external pure returns (uint256) {
        return 0;
    }

    function rawRemainingInvalidatorForOrder(
        address /* maker */, bytes32 /* orderHash */
    ) external pure returns (uint256) {
        return 0; // never-filled
    }

    // #1566 S3e -- no `cancelOrder`: the order's maker is the borrower's vault, so the teardown
    // withdraws the vault's signature and allowance instead of cancelling at the LOP (which only the
    // maker could). A teardown that still called it would fail every cancel in this suite.
}
