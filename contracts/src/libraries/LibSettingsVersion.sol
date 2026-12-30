// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibSettingsVersion
 * @author Vaipakam Developer Team
 * @notice The version of an owner's settings (VLT-752) and the first choices
 *         of a new vault (VLT-751).
 *
 *         Every change that loosens a vault gives its settings a new version.
 *         A step of the owner that adds money or an NFT names the version the
 *         owner was shown, and is refused when the vault has been loosened
 *         since, so nobody adds to a vault a thief has just opened up.
 *
 *         **The version** is the sum of two counts that never fall: the
 *         vault's own (`VaultProtectionReads.settingsRecord`: a threshold,
 *         delay or room of the owner's own, a trusted address, a shorter
 *         account delay, protection switched off, a signer added or removed)
 *         and this record's (a higher risk level, consent to a pair without a
 *         price, the co-sign requirement switched off). A change counts when
 *         it applies, so one that waits does not move the version.
 *
 *         **Naming it** is per transaction: the owner calls
 *         `VaultFactoryFacet.nameSettingsVersion` before the step, in the same
 *         transaction (`MulticallFacet.multicall`, or a contract wallet's own
 *         batch). A transaction that named nothing counts as naming 0, the
 *         version of a vault that was never loosened, so a step that forgot
 *         to name is refused exactly when there is something to see.
 *
 *         **Which steps ask**: every one after which the owner holds or owes
 *         more in the vault by a step of its own. The check stands at the few
 *         seams those steps share ({requireNamed}), not in each step. Money
 *         that arrives without a step of the owner names none, and a step that
 *         only collects, releases or cancels is never refused.
 * @dev    The record is written only here. The arithmetic runs in
 *         `VaultFactoryFacet`; every other facet asks it by a self-call.
 */
