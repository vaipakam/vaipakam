// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {RiskAccessFacet} from "../src/facets/RiskAccessFacet.sol";
import {InstantMarketBase} from "./InstantMarketTest.t.sol";
import {FlashLoanFacet} from "../src/facets/FlashLoanFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {InstantMarketFacet} from "../src/facets/InstantMarketFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {MulticallFacet} from "../src/facets/MulticallFacet.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultOutflowTypes} from "../src/vault/VaultOutflowTypes.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {Vm} from "forge-std/Vm.sol";
import {LibFillLock} from "../src/libraries/LibFillLock.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {LegalFacet} from "../src/facets/LegalFacet.sol";
import {LibTerms} from "../src/libraries/LibTerms.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {ITreasuryFeeHost} from "../src/interfaces/ITreasuryFeeHost.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LaunchFlash} from "../script/lib/LaunchFlash.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibVaultCommitmentTypes} from "../src/vault/LibVaultCommitmentTypes.sol";
import {LibTestStorageSlots} from "./helpers/LibTestStorageSlots.sol";
import {LibTestFees} from "./helpers/LibTestFees.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {LibFeeLevels} from "../src/libraries/LibFeeLevels.sol";

/// @dev Every asset in the first access level (PRC-661).
contract FirstLevelStandIn {
    function assetRiskLevel(address) external pure returns (LibVaipakam.RiskAccessLevel) {
        return LibVaipakam.RiskAccessLevel.BlueChipOnly;
    }
}

/**
 * @title  FlashLoanTest
 * @notice Flash lending from lenders' lending balances (#3748,
 *         `FlashLendingDesign.md` section 6, as amended by
 *         `LendingBalanceDesign.md` 3.8 and test 11 there). The test contract is the
 *         borrower: it is a contract, it receives the loan and its
 *         `onFlashLoan` runs the scenario each test sets.
 */
