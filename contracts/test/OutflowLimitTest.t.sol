// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibVaultWaiting} from "../src/vault/LibVaultWaiting.sol";
import {VaultProtectionBase} from "../src/vault/VaultProtectionBase.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {MockLimitSettings} from "./mocks/MockLimitSettings.sol";
import {VaultLimit} from "../src/vault/VaultLimit.sol";
import {VaultProtection} from "../src/vault/VaultProtection.sol";
import {VaultOwnLimits} from "../src/vault/VaultOwnLimits.sol";
import {VaultRecovery} from "../src/vault/VaultRecovery.sol";
import {LibTestNftSend} from "./helpers/LibTestNftSend.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {VaultPayoutFacet} from "../src/facets/VaultPayoutFacet.sol";
import {OracleAdminFacet} from "../src/facets/OracleAdminFacet.sol";
import {OutflowLimitViewFacet} from "../src/facets/OutflowLimitViewFacet.sol";
import {OutflowLimitConfig} from "../src/governance/OutflowLimitConfig.sol";
import {LibChangeLapse} from "../src/libraries/LibChangeLapse.sol";
import {IOutflowLimitConfig} from "../src/interfaces/IOutflowLimitConfig.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {IPriceSilence} from "../src/interfaces/IPriceSilence.sol";
import {LibOutflowLimitBounds} from "../src/governance/LibOutflowLimitBounds.sol";
import {OwnerEpoch} from "../src/governance/OwnerEpoch.sol";
import {RegistryKeys} from "../src/governance/RegistryKeys.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibOutflowLimiter} from "../src/libraries/LibOutflowLimiter.sol";
import {LibOutflowRule} from "../src/libraries/LibOutflowRule.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {LibPriceGuard} from "../src/libraries/LibPriceGuard.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {OutflowLimitBase} from "./helpers/OutflowLimitBase.sol";

/// @dev A guard read that spends nearly all the gas it is given, then answers
///      a vouched price of $1.
contract BurningPriceRead {
    function getAssetPriceStatus(address) external view returns (IPriceGuard.PriceStatus, uint256, uint8) {
        while (gasleft() > 20_000) {}
        return (IPriceGuard.PriceStatus.Priced, 1e8, 8);
    }
}

/**
 * @title  OutflowLimitTest
 * @notice #3206 — the withdrawal limit, stage 1 (the platform's line): the
 *         24-hour meter and its threshold, the pending reservation, the
 *         vault's and the platform's room in the unit of account, the NFT
 *         count, the wait-first rule (a withdrawal waits, it is never refused
 *         for the limit), the part release, the escape (counted, never
 *         waits), the full queue, and the settings contract's bounds and
 *         delays.
 */