library LibSettingsVersion {
    /// @notice The choice of a risk level, beside `LibOwnLimitRule`'s kinds.
    uint8 internal constant CHOICE_RISK_LEVEL = 4;
    /// @notice The most changes of this record that may wait at once.
    uint256 internal constant MAX_WAITING = 16;
    /// @dev The key of the risk level in the list of changes that wait.
    uint192 internal constant KEY_RISK_LEVEL = 1;
    /// @dev keccak256("vaipakam.settings.version.named.v1"): the transient
    ///      mark of the version an owner named in this transaction, plus one.
    bytes32 private constant NAMED = 0xb216655a04625979ed02af7a566209cd8102ea200f63e69b7f176e7843912b11;

    /// @notice `owner`'s settings are at version `current`, and this step was
    ///         made for `named` (0 when it named none): something that loosens
    ///         the vault applied since. Nothing moved.
    error SettingsChanged(address owner, uint256 named, uint256 current);
    /// @notice The vault did not state its settings, so nothing is added to it.
    error SettingsUnread(address owner);
    /// @notice As many of the owner's changes wait as may at once.
    error TooManyWaitingChanges(uint256 most);

    // ─── The mark of this transaction ────────────────────────────────────

    /// @notice Record that `owner` named `version` for the rest of this
    ///         transaction. Only for a version the owner itself stated: by its
    ///         own call, or in what it signed.
    function name(address owner, uint64 version) internal {
        bytes32 slot = _slot(owner);
        uint256 mark = uint256(version) + 1;
        assembly ("memory-safe") {
            tstore(slot, mark)
        }
    }

    /// @notice `owner` signed `version` with the terms a fill puts on chain
    ///         now: refuse unless it is still the present one, and count it as
    ///         named, since the money the fill adds is a step of `owner`'s own.
    ///         The caller has checked the signature, or checks it before the
    ///         transaction can end.
    function requireSigned(address owner, uint64 version) internal {
        requireShown(owner, version);
        name(owner, version);
    }

    /// @notice The version `owner` named in this transaction, 0 without one.
    function named(address owner) internal view returns (uint256) {
        bytes32 slot = _slot(owner);
        uint256 mark;
        assembly ("memory-safe") {
            mark := tload(slot)
        }
        return mark == 0 ? 0 : mark - 1;
    }

    /// @notice Refuse unless `owner` named its settings' present version in
    ///         this transaction (the check runs in `VaultFactoryFacet`).
    function requireNamed(address owner) internal view {
        requireShown(owner, named(owner));
    }

    /// @notice Refuse unless `owner`'s settings are at version `shown`.
    function requireShown(address owner, uint256 shown) internal view {
        ISettingsVersionHost(address(this)).requireSettingsVersion(owner, shown);
    }

    // ─── The record ──────────────────────────────────────────────────────

    /// @notice A change of `owner`'s that loosens applied now.
    function loosened(address owner) internal {
        ++LibVaipakam.storageSlot().settingsRecord[owner].loosened;
    }

    /// @notice The change `key` of `owner`'s, which loosens, applies at `from`;
    ///         it takes the place of an earlier one of the same key that waits.
    function loosensAt(address owner, uint192 key, uint64 from) internal {
        LibVaipakam.SettingsRecord storage r = _settled(owner, key);
        if (from <= block.timestamp) {
            ++r.loosened;
            return;
        }
        if (r.waiting.length >= MAX_WAITING) revert TooManyWaitingChanges(MAX_WAITING);
        r.waiting.push((uint256(from) << 192) | key);
    }

    /// @notice The change `key` of `owner`'s that waits, if any, is withdrawn.
    function withdrawn(address owner, uint192 key) internal {
        if (LibVaipakam.storageSlot().settingsRecord[owner].waiting.length != 0) _settled(owner, key);
    }

    /// @notice This record's part of `owner`'s version.
    function count(address owner) internal view returns (uint256 n) {
        LibVaipakam.SettingsRecord storage r = LibVaipakam.storageSlot().settingsRecord[owner];
        n = r.loosened;
        for (uint256 i = r.waiting.length; i != 0; --i) {
            if (r.waiting[i - 1] >> 192 <= block.timestamp) ++n;
        }
    }

    /// @dev Move what has applied into the count, and drop `key` if it waits.
    function _settled(address owner, uint192 key) private returns (LibVaipakam.SettingsRecord storage r) {
        r = LibVaipakam.storageSlot().settingsRecord[owner];
        for (uint256 i = r.waiting.length; i != 0; --i) {
            uint256 w = r.waiting[i - 1];
            bool applied = w >> 192 <= block.timestamp;
            if (!applied && uint192(w) != key) continue;
            if (applied) ++r.loosened;
            r.waiting[i - 1] = r.waiting[r.waiting.length - 1];
            r.waiting.pop();
        }
    }

    // ─── A new vault ─────────────────────────────────────────────────────

    /// @notice `owner` holds a position or an offer, posted one, or set
    ///         Auto-lend: its vault is never new again.
    function markUsed(address owner) internal {
        LibVaipakam.SettingsRecord storage r = LibVaipakam.storageSlot().settingsRecord[owner];
        if (!r.used) r.used = true;
    }

    /// @notice Take `owner`'s first choice of `kind`, which applies at once:
    ///         only while its vault is new, and once.
    function takeFirstChoice(address owner, uint8 kind) internal returns (bool) {
        LibVaipakam.SettingsRecord storage r = LibVaipakam.storageSlot().settingsRecord[owner];
        uint8 bit = uint8(1) << kind;
        if (r.firstChoices & bit != 0 || !ISettingsVersionHost(address(this)).isNewVault(owner)) return false;
        r.firstChoices |= bit;
        return true;
    }

    function _slot(address owner) private pure returns (bytes32) {
        return keccak256(abi.encode(NAMED, owner));
    }
}

/// @dev The host of the version's reads (`VaultFactoryFacet`).
interface ISettingsVersionHost {
    function requireSettingsVersion(address owner, uint256 shown) external view;
    function isNewVault(address owner) external view returns (bool);
}
