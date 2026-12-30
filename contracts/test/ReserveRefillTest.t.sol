// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {Vm} from "forge-std/Vm.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibStandingInstructions} from "../src/libraries/LibStandingInstructions.sol";
import {LibBorrowing} from "../src/libraries/LibBorrowing.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {StandingInstructionPlanFacet as Plan} from "../src/facets/StandingInstructionPlanFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {SharedTopUpFacet} from "../src/facets/SharedTopUpFacet.sol";
import {ReserveRefillFacet} from "../src/facets/ReserveRefillFacet.sol";
import {PriceRecordFacet} from "../src/facets/PriceRecordFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibVaultCommitmentTypes} from "../src/vault/LibVaultCommitmentTypes.sol";
import {LibVaultLienTypes} from "../src/vault/LibVaultLienTypes.sol";
import {LibVaultLedger} from "../src/libraries/LibVaultLedger.sol";
import {LibVaultLienRows} from "../src/vault/LibVaultLienRows.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";

/// @title ReserveRefillTest
/// @notice #4534 step 3b — the owner's refill rule on a borrowing's
///         collateral reserve (VLT-168): the walk refills the reserve from
///         the owner's free vault balance first, sized to what the reserve
///         lacks for the loans below the rule's trigger and never past the
///         rule's limits, then the reserve's one pass applies it; a refill
///         that is due and cannot run says why; the shared draw waits while
///         a refill is due (VLT-167).
contract ReserveRefillTest is SetupTest {
    uint256 internal constant WEAK = 1;
    uint256 internal constant STRONG = 2;
    uint8 internal constant COLLATERAL = 1;
    uint64 internal constant TRIGGER = 1.3e18;
    uint64 internal constant TARGET = 1.6e18;
    uint256 internal constant RULE_TARGET = 1.5e18;
    uint256 internal constant SEED = 1 ether;
    uint256 internal constant OWN = 10_000 ether;

    address internal runner = makeAddr("anyone");
    uint256 internal B;

    function setUp() public {
        setupHelper();
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1_000 * 1e8, 8);
        _openLoan();
        _openLoan();
        vm.prank(borrower);
        B = BorrowingFacet(address(diamond)).openBorrowing(WEAK);
        vm.prank(borrower);
        BorrowingFacet(address(diamond)).gather(B, STRONG);
        vm.prank(borrower);
        StandingInstructionFacet(address(diamond)).setStandingInstructions(
            B, 0, StandingInstructionFacet.InstructionInput(TRIGGER, TARGET, false, false, 0)
        );
        vm.prank(owner);
        _rf().setReserveRefillEnabled(true);
        // The reserve's row exists once the owner funded it at all.
        ERC20Mock(mockCollateralERC20).mint(borrower, SEED);
        vm.startPrank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), SEED);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), B, 0, COLLATERAL, SEED);
        vm.stopPrank();
        _addToVault(OWN);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 4e18);
    }

    // ─── Helpers ──────────────────────────────────────────────────────

    function _rf() internal view returns (ReserveRefillFacet) {
        return ReserveRefillFacet(address(diamond));
    }

    function _plan() internal view returns (Plan.RefillPlan memory) {
        return Plan(address(diamond)).refillPlan(B);
    }

    function _coll(uint256 loanId) internal view returns (uint256) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount;
    }

    function _reserve() internal view returns (uint256) {
        return Plan(address(diamond)).getBorrowingReserve(B, borrower).collateralReserve;
    }

    function _own() internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, mockCollateralERC20, 0);
    }

    function _addToVault(uint256 amount) internal {
        ERC20Mock(mockCollateralERC20).mint(borrower, amount);
        vm.startPrank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), amount);
        VaultDepositoryFacet(address(diamond)).depositToVault(
            uint8(LibVaipakam.AssetType.ERC20), mockCollateralERC20, 0, amount
        );
        vm.stopPrank();
    }

    function _openLoan() internal {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(
            address(diamond),
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: 1000 ether,
                interestRateBps: 1200,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 5000 ether,
                durationDays: 90,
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
                interestRateBpsMax: 1200,
                collateralAmountMax: 5000 ether,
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
        _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    function _mockHf(uint256 loanId, uint256 hf) internal {
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId), abi.encode(hf)
        );
    }

    function _rule(uint256 floor, uint256 perRefill, uint256 perWindow)
        internal
        view
        returns (ReserveRefillFacet.RefillRuleInput memory r)
    {
        r = ReserveRefillFacet.RefillRuleInput({
            triggerHf: TRIGGER,
            targetHf: RULE_TARGET,
            floor: floor,
            maxPerRefill: perRefill,
            maxPerWindow: perWindow,
            endsAt: uint64(vm.getBlockTimestamp() + 30 days)
        });
    }

    function _proof(ReserveRefillFacet.RefillRuleInput memory r)
        internal
        returns (LibVaultCommitmentTypes.VaultProof memory)
    {
        return LibTestOfferPost.signedRefillRule(
            address(diamond),
            borrower,
            borrowerPk,
            mockCollateralERC20,
            B,
            [r.triggerHf, r.targetHf, r.floor, r.maxPerRefill, r.maxPerWindow, uint256(r.endsAt)]
        );
    }

    function _setRule(uint256 floor, uint256 perRefill, uint256 perWindow) internal {
        ReserveRefillFacet.RefillRuleInput memory r = _rule(floor, perRefill, perWindow);
        LibVaultCommitmentTypes.VaultProof memory p = _proof(r);
        vm.prank(borrower);
        _rf().setRefillRule(B, r, p);
    }

    function _run() internal {
        vm.prank(runner);
        StandingInstructionFacet(address(diamond)).runCollateralTopUp(B);
    }

    /// @dev What `loanId` (5,000 collateral) needs to go from `hf` to `to`.
    function _need(uint256 hf, uint256 to) internal pure returns (uint256) {
        return (5000 ether * (to - hf) + hf - 1) / hf;
    }

    // ─── The rule ─────────────────────────────────────────────────────

    function test_setRule_recordsInTheVault_andStatesIt() public {
        ReserveRefillFacet.RefillRuleInput memory r = _rule(1000 ether, 2000 ether, 3000 ether);
        LibVaultCommitmentTypes.VaultProof memory p = _proof(r);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit ReserveRefillFacet.ReserveRefillRuleSet(
            B, borrower, bytes32(0), mockCollateralERC20, TRIGGER, RULE_TARGET, 1000 ether, 2000 ether, 3000 ether, r.endsAt
        );
        vm.prank(borrower);
        _rf().setRefillRule(B, r, p);
        Plan.RefillPlan memory plan = _plan();
        assertEq(plan.vault.rule.asset, mockCollateralERC20, "rule asset");
        assertEq(plan.vault.rule.triggerHf, TRIGGER, "trigger");
        assertEq(plan.vault.rule.targetHf, RULE_TARGET, "target");
        assertEq(plan.vault.rule.floor, 1000 ether, "floor");
        assertEq(plan.vault.rule.maxPerRefill, 2000 ether, "per refill");
        assertEq(plan.vault.rule.maxPerWindow, 3000 ether, "per window");
        assertEq(plan.vault.rule.endsAt, r.endsAt, "end date");
        assertEq(_own(), OWN, "nothing set aside by recording");
    }

    function test_setRule_refusals() public {
        ReserveRefillFacet.RefillRuleInput memory r = _rule(0, 1000 ether, 1000 ether);
        LibVaultCommitmentTypes.VaultProof memory p = _proof(r);

        // Not the borrowing's owner (VLT-177: the vault bound is the signer's).
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LibBorrowing.BorrowingNotOwner.selector, B, lender));
        _rf().setRefillRule(B, r, p);

        // A target above the governed top-up target bound.
        ReserveRefillFacet.RefillRuleInput memory high = _rule(0, 1000 ether, 1000 ether);
        high.targetHf = LibVaipakam.STANDING_TARGET_MAX_HF_DEFAULT + 1;
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                ReserveRefillFacet.ReserveRefillTargetTooHigh.selector,
                high.targetHf,
                LibVaipakam.STANDING_TARGET_MAX_HF_DEFAULT
            )
        );
        _rf().setRefillRule(B, high, p);

        // The vault refuses a trigger not below the target (VLT-177).
        ReserveRefillFacet.RefillRuleInput memory flat = _rule(0, 1000 ether, 1000 ether);
        flat.triggerHf = RULE_TARGET;
        LibVaultCommitmentTypes.VaultProof memory pf = _proof(flat);
        vm.prank(borrower);
        vm.expectPartialRevert(LibVaultLienRows.RefillRuleRefused.selector);
        _rf().setRefillRule(B, flat, pf);

        // A Permit2 proof would pull from the wallet.
        // (A fresh proof: assigning `p` would alias it in memory.)
        LibVaultCommitmentTypes.VaultProof memory permit = _proof(r);
        permit.proof = LibVaultCommitmentTypes.PROOF_PERMIT;
        vm.prank(borrower);
        vm.expectRevert(ReserveRefillFacet.ReserveRefillTakesNoPermit.selector);
        _rf().setRefillRule(B, r, permit);

        // No collateral top-up set: a refill would never run.
        vm.prank(borrower);
        StandingInstructionFacet(address(diamond)).clearStandingInstructions(B);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(ReserveRefillFacet.ReserveRefillNeedsTopUp.selector, B));
        _rf().setRefillRule(B, r, p);
    }

    function test_switchOff_refusesTheRule_andPlansNothing() public {
        _setRule(0, 2000 ether, 3000 ether);
        vm.expectEmit(false, false, false, true, address(diamond));
        emit ReserveRefillFacet.ReserveRefillEnabledSet(false, owner);
        vm.prank(owner);
        _rf().setReserveRefillEnabled(false);
        assertFalse(_rf().reserveRefillEnabled(), "off");
        assertEq(_plan().gap, 0, "nothing planned while off");

        ReserveRefillFacet.RefillRuleInput memory r = _rule(0, 1000 ether, 1000 ether);
        LibVaultCommitmentTypes.VaultProof memory p = _proof(r);
        vm.prank(borrower);
        vm.expectRevert(ReserveRefillFacet.ReserveRefillDisabled.selector);
        _rf().setRefillRule(B, r, p);

        uint256 ownBefore = _own();
        _run();
        assertEq(_own(), ownBefore, "no refill while off");
        assertEq(_coll(WEAK), 5000 ether + SEED, "the reserve alone applied");
    }

    function test_walkSteps_areDiamondOnly() public {
        vm.prank(runner);
        vm.expectPartialRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        _rf().refillStep(B, runner);
        vm.prank(runner);
        vm.expectPartialRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        _rf().refillApply(B, 1 ether, 1, runner);
    }

    // ─── The refill in the walk ───────────────────────────────────────

    /// @dev The refill runs first, sized to what the reserve lacks for the
    ///      loan below the rule's trigger up to the rule's target, and the
    ///      reserve's one pass applies it. Nothing leaves the vault.
    function test_refill_runsFirst_sizedToTheGap_andTheReserveAppliesIt() public {
        _setRule(1000 ether, 2000 ether, 3000 ether);
        uint256 need = _need(1.2e18, RULE_TARGET);
        Plan.RefillPlan memory plan = _plan();
        assertEq(plan.gap, need - SEED, "gap after the reserve's own balance");
        assertEq(plan.amount, need - SEED, "the gap binds");
        assertEq(plan.binding, 1, "BINDS_GAP");
        // The walk's preview and the exit's read count the refill.
        assertEq(Plan(address(diamond)).topUpNowFor(B, WEAK), need, "the whole walk adds the refill");

        address vault = _vaultOf(borrower);
        uint256 vaultBal = IERC20(mockCollateralERC20).balanceOf(vault);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit ReserveRefillFacet.ReserveRefillRun(B, borrower, mockCollateralERC20, need - SEED, need, 1, runner);
        _run();
        assertEq(_own(), OWN - (need - SEED), "the own balance fell by the refill");
        assertEq(_coll(WEAK), 5000 ether + need, "the reserve applied the refill");
        assertEq(_reserve(), 0, "the reserve is spent");
        assertEq(IERC20(mockCollateralERC20).balanceOf(vault), vaultBal, "no token moved");
    }

    function test_refill_perRefillLimit_binds() public {
        _setRule(0, 500 ether, 3000 ether);
        Plan.RefillPlan memory plan = _plan();
        assertEq(plan.amount, 500 ether, "per refill");
        assertEq(plan.binding, 2, "BINDS_PER_REFILL");
        _run();
        assertEq(_coll(WEAK), 5000 ether + SEED + 500 ether, "reserve plus the limited refill");
    }

    function test_refill_floor_binds() public {
        _setRule(OWN - 300 ether, 2000 ether, 3000 ether);
        Plan.RefillPlan memory plan = _plan();
        assertEq(plan.amount, 300 ether, "only above the floor");
        assertEq(plan.binding, 4, "BINDS_FLOOR");
        _run();
        assertEq(_own(), OWN - 300 ether, "the floor is kept");
    }

    /// @dev A second refill within the hour is refused by the vault, and the
    ///      walk says so with the time it lifts (PRM-132, VLT-047).
    function test_refill_spacing_skipsWithTheTimeItLifts() public {
        _setRule(0, 500 ether, 3000 ether);
        _run();
        uint256 at = vm.getBlockTimestamp();
        // The other loan falls below the trigger; the weak one is inside its
        // top-up interval.
        _mockHf(STRONG, 1.25e18);
        vm.warp(at + 30 minutes);
        Plan.RefillPlan memory plan = _plan();
        assertGt(plan.gap, 0, "a refill is due");
        assertEq(plan.amount, 0, "none can run");
        assertEq(plan.reason, 7, "within an hour of the last refill");
        assertEq(plan.nextAt, at + 1 hours, "lifts an hour after it");
        vm.expectEmit(true, true, false, true, address(diamond));
        emit ReserveRefillFacet.ReserveRefillSkipped(B, borrower, 7, at + 1 hours, plan.gap, bytes4(0), runner);
        _run();

        vm.warp(at + 1 hours);
        assertGt(_plan().amount, 0, "runs again after the hour");
    }

    /// @dev A refill takes from the owner's free balance, so it waits while
    ///      only the position tokens are locked; the reserve's own top-up
    ///      goes on.
    function test_refill_waitsWhileOnlyThePositionTokensAreLocked() public {
        _setRule(1000 ether, 2000 ether, 3000 ether);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        Plan.RefillPlan memory plan = _plan();
        assertGt(plan.gap, 0, "a refill is due");
        assertEq(plan.amount, 0, "none can run");
        assertEq(plan.reason, 3, "the account is locked");
        assertEq(Plan(address(diamond)).topUpNowFor(B, WEAK), SEED, "the walk counts the reserve alone");
        vm.expectEmit(true, true, false, true, address(diamond));
        emit ReserveRefillFacet.ReserveRefillSkipped(B, borrower, 3, 0, plan.gap, bytes4(0), runner);
        _run();
        assertEq(_own(), OWN, "the own balance is untouched");
        assertEq(_coll(WEAK), 5000 ether + SEED, "the reserve still served the loan");
    }

    /// @dev The window counts every refill of the asset (PRM-131).
    function test_refill_windowUsed_skips() public {
        _setRule(0, 500 ether, 500 ether);
        _run();
        _mockHf(STRONG, 1.25e18);
        vm.warp(vm.getBlockTimestamp() + 2 hours);
        Plan.RefillPlan memory plan = _plan();
        assertEq(plan.amount, 0, "the window is used");
        assertEq(plan.reason, 9, "REFILL_WINDOW_USED");
        vm.warp(vm.getBlockTimestamp() + 24 hours);
        assertEq(_plan().amount, 500 ether, "the window frees after 24 hours");
    }

    function test_refill_pastItsEndDate_skips() public {
        _setRule(0, 500 ether, 500 ether);
        vm.warp(vm.getBlockTimestamp() + 31 days);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 4e18);
        Plan.RefillPlan memory plan = _plan();
        assertEq(plan.reason, 2, "past its end date");
        assertEq(plan.amount, 0, "none runs");
    }

    /// @dev The same run twice in one block: the second sees the first's
    ///      debits (the vault's spacing, the reserve spent).
    function test_twoRunsInOneBlock_secondRefillsNothing() public {
        _setRule(0, 500 ether, 3000 ether);
        _mockHf(STRONG, 1.25e18);
        _run();
        uint256 ownAfter = _own();
        assertEq(_plan().amount, 0, "the second sees the spacing");
        _run();
        assertEq(_own(), ownAfter, "nothing more set aside");
    }

    // ─── VLT-167: the shared draw waits for a due refill ──────────────

    function test_sharedDraw_waitsWhileARefillIsDue() public {
        _setRule(0, 2000 ether, 3000 ether);
        vm.prank(owner);
        SharedTopUpFacet(address(diamond)).setSharedTopUpEnabled(true);
        vm.prank(borrower);
        SharedTopUpFacet(address(diamond)).setSharedTopUp(B, 2.0e18);
        address[] memory a = new address[](2);
        a[0] = mockCollateralERC20;
        a[1] = mockERC20;
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(a);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(a);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 4e18);

        (SharedTopUpFacet.Move[] memory moves, SharedTopUpFacet.Skip[] memory skips) =
            SharedTopUpFacet(address(diamond)).previewSharedTopUp(B);
        assertEq(moves.length, 0, "no shared move while a refill is due");
        assertEq(skips.length, 1, "the loan is reported");
        assertEq(skips[0].reason, LibStandingInstructions.SKIP_REFILL_DUE, "refill due");

        // The run takes the refill before the shared step. (The health
        // factors are mocked, so the shared step's own re-read still sees the
        // old need and may draw after it: the order is what this checks.)
        vm.recordLogs();
        _run();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 refillAt = type(uint256).max;
        uint256 sharedAt = type(uint256).max;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == ReserveRefillFacet.ReserveRefillRun.selector && refillAt == type(uint256).max) {
                refillAt = i;
            }
            if (logs[i].topics[0] == SharedTopUpFacet.SharedTopUpMoved.selector && sharedAt == type(uint256).max) {
                sharedAt = i;
            }
        }
        assertLt(refillAt, type(uint256).max, "the refill ran");
        assertLt(refillAt, sharedAt, "before any shared move");
    }

    // ─── VLT-168: a holder change ends the rule ───────────────────────

    function test_holderChange_endsTheRule() public {
        _setRule(0, 2000 ether, 3000 ether);
        uint256 token = LoanFacet(address(diamond)).getLoanDetails(STRONG).borrowerTokenId;
        address other = makeAddr("other");
        // Past the token's move wait, in a later block than value last left it.
        vm.warp(vm.getBlockTimestamp() + 8 days);
        vm.roll(vm.getBlockNumber() + 1);
        _mockHf(WEAK, 1.2e18);
        _mockHf(STRONG, 4e18);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).transferFrom(borrower, other, token);
        bytes32 key = LibVaultLienTypes.key(
            LibVaultLienTypes.RESERVE, LibVaultLienTypes.reserveRef(B, LibVaultLienTypes.REFILL_RESERVE_KIND)
        );
        bytes32 signed = _plan().vault.rule.commitment;
        address vault = _vaultOf(borrower);
        // The Diamond says it, naming the borrowing, its owner and why; then
        // the vault does.
        vm.expectEmit(true, true, false, true, address(diamond));
        emit LibVaultLedger.RefillRuleEndedByPlatform(B, borrower, signed, LibVaultLedger.REFILL_END_HOLDER_CHANGED);
        vm.expectEmit(true, false, false, true, vault);
        emit LibVaultLienRows.RefillRuleEnded(key, bytes32(0), 2);
        BorrowingFacet(address(diamond)).prune(B);
        assertTrue(_plan().vault.rule.ended, "ended by the platform");
        uint256 ownBefore = _own();
        _run();
        assertEq(_own(), ownBefore, "no refill after the rule ended");
    }

    function _vaultOf(address who) internal view returns (address v) {
        (bool ok, bytes memory r) =
            address(diamond).staticcall(abi.encodeWithSignature("getUserVaultAddress(address)", who));
        require(ok, "vault");
        v = abi.decode(r, (address));
    }
}
