// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IOutflowLimitConfig} from "../interfaces/IOutflowLimitConfig.sol";
import {LibOutflowBounds} from "../libraries/LibOutflowBounds.sol";

/**
 * @title  LibOutflowLimitBounds
 * @author Vaipakam Developer Team
 * @notice The coded floors and ceilings of the withdrawal limit
 *         (`docs/DesignsAndPlans/OutflowLimiterDesign.md` §9), in one place
 *         for the two contracts that hold them: `OutflowLimitConfig`, which
 *         refuses a setting outside them, and `ProtocolRegistry`, which
 *         refuses a settings contract that states one. So a new settings
 *         contract can never be the way around them. The three an owner may
 *         also set for their own vault come from {LibOutflowBounds}.
 */
library LibOutflowLimitBounds {
    /// @notice The seven settings. A room's change carries its capacity and
    ///         its refill time together. The unit of account is not one: it is
    ///         fixed with the settings contract.
    enum Param {
        Threshold,
        Delay,
        VaultRoom,
        PlatformRoom,
        NftRoom,
        TrustedMost,
        LastWait
    }

    /// @notice Threshold bounds, unit of account 1e18.
    uint256 internal constant MIN_THRESHOLD = LibOutflowBounds.MIN_THRESHOLD;
    uint256 internal constant MAX_THRESHOLD = LibOutflowBounds.MAX_THRESHOLD;
    /// @notice Wait bounds.
    uint64 internal constant MIN_DELAY = LibOutflowBounds.MIN_DELAY;
    uint64 internal constant MAX_DELAY = LibOutflowBounds.MAX_DELAY;
    /// @notice One vault's room per asset: never below the highest threshold,
    ///         so a withdrawal the threshold lets pass is never short of room.
    uint128 internal constant MIN_VAULT_CAP = LibOutflowBounds.MIN_VAULT_CAP;
    uint128 internal constant MAX_VAULT_CAP = LibOutflowBounds.MAX_VAULT_CAP;
    /// @notice The platform room per asset.
    uint128 internal constant MIN_PLATFORM_CAP = 500_000e18;
    uint128 internal constant MAX_PLATFORM_CAP = 1_000_000_000e18;
    /// @notice The platform room is never below two vault rooms, so one
    ///         vault can never use the whole line (design ruling 2026-12-02,
    ///         in place of the design's earlier ten, to fit the owner's
    ///         numbers: $250k per vault, $500k for all vaults at the mainnet
    ///         launch).
    uint256 internal constant PLATFORM_TO_VAULT_MIN_RATIO = 2;
    /// @notice NFT count bounds per vault.
    uint64 internal constant MIN_NFT_CAP = 5;
    uint64 internal constant MAX_NFT_CAP = 500;
    /// @notice A room refills from empty no faster than an hour. One vault's
    ///         rooms (its value and its NFT count) refill within the limit's
    ///         own window, a day, so a large withdrawal always has an end by
    ///         itself; the platform's room within a week.
    uint64 internal constant MIN_REFILL = 1 hours;
    uint64 internal constant MAX_VAULT_REFILL = 24 hours;
    uint64 internal constant MAX_REFILL = 7 days;
    /// @notice The longest further wait of a held withdrawal, after its own
    ///         release time: at least a day, at most a week. A change counts
    ///         for withdrawals held afterwards only.
    uint64 internal constant MIN_LAST_WAIT = 24 hours;
    uint64 internal constant MAX_LAST_WAIT = 7 days;
    /// @notice How many trusted withdrawal addresses one vault may hold
    ///         (PRM-113), and what a settings contract starts at.
    uint64 internal constant MIN_TRUSTED = 1;
    uint64 internal constant MAX_TRUSTED = 10;
    uint64 internal constant INITIAL_TRUSTED = 5;

    /// @notice A value outside its coded floor and ceiling.
    error LimitOutOfBounds(uint8 param, uint256 value, uint256 min, uint256 max);
    /// @notice Only a room takes a second value; this setting has none.
    error LimitSecondValueUnused(uint8 param, uint256 value);
    /// @notice The platform room would be below two vault rooms.
    error PlatformRoomBelowVaultRooms(uint256 platformCap, uint256 vaultCap);
    /// @notice The settings name no unit of account.
    error LimitUnitMissing();
    /// @notice Rooms in an asset's own units outside their bounds: each above
    ///         nil, the platform's at least two vaults', both refilling within
    ///         1 to 24 hours.
    error UnitRoomOutOfBounds(address asset);

    /// @notice Refuse settings `n` with any value outside its bounds. How many
    ///         addresses a vault may trust isn't one of {Limits}; it is asked
    ///         for by itself ({Param.TrustedMost}).
    function requireInside(IOutflowLimitConfig.Limits memory n) internal pure {
        requireValue(Param.Threshold, n.threshold, 0);
        requireValue(Param.Delay, n.delay, 0);
        requireValue(Param.VaultRoom, n.vaultCap, n.vaultRefill);
        requireValue(Param.PlatformRoom, n.platformCap, n.platformRefill);
        requireValue(Param.NftRoom, n.nftCap, n.nftRefill);
        requireValue(Param.LastWait, n.lastWait, 0);
        if (n.numeraire == bytes32(0)) revert LimitUnitMissing();
        if (uint256(n.platformCap) < uint256(n.vaultCap) * PLATFORM_TO_VAULT_MIN_RATIO) {
            revert PlatformRoomBelowVaultRooms(n.platformCap, n.vaultCap);
        }
    }

    /// @notice Refuse a value of `param` outside its bounds: `a` alone, or for
    ///         a room `a` the capacity and `b` the refill time. A `b` given
    ///         for a setting that has none is refused too.
    function requireValue(Param param, uint256 a, uint256 b) internal pure {
        bool room = param == Param.VaultRoom || param == Param.PlatformRoom || param == Param.NftRoom;
        if (b != 0 && !room) revert LimitSecondValueUnused(uint8(param), b);
        if (param == Param.Threshold) {
            _bound(param, a, MIN_THRESHOLD, MAX_THRESHOLD);
        } else if (param == Param.Delay) {
            _bound(param, a, MIN_DELAY, MAX_DELAY);
        } else if (param == Param.TrustedMost) {
            _bound(param, a, MIN_TRUSTED, MAX_TRUSTED);
        } else if (param == Param.LastWait) {
            _bound(param, a, MIN_LAST_WAIT, MAX_LAST_WAIT);
        } else if (param == Param.PlatformRoom) {
            _bound(param, a, MIN_PLATFORM_CAP, MAX_PLATFORM_CAP);
            _bound(param, b, MIN_REFILL, MAX_REFILL);
        } else {
            if (param == Param.VaultRoom) _bound(param, a, MIN_VAULT_CAP, MAX_VAULT_CAP);
            else _bound(param, a, MIN_NFT_CAP, MAX_NFT_CAP);
            _bound(param, b, MIN_REFILL, MAX_VAULT_REFILL);
        }
    }

    /// @notice Whether `r` is no rooms at all: all zeros.
    function noUnitRoom(IOutflowLimitConfig.UnitRoom memory r) internal pure returns (bool) {
        return r.vaultCap == 0 && r.vaultRefill == 0 && r.platformCap == 0 && r.platformRefill == 0;
    }

    /// @notice Refuse rooms of `asset` in its own units outside their bounds.
    ///         None at all is allowed.
    function requireUnitRoom(address asset, IOutflowLimitConfig.UnitRoom memory r) internal pure {
        if (noUnitRoom(r)) return;
        if (
            r.vaultCap == 0 || uint256(r.platformCap) < uint256(r.vaultCap) * PLATFORM_TO_VAULT_MIN_RATIO
                || r.vaultRefill < MIN_REFILL || r.vaultRefill > MAX_VAULT_REFILL || r.platformRefill < MIN_REFILL
                || r.platformRefill > MAX_VAULT_REFILL
        ) revert UnitRoomOutOfBounds(asset);
    }

    function _bound(Param param, uint256 v, uint256 min, uint256 max) private pure {
        if (v < min || v > max) revert LimitOutOfBounds(uint8(param), v, min, max);
    }
}