contract OutflowLimitTest is OutflowLimitBase {
    /// @notice {payableNow} is the tightest of the threshold and the two
    ///         rooms, exact to one unit against {wouldWait}; an asset with no
    ///         price has none, and one whose price is not vouched for pays 0.
    function testPayableNowIsTheTightestLimit() public {
        assertEq(_lim().payableNow(user, address(token), 5_000 ether), 1_000 ether, "the threshold");
        assertEq(_lim().payableNow(user, address(token), 400 ether), 400 ether, "all of a smaller ask");
        (uint8 r,,) = _lim().wouldWait(user, K20, address(token), 1_000 ether, user);
        assertEq(r, LibOutflowRule.REASON_NONE, "that amount pays");
        (r,,) = _lim().wouldWait(user, K20, address(token), 1_000 ether + 1, user);
        assertTrue(r != LibOutflowRule.REASON_NONE, "one more waits");

        _deposit(user, token, 2_000 ether);
        assertEq(_withdraw(user, token, 250 ether + 1), 0, "paid at once");
        assertEq(_lim().payableNow(user, address(token), 5_000 ether), 749 ether, "counted in whole units, rounded up");

        IOutflowLimitConfig.Limits memory l = _limits(500e18, 500_000e18, 20);
        mockCfg.set(l);
        _point(address(mockCfg));
        assertEq(_lim().payableNow(other, address(token), 5_000 ether), 500 ether, "the vault's room");
        l.platformCap = 300e18;
        mockCfg.set(l);
        assertLt(_lim().payableNow(other, address(token), 5_000 ether), 300 ether, "the platform's room, partly drawn");

        assertEq(_lim().payableNow(user, address(bare), 5_000 ether), 5_000 ether, "no price, no limit");
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        assertEq(_lim().payableNow(user, address(token), 1), 0, "a price not vouched for waits");
    }

    /// @notice Both rooms' reads say whether the room applies to the asset:
    ///         it binds, it doesn't exist for an asset with no price (its
    ///         figures are 0 then), or the withdrawal waits for the price or
    ///         for the unit of account, whatever the room holds.
    function testTheRoomsReadsSayWhatTheRoomDoes() public {
        IOutflowLimitConfig.Limits memory l = _limits(250_000e18, 500_000e18, 20);
        mockCfg.set(l);
        _point(address(mockCfg));
        _assertRooms(address(token), l, LibOutflowRule.RoomState.InForce);
        _assertRooms(address(bare), l, LibOutflowRule.RoomState.None);

        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        _assertRooms(address(token), l, LibOutflowRule.RoomState.PriceNotTrusted);
        _price(address(token), IPriceGuard.PriceStatus.Priced);

        l.numeraire = bytes32("eur");
        mockCfg.set(l);
        _assertRooms(address(token), l, LibOutflowRule.RoomState.OtherUnit);
        _assertRooms(address(bare), l, LibOutflowRule.RoomState.None);
    }

    /// @dev `asset`'s two rooms, both full, as `l` sets them.
    function _assertRooms(address asset, IOutflowLimitConfig.Limits memory l, LibOutflowRule.RoomState want)
        private
        view
    {
        bool none = want == LibOutflowRule.RoomState.None;
        (uint256 capacity, uint256 left, uint256 refill, LibOutflowRule.RoomState state) = _lim().withdrawRoom(asset);
        assertEq(uint8(state), uint8(want), "the platform's room: what it does");
        assertEq(capacity, none ? 0 : l.platformCap, "the platform's room: whole");
        assertEq(left, none ? 0 : l.platformCap, "the platform's room: left");
        assertEq(refill, none ? 0 : l.platformRefill, "the platform's room: refill");
        (capacity, left, refill, state) = _lim().vaultWithdrawRoom(user, asset);
        assertEq(uint8(state), uint8(want), "the vault's room: what it does");
        assertEq(capacity, none ? 0 : l.vaultCap, "the vault's room: whole");
        assertEq(left, none ? 0 : l.vaultCap, "the vault's room: left");
        assertEq(refill, none ? 0 : l.vaultRefill, "the vault's room: refill");
    }

    // ─── The threshold ───────────────────────────────────────────────────

    /// @custom:spec VLT-054 unit
    function testExactlyTheThresholdPaysAtOnce() public {
        _deposit(user, token, 2_000 ether);
        uint256 w0 = token.balanceOf(user);
        assertEq(_withdraw(user, token, 1_000 ether), 0, "exactly $1,000 pays");
        assertEq(token.balanceOf(user) - w0, 1_000 ether);
        (uint256 total,,,) = _lim().withdrawWindow(user);
        assertEq(total, 1_000, "counted in whole units");
    }

    /// @custom:spec VLT-054 functional
    /// @custom:spec VLT-054 extra
    /// @custom:spec VLT-700 unit
    /// @custom:spec VLT-700 process withdrawal-held-by-the-limit.ask-a-withdrawal-the-limit-holds
    function testCrossingTheThresholdQueuesTheWholeWithdrawal() public {
        _deposit(user, token, 2_000 ether);
        _withdraw(user, token, 1_000 ether);
        uint256 w0 = token.balanceOf(user);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LibOutflowLimiter.OutflowQueuedByLimit(
            user, address(token), 1, 1 ether, 1e18, LibOutflowRule.REASON_THRESHOLD, uint64(block.timestamp + 24 hours), 0
        );
        uint256 id = _withdraw(user, token, 1 ether);
        assertEq(id, 1, "queued, not refused");
        assertEq(token.balanceOf(user), w0, "nothing paid");
        LibVaipakam.PendingPayout memory r = _row(id);
        assertEq(r.amount, 1 ether, "queued whole");
        assertEq(r.releaseAt, block.timestamp + 24 hours, "waits the delay");
        assertEq(r.limitReason, LibOutflowRule.REASON_THRESHOLD);
        (, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertEq(reserved, 1, "its value is reserved");
    }

    /// @custom:spec VLT-054 extra
    /// @custom:spec VLT-705 process withdrawal-held-by-the-limit.cancel
    function testAQueuedRowHoldsBackASmallWithdrawalAndACancelFreesIt() public {
        _deposit(user, token, 10_000 ether);
        uint256 big = _withdraw(user, token, 5_000 ether);
        assertGt(big, 0, "over the threshold on its own");
        uint256 small = _withdraw(user, token, 10 ether);
        assertGt(small, 0, "the pending reservation holds the small one back");
        vm.prank(user);
        _pay().cancelPayout(big);
        vm.prank(user);
        _pay().cancelPayout(small);
        (, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertEq(reserved, 0, "cancel removes both from the reservation");
        assertEq(_withdraw(user, token, 10 ether), 0, "then it pays");
    }

    /// @custom:spec VLT-054 process withdrawal-held-by-the-limit.ask-a-withdrawal-the-limit-holds
    /// @custom:spec VLT-703 unit
    function testAReleaseCountsWhenPaidSoTheNextRequestWaits() public {
        _deposit(user, token, 20_000 ether);
        uint256 id = _withdraw(user, token, 10_000 ether);
        vm.warp(block.timestamp + 26 hours);
        uint256 w0 = token.balanceOf(user);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - w0, 10_000 ether);
        (uint256 total, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertEq(total, 10_000, "counted at release, however long it waited");
        assertEq(reserved, 0);
        assertGt(_withdraw(user, token, 1_000 ether), 0, "a request right after waits");
    }

    /// @custom:spec VLT-703 extra
    function testAnHourIsCountedForTwentyFourToTwentyFiveHours() public {
        vm.warp(1_000 * 1 hours + 59 minutes); // 00:59 of some hour
        _deposit(user, token, 3_000 ether);
        _withdraw(user, token, 1_000 ether);
        vm.warp(block.timestamp + 23 hours + 59 minutes); // 00:58 the next day
        assertGt(_withdraw(user, token, 1 ether), 0, "still counted");
        vm.prank(user);
        _pay().cancelPayout(1);
        vm.warp(block.timestamp + 2 minutes); // the hour has left the window
        assertEq(_withdraw(user, token, 1 ether), 0, "the slot cleared");
    }

    // ─── Prices ──────────────────────────────────────────────────────────

    /// @custom:spec VLT-057 unit
    /// @custom:spec VLT-057 extra
    function testAnAssetWithNoPriceCountsZeroAndHasNoRoom() public {
        _deposit(user, bare, 1_500_000 ether);
        assertEq(_withdraw(user, bare, 1_500_000 ether), 0, "no price: counts 0, no room");
        (uint256 total,,,) = _lim().withdrawWindow(user);
        assertEq(total, 0);
    }

    /// @custom:spec VLT-057 extra
    /// @custom:spec VLT-702 extra
    function testADistrustedPriceDelaysAndTheReleaseWaitsForIt() public {
        _deposit(user, token, 100 ether);
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        uint256 id = _withdraw(user, token, 10 ether);
        assertGt(id, 0, "a price not vouched for delays, never values at 0");
        assertEq(_row(id).limitReason, LibOutflowRule.REASON_PRICE);
        vm.warp(block.timestamp + 24 hours);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibOutflowRule.OutflowWaitsForPrice.selector, address(token), uint8(IPriceGuard.PriceStatus.Divergent)
            )
        );
        _pay().releasePayout(id);
        _price(address(token), IPriceGuard.PriceStatus.Priced);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
    }

    function testAnotherUnitOfAccountDelaysEveryValuedWithdrawal() public {
        mockCfg.set(
            IOutflowLimitConfig.Limits({
                threshold: type(uint128).max,
                delay: 24 hours,
                vaultCap: type(uint128).max,
                vaultRefill: 1 hours,
                platformCap: type(uint128).max,
                platformRefill: 1 hours,
                nftCap: 100,
                nftRefill: 1 hours,
                numeraire: bytes32("eur"),
                lastWait: 48 hours
            })
        );
        _point(address(mockCfg));
        _deposit(user, token, 100 ether);
        uint256 id = _withdraw(user, token, 1 ether);
        assertEq(_row(id).limitReason, LibOutflowRule.REASON_NUMERAIRE, "waits until re-anchored");
    }

    // ─── Rooms ───────────────────────────────────────────────────────────

    /// @custom:spec VLT-055 unit
    /// @custom:spec VLT-055 extra
    /// @custom:spec VLT-702 unit
    /// @custom:spec VLT-702 process withdrawal-held-by-the-limit.release-in-part-a-room-being-short
    /// @custom:spec VLT-702 process withdrawal-held-by-the-limit.release-the-rest
    function testAReleasePaysWhatTheVaultRoomAllowsAndKeepsTheRest() public {
        cfg.propose(LibOutflowLimitBounds.Param.VaultRoom, 100_000e18, 24 hours); // a tightening: now
        _deposit(user, token, 250_000 ether);
        uint256 id = _withdraw(user, token, 250_000 ether);
        uint64 releaseAt = _row(id).releaseAt;
        vm.warp(releaseAt);
        _pay().releasePayout(id);
        LibVaipakam.PendingPayout memory r = _row(id);
        assertEq(r.state, LibProtectedAccount.ROW_QUEUED, "the row stays");
        assertEq(r.amount, 150_000 ether, "it shows what is left");
        assertEq(r.releaseAt, releaseAt, "with the time it already served");
        vm.expectRevert(
            // The vault's own line is asked first, and it has no shared room.
            abi.encodeWithSelector(
                LibOutflowRule.OutflowRoomEmpty.selector, address(token), 0, LibOutflowRule.NO_SHARED_ROOM
            )
        );
        _pay().releasePayout(id);
        vm.warp(uint256(releaseAt) + 24 hours);
        _pay().releasePayout(id);
        assertEq(_row(id).amount, 50_000 ether);
        vm.warp(uint256(releaseAt) + 48 hours);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED, "drained over three refills");
        (, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertEq(reserved, 0, "every part left the reservation");
    }

    /// @custom:spec VLT-055 extra
    /// @custom:spec VLT-058 extra
    /// @custom:spec VLT-720 unit
    /// @custom:spec VLT-721 extra
    function testThePlatformRoomMakesAWithdrawalWaitAndPausesNothing() public {
        mockCfg.set(
            IOutflowLimitConfig.Limits({
                threshold: type(uint128).max,
                delay: 24 hours,
                vaultCap: type(uint128).max,
                vaultRefill: 1 hours,
                platformCap: 100e18,
                platformRefill: 24 hours,
                nftCap: 100,
                nftRefill: 1 hours,
                numeraire: bytes32("usd"),
                lastWait: 48 hours
            })
        );
        _point(address(mockCfg));
        _deposit(user, token, 100 ether);
        _deposit(other, token, 100 ether);
        assertEq(_withdraw(user, token, 60 ether), 0, "within the platform room");
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LibOutflowLimiter.OutflowQueuedByLimit(
            other,
            address(token),
            1,
            41 ether,
            41e18,
            LibOutflowRule.REASON_PLATFORM_ROOM,
            uint64(block.timestamp + 24 hours),
            40e18
        );
        uint256 id = _withdraw(other, token, 41 ether);
        assertEq(_row(id).limitReason, LibOutflowRule.REASON_PLATFORM_ROOM, "another vault waits");
        assertFalse(LibPausableView(address(diamond)).paused(), "the limit pauses nothing");
        (uint256 capacity, uint256 roomNow,,) = _lim().withdrawRoom(address(token));
        assertEq(capacity, 100e18);
        assertEq(roomNow, 40e18, "a held withdrawal draws nothing");
    }

    /// A room drawn often refills at its stated rate: the fraction of a unit
    /// earned between draws is kept. Cap 5 a day, one NFT every 4 hours: by
    /// hour 20 the count has refilled 4 and the sixth pays at once.
    function testARoomDrawnOftenKeepsTheFractionItEarned() public {
        cfg.propose(LibOutflowLimitBounds.Param.NftRoom, 5, 24 hours);
        for (uint256 i = 1; i <= 6; ++i) {
            nft.mint(user, i);
            LibTestNftSend.send(address(diamond), user, LibVaipakam.AssetType.ERC721, address(nft), i, 1);
        }
        uint256 t0 = block.timestamp;
        for (uint256 i = 1; i <= 6; ++i) {
            vm.warp(t0 + (i - 1) * 4 hours);
            vm.prank(user);
            assertEq(_depo().withdrawFromVault(user, K721, address(nft), i, 1, user, 1), 0, "paid at once");
        }
    }

    /// @custom:spec VLT-057 extra
    function testTheNftCountMakesTheNextNftWait() public {
        cfg.propose(LibOutflowLimitBounds.Param.NftRoom, 5, 24 hours);
        for (uint256 i = 1; i <= 6; ++i) {
            nft.mint(user, i);
            LibTestNftSend.send(address(diamond), user, LibVaipakam.AssetType.ERC721, address(nft), i, 1);
        }
        for (uint256 i = 1; i <= 5; ++i) {
            vm.prank(user);
            assertEq(_depo().withdrawFromVault(user, K721, address(nft), i, 1, user, 1), 0);
        }
        vm.prank(user);
        uint256 id = _depo().withdrawFromVault(user, K721, address(nft), 6, 1, user, 1);
        assertEq(_row(id).limitReason, LibOutflowRule.REASON_NFT_ROOM, "the sixth waits");
    }

    // ─── The queue ───────────────────────────────────────────────────────

    /// @custom:spec VLT-701 functional withdrawal-held-by-the-limit.not-asked.ask-a-withdrawal-the-limit-holds.owner
    function testAFullQueueRefusesByNameForAnUnprotectedAccount() public {
        _deposit(user, token, 20_000 ether);
        for (uint256 i; i < 16; ++i) {
            assertGt(_withdraw(user, token, 1_001 ether), 0);
        }
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.TooManyPendingRows.selector, uint256(16)));
        _depo().withdrawFromVault(user, K20, address(token), 0, 1_001 ether, user, 1_001 ether);
    }

    /// @custom:spec VLT-704 extra
    function testAnEarlyReleaseIsRefused() public {
        _deposit(user, token, 5_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        vm.expectRevert(
            abi.encodeWithSelector(LibProtectedAccount.PayoutNotDue.selector, id, block.timestamp + 24 hours)
        );
        _pay().releasePayout(id);
    }

    // ─── The escape ──────────────────────────────────────────────────────

    /// @custom:spec VLT-093 unit
    /// @custom:spec VLT-093 extra
    function testTheEscapePaysAtOnceAndIsCounted() public {
        _deposit(user, token, 50_000 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT);
        uint256 w0 = token.balanceOf(user);
        vm.prank(user);
        _pay().escapeWithdraw(K20, address(token), 0, 50_000 ether, user);
        assertEq(token.balanceOf(user) - w0, 50_000 ether, "never waits");
        (uint256 total,,,) = _lim().withdrawWindow(user);
        assertEq(total, 50_000, "and is counted");
    }

    /// The escape stays open whatever the settings' address answers: a new
    /// one and a waiting row's are paid, and stated as uncounted.
    function testTheEscapePaysWhenTheSettingsCannotBeRead() public {
        _deposit(user, token, 60_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT);
        // The vault's code names its own settings contract, read when that code
        // was made and never replaced: only the platform's can go missing.
        _vaultSettings().set(address(cfg));
        address wrong = makeAddr("wrongSettings");
        bytes memory ask = abi.encodeCall(IOutflowLimitConfig.limits, ());
        for (uint256 i; i < 5; ++i) {
            uint256 snap = vm.snapshotState();
            if (i == 0) _unset();
            if (i == 1) _point(wrong); // no code there
            if (i == 2) {
                _point(address(mockCfg));
                vm.mockCallRevert(address(mockCfg), ask, "");
            }
            if (i == 3) {
                _point(address(mockCfg));
                mockCfg.set(_limits(0, 1, 1)); // a room of zero
            }
            if (i == 4) {
                _point(address(mockCfg));
                uint256[9] memory words;
                for (uint256 k; k < 9; ++k) words[k] = type(uint256).max;
                vm.mockCall(address(mockCfg), ask, abi.encode(words));
            }
            uint256 w0 = token.balanceOf(user);
            vm.expectEmit(address(diamond));
            emit LibOutflowLimiter.OutflowEscapeUncounted(user, address(token), 10_000 ether);
            vm.prank(user);
            _pay().escapeWithdraw(K20, address(token), 0, 10_000 ether, user);
            vm.expectEmit(address(diamond));
            emit LibOutflowLimiter.OutflowEscapeUncounted(user, address(token), 5_000 ether);
            _pay().releasePayout(id);
            assertEq(token.balanceOf(user) - w0, 15_000 ether, "both paid");
            vm.clearMockedCalls();
            vm.revertToState(snap);
        }
    }

    /// No gas limit makes an escape go uncounted: it is refused, or counted.
    function testTooLittleGasNeverLeavesAnEscapeUncounted() public {
        _deposit(user, token, 10_000 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT);
        bytes memory data = abi.encodeCall(VaultPayoutFacet.escapeWithdraw, (K20, address(token), 0, 10_000 ether, user));
        bool refused;
        bool paid;
        for (uint256 g = 200_000; g <= 4_000_000; g += 50_000) {
            uint256 snap = vm.snapshotState();
            vm.prank(user);
            (bool ok,) = address(diamond).call{gas: g}(data);
            if (ok) {
                paid = true;
                (uint256 total,,,) = _lim().withdrawWindow(user);
                assertEq(total, 10_000, "counted");
            } else {
                refused = true;
            }
            vm.revertToState(snap);
        }
        assertTrue(refused && paid, "both outcomes were reached");
    }

    // ─── Section 8: a held withdrawal ────────────────────────────────────

    function _priceAt(address asset, int256 answer) internal {
        vm.mockCall(
            guard,
            abi.encodeWithSelector(IPriceGuard.getAssetPriceStatus.selector, asset),
            abi.encode(IPriceGuard.PriceStatus.Priced, answer, uint8(8))
        );
    }

    /// @custom:spec VLT-703 functional
    function testAReleaseCountsAtTheHigherOfItsHeldAndReleasedValue() public {
        _deposit(user, token, 20_000 ether);
        uint256 rose = _withdraw(user, token, 5_000 ether);
        vm.warp(_row(rose).releaseAt);
        _priceAt(address(token), 2e8); // the price doubled while it waited
        _pay().releasePayout(rose);
        (uint256 total,,,) = _lim().withdrawWindow(user);
        assertEq(total, 10_000, "counted at the higher value when released");

        vm.warp(block.timestamp + 26 hours); // the window cleared
        _priceAt(address(token), 1e8);
        uint256 fell = _withdraw(user, token, 5_000 ether);
        vm.warp(_row(fell).releaseAt);
        _priceAt(address(token), 5e7); // the price halved while it waited
        _pay().releasePayout(fell);
        (total,,,) = _lim().withdrawWindow(user);
        assertEq(total, 5_000, "counted at its value when held");
    }

    /// A held withdrawal released by the escape counts at the larger of its
    /// held and released value too: a price that fell while it waited never
    /// understates the window or the rooms.
    /// @custom:spec VLT-703 extra
    function testAnEscapeReleaseCountsAtLeastItsHeldValue() public {
        _deposit(user, token, 20_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT);
        _priceAt(address(token), 5e7); // the price halved while it waited
        uint256 w0 = token.balanceOf(user);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - w0, 5_000 ether, "released whole by the escape");
        (uint256 total, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertEq(total, 5_000, "counted at its value when held");
        assertEq(reserved, 0);
        (, uint256 platformLeft,,) = _lim().withdrawRoom(address(token));
        assertEq(platformLeft, 500_000e18 - 5_000e18, "the platform room drew the held value");
    }

    /// @custom:spec VLT-702 functional
    /// @custom:spec VLT-702 extra
    function testAFlaggedRecipientIsRefusedAndTheRowStays() public {
        _deposit(user, token, 5_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        vm.warp(block.timestamp + 24 hours);
        MockSanctionsList(ProfileFacet(address(diamond)).getSanctionsOracle()).setFlagged(user, true);
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, user));
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_QUEUED, "the row stays");
        assertEq(_row(id).amount, 5_000 ether, "whole");
        MockSanctionsList(ProfileFacet(address(diamond)).getSanctionsOracle()).setFlagged(user, false);
        uint256 w0 = token.balanceOf(user);
        vm.prank(other); // anyone releases
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - w0, 5_000 ether, "paid to its recipient once cleared");
    }

    /// @custom:spec VLT-705 unit
    /// @custom:spec VLT-705 functional
    function testOnlyTheOwnerCancelsAndWhatItHeldIsFreeAgain() public {
        _deposit(user, token, 5_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.NotManagerOrSigner.selector, user, other));
        _pay().cancelPayout(id);
        vm.prank(user);
        _pay().cancelPayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_CANCELLED, "cancelled");
        (uint256 total, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertEq(total, 0, "counts for nothing");
        assertEq(reserved, 0, "nothing reserved");
        assertEq(_withdraw(user, token, 1_000 ether), 0, "free balance again, paid within the threshold");
        vm.expectRevert();
        _pay().releasePayout(id);
    }

    /// @custom:spec VLT-705 extra
    function testACancelWorksInAPause() public {
        _deposit(user, token, 5_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        AdminFacet(address(diamond)).pause();
        vm.prank(user);
        _pay().cancelPayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_CANCELLED);
    }

    /// @custom:spec VLT-093 unit
    /// @custom:spec VLT-093 functional
    function testAnEscapeWithNoPriceVouchedForFillsTheThresholdAndEmptiesTheVaultsRoom() public {
        _deposit(user, token, 50_000 ether);
        _deposit(other, token, 1_000 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT);
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        vm.prank(user);
        _pay().escapeWithdraw(K20, address(token), 0, 10 ether, user);
        (uint256 total,,,) = _lim().withdrawWindow(user);
        assertGe(total * 1e18, 1_000e18, "at least the whole threshold");
        (uint256 vaultLeft, uint256 platformLeft) = _roomsLeft();
        assertEq(vaultLeft, 0, "the vault's room is empty");
        assertEq(platformLeft, PLATFORM_CAP, "the platform's room is left alone");
        AdminFacet(address(diamond)).unpause();
        _price(address(token), IPriceGuard.PriceStatus.Priced);
        uint256 id = _withdraw(user, token, 1 ether);
        assertEq(_row(id).limitReason, LibOutflowRule.REASON_THRESHOLD, "a withdrawal in the window waits");
        assertEq(_withdraw(other, token, 1 ether), 0, "another vault is not held by it");
    }

    // ─── The token's decimals ────────────────────────────────────────────

    /// @dev `asset` has a guarded price, and its `decimals()` reverts.
    function _decimalsFail(address asset) internal {
        vm.mockCallRevert(asset, abi.encodeWithSignature("decimals()"), "");
    }

    /// @custom:spec VLT-057 extra
    /// @custom:spec VLT-702 extra
    function testUnreadableDecimalsDelayAndTheReleaseWaitsForThem() public {
        _deposit(user, token, 100 ether);
        _decimalsFail(address(token));
        uint256 id = _withdraw(user, token, 10 ether);
        assertGt(id, 0, "no value can be given, so it waits");
        assertEq(_row(id).limitReason, LibOutflowRule.REASON_PRICE);
        vm.warp(block.timestamp + 24 hours);
        bytes memory waits = abi.encodeWithSelector(
            LibOutflowRule.OutflowWaitsForPrice.selector, address(token), uint8(IPriceGuard.PriceStatus.Divergent)
        );
        vm.expectRevert(waits);
        _pay().releasePayout(id);
        // A value no token has reads the same as no answer.
        vm.mockCall(address(token), abi.encodeWithSignature("decimals()"), abi.encode(uint256(37)));
        vm.expectRevert(waits);
        _pay().releasePayout(id);
        vm.mockCall(address(token), abi.encodeWithSignature("decimals()"), abi.encode(uint256(18)));
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
    }

    /// @custom:spec VLT-093 extra
    function testAnEscapeWithUnreadableDecimalsPaysAndCountsTheWholeThreshold() public {
        _deposit(user, token, 50_000 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT);
        _decimalsFail(address(token));
        uint256 w0 = token.balanceOf(user);
        vm.prank(user);
        _pay().escapeWithdraw(K20, address(token), 0, 10 ether, user);
        assertEq(token.balanceOf(user) - w0, 10 ether, "paid in full, at once");
        (uint256 total,,,) = _lim().withdrawWindow(user);
        assertGe(total * 1e18, 1_000e18, "at least the whole threshold");
        (uint256 vaultLeft, uint256 platformLeft) = _roomsLeft();
        assertEq(vaultLeft, 0, "the vault's room is empty");
        assertEq(platformLeft, PLATFORM_CAP, "the platform's room is left alone");
    }

    /// @custom:spec VLT-703 extra
    function testAnEscapeReleaseWithUnreadableDecimalsPaysAndCountsTheWholeThreshold() public {
        _deposit(user, token, 50_000 ether);
        uint256 id = _withdraw(user, token, 2_000 ether);
        assertGt(id, 0);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT + 24 hours);
        _decimalsFail(address(token));
        uint256 w0 = token.balanceOf(user);
        vm.prank(user);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - w0, 2_000 ether, "paid in full");
        (uint256 total,,,) = _lim().withdrawWindow(user);
        assertGe(total * 1e18, 1_000e18, "at least the whole threshold");
    }

    /// @dev Too little gas is refused by name and changes nothing: with every
    ///      limit from low to enough, the escape either reverts whole or
    ///      counts the token's true value, never the whole threshold for a
    ///      token whose decimals do read. The guard here uses its whole
    ///      budget, so the decimals are the read that runs short.
    /// @custom:spec VLT-093 extra
    function testTooLittleGasNeverReadsAsUnreadableDecimals() public {
        _deposit(user, token, 50_000 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT);
        vm.mockFunction(
            guard, address(new BurningPriceRead()), abi.encodeWithSelector(IPriceGuard.getAssetPriceStatus.selector)
        );
        vm.clearMockedCalls();
        bytes memory data =
            abi.encodeCall(VaultPayoutFacet.escapeWithdraw, (K20, address(token), 0, 10 ether, user));
        uint256 snap = vm.snapshotState();
        bool sawName;
        bool sawPaid;
        // Up to what both lines need: each reads the price once.
        for (uint256 g = 100_000; g <= 6_000_000; g += 40_000) {
            vm.prank(user);
            (bool ok, bytes memory ret) = address(diamond).call{gas: g}(data);
            (uint256 total,,,) = _lim().withdrawWindow(user);
            if (ok) {
                sawPaid = true;
                assertEq(total, 10, "counted at its value");
            } else {
                assertEq(total, 0, "nothing counted");
                if (ret.length == 4 && bytes4(ret) == LibPriceGuard.PriceReadOutOfGas.selector) sawName = true;
            }
            vm.revertToState(snap);
        }
        assertTrue(sawName, "short gas is refused by name");
        assertTrue(sawPaid, "enough gas pays");
    }

    function _roomsLeft() internal view returns (uint256 vaultLeft, uint256 platformLeft) {
        (, vaultLeft,,) = _lim().vaultWithdrawRoom(user, address(token));
        (, platformLeft,,) = _lim().withdrawRoom(address(token));
    }

    // ─── An asset whose source has ended ─────────────────────────────────

    /// @dev The guard's record for `asset`, as every caller reads it (its own
    ///      rules are `PriceGuardSilenceTest`'s).
    function _record(address asset, bool ended) internal {
        IPriceSilence.SilenceRecord memory rec;
        rec.recordedAt = uint64(block.timestamp);
        rec.confirmedAt = uint64(block.timestamp);
        rec.source = SOURCE;
        rec.ended = ended;
        vm.mockCall(guard, abi.encodeWithSelector(IPriceSilence.silenceRecord.selector, asset), abi.encode(rec));
    }

    function _waitsForPrice() internal view returns (bytes memory) {
        return abi.encodeWithSelector(
            LibOutflowRule.OutflowWaitsForPrice.selector, address(token), uint8(IPriceGuard.PriceStatus.Divergent)
        );
    }

    /// @custom:spec VLT-057 extra
    /// @custom:spec VLT-702 extra
    function testAnEndedSourceReleasesWholeAfterTheDelayAndIsCounted() public {
        _deposit(user, token, 400_000 ether);
        _deposit(other, token, 1_000 ether);
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        _record(address(token), true);
        // More than the vault's room: the delay is its only limit.
        uint256 id = _withdraw(user, token, 300_000 ether);
        assertEq(_row(id).limitReason, LibOutflowRule.REASON_PRICE, "it waits like any unvouched price");
        uint256 due = _row(id).releaseAt;
        vm.warp(due - 1);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PayoutNotDue.selector, id, due));
        _pay().releasePayout(id);
        vm.warp(due);
        uint256 w0 = token.balanceOf(user);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LibOutflowLimiter.OutflowReleasedSourceEnded(user, address(token), SOURCE, 300_000 ether);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - w0, 300_000 ether, "whole");
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
        (uint256 total, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertGe(total * 1e18, 1_000e18, "at least the whole threshold");
        assertEq(reserved, 0, "nothing left reserved");
        (uint256 vaultLeft, uint256 platformLeft) = _roomsLeft();
        assertEq(vaultLeft, 0, "the vault's room is empty");
        assertEq(platformLeft, PLATFORM_CAP, "the platform's room is left alone");
        _price(address(token), IPriceGuard.PriceStatus.Priced);
        uint256 id2 = _withdraw(user, token, 1 ether);
        assertEq(_row(id2).limitReason, LibOutflowRule.REASON_THRESHOLD, "the next one waits");
    }

    /// The record is asked at the release: one that ended between the request
    /// and the release counts, one that no longer stands does not.
    /// @custom:spec VLT-057 extra
    function testTheRecordIsAskedAtTheReleaseNotAtTheRequest() public {
        _deposit(user, token, 100 ether);
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        _record(address(token), true);
        uint256 id = _withdraw(user, token, 10 ether);
        vm.warp(block.timestamp + 24 hours);
        _record(address(token), false);
        vm.expectRevert(_waitsForPrice());
        _pay().releasePayout(id);
        _record(address(token), true);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
    }

    /// @custom:spec VLT-057 extra
    function testAVouchedPriceIsUsedEvenWhereARecordStands() public {
        _deposit(user, token, 400_000 ether);
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        _record(address(token), true);
        uint256 id = _withdraw(user, token, 300_000 ether);
        vm.warp(block.timestamp + 24 hours);
        _price(address(token), IPriceGuard.PriceStatus.Priced);
        _pay().releasePayout(id);
        assertEq(_row(id).amount, 50_000 ether, "the vault's room binds again; the rest keeps its place");
    }

    /// @dev A read of the record that fails refuses with its own error, never
    ///      as "ended" and never as "no source".
    /// @custom:spec VLT-057 extra
    function testAFailedReadOfTheRecordRefusesTheRelease() public {
        _deposit(user, token, 100 ether);
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        uint256 id = _withdraw(user, token, 10 ether);
        vm.warp(block.timestamp + 24 hours);
        bytes memory why = abi.encodeWithSelector(LibPriceGuard.PriceReadOutOfGas.selector);
        vm.mockCallRevert(guard, abi.encodeWithSelector(IPriceSilence.silenceRecord.selector), why);
        vm.expectRevert(why);
        _pay().releasePayout(id);
        assertEq(_row(id).amount, 10 ether, "the row stays whole");
        (uint256 total,,,) = _lim().withdrawWindow(user);
        assertEq(total, 0, "nothing counted");
    }

    /// Every other hold stays: the screen on the owner, and the pause.
    /// @custom:spec VLT-702 extra
    function testAnEndedSourceLiftsNoOtherHold() public {
        _deposit(user, token, 100 ether);
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        _record(address(token), true);
        uint256 id = _withdraw(user, token, 10 ether);
        vm.warp(block.timestamp + 24 hours);
        MockSanctionsList list = MockSanctionsList(ProfileFacet(address(diamond)).getSanctionsOracle());
        list.setFlagged(user, true);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, user));
        _pay().releasePayout(id);
        list.setFlagged(user, false);
        AdminFacet(address(diamond)).pause();
        vm.expectRevert();
        _pay().releasePayout(id);
        AdminFacet(address(diamond)).unpause();
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
    }

    // ─── The last date and the end ───────────────────────────────────────

    uint256 internal constant LAST_WAIT = 48 hours;

    /// @dev One whole token is worth `dollars` when Priced.
    function _priceAt(uint256 dollars) internal {
        vm.mockCall(
            guard,
            abi.encodeWithSelector(IPriceGuard.getAssetPriceStatus.selector, address(token)),
            abi.encode(IPriceGuard.PriceStatus.Priced, dollars * 1e8, uint8(8))
        );
    }

    /// @dev The vault's own line refuses first, and it knows no shared room.
    function _roomEmpty(uint256 vaultRoom) internal view returns (bytes memory) {
        return abi.encodeWithSelector(
            LibOutflowRule.OutflowRoomEmpty.selector, address(token), vaultRoom, LibOutflowRule.NO_SHARED_ROOM
        );
    }

    /// The setting is kept in the row: no later change moves its dates.
    function testTheLastDateIsKeptInTheRow() public {
        _deposit(user, token, 10_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        uint256 due = _row(id).releaseAt;
        cfg.propose(LibOutflowLimitBounds.Param.LastWait, 7 days, 0);
        (,,,, uint256 lastDate, uint256 endDate) = _lim().payoutWait(id);
        assertEq(lastDate, due + LAST_WAIT, "a longer wait set since does not count");
        assertEq(endDate, lastDate + 30 days);
        uint256 id2 = _withdraw(user, token, 1_000 ether);
        (,,,, lastDate,) = _lim().payoutWait(id2);
        assertEq(lastDate, uint256(_row(id2).releaseAt) + 7 days, "a row made now takes it");
        cfg.propose(LibOutflowLimitBounds.Param.LastWait, 24 hours, 0);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        cfg.execute(LibOutflowLimitBounds.Param.LastWait);
        (,,,, lastDate,) = _lim().payoutWait(id2);
        assertEq(lastDate, uint256(_row(id2).releaseAt) + 7 days, "nor does a shorter one");
    }

    /// A price that stays unvouched for holds a row up to its last date and
    /// not after it: then it is paid at the value recorded, in parts of the
    /// vault's own room.
    function testFromTheLastDateAPriceNotVouchedForHoldsNothing() public {
        _deposit(user, token, 400_000 ether);
        uint256 id = _withdraw(user, token, 300_000 ether);
        (,,,, uint256 lastDate,) = _lim().payoutWait(id);
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        _record(address(token), false);
        vm.warp(lastDate - 1);
        vm.expectRevert(_waitsForPrice());
        _pay().releasePayout(id);
        vm.warp(lastDate);
        uint256 w0 = token.balanceOf(user);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - w0, 250_000 ether, "the vault's room, at the recorded value");
        (uint256 total, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertEq(total, 250_000, "the window counts it");
        assertEq(reserved, 50_000, "the rest stays reserved");
        vm.expectRevert(_roomEmpty(0));
        _pay().releasePayout(id);
        vm.warp(lastDate + 24 hours);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED, "the rest a refill later");
    }

    /// A read of an ended source's record that fails no longer refuses.
    function testFromTheLastDateAFailedReadOfTheRecordHoldsNothing() public {
        _deposit(user, token, 5_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        vm.mockCallRevert(guard, abi.encodeWithSelector(IPriceSilence.silenceRecord.selector), "");
        vm.warp(uint256(_row(id).releaseAt) + LAST_WAIT);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
    }

    /// With no value recorded and none vouched for now, no share of a room can
    /// be worked out: the row is paid whole, and the platform's room is left alone.
    function testFromTheLastDateARowWithNoValueAtAllIsPaidWhole() public {
        _deposit(user, token, 400_000 ether);
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        _record(address(token), false);
        uint256 id = _withdraw(user, token, 400_000 ether);
        assertEq(_row(id).limitValue, 0, "nothing recorded");
        vm.warp(uint256(_row(id).releaseAt) + LAST_WAIT);
        uint256 w0 = token.balanceOf(user);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - w0, 400_000 ether, "whole");
        (uint256 total,,,) = _lim().withdrawWindow(user);
        assertGe(total * 1e18, 1_000e18, "at least the whole threshold");
        (uint256 vaultLeft, uint256 platformLeft) = _roomsLeft();
        assertEq(vaultLeft, 0);
        assertEq(platformLeft, PLATFORM_CAP);
    }

    /// Asked while the price was not vouched for, released once it is: that
    /// price counts and the vault's room binds. A recorded value of zero is
    /// "none recorded", never the lower value.
    function testFromTheLastDateAPriceThatCameBackBindsARowWithNoRecordedValue() public {
        _deposit(user, token, 400_000 ether);
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        _record(address(token), false);
        uint256 id = _withdraw(user, token, 400_000 ether);
        _price(address(token), IPriceGuard.PriceStatus.Priced);
        vm.warp(uint256(_row(id).releaseAt) + LAST_WAIT);
        _pay().releasePayout(id);
        assertEq(_row(id).amount, 150_000 ether, "one vault's room went out");
    }

    /// Settings in another unit of account hold nothing from the last date.
    function testFromTheLastDateAnotherUnitOfAccountHoldsNothing() public {
        _deposit(user, token, 5_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        IOutflowLimitConfig.Limits memory l = _limits(250_000e18, PLATFORM_CAP, 20);
        l.numeraire = bytes32("eur");
        mockCfg.set(l);
        _point(address(mockCfg));
        uint256 lastDate = uint256(_row(id).releaseAt) + LAST_WAIT;
        vm.warp(lastDate - 1);
        vm.expectRevert(
            abi.encodeWithSelector(LibOutflowRule.OutflowWaitsForNumeraire.selector, bytes32("eur"), bytes32("usd"))
        );
        _pay().releasePayout(id);
        vm.warp(lastDate);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
    }

    /// The platform's room, kept empty by others all the time, holds a row up
    /// to its last date and not after it.
    function testFromTheLastDateThePlatformsRoomHoldsNothing() public {
        // Rooms that never refill within the test, and one vault that may
        // use the whole platform's room.
        IOutflowLimitConfig.Limits memory l = _limits(PLATFORM_CAP, PLATFORM_CAP, 20);
        l.threshold = type(uint128).max;
        l.platformRefill = 3650 days;
        mockCfg.set(l);
        _point(address(mockCfg));
        _deposit(other, token, 500_000 ether);
        _deposit(user, token, 10_000 ether);
        assertEq(_withdraw(other, token, 500_000 ether), 0, "another vault takes all of it");
        uint256 id = _withdraw(user, token, 10_000 ether);
        assertEq(_row(id).limitReason, LibOutflowRule.REASON_PLATFORM_ROOM);
        uint256 lastDate = uint256(_row(id).releaseAt) + LAST_WAIT;
        vm.warp(lastDate - 1);
        (, uint256 payNow, uint256 releaseAt, uint256 nextAt, uint256 last,) = _lim().payoutWait(id);
        assertEq(last, lastDate);
        assertEq(releaseAt, lastDate - LAST_WAIT);
        assertLt(payNow, 1_000 ether, "only the little that refilled");
        assertEq(nextAt, lastDate, "look again at the last date");
        vm.warp(lastDate);
        uint256 w0 = token.balanceOf(user);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - w0, 10_000 ether, "whole: the vault's own room covers it");
    }

    // ─── The owner's own recent additions ────────────────────────────────

    /// @dev Settings under which only the platform's room may hold, and
    ///      another vault has taken all of it.
    function _platformsRoomTaken() internal {
        IOutflowLimitConfig.Limits memory l = _limits(PLATFORM_CAP, PLATFORM_CAP, 20);
        l.threshold = type(uint128).max;
        l.platformRefill = 3650 days;
        mockCfg.set(l);
        _point(address(mockCfg));
        _deposit(other, token, 500_000 ether);
        assertEq(_withdraw(other, token, 500_000 ether), 0);
        (, uint256 left,,) = _lim().withdrawRoom(address(token));
        assertEq(left, 0);
    }

    /// What the owner added from their wallet within the day needs none of
    /// the platform's room and draws none, once.
    function testAnOwnersOwnAdditionNeedsNoRoomOfThePlatforms() public {
        _platformsRoomTaken();
        _deposit(user, token, 10_000 ether); // a day old
        _depositNow(user, token, 3_000 ether);
        assertEq(_lim().ownAddition(user, address(token), type(uint256).max), 3_000 ether);
        assertEq(_lim().payableNow(user, address(token), 10_000 ether), 3_000 ether);
        vm.expectEmit(address(diamond));
        emit LibOutflowLimiter.OutflowOwnAddition(user, address(token), 2_000 ether);
        assertEq(_withdraw(user, token, 2_000 ether), 0, "paid at once");
        assertEq(_lim().ownAddition(user, address(token), type(uint256).max), 1_000 ether, "each unit counts once");
        (uint256 total,,,) = _lim().withdrawWindow(user);
        assertEq(total, 2_000, "the window counts it");
        (, uint256 vaultLeft,,) = _lim().vaultWithdrawRoom(user, address(token));
        assertEq(vaultLeft, PLATFORM_CAP - 2_000e18, "and the vault's own room");
        // One unit more than what is left of it waits, whole.
        uint256 id = _withdraw(user, token, 1_000 ether + 1);
        assertEq(_row(id).limitReason, LibOutflowRule.REASON_PLATFORM_ROOM);
        assertEq(_row(id).ownPart, 1_000 ether);
        assertEq(_lim().ownAddition(user, address(token), type(uint256).max), 0);
        // A cancel does not bring it back.
        vm.prank(user);
        _pay().cancelPayout(id);
        assertEq(_lim().ownAddition(user, address(token), type(uint256).max), 0);
    }

    /// The part is looked up when the withdrawal is asked and kept in its
    /// row: the release pays it first, whatever the platform's room holds.
    function testARowsOwnAdditionIsPaidWhenThePlatformsRoomIsEmpty() public {
        _platformsRoomTaken();
        _deposit(user, token, 10_000 ether);
        _depositNow(user, token, 4_000 ether);
        uint256 id = _withdraw(user, token, 10_000 ether);
        assertEq(_row(id).ownPart, 4_000 ether);
        vm.warp(_row(id).releaseAt);
        // What refilled meanwhile is the rest's.
        (, uint256 refilled,,) = _lim().withdrawRoom(address(token));
        (, uint256 payNow,,,,) = _lim().payoutWait(id);
        assertEq(payNow, 4_000 ether + refilled);
        uint256 w0 = token.balanceOf(user);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - w0, payNow);
        assertEq(_row(id).amount, 10_000 ether - payNow, "the rest keeps its place");
        assertEq(_row(id).ownPart, 0);
        (, uint256 left,,) = _lim().withdrawRoom(address(token));
        assertLe(left, 1e18);
    }

    /// An addition counts within the limit's window only, the oldest first.
    function testAnOwnersAdditionCountsForLessThanADay() public {
        uint256 at = vm.getBlockTimestamp(); // on an hour
        _depositNow(user, token, 5 ether);
        vm.warp(at + 10 hours);
        _depositNow(user, token, 7 ether);
        vm.warp(at + 24 hours - 1);
        assertEq(_lim().ownAddition(user, address(token), type(uint256).max), 12 ether);
        assertEq(_withdraw(user, token, 6 ether), 0);
        vm.warp(at + 24 hours);
        assertEq(_lim().ownAddition(user, address(token), type(uint256).max), 6 ether, "the oldest went first");
        vm.warp(at + 34 hours);
        assertEq(_lim().ownAddition(user, address(token), type(uint256).max), 0);
        _depositNow(user, token, 1 ether);
        assertEq(_lim().ownAddition(user, address(token), type(uint256).max), 1 ether, "a reused hour starts anew");
    }

    /// The threshold holds an owner's own addition as any other.
    function testAnOwnersAdditionStillMeetsTheThreshold() public {
        _depositNow(user, token, 5_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        assertEq(_row(id).limitReason, LibOutflowRule.REASON_THRESHOLD);
    }

    /// A price far too high when the row was made: from the last date the
    /// vault's room is drawn at the lower value, the window at the larger.
    function testFromTheLastDateTheVaultsRoomIsDrawnAtTheLowerValue() public {
        _deposit(user, token, 1_000 ether);
        _priceAt(1_000);
        uint256 id = _withdraw(user, token, 1_000 ether);
        assertEq(_row(id).limitValue, 1_000_000);
        _priceAt(1);
        vm.warp(uint256(_row(id).releaseAt) + LAST_WAIT);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED, "1,000 at the price now fits");
        (uint256 vaultLeft,) = _roomsLeft();
        assertEq(vaultLeft, 249_000e18, "the lower value left the vault's room");
        (uint256 total,,,) = _lim().withdrawWindow(user);
        assertEq(total, 1_000_000, "the window counts the larger one");
    }

    /// The same while the price stays wrong: what is left 30 days after the
    /// last date is paid whole.
    function testWhatIsLeftAtTheEndIsPaidWhole() public {
        _deposit(user, token, 1_000_000 ether);
        _priceAt(1_000);
        uint256 id = _withdraw(user, token, 1_000_000 ether);
        (,,,, uint256 lastDate, uint256 endDate) = _lim().payoutWait(id);
        vm.warp(lastDate);
        _pay().releasePayout(id);
        assertEq(_row(id).amount, 999_750 ether, "250 of them are one vault's room at that price");
        vm.warp(endDate - 1);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_QUEUED);
        vm.warp(endDate);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
        (, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertEq(reserved, 0);
    }

    /// One unit worth more than the vault's room is paid once the room is
    /// full, and empties it.
    function testOneUnitWorthMoreThanTheRoomWaitsForAFullRoom() public {
        vm.mockCall(address(token), abi.encodeWithSignature("decimals()"), abi.encode(uint256(0)));
        _deposit(user, token, 3);
        _priceAt(1);
        assertEq(_withdraw(user, token, 1), 0, "1 of the vault's room is used");
        _priceAt(500_000);
        uint256 id = _withdraw(user, token, 2);
        uint256 lastDate = uint256(_row(id).releaseAt) + LAST_WAIT;
        vm.warp(lastDate);
        _pay().releasePayout(id);
        assertEq(_row(id).amount, 1, "one unit, from a full room");
        (uint256 vaultLeft,) = _roomsLeft();
        assertEq(vaultLeft, 0, "which it empties");
        vm.warp(lastDate + 24 hours - 1);
        (uint8 reason, uint256 payNow,, uint256 nextAt,,) = _lim().payoutWait(id);
        assertEq(reason, LibOutflowRule.REASON_VAULT_ROOM);
        assertEq(payNow, 0);
        assertEq(nextAt, lastDate + 24 hours, "look again when the room is full");
        vm.expectRevert();
        _pay().releasePayout(id);
        vm.warp(lastDate + 24 hours);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
    }

    /// Paused time since the withdrawal was asked moves both dates, and none
    /// is reached during the pause.
    function testAPauseMovesTheLastDateAndTheEnd() public {
        _deposit(user, token, 5_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        uint256 due = _row(id).releaseAt;
        vm.warp(due - 1 hours);
        AdminFacet(address(diamond)).pause();
        vm.warp(due + 1 days);
        AdminFacet(address(diamond)).unpause();
        (,,,, uint256 lastDate, uint256 endDate) = _lim().payoutWait(id);
        assertEq(lastDate, due + LAST_WAIT + 25 hours, "all the paused time since it was asked");
        assertEq(endDate, lastDate + 30 days);
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        _record(address(token), false);
        vm.warp(lastDate - 1);
        AdminFacet(address(diamond)).pause();
        vm.warp(lastDate + 5 hours);
        AdminFacet(address(diamond)).unpause();
        vm.expectRevert(_waitsForPrice());
        _pay().releasePayout(id);
        vm.warp(lastDate + 5 hours + 1);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
    }

    /// The last date lifts the limit only: a flag on the owner still refuses,
    /// and a cancel still wins.
    function testTheLastDateLiftsNoOtherHold() public {
        _deposit(user, token, 10_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        uint256 id2 = _withdraw(user, token, 5_000 ether);
        vm.warp(uint256(_row(id).releaseAt) + LAST_WAIT + 30 days);
        MockSanctionsList list = MockSanctionsList(ProfileFacet(address(diamond)).getSanctionsOracle());
        list.setFlagged(user, true);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, user));
        _pay().releasePayout(id);
        list.setFlagged(user, false);
        vm.prank(user);
        _pay().cancelPayout(id2);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.RowNotQueued.selector, id2));
        _pay().releasePayout(id2);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
    }

    /// For every row, whatever its price, value and rooms are, the limit has
    /// nothing left to refuse with at the end.
    function testFuzzTheLimitNeverRefusesAtTheEnd(uint96 amount, uint8 status, uint32 dollars, bool wrongUnit) public {
        uint256 a = bound(uint256(amount), 1, 1_000_000 ether);
        _deposit(user, token, a);
        // A price not vouched for always queues it.
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        _record(address(token), false);
        uint256 id = _withdraw(user, token, a);
        if (status % 3 == 1) _priceAt(uint256(dollars) + 1);
        if (wrongUnit) {
            IOutflowLimitConfig.Limits memory l = _limits(50_000e18, 100_000e18, 5);
            l.numeraire = bytes32("eur");
            mockCfg.set(l);
            _point(address(mockCfg));
        }
        vm.warp(uint256(_row(id).releaseAt) + LAST_WAIT + 30 days);
        uint256 w0 = token.balanceOf(user);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - w0, a, "whole");
    }

    // ─── The settings contract ───────────────────────────────────────────

    /// @custom:spec VLT-059 unit past-low
    /// @custom:spec VLT-059 unit past-high
    /// @custom:spec VLT-059 extra
    function testSettingsRefuseValuesOutsideTheirBounds() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                LibOutflowLimitBounds.LimitOutOfBounds.selector, uint8(0), 99e18, 100e18, 50_000e18
            )
        );
        cfg.propose(LibOutflowLimitBounds.Param.Threshold, 99e18, 0);
        vm.expectRevert(
            abi.encodeWithSelector(LibOutflowLimitBounds.LimitOutOfBounds.selector, uint8(1), 0, 12 hours, 72 hours)
        );
        cfg.propose(LibOutflowLimitBounds.Param.Delay, 0, 0);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibOutflowLimitBounds.LimitOutOfBounds.selector, uint8(1), 72 hours + 1, 12 hours, 72 hours
            )
        );
        cfg.propose(LibOutflowLimitBounds.Param.Delay, 72 hours + 1, 0);
        vm.expectRevert(
            abi.encodeWithSelector(LibOutflowLimitBounds.PlatformRoomBelowVaultRooms.selector, 500_000e18, 300_000e18)
        );
        cfg.propose(LibOutflowLimitBounds.Param.VaultRoom, 300_000e18, 24 hours);
        // One vault's rooms refill within a day (PRM-110, PRM-111).
        vm.expectRevert(
            abi.encodeWithSelector(
                LibOutflowLimitBounds.LimitOutOfBounds.selector, uint8(2), 24 hours + 1, 1 hours, 24 hours
            )
        );
        cfg.propose(LibOutflowLimitBounds.Param.VaultRoom, 100_000e18, 24 hours + 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibOutflowLimitBounds.LimitOutOfBounds.selector, uint8(4), 24 hours + 1, 1 hours, 24 hours
            )
        );
        cfg.propose(LibOutflowLimitBounds.Param.NftRoom, 10, 24 hours + 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibOutflowLimitBounds.LimitOutOfBounds.selector, uint8(6), 24 hours - 1, 24 hours, 7 days
            )
        );
        cfg.propose(LibOutflowLimitBounds.Param.LastWait, 24 hours - 1, 0);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibOutflowLimitBounds.LimitOutOfBounds.selector, uint8(6), 7 days + 1, 24 hours, 7 days
            )
        );
        cfg.propose(LibOutflowLimitBounds.Param.LastWait, 7 days + 1, 0);
        vm.expectRevert(OutflowLimitConfig.RenounceDisabled.selector);
        cfg.renounceOwnership();
    }

    /// @dev A loosening runs up to the last second of its 14 days, then is
    ///      refused by name, reads as none and can be asked for again.
    function testALooseningLapsesThenCanBeProposedAgain() public {
        uint256 t0 = vm.getBlockTimestamp();
        uint256 before = cfg.limits().threshold;
        LibOutflowLimitBounds.Param p = LibOutflowLimitBounds.Param.Threshold;
        cfg.propose(p, before + 1e18, 0);
        uint256 ready = t0 + 3 days;
        vm.warp(ready + 14 days + 1);
        vm.expectRevert(abi.encodeWithSelector(LibChangeLapse.ChangeLapsed.selector, ready + 14 days));
        cfg.execute(p);
        (,, uint256 at) = cfg.pending(p);
        assertEq(at, 0);

        cfg.propose(p, before + 1e18, 0);
        vm.warp(ready + 14 days + 1 + 3 days);
        cfg.execute(p);
        assertEq(cfg.limits().threshold, before + 1e18);
    }

    /// @dev A tightening ends a pending loosening of the same setting, and
    ///      no other's.
    function testATighteningEndsAPendingLooseningOfTheSameSetting() public {
        uint256 before = cfg.limits().threshold;
        LibOutflowLimitBounds.Param p = LibOutflowLimitBounds.Param.Threshold;
        cfg.propose(p, before + 1e18, 0);
        cfg.propose(LibOutflowLimitBounds.Param.NftRoom, uint256(cfg.limits().nftCap) + 1, 24 hours);
        vm.expectEmit(true, true, true, true, address(cfg));
        emit OutflowLimitConfig.LimitChangeCancelled(uint8(p), address(this));
        cfg.propose(p, before - 1e18, 0);
        assertEq(cfg.limits().threshold, before - 1e18);
        vm.warp(vm.getBlockTimestamp() + 4 days);
        vm.expectRevert();
        cfg.execute(p);
        cfg.execute(LibOutflowLimitBounds.Param.NftRoom);
    }

    /// @custom:spec VLT-059 extra
    function testATighteningAppliesNowAndALooseningWaitsAndCanBeCancelled() public {
        cfg.propose(LibOutflowLimitBounds.Param.Threshold, 500e18, 0);
        assertEq(cfg.limits().threshold, 500e18, "tightening applies now");
        cfg.propose(LibOutflowLimitBounds.Param.Threshold, 2_000e18, 0);
        assertEq(cfg.limits().threshold, 500e18, "loosening waits");
        vm.expectRevert(
            abi.encodeWithSelector(
                OutflowLimitConfig.LimitChangeTooEarly.selector, uint8(0), block.timestamp + 3 days
            )
        );
        cfg.execute(LibOutflowLimitBounds.Param.Threshold);
        vm.prank(safe);
        cfg.cancel(LibOutflowLimitBounds.Param.Threshold);
        cfg.propose(LibOutflowLimitBounds.Param.Threshold, 2_000e18, 0);
        vm.warp(block.timestamp + 3 days);
        vm.prank(other);
        cfg.execute(LibOutflowLimitBounds.Param.Threshold);
        assertEq(cfg.limits().threshold, 2_000e18, "anyone applies it after the wait");
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(OutflowLimitConfig.NotOwnerOrGuardian.selector, other));
        cfg.cancel(LibOutflowLimitBounds.Param.Delay);
    }

    /// What the old owner asked for is void once the new one has accepted.
    function testAChangeOfOwnerVoidsAPendingLoosening() public {
        LibOutflowLimitBounds.Param p = LibOutflowLimitBounds.Param.Threshold;
        cfg.propose(p, 2_000e18, 0);
        cfg.transferOwnership(other);
        (,, uint256 at) = cfg.pending(p);
        assertEq(at, vm.getBlockTimestamp() + 3 days, "the offer alone voids nothing");
        vm.prank(other);
        cfg.acceptOwnership();
        (,, at) = cfg.pending(p);
        assertEq(at, 0);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        vm.expectRevert(abi.encodeWithSelector(OwnerEpoch.ChangeFromEarlierOwner.selector, uint64(1), uint64(2)));
        cfg.execute(p);
        vm.prank(other);
        cfg.propose(p, 1_500e18, 0); // it stands in nobody's way
        vm.warp(vm.getBlockTimestamp() + 3 days);
        cfg.execute(p);
        assertEq(cfg.limits().threshold, 1_500e18);
    }

    // ─── Gaps named by the test gap report (2026-12-06) ──────────────────

    /// @custom:spec VLT-054 functional
    function testAWithdrawalPaidAtOnceIsMeteredByEvent() public {
        _deposit(user, token, 500 ether);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit LibOutflowLimiter.OutflowMetered(user, address(token), 400 ether, 400e18, 400);
        assertEq(_withdraw(user, token, 400 ether), 0);
    }

    /// @custom:spec VLT-093 functional
    function testAnEscapeIsMeteredByEventWithItsValue() public {
        _deposit(user, token, 50_000 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit LibOutflowLimiter.OutflowMetered(user, address(token), 50_000 ether, 50_000e18, 50_000);
        vm.prank(user);
        _pay().escapeWithdraw(K20, address(token), 0, 50_000 ether, user);
    }

    /// The host's entries are reached only through the Diamond itself.
    function testTheHostRefusesAnOutsideCaller() public {
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(LibOutflowLimiter.OutflowLimitOnlyDiamondInternal.selector, other));
        _limHost().limitWithdraw(user, K20, address(token), 0, 1 ether, user, false, false);
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(LibOutflowLimiter.OutflowLimitOnlyDiamondInternal.selector, other));
        _limHost().limitRelease(
            LibOutflowLimiter.Held(
                1, user, K20, address(token), 0, 1 ether, 0, 0, LibOutflowRule.STAGE_END, 1 ether
            )
        );
    }

    /// @dev The platform's registry names no settings contract.
    function _unset() internal {
        vm.mockCall(
            OracleAdminFacet(address(diamond)).getProtocolRegistry(),
            abi.encodeWithSignature("pointer(bytes32)", RegistryKeys.OUTFLOW_LIMIT),
            abi.encode(address(0))
        );
    }

    /// @dev What the vault's own line reads its settings from.
    function _vaultSettings() internal returns (MockLimitSettings) {
        VaipakamVaultImplementation v = LibTestProtection.vaultOf(address(diamond), user);
        return MockLimitSettings(address(VaultLimit(v.LIMIT()).SETTINGS()));
    }

    /// With no settings contract named, nothing leaves: the limit fails closed.
    function testNoSettingsContractRefusesEveryWithdrawal() public {
        _deposit(user, token, 10 ether);
        // The vault's code names its settings itself, so it still reads them.
        _vaultSettings().set(address(cfg));
        _unset();
        vm.prank(user);
        vm.expectRevert(LibOutflowLimiter.OutflowLimitUnset.selector);
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether);
    }

    /// A row queued while the units agreed is not released while they differ.
    /// @custom:spec VLT-057 functional
    function testAReleaseWaitsWhileTheUnitsOfAccountDiffer() public {
        _deposit(user, token, 5_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        mockCfg.set(
            IOutflowLimitConfig.Limits({
                threshold: type(uint128).max,
                delay: 24 hours,
                vaultCap: type(uint128).max,
                vaultRefill: 1 hours,
                platformCap: type(uint128).max,
                platformRefill: 1 hours,
                nftCap: 100,
                nftRefill: 1 hours,
                numeraire: bytes32("eur"),
                lastWait: 48 hours
            })
        );
        _point(address(mockCfg));
        vm.warp(block.timestamp + 24 hours);
        vm.expectRevert(
            abi.encodeWithSelector(LibOutflowRule.OutflowWaitsForNumeraire.selector, bytes32("eur"), bytes32("usd"))
        );
        _pay().releasePayout(id);
    }

    /// A part release says what it paid and what is left.
    /// @custom:spec VLT-055 functional
    /// @custom:spec VLT-703 process
    function testAPartReleaseIsStatedByEvent() public {
        cfg.propose(LibOutflowLimitBounds.Param.VaultRoom, 100_000e18, 24 hours);
        _deposit(user, token, 250_000 ether);
        uint256 id = _withdraw(user, token, 250_000 ether);
        vm.warp(_row(id).releaseAt);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LibProtectedAccount.PayoutPartlyReleased(
            user, id, address(token), 100_000 ether, 100_000 ether, 150_000 ether, user
        );
        _pay().releasePayout(id);
    }

    /// A protected account's withdrawal asked in a pause is queued: nothing
    /// leaves the vault, and it is released once the escape is open.
    /// @custom:spec VLT-502 extra
    function testAProtectedPayoutIsAskedInAPauseAndReleasedInTheEscape() public {
        _deposit(user, token, 10 ether);
        // Protected, with no recovery address in force: the one it was
        // turned on with is cancelled while it waits.
        LibTestProtection.enable(address(diamond), user, 2 days);
        LibTestProtection.call(
            address(diamond),
            user,
            user,
            abi.encodeCall(VaultRecovery.cancelRecoveryAddress, (LibTestProtection.direct(user)))
        );
        AdminFacet(address(diamond)).pause();
        uint256 opensAt = _pay().escapeOpensAt();
        vm.warp(opensAt - 1);
        uint256 before = token.balanceOf(user);
        vm.prank(user);
        uint256 id = _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether);
        assertEq(token.balanceOf(user), before, "nothing left the vault");
        assertEq(_row(id).releaseAt, vm.getBlockTimestamp() + 2 days, "it waits the account's delay");
        vm.warp(opensAt);
        vm.prank(user);
        uint256 id2 = _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether);
        assertEq(_row(id2).releaseAt, vm.getBlockTimestamp() + 2 days, "the account's own delay, not the limit's");
        (uint256 total, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertEq(total, 0, "a payout that waits is not counted yet");
        assertEq(reserved, 2, "both are reserved");
        vm.warp(_row(id2).releaseAt);
        _pay().releasePayout(id);
        _pay().releasePayout(id2);
        assertEq(token.balanceOf(user), before + 2 ether, "both released in the escape");
        (total, reserved,,) = _lim().withdrawWindow(user);
        assertEq(total, 2, "each is counted once, when it is paid");
        assertEq(reserved, 0, "and no longer reserved");
    }

    /// A raise of the account's delay makes a waiting payout wait the longer
    /// one, counted from when it was asked; a lowering never shortens it.
    /// @custom:spec VLT-510 extra
    function testARaisedDelayMovesAWaitingPayout() public {
        _deposit(user, token, 10 ether);
        LibTestProtection.enable(address(diamond), user, 2 days);
        uint256 asked = vm.getBlockTimestamp();
        uint256 id = _withdraw(user, token, 1 ether);
        assertEq(_row(id).releaseAt, asked + 2 days);
        vm.warp(asked + 1 days);
        LibTestProtection.call(
            address(diamond),
            user,
            user,
            abi.encodeCall(VaultProtection.setDelay, (uint32(4 days), LibTestProtection.direct(user)))
        );
        assertEq(_row(id).releaseAt, asked + 4 days, "the longer delay, from when it was asked");
        vm.warp(asked + 4 days - 1);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PayoutNotDue.selector, id, asked + 4 days));
        _pay().releasePayout(id);
        vm.warp(asked + 4 days);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
    }

    // ─── A lock with protection off (VLT-710) ────────────────────────────

    function _vaultCall(address key, bytes memory data) internal {
        LibTestProtection.call(address(diamond), user, key, data);
    }

    function _isLocked() internal returns (bool locked) {
        (, locked,,,) = LibTestProtection.vaultOf(address(diamond), user).protectionCore();
    }

    function _applyUnlock() internal {
        _vaultCall(user, LibTestProtection.applyData(4, address(0), user));
    }

    /// The owner locks a vault whose protection is off: what waits ends, and
    /// nothing is asked, released or taken by the escape while it is locked.
    /// A deposit still arrives.
    function testAVaultWithProtectionOffIsLockedByItsOwner() public {
        _deposit(user, token, 10_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        LibTestProtection.lock(address(diamond), user, user);
        assertTrue(_isLocked());
        assertEq(_row(id).state, LibProtectedAccount.ROW_CANCELLED, "the held withdrawal ended");
        (, uint256 reserved,,) = _lim().withdrawWindow(user);
        assertEq(reserved, 0);
        bytes memory locked = abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, user);
        vm.prank(user);
        vm.expectRevert(locked);
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether);
        _deposit(user, token, 1 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT);
        vm.prank(user);
        vm.expectRevert(locked);
        _pay().escapeWithdraw(K20, address(token), 0, 1 ether, user);
        vm.prank(user);
        vm.expectRevert(locked);
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether);
    }

    /// The unlock waits the withdrawal delay in force when it was asked; a
    /// shorter one set since does not bring it earlier, and it lapses.
    function testAnUnlockWithProtectionOffWaitsTheWithdrawalDelay() public {
        _deposit(user, token, 10 ether);
        LibTestProtection.lock(address(diamond), user, user);
        uint256 asked = vm.getBlockTimestamp();
        LibTestProtection.requestUnlock(address(diamond), user, user);
        IOutflowLimitConfig.Limits memory l = _limits(250_000e18, 500_000e18, 20);
        l.delay = 12 hours;
        mockCfg.set(l);
        _point(address(mockCfg));
        vm.warp(asked + 24 hours - 1);
        VaipakamVaultImplementation v = LibTestProtection.vaultOf(address(diamond), user);
        bytes memory data = LibTestProtection.applyData(4, address(0), user);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibVaultWaiting.StillWaiting.selector, uint64(asked + 24 hours)));
        v.protect(data);
        uint256 snap = vm.snapshotState();
        vm.warp(asked + 48 hours + 1);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(asked + 48 hours)));
        v.protect(data);
        vm.revertToState(snap);
        vm.warp(asked + 24 hours);
        _applyUnlock();
        assertFalse(_isLocked());
        assertEq(_withdraw(user, token, 1 ether), 0, "paid at once again");
    }

    /// Settings that can't be read, or a delay outside its coded bounds,
    /// never shorten the unlock's wait.
    function testAnUnlockWithProtectionOffStaysWithinTheDelaysBounds() public {
        _deposit(user, token, 1 ether);
        LibTestProtection.lock(address(diamond), user, user);
        uint256 asked = vm.getBlockTimestamp();
        VaipakamVaultImplementation v = LibTestProtection.vaultOf(address(diamond), user);
        bytes memory ask = abi.encodeCall(VaultProtection.requestUnlock, (LibTestProtection.direct(user)));
        bytes memory data = LibTestProtection.applyData(4, address(0), user);
        bytes4 read = OutflowLimitViewFacet.outflowLimits.selector;
        uint256[2] memory said = [uint256(0), 365 days];
        uint256[2] memory waits = [uint256(12 hours), 72 hours];
        for (uint256 i; i < 2; ++i) {
            vm.mockCall(address(diamond), abi.encodeWithSelector(read), abi.encode(address(cfg), uint256(1), said[i]));
            vm.prank(user);
            v.protect(ask);
            vm.prank(user);
            vm.expectRevert(abi.encodeWithSelector(LibVaultWaiting.StillWaiting.selector, uint64(asked + waits[i])));
            v.protect(data);
        }
        vm.mockCallRevert(address(diamond), abi.encodeWithSelector(read), "");
        vm.prank(user);
        v.protect(ask);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibVaultWaiting.StillWaiting.selector, uint64(asked + 72 hours)));
        v.protect(data);
    }

    /// An unlock that lapsed with protection off stays lapsed once protection
    /// is switched on with a longer delay.
    function testSwitchingProtectionOnBringsNoLapsedUnlockBack() public {
        VaipakamVaultImplementation v = LibTestProtection.vaultOf(address(diamond), user);
        LibTestProtection.requestRecovery(address(diamond), user, user, LibTestProtection.recoveryKey(user));
        vm.warp(vm.getBlockTimestamp() + 4 days);
        LibTestProtection.lock(address(diamond), user, user);
        LibTestProtection.requestUnlock(address(diamond), user, user);
        vm.warp(vm.getBlockTimestamp() + 48 hours + 1);
        LibTestProtection.enable(address(diamond), user, 2 days);
        bytes memory data = LibTestProtection.applyData(4, address(0), user);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(0)));
        v.protect(data);
        assertTrue(_isLocked());
    }

    /// An unlock that waits is cancelled by the owner, and a lock placed
    /// again ends it.
    function testAnUnlockWithProtectionOffIsCancelledOrEndedByANewLock() public {
        _deposit(user, token, 1 ether);
        VaipakamVaultImplementation v = LibTestProtection.vaultOf(address(diamond), user);
        LibTestProtection.lock(address(diamond), user, user);
        bytes memory data = LibTestProtection.applyData(4, address(0), user);
        bytes memory none = abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(0));
        for (uint256 i; i < 2; ++i) {
            LibTestProtection.requestUnlock(address(diamond), user, user);
            if (i == 0) {
                _vaultCall(user, abi.encodeCall(VaultProtection.cancelSetting, (4, LibTestProtection.direct(user))));
            } else {
                LibTestProtection.lock(address(diamond), user, user);
            }
            vm.warp(vm.getBlockTimestamp() + 24 hours);
            vm.prank(user);
            vm.expectRevert(none);
            v.protect(data);
        }
        assertTrue(_isLocked());
    }

    /// A signed lock is taken by the vault from anyone, once, and only by the
    /// vault it was signed for.
    function testASignedLockWithProtectionOff() public {
        (, uint256 pk) = makeAddrAndKey("user");
        _deposit(user, token, 1 ether);
        _deposit(other, token, 1 ether);
        VaipakamVaultImplementation v = LibTestProtection.vaultOf(address(diamond), user);
        VaipakamVaultImplementation v2 = LibTestProtection.vaultOf(address(diamond), other);
        VaultProtection code = VaultProtection(v.PROTECTION());
        uint64 expiry = uint64(vm.getBlockTimestamp() + 1 hours);
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Vaipakam Vault"),
                keccak256("1"),
                block.chainid,
                address(v)
            )
        );
        bytes32 h = keccak256(abi.encode(code.LOCK_TYPEHASH(), uint256(0), expiry));
        (uint8 sv, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", domain, h)));
        VaultProtectionBase.Auth memory auth =
            VaultProtectionBase.Auth({key: user, expiry: expiry, sig: abi.encodePacked(r, s, sv)});
        bytes memory data = abi.encodeCall(VaultProtection.lock, (auth));
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.NotOwnerOrSigner.selector, user));
        v2.protect(data);
        v.protect(data);
        assertTrue(_isLocked());
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.BadSignature.selector, user));
        v.protect(data);
    }

    /// A keeper approved for locking only locks it; once the approval is
    /// withdrawn it can't.
    function testAKeepersLockWithProtectionOff() public {
        _deposit(user, token, 1 ether);
        address keeper = makeAddr("lockKeeper");
        vm.startPrank(user);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
        ProfileFacet(address(diamond)).approveKeeper(keeper, LibVaipakam.KEEPER_ACTION_LOCK_VAULT);
        vm.stopPrank();
        uint256 snap = vm.snapshotState();
        vm.prank(keeper);
        ProtectedAccountFacet(address(diamond)).lockVaultFor(user);
        assertTrue(_isLocked());
        vm.revertToState(snap);
        vm.prank(user);
        ProfileFacet(address(diamond)).setKeeperAccess(false);
        vm.prank(keeper);
        vm.expectRevert(IVaipakamErrors.KeeperAccessRequired.selector);
        ProtectedAccountFacet(address(diamond)).lockVaultFor(user);
    }

    /// Every other step of protection still needs it on, and the recovery
    /// address stays where it is while the vault is locked.
    function testALockWithProtectionOffOpensNothingElse() public {
        _deposit(user, token, 1 ether);
        VaipakamVaultImplementation v = LibTestProtection.vaultOf(address(diamond), user);
        LibTestProtection.requestRecovery(address(diamond), user, user, LibTestProtection.recoveryKey(user));
        vm.warp(vm.getBlockTimestamp() + 4 days);
        LibTestProtection.lock(address(diamond), user, user);
        VaultProtectionBase.Auth memory mine = LibTestProtection.direct(user);
        address rec = LibTestProtection.recoveryOf(user);
        vm.startPrank(user);
        vm.expectRevert(VaultProtectionBase.Locked.selector);
        v.protect(abi.encodeCall(VaultRecovery.clearRecoveryAddress, (rec, mine)));
        vm.expectRevert(VaultProtectionBase.NotEnabled.selector);
        v.protect(abi.encodeCall(VaultProtection.setDelay, (uint32(3 days), mine)));
        vm.expectRevert(VaultProtectionBase.NotEnabled.selector);
        v.protect(abi.encodeCall(VaultOwnLimits.addAllowlisted, (other, mine)));
        bytes memory apply_ = LibTestProtection.applyData(3, address(0), user);
        vm.expectRevert(VaultProtectionBase.NotEnabled.selector);
        v.protect(apply_);
        vm.stopPrank();
    }

    // ─── The settings contract: its events and refusals ──────────────────

    /// @custom:spec VLT-059 functional delay
    function testSettingsStateEveryChangeByEvent() public {
        vm.expectEmit(true, false, false, true, address(cfg));
        emit OutflowLimitConfig.LimitChangeExecuted(uint8(LibOutflowLimitBounds.Param.Threshold), 1_000e18, 0, 500e18, 0);
        cfg.propose(LibOutflowLimitBounds.Param.Threshold, 500e18, 0);

        vm.expectEmit(true, false, false, true, address(cfg));
        emit OutflowLimitConfig.LimitChangeProposed(
            uint8(LibOutflowLimitBounds.Param.Threshold), 2_000e18, 0, uint64(block.timestamp + 3 days)
        );
        cfg.propose(LibOutflowLimitBounds.Param.Threshold, 2_000e18, 0);

        vm.expectEmit(true, true, false, true, address(cfg));
        emit OutflowLimitConfig.LimitChangeCancelled(uint8(LibOutflowLimitBounds.Param.Threshold), safe);
        vm.prank(safe);
        cfg.cancel(LibOutflowLimitBounds.Param.Threshold);

        cfg.propose(LibOutflowLimitBounds.Param.Threshold, 2_000e18, 0);
        vm.warp(block.timestamp + 3 days);
        vm.expectEmit(true, false, false, true, address(cfg));
        emit OutflowLimitConfig.LimitChangeExecuted(uint8(LibOutflowLimitBounds.Param.Threshold), 500e18, 0, 2_000e18, 0);
        cfg.execute(LibOutflowLimitBounds.Param.Threshold);
    }

    /// @custom:spec VLT-059 extra
    function testSettingsRefuseAnUnchangedValueASecondLooseningAndANoOp() public {
        vm.expectRevert(
            abi.encodeWithSelector(OutflowLimitConfig.LimitUnchanged.selector, uint8(LibOutflowLimitBounds.Param.Threshold))
        );
        cfg.propose(LibOutflowLimitBounds.Param.Threshold, 1_000e18, 0);

        cfg.propose(LibOutflowLimitBounds.Param.Threshold, 2_000e18, 0);
        vm.expectRevert(
            abi.encodeWithSelector(
                OutflowLimitConfig.LimitChangePending.selector,
                uint8(LibOutflowLimitBounds.Param.Threshold),
                block.timestamp + 3 days
            )
        );
        cfg.propose(LibOutflowLimitBounds.Param.Threshold, 3_000e18, 0);

        vm.expectRevert(
            abi.encodeWithSelector(OutflowLimitConfig.NoLimitChange.selector, uint8(LibOutflowLimitBounds.Param.Delay))
        );
        cfg.execute(LibOutflowLimitBounds.Param.Delay);
        vm.expectRevert(
            abi.encodeWithSelector(OutflowLimitConfig.NoLimitChange.selector, uint8(LibOutflowLimitBounds.Param.Delay))
        );
        cfg.cancel(LibOutflowLimitBounds.Param.Delay);
    }

    /// The bounds themselves are accepted.
    /// @custom:spec VLT-059 unit at-low
    /// @custom:spec VLT-059 unit at-high
    /// A setting with one value refuses a second one, so what is announced is
    /// what was changed.
    function testSettingsRefuseASecondValueTheyDoNotHave() public {
        LibOutflowLimitBounds.Param[4] memory ps = [
            LibOutflowLimitBounds.Param.Threshold,
            LibOutflowLimitBounds.Param.Delay,
            LibOutflowLimitBounds.Param.TrustedMost,
            LibOutflowLimitBounds.Param.LastWait
        ];
        uint256[4] memory a = [
            LibOutflowLimitBounds.MAX_THRESHOLD,
            LibOutflowLimitBounds.MAX_DELAY,
            LibOutflowLimitBounds.MAX_TRUSTED,
            LibOutflowLimitBounds.MAX_LAST_WAIT
        ];
        for (uint256 i; i < ps.length; ++i) {
            vm.expectRevert(
                abi.encodeWithSelector(LibOutflowLimitBounds.LimitSecondValueUnused.selector, uint8(ps[i]), 1)
            );
            cfg.propose(ps[i], a[i], 1);
        }
    }

    function testSettingsAcceptValuesAtTheirBounds() public {
        cfg.propose(LibOutflowLimitBounds.Param.Threshold, 100e18, 0); // the floor, a tightening
        assertEq(cfg.limits().threshold, 100e18);
        cfg.propose(LibOutflowLimitBounds.Param.Delay, 72 hours, 0); // the ceiling, a tightening
        assertEq(cfg.limits().delay, 72 hours);
    }
}

interface LibPausableView {
    function paused() external view returns (bool);
}
