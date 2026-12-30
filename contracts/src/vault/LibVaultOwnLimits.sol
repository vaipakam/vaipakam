// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IOutflowLimitConfig} from "../interfaces/IOutflowLimitConfig.sol";
import {LibOwnLimitRule as R} from "../libraries/LibOwnLimitRule.sol";
import {LibVaultProtectionStorage as P} from "./LibVaultProtectionStorage.sol";

/// @dev The wallet that manages the vault now.
interface IVaultOwnerWallet {
    function vaultOwner() external view returns (address);
}

/**
 * @title  LibVaultOwnLimits
 * @author Vaipakam Developer Team
 * @notice #4230 — an owner's own withdrawal settings (VLT-094) and trusted
 *         addresses (VLT-095), kept in the vault. Both lines of the
 *         withdrawal limit read them here: the vault's own code directly, the
 *         platform through `VaultLimit.limitOwn`.
 *
 *         Each value has up to three records: `firm`, the last one that
 *         applied at once; `held`, a looser one that counts; and `next`, a
 *         looser one that waits (it counts by time alone, and is moved to
 *         `held` when another is asked). The first of `next`, `held` and
 *         `firm` that counts is the value in force; with none it is the
 *         platform's own value.
 *
 *         **One rule for the clock**, held for each value and address alone: one
 *         noted in epoch e with the date r counts from r on, while epoch e
 *         runs or if it ended strictly later than r. A lock ends an epoch, so it
 *         ends what still waited and nothing that already counted. A
 *         replacement and a recovery end everything looser and every trusted
 *         address.
 * @dev    Lives in each vault's OWN storage at an ERC-7201 namespace, written
 *         ONLY by `VaultOwnLimits`. APPEND-ONLY.
 */
