// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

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
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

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
        LendingBalanceFacet(address(diamond)).addLendingBalance(mockERC20, capital);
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
                    LendingBalanceFacet.withdrawLendingBalance.selector, lender2, mockERC20, uint256(1)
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

    /// @dev The next ordinary call enters (the lock is transient and closed).
    function _assertLockClear() internal view {
        FlashLoanFacet(address(diamond)).getFlashLendingConfig();
    }

    // ─── 2/3. Several lenders, one balance over two slots ─────────────────

    function test_severalLenders_eachAtOwnFee_balanceSpansSlots_oneVaultCallEach() public {
        _fundSlot(lender2, 0, 1_000 ether);
        _flashSlot(lender2, 1, 1_000 ether, 10);
        _flashSlot(lender3, 0, 1_000 ether, 50);
        _age();
        uint256 free2 = _vaultFree(lender2, mockERC20);
        uint256 free3 = _vaultFree(lender3, mockERC20);
        (,,, uint256 bal2) = FlashLoanFacet(address(diamond)).getFlashConsent(lender2, mockERC20);
        assertEq(bal2, 2_000 ether, "the balance is the capital behind both slots");

        vm.recordLogs();
        uint256 fee = _flash(2_500 ether, _two(lender2, lender3));

        // 2,000 from lender2's balance at 10 bps + 500 from lender3's at 50 bps.
        assertEq(fee, 2 ether + 2.5 ether);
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
        _flashSlot(lender3, 0, 1_000 ether, 90);
        _age();
        // A fresh consent: lender2 re-sets it now.
        _consent(lender2, 30);
        address[] memory s = _two(lender2, lender3);
        // lender2 too fresh, lender3 above the 50 bps limit.
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashShort.selector, 0, 100 ether));
        FlashLoanFacet(address(diamond)).flashLoan(mockERC20, 100 ether, 50, s, "");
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
        (bool on, uint16 fee,,) = FlashLoanFacet(address(diamond)).getFlashConsent(lender2, mockERC20);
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
        calls[1] = MulticallFacet.Call({
            callData: abi.encodeWithSelector(
                LendingBalanceFacet.addLendingBalance.selector, mockERC20, 1_000 ether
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
        (bool on, uint16 fee,, uint256 bal) = FlashLoanFacet(address(diamond)).getFlashConsent(lender3, mockERC20);
        assertTrue(on);
        assertEq(fee, 25);
        assertEq(bal, 1_000 ether);
    }

    function test_feeOutsideBounds_refused() public {
        vm.prank(lender2);
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashFeeOutOfRange.selector, 0, 1, 100));
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, true, 0, true, type(uint64).max);
        vm.prank(lender2);
        vm.expectRevert(abi.encodeWithSelector(FlashLoanFacet.FlashFeeOutOfRange.selector, 101, 1, 100));
        FlashLoanFacet(address(diamond)).setFlashConsent(mockERC20, true, 101, true, type(uint64).max);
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
        (bool on, uint16 fee,,) = FlashLoanFacet(address(diamond)).getFlashConsent(lender2, mockERC20);
        assertFalse(on);
        assertEq(fee, 0);

        AdminFacet(address(diamond)).unpause();
        _consent(lender2, 30);
        (on,,,) = FlashLoanFacet(address(diamond)).getFlashConsent(lender2, mockERC20);
        assertTrue(on);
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
}
