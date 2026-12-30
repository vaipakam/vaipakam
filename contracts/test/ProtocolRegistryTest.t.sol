// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ProtocolRegistry} from "../src/governance/ProtocolRegistry.sol";
import {LibChangeLapse} from "../src/libraries/LibChangeLapse.sol";
import {RegistryKeys} from "../src/governance/RegistryKeys.sol";
import {OwnerEpoch} from "../src/governance/OwnerEpoch.sol";
import {LibOutflowLimitBounds} from "../src/governance/LibOutflowLimitBounds.sol";
import {OutflowLimitConfig} from "../src/governance/OutflowLimitConfig.sol";
import {IOutflowLimitConfig} from "../src/interfaces/IOutflowLimitConfig.sol";
import {IProtocolRegistryReader} from "../src/interfaces/IProtocolRegistryReader.sol";

/// @dev A price guard as far as the registry looks: it states a unit.
contract UnitGuard {
    bytes32 public NUMERAIRE_SYMBOL;

    constructor(bytes32 unit) {
        NUMERAIRE_SYMBOL = unit;
    }

    function set(bytes32 unit) external {
        NUMERAIRE_SYMBOL = unit;
    }
}

/// @dev Settings that state whatever they are given, in no bounds.
contract AnyLimits is IOutflowLimitConfig {
    Limits private _l;

    constructor(Limits memory l) {
        _l = l;
    }

    uint64 public trustedMost = 5;

    function setTrustedMost(uint64 most) external {
        trustedMost = most;
    }

    function limits() external view returns (Limits memory) {
        return _l;
    }

    function unitRoom(address) external pure returns (UnitRoom memory r) {}
}

/**
 * @title  ProtocolRegistryTest
 * @notice #3272 — the delayed registry the Diamond and the vaults share:
 *         pointers, the delay and the roles; #3540 — a pointer waits at
 *         least its own minimum; and what the registry looks at before it
 *         writes one: a known key, code, the unit of account and the coded
 *         bounds of the withdrawal limit.
 */