library LibVaultOwnLimits {
    /// @dev keccak256(abi.encode(uint256(keccak256("vaipakam.vault.ownlimits.v1")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 internal constant SLOT = 0xdde5d951c643e175513796732646d0e4a96ed5458650606ad584537f895f1100;

    /// @notice One value: 0 stands for the platform's own. `number` is the
    ///         change's own, never used twice for one value.
    struct Item {
        uint128 value;
        uint64 from;
        uint64 epoch;
        uint64 number;
    }

    struct Setting {
        Item firm;
        Item held;
        Item next;
        uint64 count;
    }

    /// @notice One trusted address. `number` never starts again, a removal
    ///         included. `gen` is the destination's generation when it was
    ///         named (0 = the owner's own wallet). `from` 0 = not trusted.
    struct Trust {
        uint64 number;
        uint64 from;
        uint64 epoch;
        uint64 gen;
    }

    struct Layout {
        mapping(uint8 kind => Setting) setting;
        mapping(address => Trust) trust;
        address[] trusted;
        /// @dev VLT-751 — the choices a new vault's owner has made that
        ///      applied at once, a bit each ({LibOwnLimitRule} kinds).
        ///      Appended.
        uint8 firstChoices;
    }

    function layout() internal pure returns (Layout storage l) {
        bytes32 slot = SLOT;
        assembly {
            l.slot := slot
        }
    }

    /// @notice Whether what was asked in `epoch` with the date `from` is still
    ///         good: its epoch runs, or ended strictly later than its date.
    function alive(P.Layout storage pl, uint64 epoch, uint64 from) internal view returns (bool) {
        if (epoch < pl.looseReset) return false;
        return epoch == pl.epoch || pl.epochEndedAt[epoch] > from;
    }

    /// @notice Whether what was asked in `epoch` with the date `from` ever
    ///         counted, ended since or not. Unlike {alive} it never turns back
    ///         to false, so a version built on it never falls.
    function matured(P.Layout storage pl, uint64 epoch, uint64 from) internal view returns (bool) {
        return block.timestamp >= from && (epoch == pl.epoch || pl.epochEndedAt[epoch] >= from);
    }

    /// @notice VLT-752 — how many changes that loosen this vault have applied:
    ///         the stored count, and each looser value and trusted address
    ///         still on record whose wait has passed. One is added to the
    ///         stored count when its record is replaced or removed
    ///         (`VaultOwnLimits`), so it is counted once.
    function loosenedCount() internal view returns (uint256 n) {
        P.Layout storage pl = P.layout();
        Layout storage o = layout();
        n = pl.loosened;
        for (uint8 k; k <= R.ROOM; ++k) {
            Item storage i = o.setting[k].next;
            if (i.number != 0 && matured(pl, i.epoch, i.from)) ++n;
        }
        for (uint256 j = o.trusted.length; j != 0; --j) {
            Trust storage t = o.trust[o.trusted[j - 1]];
            if (matured(pl, t.epoch, t.from)) ++n;
        }
    }

    /// @notice Whether a looser value counts now.
    function counts(P.Layout storage pl, Item storage i) internal view returns (bool) {
        return i.number != 0 && block.timestamp >= i.from && alive(pl, i.epoch, i.from);
    }

    /// @notice Whether a value that applied at once still counts: always,
    ///         except one looser than the platform's own from before a
    ///         replacement or a recovery.
    function firmCounts(P.Layout storage pl, Item storage i, uint8 kind, IOutflowLimitConfig.Limits memory own)
        internal
        view
        returns (bool)
    {
        if (i.number == 0) return false;
        return i.epoch >= pl.looseReset || !R.looser(kind, R.effective(kind, i.value, own), R.platformValue(kind, own));
    }

    /// @notice The value of `kind` in force, by the vault's own clock. `own`
    ///         holds the platform's values.
    function inForce(uint8 kind, IOutflowLimitConfig.Limits memory own) internal view returns (uint256) {
        P.Layout storage pl = P.layout();
        Setting storage s = layout().setting[kind];
        if (s.count == 0) return R.platformValue(kind, own);
        if (counts(pl, s.next)) return R.effective(kind, s.next.value, own);
        if (counts(pl, s.held)) return R.effective(kind, s.held.value, own);
        if (firmCounts(pl, s.firm, kind, own)) return R.effective(kind, s.firm.value, own);
        return R.platformValue(kind, own);
    }

    /// @notice `l` with the owner's own values in place of the platform's.
    function applied(IOutflowLimitConfig.Limits memory l) internal view returns (IOutflowLimitConfig.Limits memory) {
        (uint256 t, uint256 d, uint256 r) =
            (inForce(R.THRESHOLD, l), inForce(R.DELAY, l), inForce(R.ROOM, l));
        return R.set(l, t, d, r);
    }

    /// @notice Whether `who` is named and not ended: it waits, or it counts.
    ///         The mark counts only for an address the account may be paid at:
    ///         its own wallet, or a destination in force, in the same
    ///         generation it was named in. The vault's rule for who may be paid
    ///         (`_destinationAllowed`) is asked beside it at every payment.
    function trustAlive(P.Layout storage pl, address who) internal view returns (bool) {
        Trust storage t = layout().trust[who];
        if (t.from == 0 || !alive(pl, t.epoch, t.from)) return false;
        (bool payable_, uint64 gen) = generation(pl, who);
        return payable_ && gen == t.gen;
    }

    /// @notice Whether a withdrawal to `who` waits no longer for the threshold.
    function trustCounts(P.Layout storage pl, address who) internal view returns (bool) {
        return block.timestamp >= layout().trust[who].from && trustAlive(pl, who);
    }

    /// @notice Whether `who` may be named, and its generation now.
    function generation(P.Layout storage pl, address who) internal view returns (bool, uint64) {
        if (who == IVaultOwnerWallet(address(this)).vaultOwner()) return (true, 0);
        P.Entry storage e = pl.allow[who];
        return (pl.enabled && e.active, e.gen);
    }
}
