// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLedgerStorage} from "./LibVaultLedgerStorage.sol";
import {LibVaultOwnLimits} from "./LibVaultOwnLimits.sol";
import {LibVaultProtectionStorage as P} from "./LibVaultProtectionStorage.sol";
import {LibVaultWaiting as W} from "./LibVaultWaiting.sol";

/**
 * @title  VaultProtectionReads
 * @author Vaipakam Developer Team
 * @notice The reads of a vault's protected record that no fund step of the
 *         vault code needs: its destinations, signers and replacement, every
 *         change that waits with its dates, and the recovery claim.
 * @dev    Stateless code of views, created by the vault code's constructor
 *         and run inside the vault by its fallback, so each read answers at
 *         the vault's own address. Read there, never at this contract's
 *         address, whose own storage is empty.
 */
contract VaultProtectionReads {
    /// @notice One allowlist entry (#3415 `verified` included). `readyAt` and
    ///         `lapsesAt` are 0 when no addition is alive: none was asked, or
    ///         it was cancelled, lapsed, or ended by a lock, a replacement or a
    ///         switch-off. Every reader sees what the vault would act on.
    function allowEntry(address destination) external view returns (P.EntryView memory v) {
        P.Layout storage l = P.layout();
        P.Entry storage e = l.allow[destination];
        (v.readyAt, v.lapsesAt) = P.dates(l, e.addition);
        (v.active, v.verified, v.gen, v.request) = (e.active, e.verified, e.gen, e.request);
    }

    /// @notice VLT-752 — how many changes that loosen this vault have applied,
    ///         by its own record: its part of the settings version the platform
    ///         states (`VaultFactoryFacet.settingsVersion`). And whether the
    ///         vault is no longer new (VLT-751): money or an NFT was recorded
    ///         here, or the account was replaced or recovered.
    function settingsRecord() external view returns (uint256 loosened, bool used) {
        P.Layout storage l = P.layout();
        used = LibVaultLedgerStorage.layout().used || l.retired || l.recovered;
        return (LibVaultOwnLimits.loosenedCount(), used);
    }

    /// @notice One signer's record, its dates as in {allowEntry}. At most one
    ///         of an addition and a removal is alive; `lapsesAt` is its own.
    function signerEntry(address who) external view returns (P.SignerView memory v) {
        P.Layout storage l = P.layout();
        P.Signer storage sg = l.signer[who];
        v.active = sg.active;
        if (sg.active) {
            v.accepted = sg.accepted;
            (v.removeAt, v.lapsesAt) = P.dates(l, sg.removal);
        } else {
            (v.addAt, v.lapsesAt) = P.dates(l, sg.addition);
            v.accepted = v.addAt != 0 && sg.accepted;
        }
    }

    /// @notice The open replacement proposal (`nominee` 0 = none, or it
    ///         lapsed): the new wallet may complete it from `readyAt` until
    ///         `lapsesAt`, both 0 while the signers' majority is not reached.
    function replacementProposal()
        external
        view
        returns (address nominee, address proposedBy, uint64 readyAt, uint32 round, uint64 lapsesAt)
    {
        P.Layout storage l = P.layout();
        round = l.round;
        if (!P.proposalOpen(l)) return (nominee, proposedBy, readyAt, round, lapsesAt);
        (nominee, proposedBy) = (l.nominee, l.proposedBy);
        if (l.replacing.askedAt != 0) {
            readyAt = W.readyAt(l.replacing, l.delay);
            lapsesAt = W.lapsesAt(l.replacing, l.delay);
        }
    }

    /// @notice The allowlist and signer additions asked in the current epoch
    ///         and not applied or cancelled (one ended by a lock, a
    ///         replacement or a switch-off is not listed; one that lapsed is,
    ///         with dates of 0). Each entry's timing is in {allowEntry} /
    ///         {signerEntry}.
    function pendingAdditions() external view returns (address[] memory allowlist, address[] memory signers) {
        P.Layout storage l = P.layout();
        return (l.pendingAllow[l.epoch], l.pendingSigners[l.epoch]);
    }

    /// @notice The setting changes that wait and when the lock began. Each
    ///         date is when the change may be applied, 0 = none alive; it
    ///         lapses one delay later. The dates follow the delay in force.
    function protectionPending()
        external
        view
        returns (uint32 pendingDelay, uint64 pendingDelayAt, uint64 pendingUnlockAt, uint64 pendingDisableAt, uint64 lockedAt)
    {
        P.Layout storage l = P.layout();
        (pendingDelayAt,) = P.dates(l, l.lowering);
        if (pendingDelayAt != 0) pendingDelay = l.pendingDelay;
        (pendingUnlockAt,) = P.dates(l, l.unlocking);
        (pendingDisableAt,) = P.dates(l, l.switchOff);
        lockedAt = l.lockedAt;
    }

    /// @notice When each waiting change was asked, which a signature that
    ///         applies it names: `kind` and `who` as in
    ///         {VaultProtection.applyChange}. 0 = none alive.
    function changeAskedAt(uint8 kind, address who) external view returns (uint64) {
        P.Layout storage l = P.layout();
        return P.changeAlive(l, kind, who, address(this)) ? P.change(l, kind, who).askedAt : 0;
    }

    /// @notice When a waiting change may be applied and when it lapses, by the
    ///         delay in force; `kind` and `who` as in {changeAskedAt}. 0 and 0
    ///         when none is alive.
    function changeDates(uint8 kind, address who) external view returns (uint64 readyAt, uint64 lapsesAt) {
        P.Layout storage l = P.layout();
        if (P.changeAlive(l, kind, who, address(this))) return P.dates(l, P.change(l, kind, who));
    }

    /// @notice The open replacement's approvals by active signers now, and
    ///         the majority it needs.
    function replacementTally() external view returns (uint256 approvals, uint256 threshold) {
        P.Layout storage l = P.layout();
        uint256 n = l.signers.length;
        for (uint256 i; i < n; ++i) {
            if (l.approved[l.round][l.signers[i]]) ++approvals;
        }
        threshold = n / 2 + 1;
    }

    /// @notice #3756 — the recovery claim (`RecoveryClaimDesign.md` 4.6), in
    ///         one read: the setting in force (allowed, wait), a pending
    ///         switch-on or shortening still waiting (its wait and time; 0 =
    ///         none), the open claim (who asked, when, the earliest run, the
    ///         lapse; `requestedAt` 0 = none open) and the end of the pause on a
    ///         new request.
    function protectionRecoveryClaim()
        external
        view
        returns (
            bool allowed,
            uint32 wait,
            uint32 pendingWait,
            uint64 pendingAt,
            address claimBy,
            uint64 requestedAt,
            uint64 runnableAt,
            uint64 lapsesAt,
            uint64 pauseUntil
        )
    {
        P.Layout storage l = P.layout();
        (allowed, wait) = (l.claimAllowed, l.claimWait);
        (pendingAt,) = P.dates(l, l.claimLoosening);
        if (pendingAt != 0) pendingWait = l.pendingClaimWait;
        requestedAt = P.claimOpen(l);
        if (requestedAt != 0) {
            claimBy = l.claimBy;
            runnableAt = l.claimRunnableAt;
            lapsesAt = l.claimLapsesAt;
        }
        pauseUntil = l.claimPauseUntil;
    }
}