contract ProtocolRegistryTest is Test {
    ProtocolRegistry internal reg;

    address internal constant OWNER = address(0xA11CE);
    address internal constant GUARDIAN = address(0x6A2D);
    address internal constant STRANGER = address(0xBAD);
    /// @dev Two rate references: any contract passes there, so these are the
    ///      values the plain pointer tests move between.
    address internal ref1 = address(new UnitGuard(0));
    address internal ref2 = address(new UnitGuard(0));
    UnitGuard internal guard = new UnitGuard("usd");

    bytes32 internal constant PG = RegistryKeys.PRICE_GUARD;
    bytes32 internal constant KEY = RegistryKeys.RATE_REFERENCE;
    bytes32 internal constant LIMIT = RegistryKeys.OUTFLOW_LIMIT;

    uint256 internal constant DELAY = 3 days;
    /// @dev What every pointer waits while the delay is shorter.
    uint256 internal constant WAIT = 7 days;

    function setUp() public {
        vm.warp(1_000_000);
        reg = _new(DELAY);
    }

    function _seed() internal view returns (bytes32[] memory keys, address[] memory values) {
        keys = new bytes32[](2);
        values = new address[](2);
        (keys[0], keys[1]) = (PG, KEY);
        (values[0], values[1]) = (address(guard), ref1);
    }

    function _new(uint256 delay_) internal returns (ProtocolRegistry) {
        (bytes32[] memory keys, address[] memory values) = _seed();
        return new ProtocolRegistry(OWNER, GUARDIAN, delay_, keys, values);
    }

    function _limits() internal pure returns (IOutflowLimitConfig.Limits memory) {
        return IOutflowLimitConfig.Limits({
            threshold: 1_000e18,
            delay: 24 hours,
            vaultCap: 250_000e18,
            vaultRefill: 24 hours,
            platformCap: 500_000e18,
            platformRefill: 24 hours,
            nftCap: 20,
            nftRefill: 24 hours,
            numeraire: "usd",
            lastWait: 72 hours
        });
    }

    // ── Construction ──────────────────────────────────────────────────

    function test_Constructor_SetsPointersAtOnceAndChecksInputs() public {
        assertEq(reg.pointer(KEY), ref1);
        assertEq(reg.requirePointer(KEY), ref1);
        assertEq(reg.owner(), OWNER);
        assertEq(reg.guardian(), GUARDIAN);
        assertEq(reg.delay(), DELAY);

        (bytes32[] memory keys, address[] memory values) = _seed();
        vm.expectRevert(ProtocolRegistry.LengthMismatch.selector);
        new ProtocolRegistry(OWNER, GUARDIAN, DELAY, keys, new address[](1));
        vm.expectRevert(
            abi.encodeWithSelector(ProtocolRegistry.DelayOutOfRange.selector, 1 days, 3 days, 30 days)
        );
        new ProtocolRegistry(OWNER, GUARDIAN, 1 days, keys, values);
        vm.expectRevert(ProtocolRegistry.ZeroAddress.selector);
        new ProtocolRegistry(OWNER, address(0), DELAY, keys, values);

        values[1] = address(0);
        vm.expectRevert(ProtocolRegistry.ZeroAddress.selector);
        new ProtocolRegistry(OWNER, GUARDIAN, DELAY, keys, values);
        keys[1] = PG;
        values[1] = address(guard);
        vm.expectRevert(ProtocolRegistry.NoChange.selector);
        new ProtocolRegistry(OWNER, GUARDIAN, DELAY, keys, values);
        // The first entry is the price guard, and it states a unit.
        keys[0] = KEY;
        vm.expectRevert(ProtocolRegistry.PriceGuardMissing.selector);
        new ProtocolRegistry(OWNER, GUARDIAN, DELAY, keys, values);
        vm.expectRevert(ProtocolRegistry.PriceGuardMissing.selector);
        new ProtocolRegistry(OWNER, GUARDIAN, DELAY, new bytes32[](0), new address[](0));
        (keys, values) = _seed();
        values[0] = ref1; // states no unit
        vm.expectRevert(abi.encodeWithSelector(ProtocolRegistry.PointerNotThatContract.selector, PG, ref1));
        new ProtocolRegistry(OWNER, GUARDIAN, DELAY, keys, values);
        values[0] = address(0x1101);
        vm.expectRevert(abi.encodeWithSelector(ProtocolRegistry.PointerHasNoCode.selector, PG, address(0x1101)));
        new ProtocolRegistry(OWNER, GUARDIAN, DELAY, keys, values);
        assertEq(reg.NUMERAIRE_SYMBOL(), bytes32("usd"));
    }

    function test_RequirePointer_RefusesAnUnsetKey() public {
        bytes32 unset = LIMIT;
        assertEq(reg.pointer(unset), address(0));
        vm.expectRevert(abi.encodeWithSelector(IProtocolRegistryReader.PointerUnset.selector, unset));
        reg.requirePointer(unset);
    }

    // ── Pointers ──────────────────────────────────────────────────────

    function test_Pointer_WaitsTheDelayThenAnyoneExecutes() public {
        vm.prank(OWNER);
        reg.proposePointer(KEY, ref2);
        (address next, uint256 at) = reg.pendingPointer(KEY);
        assertEq(next, ref2);
        assertEq(at, block.timestamp + WAIT);

        vm.warp(at - 1);
        vm.expectRevert(abi.encodeWithSelector(ProtocolRegistry.TooEarly.selector, at));
        reg.executePointer(KEY);
        assertEq(reg.pointer(KEY), ref1, "unchanged before the delay");

        vm.warp(at);
        vm.prank(STRANGER);
        reg.executePointer(KEY);
        assertEq(reg.pointer(KEY), ref2);
        (, at) = reg.pendingPointer(KEY);
        assertEq(at, 0, "pending cleared");
    }

    function test_Pointer_OnlyOwnerProposes_NoZero_NoSame_OnePending() public {
        vm.prank(STRANGER);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, STRANGER));
        reg.proposePointer(KEY, ref2);

        vm.prank(GUARDIAN);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, GUARDIAN));
        reg.proposePointer(KEY, ref2);

        vm.startPrank(OWNER);
        vm.expectRevert(ProtocolRegistry.ZeroAddress.selector);
        reg.proposePointer(KEY, address(0));
        vm.expectRevert(ProtocolRegistry.NoChange.selector);
        reg.proposePointer(KEY, ref1);
        reg.proposePointer(KEY, ref2);
        vm.expectRevert(ProtocolRegistry.ChangePending.selector);
        reg.proposePointer(KEY, address(guard));
        vm.stopPrank();
    }

    /// @notice Every pointer names a contract the platform calls: an address
    ///         without code is refused when it is proposed, and again when it
    ///         is applied.
    function test_Pointer_RefusesAnAddressWithoutCode() public {
        address wallet = makeAddr("wallet");
        bytes memory refused = abi.encodeWithSelector(ProtocolRegistry.PointerHasNoCode.selector, KEY, wallet);
        vm.prank(OWNER);
        vm.expectRevert(refused);
        reg.proposePointer(KEY, wallet);

        vm.etch(wallet, hex"00");
        vm.prank(OWNER);
        reg.proposePointer(KEY, wallet);
        vm.warp(block.timestamp + WAIT);
        vm.etch(wallet, "");
        vm.expectRevert(refused);
        reg.executePointer(KEY);
        assertEq(reg.pointer(KEY), ref1, "unchanged");

        vm.etch(wallet, hex"00");
        reg.executePointer(KEY);
        assertEq(reg.pointer(KEY), wallet);
    }

    function test_Pointer_GuardianOrOwnerCancels_StrangerCannot() public {
        vm.prank(OWNER);
        reg.proposePointer(KEY, ref2);

        vm.prank(STRANGER);
        vm.expectRevert(abi.encodeWithSelector(ProtocolRegistry.NotOwnerOrGuardian.selector, STRANGER));
        reg.cancelPointer(KEY);

        vm.prank(GUARDIAN);
        reg.cancelPointer(KEY);
        vm.warp(block.timestamp + WAIT);
        vm.expectRevert(ProtocolRegistry.NothingPending.selector);
        reg.executePointer(KEY);
        assertEq(reg.pointer(KEY), ref1);

        vm.prank(OWNER);
        reg.proposePointer(KEY, ref2);
        vm.prank(OWNER);
        reg.cancelPointer(KEY);
        vm.expectRevert(ProtocolRegistry.NothingPending.selector);
        vm.prank(OWNER);
        reg.cancelPointer(KEY);
    }

    // ── The delay ─────────────────────────────────────────────────────

    function test_Delay_RaiseIsInstant_LowerWaitsTheCurrentDelay() public {
        vm.prank(OWNER);
        reg.proposeDelay(7 days);
        assertEq(reg.delay(), 7 days, "a raise applies at once");

        vm.prank(OWNER);
        reg.proposeDelay(4 days);
        (uint256 newDelay, uint256 at) = reg.pendingDelay();
        assertEq(newDelay, 4 days);
        assertEq(at, block.timestamp + 7 days, "a lowering waits the current delay");
        assertEq(reg.delay(), 7 days);

        vm.prank(OWNER);
        vm.expectRevert(ProtocolRegistry.ChangePending.selector);
        reg.proposeDelay(5 days);

        vm.warp(at);
        reg.executeDelay();
        assertEq(reg.delay(), 4 days);
    }

    function test_Delay_RaiseWithdrawsAPendingLowering() public {
        vm.prank(OWNER);
        reg.proposeDelay(10 days);
        vm.prank(OWNER);
        reg.proposeDelay(5 days);
        vm.prank(OWNER);
        reg.proposeDelay(12 days);
        (, uint256 at) = reg.pendingDelay();
        assertEq(at, 0, "the older lowering cannot undo the later raise");
        vm.warp(block.timestamp + 30 days);
        vm.expectRevert(ProtocolRegistry.NothingPending.selector);
        reg.executeDelay();
        assertEq(reg.delay(), 12 days);
    }

    function test_Delay_BoundsAndRoles() public {
        vm.startPrank(OWNER);
        vm.expectRevert(abi.encodeWithSelector(ProtocolRegistry.DelayOutOfRange.selector, 2 days, 3 days, 30 days));
        reg.proposeDelay(2 days);
        vm.expectRevert(abi.encodeWithSelector(ProtocolRegistry.DelayOutOfRange.selector, 31 days, 3 days, 30 days));
        reg.proposeDelay(31 days);
        vm.expectRevert(ProtocolRegistry.NoChange.selector);
        reg.proposeDelay(DELAY);
        vm.stopPrank();

        vm.prank(GUARDIAN);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, GUARDIAN));
        reg.proposeDelay(5 days);

        vm.prank(OWNER);
        reg.proposeDelay(10 days);
        vm.prank(OWNER);
        reg.proposeDelay(5 days);
        vm.prank(GUARDIAN);
        reg.cancelDelay();
        vm.warp(block.timestamp + 10 days);
        vm.expectRevert(ProtocolRegistry.NothingPending.selector);
        reg.executeDelay();
        assertEq(reg.delay(), 10 days);
    }

    /// @notice A pending change keeps the time it was proposed with, whichever
    ///         way the delay later moves.
    function test_Delay_ChangeNeverMovesAPendingExecutionTime() public {
        vm.startPrank(OWNER);
        reg.proposePointer(KEY, ref2);
        vm.stopPrank();
        uint256 pointerAt = block.timestamp + WAIT;

        // A raise does not push the pending changes back...
        vm.prank(OWNER);
        reg.proposeDelay(20 days);
        (, uint256 at) = reg.pendingPointer(KEY);
        assertEq(at, pointerAt);
        vm.warp(pointerAt);
        reg.executePointer(KEY);
        assertEq(reg.pointer(KEY), ref2);

        // ...and a lowering, once applied, does not pull a pending one forward.
        vm.prank(OWNER);
        reg.proposeDelay(3 days);
        (, uint256 lowerAt) = reg.pendingDelay();
        vm.warp(block.timestamp + 1 days);
        vm.prank(OWNER);
        reg.proposePointer(KEY, ref1);
        (, uint256 longAt) = reg.pendingPointer(KEY);
        assertEq(longAt, block.timestamp + 20 days);
        vm.warp(lowerAt);
        reg.executeDelay();
        assertEq(reg.delay(), 3 days);
        (, at) = reg.pendingPointer(KEY);
        assertEq(at, longAt, "the eta is the one it was proposed with");
        vm.expectRevert(abi.encodeWithSelector(ProtocolRegistry.TooEarly.selector, longAt));
        reg.executePointer(KEY);
    }

    // ── Per-key minimum (#3540) ───────────────────────────────────────

    /// @dev `PriceGuardConfigTest` keeps the 7 days equal to the guard's own floor.
    function test_MinDelayFor_EveryPointerIsSevenDays() public view {
        assertEq(reg.PRICE_GUARD_MIN_DELAY(), WAIT);
        bytes32[3] memory keys = [PG, KEY, LIMIT];
        for (uint256 i; i < 3; ++i) {
            assertEq(reg.minDelayFor(keys[i]), WAIT);
            assertEq(reg.waitFor(keys[i]), WAIT);
        }
        assertEq(reg.minDelayFor("later"), reg.MIN_DELAY());
    }

    function test_PriceGuardPointer_CannotExecuteBeforeSevenDays() public {
        address v2 = address(new UnitGuard("usd"));
        vm.prank(OWNER);
        reg.proposePointer(PG, v2);
        (, uint256 at) = reg.pendingPointer(PG);
        assertEq(at, block.timestamp + WAIT, "the guard's minimum, not the 3-day delay");

        vm.warp(at - 1);
        vm.expectRevert(abi.encodeWithSelector(ProtocolRegistry.TooEarly.selector, at));
        reg.executePointer(PG);
        assertEq(reg.pointer(PG), address(guard), "unchanged before seven days");
        vm.warp(at);
        reg.executePointer(PG);
        assertEq(reg.pointer(PG), v2);
    }

    function test_Pointer_WaitsTheDelayWhenItIsLonger() public {
        ProtocolRegistry r = _new(10 days);
        vm.prank(OWNER);
        r.proposePointer(KEY, ref2);
        (, uint256 at) = r.pendingPointer(KEY);
        assertEq(at, block.timestamp + 10 days);
    }

    // ── What stands behind a pointer ──────────────────────────────────

    function test_Probe_RefusesAnUnknownKeyAndAnAddressWithNoCode() public {
        vm.startPrank(OWNER);
        vm.expectRevert(abi.encodeWithSelector(ProtocolRegistry.UnknownKey.selector, bytes32("other")));
        reg.proposePointer("other", ref2);
        address empty = makeAddr("empty");
        bytes32[3] memory keys = [PG, KEY, LIMIT];
        for (uint256 i; i < 3; ++i) {
            vm.expectRevert(abi.encodeWithSelector(ProtocolRegistry.PointerHasNoCode.selector, keys[i], empty));
            reg.proposePointer(keys[i], empty);
        }
        vm.stopPrank();
    }

    function test_Probe_APriceGuardStatesTheRegistrysUnit() public {
        address eur = address(new UnitGuard("eur"));
        AnyLimits other = new AnyLimits(_limits());
        vm.startPrank(OWNER);
        vm.expectRevert(
            abi.encodeWithSelector(ProtocolRegistry.PointerInAnotherUnit.selector, PG, bytes32("eur"), bytes32("usd"))
        );
        reg.proposePointer(PG, eur);
        // Another contract of ours is not a price guard.
        vm.expectRevert(abi.encodeWithSelector(ProtocolRegistry.PointerNotThatContract.selector, PG, address(other)));
        reg.proposePointer(PG, address(other));
        vm.stopPrank();
    }

    /// What stood there at the proposal is looked at again at the execution.
    function test_Probe_RunsAgainAtTheExecution() public {
        UnitGuard v2 = new UnitGuard("usd");
        vm.prank(OWNER);
        reg.proposePointer(PG, address(v2));
        vm.warp(block.timestamp + WAIT);
        v2.set("eur");
        vm.expectRevert(
            abi.encodeWithSelector(ProtocolRegistry.PointerInAnotherUnit.selector, PG, bytes32("eur"), bytes32("usd"))
        );
        reg.executePointer(PG);
        assertEq(reg.pointer(PG), address(guard));
        (address next,) = reg.pendingPointer(PG);
        assertEq(next, address(v2), "it still waits, for a cancel or for the contract to be right");
    }

    function test_Probe_TheWithdrawalLimitStaysInsideItsBounds() public {
        IOutflowLimitConfig.Limits memory l = _limits();
        address good = address(new OutflowLimitConfig(OWNER, GUARDIAN, l));
        l.threshold = 50_001e18;
        address loose = address(new AnyLimits(l));
        l = _limits();
        l.vaultCap = 300_000e18;
        address narrow = address(new AnyLimits(l));
        l = _limits();
        l.numeraire = "eur";
        address eur = address(new OutflowLimitConfig(OWNER, GUARDIAN, l));

        vm.startPrank(OWNER);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibOutflowLimitBounds.LimitOutOfBounds.selector, uint8(0), 50_001e18, 100e18, 50_000e18
            )
        );
        reg.proposePointer(LIMIT, loose);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibOutflowLimitBounds.PlatformRoomBelowVaultRooms.selector, 500_000e18, 300_000e18
            )
        );
        reg.proposePointer(LIMIT, narrow);
        AnyLimits trusting = new AnyLimits(_limits());
        trusting.setTrustedMost(11);
        vm.expectRevert(
            abi.encodeWithSelector(LibOutflowLimitBounds.LimitOutOfBounds.selector, uint8(5), 11, 1, 10)
        );
        reg.proposePointer(LIMIT, address(trusting));
        vm.expectRevert(
            abi.encodeWithSelector(ProtocolRegistry.PointerInAnotherUnit.selector, LIMIT, bytes32("eur"), bytes32("usd"))
        );
        reg.proposePointer(LIMIT, eur);
        vm.expectRevert(
            abi.encodeWithSelector(ProtocolRegistry.PointerNotThatContract.selector, LIMIT, address(guard))
        );
        reg.proposePointer(LIMIT, address(guard));

        reg.proposePointer(LIMIT, good);
        vm.stopPrank();
        vm.warp(block.timestamp + WAIT);
        reg.executePointer(LIMIT);
        assertEq(reg.pointer(LIMIT), good);
    }

    // ── Roles ─────────────────────────────────────────────────────────

    /// What the old owner proposed is void once the new one has accepted.
    function test_AChangeOfOwnerVoidsWhatWaits() public {
        vm.startPrank(OWNER);
        reg.proposeDelay(10 days);
        reg.proposeDelay(5 days);
        reg.proposePointer(KEY, ref2);
        reg.transferOwnership(address(0x7117));
        vm.stopPrank();
        (address next,) = reg.pendingPointer(KEY);
        assertEq(next, ref2, "the offer alone voids nothing");
        vm.prank(address(0x7117));
        reg.acceptOwnership();

        (address n, uint256 at) = reg.pendingPointer(KEY);
        assertEq(n, address(0));
        assertEq(at, 0);
        (, at) = reg.pendingDelay();
        assertEq(at, 0);
        vm.warp(block.timestamp + 30 days);
        bytes memory void_ = abi.encodeWithSelector(OwnerEpoch.ChangeFromEarlierOwner.selector, uint64(1), uint64(2));
        vm.expectRevert(void_);
        reg.executePointer(KEY);
        vm.expectRevert(void_);
        reg.executeDelay();
        vm.prank(GUARDIAN);
        vm.expectRevert(ProtocolRegistry.NothingPending.selector);
        reg.cancelPointer(KEY);

        // It stands in nobody's way.
        vm.startPrank(address(0x7117));
        reg.proposePointer(KEY, ref2);
        reg.proposeDelay(6 days);
        vm.stopPrank();
        (, at) = reg.pendingPointer(KEY);
        vm.warp(at);
        reg.executePointer(KEY);
        assertEq(reg.pointer(KEY), ref2);
    }

    function test_Roles_GuardianSetByOwner_RenounceDisabled() public {
        vm.prank(STRANGER);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, STRANGER));
        reg.setGuardian(STRANGER);

        vm.prank(OWNER);
        vm.expectRevert(ProtocolRegistry.ZeroAddress.selector);
        reg.setGuardian(address(0));

        vm.prank(OWNER);
        reg.setGuardian(address(0x5AFE));
        assertEq(reg.guardian(), address(0x5AFE));

        vm.prank(OWNER);
        vm.expectRevert(ProtocolRegistry.RenounceDisabled.selector);
        reg.renounceOwnership();
        assertEq(reg.owner(), OWNER);

        vm.prank(OWNER);
        reg.transferOwnership(address(0x7117));
        assertEq(reg.owner(), OWNER, "two-step: not moved until accepted");
        vm.prank(address(0x7117));
        reg.acceptOwnership();
        assertEq(reg.owner(), address(0x7117));
    }

    // ── A waiting change lapses ───────────────────────────────────────

    /// @dev Each kind of change runs up to the last second of its 14 days.
    ///      After it, it is refused by name, reads as none, and the same
    ///      change can be proposed again with a full wait.
    function test_Changes_LapseThenCanBeProposedAgain() public {
        uint256 t0 = vm.getBlockTimestamp();
        vm.startPrank(OWNER);
        reg.proposeDelay(4 days); // a raise, at once, so there is room to lower
        reg.proposePointer(KEY, ref2);
        reg.proposeDelay(DELAY);
        vm.stopPrank();
        assertEq(reg.waitingChanges(), 2);

        vm.warp(t0 + WAIT + 14 days);
        (, uint256 at) = reg.pendingPointer(KEY);
        assertEq(at, t0 + WAIT, "open through its last second");

        vm.warp(t0 + WAIT + 14 days + 1);
        vm.expectRevert(abi.encodeWithSelector(LibChangeLapse.ChangeLapsed.selector, t0 + WAIT + 14 days));
        reg.executePointer(KEY);
        vm.expectRevert(abi.encodeWithSelector(LibChangeLapse.ChangeLapsed.selector, t0 + 4 days + 14 days));
        reg.executeDelay();
        address next;
        (next, at) = reg.pendingPointer(KEY);
        assertEq(next, address(0));
        assertEq(at, 0);
        (, at) = reg.pendingDelay();
        assertEq(at, 0);

        vm.startPrank(OWNER);
        reg.proposePointer(KEY, ref2);
        reg.proposeDelay(DELAY);
        vm.stopPrank();
        assertEq(reg.waitingChanges(), 2, "replaced, not added");
        vm.warp(vm.getBlockTimestamp() + WAIT);
        reg.executePointer(KEY);
        reg.executeDelay();
        assertEq(reg.pointer(KEY), ref2);
        assertEq(reg.delay(), DELAY);
        assertEq(reg.waitingChanges(), 0);
    }
}