contract FlashLoanTest is InstantMarketBase {
    bytes32 internal constant OK = keccak256("ERC3156FlashBorrower.onFlashLoan");

    enum Mode {
        Repay,
        RepayShort,
        WrongAck,
        NoApproval,
        CallMutator,
        CallView,
        CallMulticall,
        CallFlashLoan,
        CallPostInteraction,
        VaultTransferOut,
        Donate
    }

    Mode internal mode;
    address internal lender3;
    uint256 internal seenAmount;
    uint256 internal seenFee;
    bytes internal seenData;
    bytes internal innerRevert;
    /// @dev lender2's vault, read before a loan opens (no view answers inside one).
    address internal vault2;

    function setUp() public override {
        super.setUp();
        // Flash lending cannot be turned on before the bounds are set
        // (#4150). The fee tests below run with the widest bounds the code allows (30 bps); the launch
        // and zero-fee tests set their own. The platform's part stays at its
        // default, 0, unless a test sets it.
        vm.prank(owner);
        vm.expectRevert(FlashLoanFacet.FlashFeeBoundsUnset.selector);
        FlashLoanFacet(address(diamond)).setFlashLendingEnabled(true);
        vm.prank(owner);
        FlashLoanFacet(address(diamond)).setFlashFeeBounds(0, 30);
        vm.prank(owner);
        FlashLoanFacet(address(diamond)).setFlashLendingEnabled(true);
        lender3 = _newParty("flashLender3");
        ERC20Mock(mockERC20).mint(address(this), 1_000_000 ether);
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _flashSlot(address who, uint8 slot, uint256 capital, uint16 feeBps) internal {
        _fundSlot(who, slot, capital);
        _consent(who, feeBps);
    }

    function _consent(address who, uint16 feeBps) internal {
        vm.prank(who);
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, true, feeBps, true, type(uint64).max);
    }

    function _fundSlot(address who, uint8 slot, uint256 capital) internal {
        vm.prank(who);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, slot, capital, 500, MAX_INIT_LTV_BPS,
            TERM, MIN_FILL, false, 0, true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        ERC20Mock(mockERC20).mint(who, capital);
        vm.prank(who);
        ERC20(mockERC20).approve(address(diamond), capital);
        vm.prank(who);
        LibTestOfferPost.addLendingBalance(address(diamond), mockERC20, capital);
    }

    function _one(address who) internal pure returns (address[] memory s) {
        s = new address[](1);
        s[0] = who;
    }

    function _two(address a, address b) internal pure returns (address[] memory s) {
        s = new address[](2);
        s[0] = a;
        s[1] = b;
    }

    function _flash(uint256 amount, address[] memory s) internal returns (uint256) {
        return FlashLoanFacet(address(diamond)).flashLoan(mockERC20, amount, 100, s, hex"c0ffee");
    }

    function _vault(address who) internal view returns (address) {
        return VaultFactoryFacet(address(diamond)).getUserVaultAddress(who);
    }

    function _treasury() internal view returns (address) {
        return AdminFacet(address(diamond)).getTreasury();
    }

    /// @dev The borrower's callback.
    function onFlashLoan(address initiator, address token, uint256 amount, uint256 fee, bytes calldata data)
        external
        returns (bytes32)
    {
        require(msg.sender == address(diamond), "not diamond");
        require(initiator == address(this), "initiator");
        seenAmount = amount;
        seenFee = fee;
        seenData = data;
        if (mode == Mode.WrongAck) {
            ERC20(token).approve(address(diamond), amount + fee);
            return bytes32(uint256(1));
        }
        if (mode == Mode.NoApproval) return OK;
        if (mode == Mode.RepayShort) {
            ERC20(token).approve(address(diamond), amount + fee - 1);
            return OK;
        }
        if (mode == Mode.CallMutator) {
            _expectLockRefusal(
                abi.encodeWithSelector(
                    LendingBalanceFacet.withdrawLendingBalance.selector, lender2, mockERC20, uint256(1), lender2, uint256(1)
                )
            );
        } else if (mode == Mode.CallView) {
            _expectLockRefusal(abi.encodeWithSelector(FlashLoanFacet.getFlashLendingConfig.selector));
        } else if (mode == Mode.CallMulticall) {
            _expectLockRefusal(abi.encodeWithSelector(MulticallFacet.multicall.selector, new MulticallFacet.Call[](0)));
        } else if (mode == Mode.CallFlashLoan) {
            _expectLockRefusal(
                abi.encodeWithSelector(
                    FlashLoanFacet.flashLoan.selector, token, 1, uint16(100), _one(lender2), bytes("")
                )
            );
        } else if (mode == Mode.CallPostInteraction) {
            // The limit-order post-hook's selector is refused while a flash is open.
            _expectLockRefusal(abi.encodeWithSignature(
                "postInteraction((uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256),bytes,bytes32,address,uint256,uint256,uint256,bytes)"
            ));
        } else if (mode == Mode.VaultTransferOut) {
            // Even the Diamond may not move a lending vault's balance while its
            // flash is running (vault layer).
            VaultOutflowTypes.Outflow memory o;
            o.amount = 1;
            o.to = address(this);
            o.asset = token;
            vm.prank(address(diamond));
            vm.expectRevert(VaipakamVaultImplementation.FlashRunning.selector);
            VaipakamVaultImplementation(vault2).transferOut(o);
        } else if (mode == Mode.Donate) {
            ERC20(token).transfer(vault2, 7 ether);
        }
        ERC20(token).approve(address(diamond), amount + fee);
        return OK;
    }

    function _expectLockRefusal(bytes memory call) internal {
        (bool ok, bytes memory ret) = address(diamond).call(call);
        require(!ok, "entered during flash");
        require(bytes4(ret) == LibFillLock.FlashLoanInProgress.selector, "wrong refusal");
    }

    // ─── 1. One slot ──────────────────────────────────────────────────────

    function test_oneSlot_repaysAmountPlusFee_feeSplit_nothingElseMoves() public {
        _platformAtYieldRate();
        _flashSlot(lender2, 0, 10_000 ether, 30);
        _age();
        uint256 capBefore = LendingBalanceFacet(address(diamond)).getLendingBalance(lender2, mockERC20);
        uint256 freeBefore = _vaultFree(lender2, mockERC20);
        uint256 vaultBefore = _vaultBal(lender2, mockERC20);
        uint256 treasuryBefore = ERC20(mockERC20).balanceOf(_treasury());
        uint256 mineBefore = ERC20(mockERC20).balanceOf(address(this));

        uint256 fee = _flash(1_000 ether, _one(lender2));

        assertEq(fee, 3 ether, "30 bps of 1,000");
        assertEq(seenAmount, 1_000 ether);
        assertEq(seenFee, fee);
        assertEq(seenData, hex"c0ffee");
        assertEq(ERC20(mockERC20).balanceOf(address(this)), mineBefore - fee, "borrower paid the fee only");
        uint256 platform = ERC20(mockERC20).balanceOf(_treasury()) - treasuryBefore;
        uint256 lenderPart = _vaultFree(lender2, mockERC20) - freeBefore;
        assertGt(platform, 0, "platform share taken");
        assertEq(platform + lenderPart, fee, "fee split two ways, nothing lost");
        assertEq(_vaultBal(lender2, mockERC20), vaultBefore + lenderPart, "vault ends richer by its part");
        assertEq(
            LendingBalanceFacet(address(diamond)).getLendingBalance(lender2, mockERC20),
            capBefore,
            "lending balance unchanged"
        );
        _assertLockClear();
    }

    /// @notice The platform's part of a flash fee is not interest
    ///         (FlashLendingDesign 4.5, ShortfallReserveDesign 8): the fee host
    ///         takes it as a fee the treasury keeps whole, so it is never split
    ///         and no part of it goes to the shortfall reserve.
    function test_platformShare_isNotInterest_treasuryKeepsItWhole() public {
        _platformAtYieldRate();
        _flashSlot(lender2, 0, 10_000 ether, 30);
        _age();
        uint256 treasuryBefore = ERC20(mockERC20).balanceOf(_treasury());
        uint256 freeBefore = _vaultFree(lender2, mockERC20);

        vm.recordLogs();
        uint256 fee = _flash(1_000 ether, _one(lender2));
        Vm.Log[] memory logs = vm.getRecordedLogs();

        uint256 platform = ERC20(mockERC20).balanceOf(_treasury()) - treasuryBefore;
        (, uint256 inForce) = FlashLoanFacet(address(diamond)).getFlashPlatformShare();
        assertEq(platform, (fee * inForce) / 10_000, "the whole platform part reached the treasury");
        assertGt(platform, 0, "fixture-live: a platform part was taken");
        assertEq(_vaultFree(lender2, mockERC20) - freeBefore, fee - platform, "the lender keeps the rest");
        (,,,, uint16 agreedAt) = FlashLoanFacet(address(diamond)).getFlashConsent(lender2, mockERC20);
        assertEq(agreedAt, inForce, "the consent records the platform's part it was given at");
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(
                logs[i].topics.length == 0 || logs[i].topics[0] != ITreasuryFeeHost.TreasuryFeeSplit.selector,
                "not split: nothing to the reserve"
            );
        }
        _assertLockClear();
    }

    function _one(uint256 v) private pure returns (uint256[] memory a) {
        a = new uint256[](1);
        a[0] = v;
    }

    /// @dev Set the platform's part to the yield fee rate in force (its top).
    function _platformAtYieldRate() internal returns (uint256 rate) {
        (rate,) = ConfigFacet(address(diamond)).getFeesConfig();
        vm.prank(owner);
        LibTestFees.setFlashPlatformShareBps(address(diamond), uint16(rate));
    }

    /// @dev The next ordinary call enters (the lock is transient and closed).
    function _assertLockClear() internal view {
        FlashLoanFacet(address(diamond)).getFlashLendingConfig();
    }

    // ─── 2/3. Several lenders, one balance over two slots ─────────────────

    function test_severalLenders_eachAtOwnFee_balanceSpansSlots_oneVaultCallEach() public {
        _fundSlot(lender2, 0, 1_000 ether);
        _flashSlot(lender2, 1, 1_000 ether, 10);
        _flashSlot(lender3, 0, 1_000 ether, 30);
        _age();
        uint256 free2 = _vaultFree(lender2, mockERC20);
        uint256 free3 = _vaultFree(lender3, mockERC20);
        (,,, uint256 bal2,) = FlashLoanFacet(address(diamond)).getFlashConsent(lender2, mockERC20);
        assertEq(bal2, 2_000 ether, "the balance is the capital behind both slots");

        vm.recordLogs();
        uint256 fee = _flash(2_500 ether, _two(lender2, lender3));

        // 2,000 from lender2's balance at 10 bps + 500 from lender3's at 30 bps.
        assertEq(fee, 2 ether + 1.5 ether);
        // One vault call per lender, lender2's covering both slots.
        uint256 flashOuts;
        bytes32 topic = VaipakamVaultImplementation.VaultFlashOut.selector;
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length > 0 && logs[i].topics[0] == topic) ++flashOuts;
        }
        assertEq(flashOuts, 2, "one vault call per lender");
        assertGt(_vaultFree(lender2, mockERC20), free2);
        assertGt(_vaultFree(lender3, mockERC20), free3);
    }

    // ─── 4/5/6. Repayment failures revert everything ──────────────────────

    function test_repayOneUnitShort_revertsWhole() public {
        _flashSlot(lender2, 0, 10_000 ether, 30);
        _age();
        uint256 vaultBefore = _vaultBal(lender2, mockERC20);
        mode = Mode.RepayShort;
        vm.expectRevert();
        _flash(1_000 ether, _one(lender2));
        assertEq(_vaultBal(lender2, mockERC20), vaultBefore);
        _assertLockClear();
    }

    function test_wrongAcknowledgement_reverts() public {
        _flashSlot(lender2, 0, 10_000 ether, 30);
        _age();
        mode = Mode.WrongAck;
        vm.expectRevert(FlashLoanFacet.FlashCallbackRefused.selector);
        _flash(1_000 ether, _one(lender2));
    }

    function test_noAllowance_reverts() public {
        _flashSlot(lender2, 0, 10_000 ether, 30);
        _age();
        mode = Mode.NoApproval;
        ERC20(mockERC20).approve(address(diamond), 0);
        vm.expectRevert();
        _flash(1_000 ether, _one(lender2));
    }

    // ─── 7/8/22. The entry lock ───────────────────────────────────────────

    function test_lock_refusesMutatorViewMulticallFlashAndHooks() public {
        _flashSlot(lender2, 0, 10_000 ether, 30);
        _age();
        Mode[5] memory ms = [Mode.CallMutator, Mode.CallView, Mode.CallMulticall, Mode.CallFlashLoan, Mode.CallPostInteraction];
        for (uint256 i; i < ms.length; ++i) {
            mode = ms[i];
            _flash(100 ether, _one(lender2));
        }
        _assertLockClear();
    }

    // ─── 11. The lock reads clear after a revert and after success ────────

    function test_lockClearAfterRevertAndAfterSuccess() public {
        _flashSlot(lender2, 0, 10_000 ether, 30);
        _age();
        mode = Mode.WrongAck;
        vm.expectRevert(FlashLoanFacet.FlashCallbackRefused.selector);
        _flash(100 ether, _one(lender2));
        _assertLockClear();
        mode = Mode.Repay;
        _flash(100 ether, _one(lender2));
        _assertLockClear();
        // A second loan in the same test (same transaction context) also opens.
        _flash(100 ether, _one(lender2));
    }

    // ─── 12. A repeated lender is refused, by the entry and both views ────

    function test_repeatedLender_refusedEvenWithOtherBalances() public {
        _flashSlot(lender2, 0, 1_000 ether, 30);
        _age();
        // The owner's vault holds plenty beyond the slot's capital.
        ERC20Mock(mockERC20).mint(lender2, 50_000 ether);
        vm.prank(lender2);
        ERC20(mockERC20).approve(address(diamond), 50_000 ether);
        vm.prank(lender2);
        VaultDepositoryFacet(address(diamond)).depositToVault(0, mockERC20, 0, 50_000 ether);
        address[] memory s = _two(lender2, lender2);
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashSourceRepeated.selector, 1));
        _flash(1_500 ether, s);
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashSourceRepeated.selector, 1));
        FlashLoanFacet(address(diamond)).flashFee(mockERC20, 1_500 ether, s);
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashSourceRepeated.selector, 1));
        FlashLoanFacet(address(diamond)).maxFlashLoan(mockERC20, s);
        // One naming caps the draw at the lending balance, never the free balance.
        assertEq(FlashLoanFacet(address(diamond)).maxFlashLoan(mockERC20, _one(lender2)), 1_000 ether);
    }

    // ─── 13/14/15. Gates on the continuation and the vault ────────────────

    function test_flashContinue_outsidePlan_reverts() public {
        vm.expectRevert(FlashLoanFacet.FlashContinueRefused.selector);
        FlashLoanFacet(address(diamond)).flashContinue();
    }

    function test_flashOut_onlyDiamond() public {
        _flashSlot(lender2, 0, 1_000 ether, 30);
        address v = _vault(lender2);
        vm.expectRevert();
        VaipakamVaultImplementation(v).flashOut(mockERC20, 1 ether, 1, address(this));
    }

    /// @dev Layer 2 alone: a Diamond call to flashOut whose continuation
    ///      returns without repaying fails the vault's own closing check.
    function test_flashOut_withoutRepay_failsVaultCheck() public {
        _flashSlot(lender2, 0, 1_000 ether, 30);
        address v = _vault(lender2);
        vm.mockCall(address(diamond), abi.encodeWithSignature("flashContinue()"), "");
        vm.prank(address(diamond));
        vm.expectRevert(VaipakamVaultImplementation.FlashOutcomeRefused.selector);
        VaipakamVaultImplementation(v).flashOut(mockERC20, 1 ether, 1, address(this));
    }

    // ─── 16. Vault outflows refused inside a flash ────────────────────────

    function test_vaultOutflowRefusedInsideFlash() public {
        _flashSlot(lender2, 0, 1_000 ether, 30);
        _age();
        vault2 = _vault(lender2);
        mode = Mode.VaultTransferOut;
        _flash(100 ether, _one(lender2));
    }

    // ─── 17. Skips ────────────────────────────────────────────────────────

    function test_skips_noConsent_freshConsent_feeAboveLimit() public {
        _flashSlot(lender2, 0, 1_000 ether, 30);
        _flashSlot(lender3, 0, 1_000 ether, 30);
        _age();
        // A fresh consent: lender2 re-sets it now.
        _consent(lender2, 30);
        address[] memory s = _two(lender2, lender3);
        // lender2 too fresh, lender3 above the 20 bps limit.
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashShort.selector, 0, 100 ether));
        FlashLoanFacet(address(diamond)).flashLoan(mockERC20, 100 ether, 20, s, "");
        // Consent off: skipped.
        vm.prank(lender3);
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, false, 0, false, type(uint64).max);
        assertEq(FlashLoanFacet(address(diamond)).maxFlashLoan(mockERC20, s), 0);
        _age();
        assertEq(FlashLoanFacet(address(diamond)).maxFlashLoan(mockERC20, s), 1_000 ether);
    }

    // ─── 18. Short, and small draws ───────────────────────────────────────

    function test_short_reverts_smallDrawPaysAtLeastOneUnit() public {
        _flashSlot(lender2, 0, 1_000 ether, 1);
        _age();
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashShort.selector, 1_000 ether, 1_001 ether));
        _flash(1_001 ether, _one(lender2));
        // Below a slot's smallest fill, and a fee that rounds to below one unit.
        uint256 fee = _flash(5, _one(lender2));
        assertEq(fee, 1, "rounded up to one unit");
    }

    // ─── 19. Caller screens ───────────────────────────────────────────────

    function test_callerScreens_notContract_selfLending() public {
        _flashSlot(lender2, 0, 1_000 ether, 30);
        _age();
        vm.prank(taker);
        vm.expectRevert(FlashLoanFacet.FlashReceiverNotContract.selector);
        FlashLoanFacet(address(diamond)).flashLoan(mockERC20, 1 ether, 100, _one(lender2), "");
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashSelfLending.selector, 0));
        _flash(1 ether, _one(address(this)));
    }

    // ─── 20. Asset switches ───────────────────────────────────────────────

    function test_assetOff_refusedWhileInstantMarketLends() public {
        _flashSlot(lender2, 0, 1_000 ether, 30);
        _age();
        vm.prank(owner);
        FlashLoanFacet(address(diamond)).setFlashAssetOff(mockERC20, true);
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashAssetNotEligible.selector, mockERC20));
        _flash(1 ether, _one(lender2));
        (bool on,) = InstantMarketFacet(address(diamond)).getInstantMarketConfig();
        assertTrue(on, "the instant market is untouched");
    }

    // ─── 21. A donation during the call is the owner's ────────────────────

    function test_donationDuringCall_isOwnersFreeBalance() public {
        _flashSlot(lender2, 0, 1_000 ether, 30);
        _age();
        uint256 freeBefore = _vaultFree(lender2, mockERC20);
        uint256 treasuryBefore = ERC20(mockERC20).balanceOf(_treasury());
        vault2 = _vault(lender2);
        mode = Mode.Donate;
        uint256 fee = _flash(100 ether, _one(lender2));
        uint256 platform = ERC20(mockERC20).balanceOf(_treasury()) - treasuryBefore;
        assertEq(_vaultFree(lender2, mockERC20) - freeBefore, fee - platform + 7 ether);
    }

    // ─── 23/24. Switches and the consent's lifetime ───────────────────────

    function test_masterSwitch_offRefusesEntryAndConsentOn_offStaysOpen() public {
        _flashSlot(lender2, 0, 1_000 ether, 30);
        _age();
        vm.prank(owner);
        FlashLoanFacet(address(diamond)).setFlashLendingEnabled(false);
        vm.expectRevert(FlashLoanFacet.FlashLendingDisabled.selector);
        _flash(1 ether, _one(lender2));
        vm.prank(lender2);
        vm.expectRevert(FlashLoanFacet.FlashLendingDisabled.selector);
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, true, 30, true, type(uint64).max);
        vm.prank(lender2);
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, false, 0, false, type(uint64).max);
    }

    /// @dev The consent is the balance's, not a slot's: changing a slot's
    ///      terms, or the instant-market consents, leaves it as it was.
    function test_slotTermsAndInstantSetter_keepConsent() public {
        _flashSlot(lender2, 0, 1_000 ether, 30);
        vm.prank(lender2);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, 1_000 ether, 600, MAX_INIT_LTV_BPS,
            TERM, MIN_FILL, false, 0, true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        vm.prank(lender2);
        InstantMarketFacet(address(diamond)).setInstantSlot(
            mockERC20, mockCollateralERC20, 0, true, false, false, true, type(uint64).max
        );
        (bool on, uint16 fee,,,) = FlashLoanFacet(address(diamond)).getFlashConsent(lender2, mockERC20);
        assertTrue(on);
        assertEq(fee, 30);
        _age();
        assertEq(FlashLoanFacet(address(diamond)).maxFlashLoan(mockERC20, _one(lender2)), 1_000 ether);
    }

    /// @dev A consent given before any slot exists lends once a slot is funded.
    function test_consentBeforeAnySlot_lendsOnceFunded() public {
        _consent(lender3, 20);
        _age();
        assertEq(FlashLoanFacet(address(diamond)).maxFlashLoan(mockERC20, _one(lender3)), 0);
        _fundSlot(lender3, 2, 500 ether);
        assertEq(FlashLoanFacet(address(diamond)).maxFlashLoan(mockERC20, _one(lender3)), 500 ether);
    }

    function test_consentSetInsideLendBatch() public {
        // The Lend form's one batch: terms, funding, then the flash consent,
        // all as the lender (multicall keeps the caller).
        ERC20Mock(mockERC20).mint(lender3, 1_000 ether);
        vm.prank(lender3);
        ERC20(mockERC20).approve(address(diamond), 1_000 ether);
        MulticallFacet.Call[] memory calls = new MulticallFacet.Call[](3);
        calls[0] = MulticallFacet.Call({
            callData: abi.encodeWithSelector(
                LenderIntentFacet.setLenderIntent.selector,
                mockERC20, mockCollateralERC20, uint8(0), 1_000 ether, uint256(500), MAX_INIT_LTV_BPS,
                TERM, MIN_FILL, false, uint64(0), true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
            ),
            allowFailure: false
        });
        // #3379 B3 — the funding sets the money aside under the lender's own
        // `LendingBalance` commitment, signed in the lender's vault domain (a
        // signature proof travels inside the batch; no renewal terms).
        LibVaultCommitmentTypes.VaultProof memory proof = LibTestOfferPost.signedLendingBalance(
            address(diamond), lender3, uint256(keccak256(bytes("flashLender3"))), mockERC20, 1_000 ether
        );
        calls[1] = MulticallFacet.Call({
            callData: abi.encodeCall(
                LendingBalanceFacet.addLendingBalance, (mockERC20, 1_000 ether, 0, false, 0, proof)
            ),
            allowFailure: false
        });
        calls[2] = MulticallFacet.Call({
            callData: abi.encodeWithSelector(
                FlashLoanFacet.setFlashConsent.selector, mockERC20, true, uint16(25), true, type(uint64).max
            ),
            allowFailure: false
        });
        vm.prank(lender3);
        MulticallFacet(address(diamond)).multicall(calls);
        (bool on, uint16 fee,, uint256 bal,) = FlashLoanFacet(address(diamond)).getFlashConsent(lender3, mockERC20);
        assertTrue(on);
        assertEq(fee, 25);
        assertEq(bal, 1_000 ether);
    }

    function test_feeOutsideBounds_refused_zeroAdmittedWhenFloorIsZero() public {
        vm.prank(lender2);
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashFeeOutOfRange.selector, 31, 0, 30));
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, true, 31, true, type(uint64).max);
        _consent(lender2, 0);
        (bool on, uint16 fee,,,) = FlashLoanFacet(address(diamond)).getFlashConsent(lender2, mockERC20);
        assertTrue(on, "a zero fee is a valid consent while the floor is 0");
        assertEq(fee, 0);
        vm.prank(owner);
        FlashLoanFacet(address(diamond)).setFlashFeeBounds(5, 10);
        vm.prank(lender3);
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashFeeOutOfRange.selector, 4, 5, 10));
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, true, 4, true, type(uint64).max);
        vm.prank(lender3);
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashFeeOutOfRange.selector, 11, 5, 10));
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, true, 11, true, type(uint64).max);
    }

    // ─── Consent under a pause: off stays open, on waits ───────────────────

    /// @dev A lender must be able to withdraw its consent while the platform
    ///      is paused; only granting it asks the pause check.
    function test_pause_consentOffStaysOpen_consentOnRefused() public {
        _flashSlot(lender2, 0, 1_000 ether, 30);
        AdminFacet(address(diamond)).pause();

        vm.prank(lender3);
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, true, 30, true, type(uint64).max);

        vm.prank(lender2);
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, false, 0, false, type(uint64).max);
        (bool on, uint16 fee,,,) = FlashLoanFacet(address(diamond)).getFlashConsent(lender2, mockERC20);
        assertFalse(on);
        assertEq(fee, 0);

        AdminFacet(address(diamond)).unpause();
        _consent(lender2, 30);
        (on,,,,) = FlashLoanFacet(address(diamond)).getFlashConsent(lender2, mockERC20);
        assertTrue(on);
    }

    // ─── #4150: the fee bounds, the platform's part, no Terms on the caller ─

    function _zeroBounds() internal {
        vm.prank(owner);
        FlashLoanFacet(address(diamond)).setFlashFeeBounds(0, 0);
    }

    function _bounds(uint16 lo, uint16 hi) internal {
        vm.prank(owner);
        FlashLoanFacet(address(diamond)).setFlashFeeBounds(lo, hi);
    }

    /// @dev The bounds setter: the admin only, 0 <= min <= max <= 30, an
    ///      event, and the getter reads them back.
    function test_feeBounds_setter_rangeRoleEvent() public {
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.ParameterOutOfRange.selector, bytes32("flashMaxFeeBps"), 31, 0, 30)
        );
        FlashLoanFacet(address(diamond)).setFlashFeeBounds(0, 31);
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.ParameterOutOfRange.selector, bytes32("flashMinFeeBps"), 6, 0, 5)
        );
        FlashLoanFacet(address(diamond)).setFlashFeeBounds(6, 5);
        vm.prank(lender2);
        vm.expectRevert();
        FlashLoanFacet(address(diamond)).setFlashFeeBounds(5, 5);
        vm.expectEmit(address(diamond));
        emit FlashLoanFacet.FlashFeeBoundsSet(5, 5);
        _bounds(5, 5);
        (, uint16 lo, uint16 hi,) = FlashLoanFacet(address(diamond)).getFlashLendingConfig();
        assertEq(lo, 5);
        assertEq(hi, 5);
        _zeroBounds();
        (, lo, hi,) = FlashLoanFacet(address(diamond)).getFlashLendingConfig();
        assertEq(lo, 0, "0/0 is a valid setting");
        assertEq(hi, 0);
    }

    /// @dev The platform's part: 0 by default, the admin only, at most the
    ///      yield fee rate in force, an event, and a later cut to that rate
    ///      caps what a draw takes.
    function test_platformShare_defaultZero_rangeRoleEvent_cappedByRateCut() public {
        (uint16 setBps, uint256 inForce) = FlashLoanFacet(address(diamond)).getFlashPlatformShare();
        assertEq(setBps, 0, "default 0");
        assertEq(inForce, 0);
        (uint256 rate,) = ConfigFacet(address(diamond)).getFeesConfig();
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                FeeLevelsFacet.FeeOutOfRange.selector, LibFeeLevels.Fee.FlashPlatformShare, 0, rate + 1, 0, rate
            )
        );
        LibTestFees.setFlashPlatformShareBps(address(diamond), uint16(rate + 1));
        vm.prank(lender2);
        vm.expectRevert();
        LibTestFees.setFlashPlatformShareBps(address(diamond), 1);
        vm.expectEmit(address(diamond));
        emit LibFeeLevels.FeeLevelChanged(
            LibFeeLevels.Fee.FlashPlatformShare, address(0), new uint256[](1), _one(rate)
        );
        _platformAtYieldRate();
        (setBps, inForce) = FlashLoanFacet(address(diamond)).getFlashPlatformShare();
        assertEq(setBps, rate);
        assertEq(inForce, rate);
        assertGt(rate, 400, "the cut below needs room");
        vm.prank(owner);
        LibTestFees.setTreasuryFeeBps(address(diamond), 400);
        (setBps, inForce) = FlashLoanFacet(address(diamond)).getFlashPlatformShare();
        assertEq(setBps, rate, "the setting is kept");
        assertEq(inForce, 400, "a draw takes at most the rate in force");
    }

    /// @dev Test 19a, the launch settings: both bounds at 5 bps and the
    ///      platform's part at 0. A consent at any other fee is refused; a
    ///      draw pays 5 bps, all of it to the lender's free balance, the fee
    ///      host is not called and the treasury is unchanged.
    function test_launchSettings_fiveBps_wholeFeeToLender_treasuryUnchanged() public {
        _bounds(5, 5);
        vm.prank(lender2);
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashFeeOutOfRange.selector, 0, 5, 5));
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, true, 0, true, type(uint64).max);
        vm.prank(lender2);
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashFeeOutOfRange.selector, 30, 5, 5));
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, true, 30, true, type(uint64).max);
        _flashSlot(lender2, 0, 10_000 ether, 5);
        _age();
        assertEq(FlashLoanFacet(address(diamond)).flashFee(mockERC20, 1_000 ether, _one(lender2)), 0.5 ether);
        uint256 capBefore = LendingBalanceFacet(address(diamond)).getLendingBalance(lender2, mockERC20);
        uint256 freeBefore = _vaultFree(lender2, mockERC20);
        uint256 vaultBefore = _vaultBal(lender2, mockERC20);
        uint256 trackedBefore = VaultFactoryFacet(address(diamond)).getTrackedHolding(lender2, mockERC20, 0);
        uint256 treasuryBefore = ERC20(mockERC20).balanceOf(_treasury());
        uint256 mineBefore = ERC20(mockERC20).balanceOf(address(this));

        vm.recordLogs();
        uint256 fee = _flash(1_000 ether, _one(lender2));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(fee, 0.5 ether, "5 bps of 1,000");
        assertEq(ERC20(mockERC20).balanceOf(address(this)), mineBefore - fee, "the borrower paid the fee only");
        assertEq(ERC20(mockERC20).balanceOf(_treasury()), treasuryBefore, "the treasury is unchanged");
        assertEq(_vaultFree(lender2, mockERC20), freeBefore + fee, "the whole fee is the lender's free balance");
        assertEq(_vaultBal(lender2, mockERC20), vaultBefore + fee, "the vault ends richer by the fee");
        assertEq(
            VaultFactoryFacet(address(diamond)).getTrackedHolding(lender2, mockERC20, 0),
            trackedBefore + fee,
            "tracked exact"
        );
        assertEq(LendingBalanceFacet(address(diamond)).getLendingBalance(lender2, mockERC20), capBefore);
        bytes32 sourceTopic = keccak256("FlashLoanSource(address,address,uint256,uint256,uint256,uint256)");
        bool seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length > 0 && logs[i].topics[0] == sourceTopic) {
                (uint256 amt, uint256 lenderPart, uint256 platformPart, uint256 gained) =
                    abi.decode(logs[i].data, (uint256, uint256, uint256, uint256));
                assertEq(gained, fee, "the vault gained the fee and nothing more");
                assertEq(amt, 1_000 ether);
                assertEq(lenderPart, fee, "the lender's part is the whole fee");
                assertEq(platformPart, 0, "no platform part");
                seen = true;
            }
        }
        assertTrue(seen, "the source event names both parts");
        // A draw too small for a whole unit of fee still pays one unit.
        assertEq(_flash(5, _one(lender2)), 1, "rounded up to one unit");
        _assertLockClear();
    }

    /// @dev Test 19a's zero-fee path, kept: with both bounds at 0 a loan
    ///      returns exactly the amount, the treasury is unchanged, every vault
    ///      figure is exact, and a consent asking a fee is refused. One unit
    ///      lends and repays one unit.
    function test_zeroBounds_freeWalk_exactAmountBack_treasuryUnchanged() public {
        _zeroBounds();
        vm.prank(lender2);
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashFeeOutOfRange.selector, 30, 0, 0));
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, true, 30, true, type(uint64).max);
        _flashSlot(lender2, 0, 10_000 ether, 0);
        _age();
        assertEq(FlashLoanFacet(address(diamond)).flashFee(mockERC20, 1_000 ether, _one(lender2)), 0, "free");
        uint256 capBefore = LendingBalanceFacet(address(diamond)).getLendingBalance(lender2, mockERC20);
        uint256 freeBefore = _vaultFree(lender2, mockERC20);
        uint256 vaultBefore = _vaultBal(lender2, mockERC20);
        uint256 trackedBefore = VaultFactoryFacet(address(diamond)).getTrackedHolding(lender2, mockERC20, 0);
        uint256 treasuryBefore = ERC20(mockERC20).balanceOf(_treasury());
        uint256 mineBefore = ERC20(mockERC20).balanceOf(address(this));

        uint256 fee = _flash(1_000 ether, _one(lender2));
        assertEq(fee, 0, "no fee");
        assertEq(seenFee, 0, "the callback is told no fee");
        assertEq(ERC20(mockERC20).balanceOf(address(this)), mineBefore, "the borrower paid nothing");
        assertEq(ERC20(mockERC20).balanceOf(_treasury()), treasuryBefore, "the treasury is unchanged");
        assertEq(_vaultBal(lender2, mockERC20), vaultBefore, "the vault holds exactly what it held");
        assertEq(_vaultFree(lender2, mockERC20), freeBefore, "free balance exact");
        assertEq(
            VaultFactoryFacet(address(diamond)).getTrackedHolding(lender2, mockERC20, 0), trackedBefore, "tracked exact"
        );
        assertEq(LendingBalanceFacet(address(diamond)).getLendingBalance(lender2, mockERC20), capBefore);

        // One unit lends and repays one unit.
        assertEq(_flash(1, _one(lender2)), 0, "one unit, no fee");
        assertEq(_vaultBal(lender2, mockERC20), vaultBefore);
        _assertLockClear();
    }

    /// @dev At zero fee a repayment one unit short still reverts the loan.
    function test_zeroBounds_shortRepay_refused() public {
        _zeroBounds();
        _flashSlot(lender2, 0, 10_000 ether, 0);
        _age();
        uint256 vaultBefore = _vaultBal(lender2, mockERC20);
        mode = Mode.RepayShort;
        vm.expectRevert();
        _flash(1_000 ether, _one(lender2));
        assertEq(_vaultBal(lender2, mockERC20), vaultBefore);
        _assertLockClear();
    }

    /// @dev At zero fee a repayment that loses part of itself on the way (a
    ///      token charging its sender on transfer) is refused.
    function test_zeroBounds_feeOnTransferRepay_refused() public {
        _zeroBounds();
        _flashSlot(lender2, 0, 10_000 ether, 0);
        _age();
        FeeOnTransferERC20Mock fot = new FeeOnTransferERC20Mock("F", "F", 18);
        vm.etch(mockERC20, address(fot).code);
        FeeOnTransferERC20Mock(mockERC20).setFeeBps(100);
        // Only the borrower's transfers are charged: the loan out arrives
        // whole, the repayment arrives short.
        FeeOnTransferERC20Mock(mockERC20).setChargedSender(address(this));
        uint256 vaultBefore = _vaultBal(lender2, mockERC20);
        vm.expectRevert();
        _flash(1_000 ether, _one(lender2));
        assertEq(_vaultBal(lender2, mockERC20), vaultBefore);
    }

    /// @dev Several free flashes in one transaction leave every vault's
    ///      balance, lending balance (its lien) and tracked holding exact.
    function test_zeroBounds_severalFlashesInOneTx_everyFigureExact() public {
        _zeroBounds();
        _flashSlot(lender2, 0, 3_000 ether, 0);
        _flashSlot(lender3, 0, 2_000 ether, 0);
        _age();
        address[2] memory who = [lender2, lender3];
        uint256[6] memory before;
        for (uint256 i; i < 2; ++i) {
            before[i * 3] = _vaultBal(who[i], mockERC20);
            before[i * 3 + 1] = LendingBalanceFacet(address(diamond)).getLendingBalance(who[i], mockERC20);
            before[i * 3 + 2] = VaultFactoryFacet(address(diamond)).getTrackedHolding(who[i], mockERC20, 0);
        }
        uint256 treasuryBefore = ERC20(mockERC20).balanceOf(_treasury());
        uint256 mineBefore = ERC20(mockERC20).balanceOf(address(this));

        this.flashSeveral(_two(lender2, lender3));

        for (uint256 i; i < 2; ++i) {
            assertEq(_vaultBal(who[i], mockERC20), before[i * 3], "vault balance exact");
            assertEq(
                LendingBalanceFacet(address(diamond)).getLendingBalance(who[i], mockERC20), before[i * 3 + 1], "lien exact"
            );
            assertEq(
                VaultFactoryFacet(address(diamond)).getTrackedHolding(who[i], mockERC20, 0),
                before[i * 3 + 2],
                "tracked exact"
            );
        }
        assertEq(ERC20(mockERC20).balanceOf(_treasury()), treasuryBefore, "treasury unchanged");
        assertEq(ERC20(mockERC20).balanceOf(address(this)), mineBefore, "borrower unchanged");
    }

    /// @dev Five free loans of odd sizes inside one call (one transaction).
    function flashSeveral(address[] calldata s) external {
        require(msg.sender == address(this), "self only");
        uint256[5] memory sizes = [uint256(1), 7, 2_999 ether + 3, 5_000 ether, 1 ether + 1];
        for (uint256 i; i < sizes.length; ++i) {
            require(FlashLoanFacet(address(diamond)).flashLoan(mockERC20, sizes[i], 0, s, "") == 0, "free");
        }
    }

    /// @dev Test 19: a caller that never accepted the Terms is served; a
    ///      flagged caller is refused; on a closing network the caller is
    ///      refused. The lender's own consent keeps its Terms condition.
    function test_caller_noTermsServed_flaggedRefused_closingRefused() public {
        _zeroBounds();
        bytes32 tos = keccak256("flash ToS v1");
        LegalFacet(address(diamond)).publishTos(1, tos);
        // The lender must accept before consenting; the borrower never does.
        vm.prank(lender2);
        vm.expectRevert(abi.encodeWithSelector(LibTerms.TermsNotAccepted.selector, lender2, uint32(1)));
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, true, 0, true, type(uint64).max);
        vm.prank(lender2);
        LegalFacet(address(diamond)).acceptTerms(1, tos);
        _flashSlot(lender2, 0, 1_000 ether, 0);
        _age();
        assertFalse(LegalFacet(address(diamond)).isTermsCurrent(address(this)), "the caller never accepted");
        assertEq(_flash(100 ether, _one(lender2)), 0, "served without the Terms");

        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(address(this), true);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, address(this)));
        _flash(100 ether, _one(lender2));
        m.setFlagged(address(this), false);
        // PLT-065: the borrower's step opens exposure, so an unreadable
        // screen refuses it rather than passing it.
        m.setRevertOnRead(true);
        vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        _flash(100 ether, _one(lender2));
        m.setRevertOnRead(false);

        LegalFacet(address(diamond)).setNetworkClosing(true);
        (, uint64 since) = LegalFacet(address(diamond)).getNetworkClosing();
        vm.expectRevert(abi.encodeWithSelector(LibTerms.NetworkClosing.selector, since));
        _flash(100 ether, _one(lender2));
    }

    /// @dev A consent keeps its own fee: the bounds are tested when a
    ///      consent is set and never again. After the bounds move either way
    ///      an old consent lends at exactly its own fee, and a new consent
    ///      outside the new bounds is refused.
    function test_boundsChanged_oldConsentKeepsItsOwnFee_newOutsideRefused() public {
        _zeroBounds();
        _flashSlot(lender2, 0, 1_000 ether, 0);
        _bounds(20, 30);
        _flashSlot(lender3, 0, 1_000 ether, 30);
        _age();
        // The floor rose above lender2's consent: it still lends free.
        assertEq(_flash(1_000 ether, _one(lender2)), 0, "the old free consent keeps its own fee");
        assertEq(_flash(1_000 ether, _one(lender3)), 3 ether, "the consent at its own 30 bps");
        address lender4 = _newParty("flashLender4");
        vm.prank(lender4);
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashFeeOutOfRange.selector, 0, 20, 30));
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, true, 0, true, type(uint64).max);

        // The ceiling fell below lender3's consent: it still lends at 30 bps.
        _bounds(0, 10);
        assertEq(_flash(1_000 ether, _one(lender3)), 3 ether, "the old priced consent keeps its own fee");
        assertEq(_flash(1_000 ether, _one(lender2)), 0);
        vm.prank(lender4);
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashFeeOutOfRange.selector, 30, 0, 10));
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, true, 30, true, type(uint64).max);
        // A borrower's own fee limit still skips a consent above it.
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashShort.selector, 0, 1_000 ether));
        FlashLoanFacet(address(diamond)).flashLoan(mockERC20, 1_000 ether, 10, _one(lender3), "");
    }

    // ─── The source maximum at its ceiling ─────────────────────────────────

    /// @dev At the governed ceiling (16) a loan drawing from all sixteen
    ///      lenders opens, one vault per lender; a seventeenth is refused by
    ///      the entry and by both views.
    function test_sixteenSources_open_seventeenRefused() public {
        vm.prank(owner);
        FlashLoanFacet(address(diamond)).setFlashMaxSources(16);
        address[] memory s = new address[](17);
        for (uint256 i; i < 17; ++i) {
            s[i] = _newParty(string(abi.encodePacked("flashSrc", vm.toString(i))));
            _flashSlot(s[i], 0, 1_000 ether, 30);
        }
        _age();

        address[] memory sixteen = new address[](16);
        for (uint256 i; i < 16; ++i) sixteen[i] = s[i];
        mode = Mode.Repay;
        uint256 fee = _flash(16_000 ether, sixteen);
        assertGt(fee, 0);
        for (uint256 i; i < 16; ++i) {
            assertGt(ERC20(mockERC20).balanceOf(_vault(s[i])), 1_000 ether, "each source earned its fee share");
        }
        _assertLockClear();

        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashTooManySources.selector, 17, 16));
        _flash(1 ether, s);
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashTooManySources.selector, 17, 16));
        FlashLoanFacet(address(diamond)).flashFee(mockERC20, 1 ether, s);
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashTooManySources.selector, 17, 16));
        FlashLoanFacet(address(diamond)).maxFlashLoan(mockERC20, s);
    }

    // ─── Gaps named by the test gap report (2026-12-06) ──────────────────

    /// @dev Marks `who` as an aggregator adapter (`Storage.isAggregatorAdapter`,
    ///      its slot read by name).
    function _markAdapter(address who) internal {
        bytes32 slot = LibTestStorageSlots.isAggregatorAdapter(who);
        vm.store(address(diamond), slot, bytes32(uint256(1)));
    }

    /// A request for nothing, or from no one, is refused by name.
    function test_requestInvalid_zeroAmountOrNoSources() public {
        _flashSlot(lender2, 0, 1_000 ether, 30);
        _age();
        vm.expectRevert(FlashLoanFacet.FlashRequestInvalid.selector);
        _flash(0, _one(lender2));
        vm.expectRevert(FlashLoanFacet.FlashRequestInvalid.selector);
        _flash(1 ether, new address[](0));
    }

    /// An aggregator adapter may not consent to flash lending, and one
    /// that holds a consent is skipped as blocked.
    function test_adapterLender_consentRefused_heldConsentSkipped() public {
        _flashSlot(lender3, 0, 1_000 ether, 30);
        _flashSlot(lender2, 0, 1_000 ether, 30);
        _age();
        _markAdapter(lender3);
        vm.prank(lender3);
        vm.expectRevert(FlashLoanFacet.FlashAdapterLender.selector);
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, true, 30, true, type(uint64).max);
        mode = Mode.Repay;
        vm.expectEmit(true, false, false, true, address(diamond));
        emit FlashLoanFacet.FlashSourceSkipped(0, FlashLoanFacet.FlashSkipOwnerBlocked.selector);
        _flash(100 ether, _two(lender3, lender2));
    }

    /// Every skipped source is stated by event with its reason, in the
    /// caller's order, and the loan itself by one event naming the sources
    /// used.
    function test_skips_eachStatedByEvent_thenTheLoan() public {
        address none = _newParty("flashNoConsent");
        address fresh = _newParty("flashFresh");
        address dear = _newParty("flashDear");
        address empty = _newParty("flashEmpty");
        address flagged = _newParty("flashFlagged");
        _fundSlot(none, 0, 1_000 ether);
        _flashSlot(fresh, 0, 1_000 ether, 30);
        _flashSlot(dear, 0, 1_000 ether, 30);
        vm.prank(empty);
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(empty);
        _consent(empty, 20);
        _flashSlot(flagged, 0, 1_000 ether, 20);
        _flashSlot(lender2, 0, 1_000 ether, 20);
        _age();
        _consent(fresh, 10);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(flagged, true);

        address[] memory s = new address[](6);
        (s[0], s[1], s[2], s[3], s[4], s[5]) = (none, fresh, dear, empty, flagged, lender2);
        mode = Mode.Repay;
        uint256 amt = 100 ether;
        uint256 fee = (amt * 20 + 9_999) / 10_000;
        vm.expectEmit(true, false, false, true, address(diamond));
        emit FlashLoanFacet.FlashSourceSkipped(0, FlashLoanFacet.FlashSkipNoConsent.selector);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit FlashLoanFacet.FlashSourceSkipped(1, FlashLoanFacet.FlashSkipConsentTooFresh.selector);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit FlashLoanFacet.FlashSourceSkipped(2, FlashLoanFacet.FlashSkipFeeAboveLimit.selector);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit FlashLoanFacet.FlashSourceSkipped(3, FlashLoanFacet.FlashSkipNoBalance.selector);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit FlashLoanFacet.FlashSourceSkipped(4, FlashLoanFacet.FlashSkipOwnerBlocked.selector);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit FlashLoanFacet.FlashLoan(address(this), mockERC20, 100 ether, fee, 1);
        FlashLoanFacet(address(diamond)).flashLoan(mockERC20, 100 ether, 20, s, "");
    }

    /// Each admin setting and a lender's consent are stated by event.
    function test_settingsAndConsent_statedByEvent() public {
        vm.expectEmit(false, false, false, true, address(diamond));
        emit FlashLoanFacet.FlashLendingEnabledSet(false);
        vm.prank(owner);
        FlashLoanFacet(address(diamond)).setFlashLendingEnabled(false);
        vm.expectEmit(false, false, false, true, address(diamond));
        emit FlashLoanFacet.FlashLendingEnabledSet(true);
        vm.prank(owner);
        FlashLoanFacet(address(diamond)).setFlashLendingEnabled(true);

        vm.expectEmit(false, false, false, true, address(diamond));
        emit FlashLoanFacet.FlashMaxSourcesSet(4);
        vm.prank(owner);
        FlashLoanFacet(address(diamond)).setFlashMaxSources(4);

        vm.expectEmit(true, false, false, true, address(diamond));
        emit FlashLoanFacet.FlashAssetOffSet(mockERC20, true);
        vm.prank(owner);
        FlashLoanFacet(address(diamond)).setFlashAssetOff(mockERC20, true);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit FlashLoanFacet.FlashAssetOffSet(mockERC20, false);
        vm.prank(owner);
        FlashLoanFacet(address(diamond)).setFlashAssetOff(mockERC20, false);

        vm.expectEmit(true, true, false, true, address(diamond));
        emit FlashLoanFacet.FlashConsentSet(lender2, mockERC20, true, 30, 0);
        _consent(lender2, 30);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit FlashLoanFacet.FlashConsentSet(lender2, mockERC20, false, 0, 0);
        vm.prank(lender2);
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, false, 0, false, type(uint64).max);
    }

    // ─── The launch check against the real facets ────────────────────────

    /// @dev Route the access-level read to {FirstLevelStandIn}.
    function _routeFirstLevel() private {
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = RiskAccessFacet.assetRiskLevel.selector;
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](1);
        cut[0] = IDiamondCut.FacetCut({
            facetAddress: address(new FirstLevelStandIn()),
            action: IDiamondCut.FacetCutAction.Replace,
            functionSelectors: sel
        });
        vm.prank(owner);
        IDiamondCut(address(diamond)).diamondCut(cut, address(0), "");
    }

    /// @dev The launch check's reads and five probes run against this
    ///      Diamond's own facets (not a stub): at the launch settings
    ///      (bounds 5/5, platform part 0) every probe holds, including a
    ///      consent turned off during a pause, and the platform part reads
    ///      as set and in force at 0. A platform part set above 0 reads as
    ///      Differs.
    function test_launchCheck_realFacets_everyProbeHolds() public {
        _bounds(5, 5);
        _flashSlot(lender2, 0, 10_000 ether, 5);
        _age();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(new MockSanctionsList()));
        // The probes revert their own state, which drops this suite's mocks;
        // the access-level read is answered by a routed stand-in instead.
        _routeFirstLevel();
        address[] memory c = new address[](1);
        c[0] = owner;
        LaunchFlash.Result[5] memory r = LaunchFlash.probes(address(diamond), mockERC20, lender2, c);
        for (uint256 i; i < 5; ++i) {
            assertEq(uint8(r[i].outcome), uint8(LaunchFlash.Outcome.Holds), string.concat("live ", r[i].name, ": ", r[i].detail));
        }
        (LaunchFlash.Outcome o,) = LaunchFlash.platformShare(address(diamond), 0);
        assertEq(uint8(o), uint8(LaunchFlash.Outcome.Holds), "platform part 0");
        vm.prank(owner);
        LibTestFees.setFlashPlatformShareBps(address(diamond), 100);
        (o,) = LaunchFlash.platformShare(address(diamond), 0);
        assertEq(uint8(o), uint8(LaunchFlash.Outcome.Differs), "platform part above 0");

        // The same probes hold on a paused Diamond (the state before launch).
        vm.prank(owner);
        LibTestFees.setFlashPlatformShareBps(address(diamond), 0);
        AdminFacet(address(diamond)).pause();
        r = LaunchFlash.probes(address(diamond), mockERC20, lender2, c);
        for (uint256 i; i < 5; ++i) {
            assertEq(uint8(r[i].outcome), uint8(LaunchFlash.Outcome.Holds), string.concat(r[i].name, ": ", r[i].detail));
        }
    }

    /// @notice What refuses every loan refuses the quotes: the fee quote with
    ///         the loan's own reason, and the most that could be lent is 0.
    function test_quotes_answerNothingWhileNoLoanIsMade() public {
        _flashSlot(lender2, 0, 1_000 ether, 30);
        _age();
        address d = address(diamond);
        address[] memory s = _one(lender2);
        assertEq(FlashLoanFacet(d).maxFlashLoan(mockERC20, s), 1_000 ether, "open");

        vm.prank(owner);
        FlashLoanFacet(d).setFlashLendingEnabled(false);
        _expectNoLoan(s, abi.encodeWithSelector(FlashLoanFacet.FlashLendingDisabled.selector));
        vm.prank(owner);
        FlashLoanFacet(d).setFlashLendingEnabled(true);

        AdminFacet(d).pauseAsset(mockERC20, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        _expectNoLoan(s, abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, mockERC20));
        AdminFacet(d).unpauseAsset(mockERC20, keccak256("lift notice"));

        AdminFacet(d).pause();
        _expectNoLoan(s, abi.encodeWithSelector(LibPausable.EnforcedPause.selector));
        AdminFacet(d).unpause();
        assertEq(FlashLoanFacet(d).maxFlashLoan(mockERC20, s), 0, "the terms wait again after a pause");
        _age();
        assertEq(FlashLoanFacet(d).maxFlashLoan(mockERC20, s), 1_000 ether, "open again");

        LegalFacet(d).setNetworkClosing(true);
        (, uint64 since) = LegalFacet(d).getNetworkClosing();
        _expectNoLoan(s, abi.encodeWithSelector(LibTerms.NetworkClosing.selector, since));
    }

    function _expectNoLoan(address[] memory s, bytes memory refusal) private {
        assertEq(FlashLoanFacet(address(diamond)).maxFlashLoan(mockERC20, s), 0, "nothing to lend");
        vm.expectRevert(refusal);
        FlashLoanFacet(address(diamond)).flashFee(mockERC20, 100 ether, s);
        vm.expectRevert(refusal);
        _flash(100 ether, s);
    }

    /// @notice The most sources of one loan is flash lending's own setting: 8
    ///         until it is set, whatever the instant market's bound is.
    function test_maxSources_ownDefault_andFixedBounds() public {
        vm.prank(owner);
        InstantMarketFacet(address(diamond)).setInstantMaxFills(1);
        (,,, uint8 most) = FlashLoanFacet(address(diamond)).getFlashLendingConfig();
        assertEq(most, 8, "the default");
        (uint16 leastFee, uint16 mostFee, uint8 leastSources, uint8 mostSources) =
            FlashLoanFacet(address(diamond)).getFlashFixedBounds();
        assertEq(leastFee, 0);
        assertEq(mostFee, 30);
        assertEq(leastSources, 2);
        assertEq(mostSources, 16);
    }
}
