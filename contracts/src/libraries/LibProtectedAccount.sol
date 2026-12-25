// src/libraries/LibProtectedAccount.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibPositionNFT} from "./LibPositionNFT.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibDepositoryLedger} from "./LibDepositoryLedger.sol";
import {LibVaultLedger} from "./LibVaultLedger.sol";
import {LibPausable} from "./LibPausable.sol";
import {LibOutflowLimiter} from "./LibOutflowLimiter.sol";

/// @dev #3379 B2 — the vault's own protected-mode record, as the Diamond reads it.
interface IVaultProtectionRead {
    function protectionCore() external view returns (bool enabled, bool locked, uint32 delay, address owner, bool retired);
    function protectionLockCount() external view returns (uint64);
    function protectionEpoch() external view returns (uint64);
    function allowEntry(address destination) external view returns (ProtectionEntry memory);
    function signerEntry(address who) external view returns (ProtectionSigner memory);
    function protectionSignersEmptied() external view returns (uint64);
    function protectionRecovery()
        external
        view
        returns (address inForce, address pending, uint64 pendingAt, bool recovered, uint64 recoveredAt);
    function protectionState()
        external
        view
        returns (
            bool enabled,
            bool locked,
            uint32 delay,
            uint64 cooldownUntil,
            address lockedBy,
            address[] memory signers,
            address[] memory allowlist
        );
}

/// @dev Mirrors `LibVaultProtectionStorage.Entry` (ABI-identical).
struct ProtectionEntry {
    uint64 readyAt;
    uint64 epoch;
    bool active;
    bool verified;
    uint64 gen;
    uint64 request;
}

/// @dev Mirrors `LibVaultProtectionStorage.Signer` (ABI-identical).
struct ProtectionSigner {
    uint64 addAt;
    uint64 removeAt;
    uint64 epoch;
    bool accepted;
    bool active;
}

/**
 * @title LibProtectedAccount
 * @notice The rules of protected account mode, in one place, so the vault
 *         withdraw routes, the delivery layer and the three account facets
 *         cannot disagree.
 * @dev    Protected account mode puts a delay between a user's own payouts
 *         and their wallet. While it is on:
 *
 *         - A protocol payout from the owner's vault to the owner's wallet
 *           is QUEUED, not paid: the asset stays in the vault, held back by
 *           an earmark (the vault ledger's held figure, subtracted by
 *           `LibEncumbrance.freeBalance`), and anyone may release it once
 *           its delay has passed. A queued payout to any other address is
 *           only possible to an allowlisted one.
 *         - A protocol payment from the Diamond's own balance to the owner's
 *           wallet is credited to the owner's vault instead
 *           (`LibDelivery`), so it, too, leaves only through the queue.
 *         - Every change that could help a thief (switching the mode off,
 *           shortening the delay, adding a destination or a signer, removing
 *           a signer, unlocking) waits the delay and can be cancelled; every
 *           change that can only reduce what a thief could take (locking,
 *           cancelling, raising the delay, removing a destination) is
 *           immediate.
 *         - A lock cancels every queued row and refuses every new position.
 *
 *         Accounts are keyed by the owner WALLET, like every other per-user
 *         ledger in the Diamond (`encumbered`, the tracked holding, loan
 *         parties). A replacement primary therefore does not rename the
 *         account: it RETIRES it and names a controller, which is then the
 *         only wallet that may manage it, and every payout the retired
 *         account makes goes to the controller, through the delay.
 *
 *         Written only through this library; storage lives at the tail of
 *         `LibVaipakam.Storage`.
 */
library LibProtectedAccount {
    using EnumerableSet for EnumerableSet.AddressSet;
    using EnumerableSet for EnumerableSet.UintSet;

    // ─── Bounds ──────────────────────────────────────────────────────────

    /// @dev Shortest delay an account may run (owner decision 2026-11-02).
    uint32 internal constant MIN_DELAY = 2 days;
    /// @dev Longest delay an account may run.
    uint32 internal constant MAX_DELAY = 5 days;
    /// @dev Most secondary signers one account may have.
    uint256 internal constant MAX_SIGNERS = 5;
    /// @dev Fewest active secondary signers a signer-led replacement needs.
    uint256 internal constant MIN_RECOVERY_SIGNERS = 3;
    /// @dev Most extra destinations one account may allow (the owner wallet,
    ///      or a retired account's controller, is always allowed besides).
    uint256 internal constant MAX_ALLOWLIST = 5;
    /// @dev Most rows (payouts plus position transfers) one account may have
    ///      queued at once, so a lock can cancel them all in one call.
    uint256 internal constant MAX_OPEN_ROWS = 16;

    uint8 internal constant ROW_QUEUED = 1;
    uint8 internal constant ROW_RELEASED = 2;
    uint8 internal constant ROW_CANCELLED = 3;

    /// @dev Transient slot binding one release to the vault withdraw route
    ///      it calls, so that one call (and nothing else) passes the gate.
    ///      keccak256("vaipakam.protected.release") - 1.
    bytes32 private constant RELEASE_SLOT =
        0x62b976649fb28f5447dd1b77efb2bc2bdd87d5a31ccb45a449a2815773f96fdb;

    // ─── Errors ──────────────────────────────────────────────────────────

    error ProtectedModeOff(address account);
    error ProtectedModeAlreadyOn(address account);
    error AccountRetired(address account);
    error NotAccountManager(address account, address caller);
    error NotManagerOrSigner(address account, address caller);
    error NotSigner(address account, address caller);
    error ProtectedVaultLocked(address account);
    error ProtectedVaultNotLocked(address account);
    error RecipientNotAllowlisted(address account, address recipient);
    error PayoutNotDue(uint256 id, uint256 releaseAt);
    error RowNotQueued(uint256 id);
    error CosignRequired(uint256 id);
    /// @notice A signer may not co-sign a payout addressed to itself.
    error CannotCosignOwnPayout(uint256 id);
    error TooManySigners();
    error TooManyAllowlisted();
    /// @notice #4380 (VLT-530) — the account's queue already holds its most
    ///         open payouts; one must be released or cancelled first.
    error TooManyPendingRows(uint256 most);
    error ChangeNotRequested();
    error ChangeNotMatured(uint256 at);
    error ChangeExpired(uint256 expiredAt);
    error PendingRowsExist();
    error DelayOutOfBounds(uint256 minDelay, uint256 maxDelay);
    error PrimaryInCooldown(uint256 until);
    error InvalidSigner(address signer);
    error SignerNotAccepted(address signer);
    error InvalidNominee(address nominee);
    error NotEnoughSigners(uint256 have, uint256 need);
    error NoReplacementProposed();
    error ReplacementNotReady();
    error OwnerCannotCancelWhileSignerLock();
    error AlreadyApproved();
    error AmountExceedsFree(uint256 requested, uint256 free);
    /// @notice The escape route is not open: `escapeOpensAt` is when it opens
    ///         under the current pause (0 when no administrative pause is in
    ///         force, so there is no escape to wait for).
    error EscapeClosed(uint256 escapeOpensAt);
    /// @notice #3976 (VLT-090) — a movement out of a vault refused because the
    ///         platform is paused, with the time the escape route opens
    ///         (0 when the pause is not an administrative one, which opens no
    ///         escape).
    error PausedUntilEscape(uint256 escapeOpensAt);
    /// @notice #3968 (PLT-040, VLT-090) — no new payout is queued while the
    ///         platform is paused; one queued before waits for the pause to
    ///         end or the escape route to open.
    error NoPayoutQueuedInPause();
    /// @dev #3205 — the holder keeps its position NFTs under the PositionNFT
    ///      core's holder lock, so a protocol route does not take a position
    ///      out of it either (a lender sale).
    error PositionNftsLocked(address account);
    /// @dev #3339 — a seller under the holder lock may sell only at the
    ///      loan's own terms: no rate shortfall paid from their principal.
    error LockedSaleShortfall(address seller, uint256 shortfall);
    /// @dev #3339 — the same floor at listing: a listing above the loan's own
    ///      rate would carry a shortfall no fill of it could settle.
    error LockedSaleRateAbove(address seller, uint256 saleRateBps, uint256 loanRateBps);

    // ─── Events (state-change/vault-mutation) ────────────────────────────

    /// @notice A payout from `account`'s vault was queued instead of paid.
    /// @custom:event-category state-change/vault-mutation
    event PayoutQueued(
        address indexed account,
        uint256 indexed id,
        address indexed asset,
        uint8 kind,
        uint256 tokenId,
        uint256 amount,
        address recipient,
        uint256 releaseAt
    );
    /// @notice A queued payout was paid. `delivered` is what the recipient
    ///         measurably received (an ERC-20 can deliver less than sent).
    /// @custom:event-category state-change/vault-mutation
    event PayoutReleased(
        address indexed account,
        uint256 indexed id,
        address indexed asset,
        uint256 amount,
        uint256 delivered,
        address recipient
    );
    /// @notice #3206 — part of a queued payout was paid: the rooms of the
    ///         withdrawal limit allowed `amount` now; `remaining` stays in the
    ///         row with the time it already served.
    /// @custom:event-category state-change/vault-mutation
    event PayoutPartlyReleased(
        address indexed account,
        uint256 indexed id,
        address indexed asset,
        uint256 amount,
        uint256 delivered,
        uint256 remaining,
        address recipient
    );
    /// @notice A queued payout was cancelled; the asset stays in the vault.
    /// @custom:event-category state-change/vault-mutation
    event PayoutCancelled(address indexed account, uint256 indexed id, address by);
    /// @notice A protocol payout to a LOCKED account's wallet was kept in its
    ///         vault rather than queued. Nothing left the vault.
    /// @custom:event-category state-change/vault-mutation
    event PayoutHeldInVault(
        address indexed account,
        address indexed asset,
        uint256 tokenId,
        uint256 amount
    );
    /// @notice A payment the protocol made to a protected account's wallet
    ///         was credited to that account's vault instead: one the Diamond
    ///         paid from its own balance, or one another user's vault paid
    ///         (`tokenId` zero for an ERC-20; `received` is what the vault
    ///         measurably got, the unit count for an NFT).
    /// @custom:event-category state-change/vault-mutation
    event PaymentCreditedToVault(
        address indexed account,
        address indexed asset,
        uint256 tokenId,
        uint256 amount,
        uint256 received
    );
    // ─── Reads ───────────────────────────────────────────────────────────

    function _s() private pure returns (LibVaipakam.Storage storage) {
        return LibVaipakam.storageSlot();
    }

    /// @notice #3379 B2 — what the Diamond knows of `account`'s protected
    ///         mode, read from the account's own vault (the only writer). No
    ///         vault yet means protected mode is off and the account manages
    ///         itself.
    struct Core {
        address vault;
        bool enabled;
        bool locked;
        bool retired;
        uint32 delay;
        address manager;
        /// @dev Codex #3489 r5 — the vault record's lock count.
        uint64 lockCount;
    }

    function core(address account) internal view returns (Core memory c) {
        c.vault = _s().userVaipakamVaults[account];
        c.manager = account;
        if (c.vault == address(0)) return c;
        // The owner record is the manager. `retired` is the vault's one-way
        // latch, set by the first replacement and never cleared (Codex #3489
        // r4): once replaced, the account wallet has lost every right over
        // it for good, whatever the owner record later reads.
        (c.enabled, c.locked, c.delay, c.manager, c.retired) = IVaultProtectionRead(c.vault).protectionCore();
        c.lockCount = IVaultProtectionRead(c.vault).protectionLockCount();
    }

    /// @dev #3379 B2 — a protected-mode read through its host on
    ///      ProtectedAccountFacet (a self-call), so a facet near EIP-170
    ///      carries no copy of the vault read; bubbles the host's revert.
    function _viaHost(bytes memory call) private view returns (bytes memory ret) {
        bool ok;
        (ok, ret) = address(this).staticcall(call);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }

    /// @notice The rule {isProtected} applies to a read record: switched on,
    ///         or retired by a replacement (permanent).
    function governs(Core memory c) internal pure returns (bool) {
        return c.enabled || c.retired;
    }

    /// @notice Whether protected mode governs `account`'s payouts and
    ///         deliveries: switched on, OR retired by a replacement. A
    ///         replacement's routing is permanent (Codex #3489 r3): once the
    ///         account's wallet is replaced, every payout and delivery for it
    ///         goes through its vault and the delay to the new wallet, even if
    ///         the new wallet later switches protected mode off. The ONE
    ///         predicate every payout, delivery and claim-to path reads.
    function isProtected(address account) internal view returns (bool) {
        return abi.decode(_viaHost(abi.encodeWithSignature("isProtectionOn(address)", account)), (bool));
    }

    /// @notice How a position may leave `account` by a protocol sale or
    ///         handover (#3339, owner decision 2026-11-08).
    /// @dev    Free: no holder lock. UnderDelay: the account is in protected
    ///         mode, not locked and not retired, with its tokens under the
    ///         PositionNFT holder lock (protected mode sets it): the position
    ///         may leave by a sale or handover, because everything coming back
    ///         lands in the account's own vault under the payout delay, and a
    ///         lender sale must not pay a rate shortfall out of the seller's
    ///         principal ({requireLockedSaleFloor}). Held: the account was
    ///         retired by a replacement, its protected vault is locked, or it
    ///         locked its tokens without protected mode (no payout delay
    ///         would cover the proceeds): the position stays until the lock
    ///         lifts by its delayed unlock.
    enum PositionExit {
        Free,
        UnderDelay,
        Held
    }

    /// @notice The {PositionExit} of `account`, read through its host.
    function positionExit(address account) internal view returns (PositionExit) {
        return PositionExit(abi.decode(_viaHost(abi.encodeWithSignature("positionExitOf(address)", account)), (uint8)));
    }

    /// @notice The lock generation of `account`, read through its host
    ///         ({lockGenerationLocal}).
    function lockGeneration(address account) internal view returns (uint256) {
        return abi.decode(_viaHost(abi.encodeWithSignature("lockGenerationOf(address)", account)), (uint256));
    }

    /// @notice #3790 K2 / #3900 — one number for "has `account` been locked
    ///         since": the PositionNFT holder-lock epoch (rises on every
    ///         holder lock) plus the protected vault's lock count (rises on
    ///         every LOCK of the vault). Both only ever rise, so the sum does.
    ///         A setting stamped with it ends at the next lock of either kind,
    ///         and nothing revives it.
    function lockGenerationLocal(address account) internal view returns (uint256) {
        return LibPositionNFT.lockEpochOf(account) + uint256(core(account).lockCount);
    }

    /// @notice Refuses, by name ({PositionNftsLocked}), a step that would move
    ///         `holder`'s positions or the collateral behind them out of its
    ///         reach while they are {PositionExit.Held}: a retired account, a
    ///         locked protected vault, or a holder lock without protected
    ///         mode. The one rule behind a position handover
    ///         (`LibLoan._requirePositionMayLeave`) and, since #3887, behind
    ///         the priced collateral close-outs a borrower chooses (both
    ///         swap-to-repay routes and the limit order, at commit and at
    ///         fill): what they sell leaves the vault at a price the caller
    ///         picks, which is exactly the move a lock exists to stop.
    ///         UnderDelay passes: the proceeds land in the vault under the
    ///         payout delay.
    function requirePositionNotHeld(address holder) internal view {
        if (positionExit(holder) == PositionExit.Held) revert PositionNftsLocked(holder);
    }

    /// @notice The rule {positionExit} applies, run in its host (the vault
    ///         read is compiled there only, not into every caller).
    function positionExitLocal(address account) internal view returns (PositionExit) {
        Core memory c = core(account);
        if (c.retired) return PositionExit.Held;
        // #3246 part 2 — a recovered account's positions never leave it,
        // whatever the token contract's own holder lock says (4.4): what they
        // pay out reaches the recovery address through the account's vault.
        if (!LibPositionNFT.isHolderLocked(account)) {
            return isRecovered(account) ? PositionExit.Held : PositionExit.Free;
        }
        return (c.enabled && !c.locked) ? PositionExit.UnderDelay : PositionExit.Held;
    }

    /// @notice #3339 — the lender-sale floor for a seller whose positions are
    ///         under the holder lock: the sale may not pay the buyer a rate
    ///         shortfall out of the seller's principal. The seller then gets
    ///         the whole principal into their vault and keeps their earned,
    ///         unpaid interest as the seller claim (#1209), so the floor is
    ///         principal plus accrued interest, taken from the loan's own
    ///         terms (it holds whatever the collateral is). Reads the host
    ///         only when there is a shortfall.
    function requireLockedSaleFloor(address seller, uint256 shortfall) internal view {
        if (shortfall != 0 && positionExit(seller) == PositionExit.UnderDelay) {
            revert LockedSaleShortfall(seller, shortfall);
        }
    }

    /// @notice #3339 — {requireLockedSaleFloor} at listing, where the rate is
    ///         the whole question: a listing above the loan's own rate would
    ///         pay its buyer a shortfall, so it is refused before it rests on
    ///         the book unfillable.
    function requireLockedSaleRate(address seller, uint256 saleRateBps, uint256 loanRateBps) internal view {
        if (saleRateBps > loanRateBps && positionExit(seller) == PositionExit.UnderDelay) {
            revert LockedSaleRateAbove(seller, saleRateBps, loanRateBps);
        }
    }

    /// @notice #3246 part 2 — `account`'s recovery address in force (0 =
    ///         none) and whether it was clawed back, read from its own vault.
    ///         No vault means neither.
    function recoveryOf(address account) internal view returns (address inForce, bool recovered) {
        address vault = _s().userVaipakamVaults[account];
        if (vault == address(0)) return (address(0), false);
        (inForce,,, recovered,) = IVaultProtectionRead(vault).protectionRecovery();
    }

    /// @notice Whether `account` was clawed back (the recovered state, which
    ///         never clears).
    function isRecovered(address account) internal view returns (bool recovered) {
        (, recovered) = recoveryOf(account);
    }

    /// @notice The wallet that manages `account`: the vault's owner record
    ///         (the account wallet, or the wallet a verified replacement
    ///         moved it to).
    function manager(address account) internal view returns (address) {
        return abi.decode(_viaHost(abi.encodeWithSignature("protectionManagerOf(address)", account)), (address));
    }

    /// @notice The one authority rule for an owner action on `account`: the
    ///         caller must be its manager (the account's own wallet, or its
    ///         replacement once one moved the vault's owner record). Called
    ///         with `msg.sender` as the account, it refuses a replaced wallet
    ///         acting as itself, which lost every right over the account.
    function requireManager(address account) internal view {
        if (msg.sender != manager(account)) revert NotAccountManager(account, msg.sender);
    }

    /// @notice Whether `who` is an active secondary signer of `account`.
    function isSigner(address account, address who) internal view returns (bool) {
        address vault = _s().userVaipakamVaults[account];
        if (vault == address(0)) return false;
        return IVaultProtectionRead(vault).signerEntry(who).active;
    }

    /// @notice Whether queued payout `id` has a co-signature that counts now
    ///         (VLT-522): one of the account's signers in force gave it, and
    ///         the sanctions list reads clean for that signer. While the list
    ///         cannot be read none counts; with no list set the co-signature
    ///         of any signer in force does.
    /// @dev    The one answer: the release asks it, and the row's `cosigned`
    ///         as read outside ({VaultPayoutFacet.getPendingPayout}) reports
    ///         it. Walks the vault's signers (five at most) and stops at the
    ///         first that counts, so one signer leaving never hides another's.
    function hasCountingCosign(uint256 id) internal view returns (bool) {
        LibVaipakam.Storage storage s = _s();
        LibVaipakam.PendingPayout storage p = s.pendingPayouts[id];
        if (!p.cosigned) return false;
        address vault = s.userVaipakamVaults[p.user];
        if (vault == address(0)) return false;
        (,,,,, address[] memory signers,) = IVaultProtectionRead(vault).protectionState();
        for (uint256 i; i < signers.length; ++i) {
            if (!s.payoutCosigns[id][signers[i]]) continue;
            if (
                s.sanctionsOracle == address(0)
                    || LibVaipakam.sanctionsStatus(signers[i]) == LibVaipakam.SanctionsRead.Clean
            ) return true;
        }
        return false;
    }

    /// @notice Whether a payout from `account` may go to `recipient`: the
    ///         manager wallet always may; otherwise only an active
    ///         allowlisted destination on the vault's own record.
    function isAllowed(address account, address recipient) internal view returns (bool) {
        Core memory c = core(account);
        if (recipient == c.manager) return true;
        // A replaced account pays only its manager (Codex #3489 r6).
        if (c.vault == address(0) || c.retired) return false;
        return IVaultProtectionRead(c.vault).allowEntry(recipient).active;
    }

    /// @notice Whether `account` has at least one active secondary signer.
    function hasSigners(address account) internal view returns (bool) {
        address vault = _s().userVaipakamVaults[account];
        if (vault == address(0)) return false;
        (,,,,, address[] memory signers,) = IVaultProtectionRead(vault).protectionState();
        return signers.length != 0;
    }

    /// @notice Whether releasing queued row `p` CANCELS it instead of paying:
    ///         a lock was taken after it was queued, or its destination is no
    ///         longer allowed (an allowlist removal, a replacement). The release checks this first, before the time,
    ///         the lock or the co-signature, and the payout views read the same
    ///         rule (Codex #3489 r3), so a row the release would cancel is
    ///         never reported as waiting on a co-signature.
    function releaseCancels(LibVaipakam.PendingPayout storage p) internal view returns (bool) {
        if (p.state != ROW_QUEUED) return false;
        // Codex #3489 r8 — a lock taken after the row was queued cancels it,
        // whether or not the platform has applied that lock yet: an unlock
        // never revives a payout the lock was meant to stop.
        Core memory c = core(p.user);
        if (p.lockGen < c.lockCount) return true;
        if (p.recipient == c.manager) return false;
        // A destination is payable only in the activation the row was queued
        // for: a removal kills its rows for good, and re-adding the address
        // starts a new generation that never revives them (Codex #3489 r11).
        if (c.vault == address(0) || c.retired) return true;
        ProtectionEntry memory e = IVaultProtectionRead(c.vault).allowEntry(p.recipient);
        return !e.active || e.gen != p.destGen;
    }

    /// @notice The ONE co-sign rule for a payout from `account` to
    ///         `recipient` (Codex #3489 r2): the account's own co-sign
    ///         setting, which binds only while the account has a signer
    ///         (removing the last one leaves nobody to co-sign), or #3415's
    ///         unverified destination. The release enforces it and
    ///         `VaultPayoutFacet.payoutNeedsCosign` reports it, so a keeper or
    ///         an interface never decides it from the stored flag alone.
    function cosignNeeded(address account, address recipient) internal view returns (bool) {
        return cosignSettingInForce(account) || unverifiedNeedsCosign(account, recipient);
    }

    /// @notice Whether `account`'s own co-sign setting is in force: set, the
    ///         account has a signer to give one, and its signer set has not
    ///         emptied since it was set (Codex #3489 r14): removing the last
    ///         signer clears the requirement for good, so a signer added
    ///         later never revives it, whether or not the platform applied
    ///         the removal.
    function cosignSettingInForce(address account) internal view returns (bool) {
        LibVaipakam.ProtectedAccount storage a = _s().protectedAccount[account];
        if (!a.requireCosign || !hasSigners(account)) return false;
        return IVaultProtectionRead(_s().userVaipakamVaults[account]).protectionSignersEmptied() == a.cosignSignerGen;
    }

    /// @notice #3415 — whether a payout from `account` to `recipient` needs a
    ///         secondary signer's co-signature: the recipient is an allowlisted
    ///         destination that has not verified itself, and the account has
    ///         signers. The manager wallet and an account without signers are
    ///         unaffected.
    function unverifiedNeedsCosign(address account, address recipient) internal view returns (bool) {
        Core memory c = core(account);
        if (c.vault == address(0) || recipient == c.manager) return false;
        if (IVaultProtectionRead(c.vault).allowEntry(recipient).verified) return false;
        (,,,,, address[] memory signers,) = IVaultProtectionRead(c.vault).protectionState();
        return signers.length != 0;
    }

    /// @notice The ONE rule for a payment a seller's own listing makes
    ///         straight to `recipient` (a marketplace fee leg the seller
    ///         authored, which the marketplace pays at fill without passing
    ///         through the Diamond, and the seller's own position). It passes
    ///         when protected mode is off; otherwise only while the account
    ///         is neither locked nor retired AND `recipient` is the manager
    ///         wallet or an active allowlisted destination. Read when the
    ///         listing is posted and again at every fill, so a lock, a
    ///         replacement or an allowlist removal after posting stops the
    ///         fill instead of paying a leg the payout queue never saw.
    function listingLegAllowed(address seller, address recipient) internal view returns (bool) {
        Core memory c = core(seller);
        if (!governs(c)) return true;
        if (c.retired || c.locked) return false;
        return isAllowed(seller, recipient);
    }

    /// @notice Refuse a NEW position (an offer, an accept, a match, a lender
    ///         intent, a signed fill, a sale or offset listing) for a locked
    ///         or retired account. Loan servicing is never refused.
    function requireCanOpen(address account) internal view {
        _viaHost(abi.encodeWithSignature("requireCanOpenFor(address)", account));
    }

    /// @notice The rule {requireCanOpen} applies, run in its host.
    function requireCanOpenLocal(address account) internal view {
        Core memory c = core(account);
        if (c.retired) revert AccountRetired(account);
        if (!c.enabled) return;
        if (c.locked) revert ProtectedVaultLocked(account);
    }

    /// @notice Refuse an owner's OWN withdrawal that the payout gate would
    ///         hold in the vault: a locked account, or one whose queue is
    ///         full. The gate holds a payout rather than refuse it because a
    ///         settlement must never revert on the payee's account state; a
    ///         withdrawal the owner asks for is different, and must end paid,
    ///         queued or refused, never as a success that moved nothing.
    ///         Every voluntary withdraw entry that pays through the gate
    ///         calls this first, as `withdrawFromVault` already refuses.
    function requirePayoutRoom(address account) internal view {
        Core memory c = core(account);
        if (!governs(c)) return;
        if (c.locked) revert ProtectedVaultLocked(account);
        if (openRows(account) >= MAX_OPEN_ROWS) revert TooManyPendingRows(MAX_OPEN_ROWS);
    }

    /// @notice Open payout rows of `account`.
    function openRows(address account) internal view returns (uint256) {
        return _s().pendingPayoutIds[account].length();
    }

    /// @notice Whether the escape route is open: the Diamond has launched,
    ///         is under a manual pause, and has been paused without a break
    ///         for that pause's escape period.
    /// @dev    The one rule every escape-aware route reads. Measured from
    ///         {LibPausable.manualPauseSince}, which stays put for the whole
    ///         manual pause, so an auto-pause fired during it cannot restart
    ///         the grace and hold the escape shut. #3173 — the period is a
    ///         bounded governance setting (default 7 days, never under the
    ///         vault code delay, so a vault fix registered when the pause
    ///         starts is live before the escape opens, #3441), and the pause
    ///         uses the value in force when it STARTED
    ///         ({LibPausable.escapeGraceOfCurrentPause}): a change made during
    ///         a pause can neither open nor close that pause's escape.
    function escapeOpen() internal view returns (bool) {
        uint256 at = escapeOpensAt();
        return at != 0 && block.timestamp >= at;
    }

    /// @notice #3173 — when the escape route opens under the current manual
    ///         pause: its start plus the period it started with. Zero when no
    ///         manual pause is in force or the Diamond has never launched.
    function escapeOpensAt() internal view returns (uint256) {
        uint256 since = LibPausable.manualPauseSince();
        if (since == 0 || !LibPausable.everUnpaused()) return 0;
        return since + LibPausable.escapeGraceOfCurrentPause();
    }

    /// @notice The one gate an owner's own withdrawal reads during a pause
    ///         (VLT-091): while the Diamond is live it passes and returns
    ///         false; under a pause it passes only once {escapeOpen}, and then
    ///         returns true. It reads the pause's start and the escape period
    ///         in force when that pause began, and nothing about protected
    ///         mode, so every vault owner gets the same escape.
    ///         A refusal under a pause is {PausedUntilEscape}, carrying the
    ///         time the escape opens (#3976, VLT-090).
    /// @return escaping Whether the withdrawal runs through the escape (the
    ///         caller then pays a recovery address in force, see {recoveryOf}).
    function requireLiveOrEscape() internal view returns (bool escaping) {
        if (!LibPausable.paused()) return false;
        uint256 opensAt = escapeOpensAt();
        if (opensAt == 0 || block.timestamp < opensAt) revert PausedUntilEscape(opensAt);
        return true;
    }

    // ─── Transient bindings ──────────────────────────────────────────────

    /// @dev Bind the next gate pass to exactly one release.
    function bindRelease(address account, address asset, uint256 tokenId, uint256 amount, address recipient)
        internal
    {
        bytes32 key = keccak256(abi.encode(account, asset, tokenId, amount, recipient));
        bytes32 slot = RELEASE_SLOT;
        assembly ("memory-safe") {
            tstore(slot, key)
        }
    }

    /// @dev Consume the binding if it matches this call; true when it did.
    function consumeRelease(address account, address asset, uint256 tokenId, uint256 amount, address recipient)
        private
        returns (bool)
    {
        bytes32 slot = RELEASE_SLOT;
        bytes32 bound;
        assembly ("memory-safe") {
            bound := tload(slot)
        }
        if (bound == bytes32(0)) return false;
        if (bound != keccak256(abi.encode(account, asset, tokenId, amount, recipient))) return false;
        assembly ("memory-safe") {
            tstore(slot, 0)
        }
        return true;
    }

    // ─── Payments credited to a protected vault ──────────────────────────

    /// @notice Book a payment to protected wallet `account` that was paid
    ///         into its vault instead (`received` is what the vault got): the
    ///         tracked ledger and the depository ledger both rise by it, so
    ///         it leaves only through the owner's own withdrawal and its
    ///         delay. The one writer for every such credit (the vault
    ///         withdraw routes' recipient side and the Diamond's own payments).
    function creditPayment(address account, address asset, uint256 tokenId, uint256 amount, uint256 received)
        internal
    {
        LibVaipakam.recordVaultDeposit(account, asset, tokenId, received);
        LibDepositoryLedger.credit(account, asset, tokenId, received);
        emit PaymentCreditedToVault(account, asset, tokenId, amount, received);
    }

    // ─── The payout gate ─────────────────────────────────────────────────

    /// @notice The gate every vault withdraw route runs after its lien
    ///         check. Returns true when the payout must NOT be paid now
    ///         (it was queued, or held in the vault because the account is
    ///         locked), in which case the route returns `amount` to its
    ///         caller without moving anything.
    /// @dev    Gated: a payout from a protected `account`'s vault to the
    ///         account's own wallet, or to its controller once retired, and
    ///         EVERY owner payout to an address on the account's allowlist
    ///         (`allowlisted`, the OwnerAllowlisted class) that a release has
    ///         not bound: that one too waits the delay, or is held in a locked
    ///         or full account's vault. A payout to anyone else (a counterparty, a vault) is the
    ///         protocol settling a position and passes untouched; so does
    ///         the one call a release has bound.
    ///         A retired account's payout to its OLD wallet is redirected:
    ///         it is queued to the controller, because the old wallet is
    ///         the one the replacement took the account away from.
    function gate(
        address account,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address recipient,
        bool allowlisted
    ) internal returns (bool held) {
        Core memory c = core(account);
        if (!governs(c)) return false;
        if (consumeRelease(account, asset, tokenId, amount, recipient)) return false;
        if (!allowlisted && recipient != account && recipient != c.manager) return false;
        // Held, never refused: a protocol settlement must not revert because
        // the payee's account is locked, its queue is full or the platform is
        // paused (#3968: no payout is queued in a pause). The asset stays in
        // the vault, tracked and credited to the depository ledger, for the
        // owner to withdraw later.
        if (c.locked || LibPausable.paused() || openRows(account) >= MAX_OPEN_ROWS) {
            LibDepositoryLedger.credit(account, asset, tokenId, amount);
            emit PayoutHeldInVault(account, asset, tokenId, amount);
            return true;
        }
        // An allowlisted address keeps its own row; the owner's old wallet
        // on a retired account is the one redirected to the controller.
        address to = c.retired && !allowlisted ? c.manager : recipient;
        queuePayout(account, kind, asset, tokenId, amount, to);
        return true;
    }

    /// @notice Queue a payout of `amount` of `asset` / `tokenId` from
    ///         `account`'s vault to `recipient`, holding it back with an
    ///         earmark. The caller has already checked the amount is free.
    function queuePayout(
        address account,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address recipient
    ) internal returns (uint256 id) {
        return queuePayout(account, kind, asset, tokenId, amount, recipient, 0, 0, 0);
    }

    /// @notice {queuePayout}, with the withdrawal limit's hold (#3206): the
    ///         row waits the later of the account's protected delay (when
    ///         protected mode is on) and `limitDelay`, and carries the limit's
    ///         `limitReason` and recorded value `limitValue` (whole units,
    ///         already added to the account's reservation). For every
    ///         account, protected or not; a full queue refuses
    ///         ({TooManyPendingRows}).
    function queuePayout(
        address account,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address recipient,
        uint64 limitDelay,
        uint8 limitReason,
        uint128 limitValue
    ) internal returns (uint256 id) {
        // #3968 — a pause queues nothing, the escape included: an escape
        // withdrawal pays the recovery address in force at once instead.
        if (LibPausable.paused()) revert NoPayoutQueuedInPause();
        LibVaipakam.Storage storage s = _s();
        Core memory c = core(account);
        if (c.locked) revert ProtectedVaultLocked(account);
        if (!isAllowed(account, recipient)) revert RecipientNotAllowlisted(account, recipient);
        if (openRows(account) >= MAX_OPEN_ROWS) revert TooManyPendingRows(MAX_OPEN_ROWS);
        id = ++s.protectedRowSeq;
        uint64 wait = c.enabled ? c.delay : 0;
        if (limitDelay > wait) wait = limitDelay;
        uint64 releaseAt = uint64(block.timestamp) + wait;
        s.pendingPayouts[id] = LibVaipakam.PendingPayout({
            user: account,
            kind: kind,
            state: ROW_QUEUED,
            cosigned: false,
            releaseAt: releaseAt,
            asset: asset,
            recipient: recipient,
            tokenId: tokenId,
            amount: amount,
            delivered: 0,
            lockGen: c.lockCount,
            destGen: recipient == c.manager ? 0 : IVaultProtectionRead(c.vault).allowEntry(recipient).gen,
            limitReason: limitReason,
            limitValue: limitValue
        });
        s.pendingPayoutIds[account].add(id);
        s.openPayoutIds.add(id);
        LibVaultLedger.adjust(account, LibVaultLedger.HELD, asset, tokenId, amount, true);
        emit PayoutQueued(account, id, asset, kind, tokenId, amount, recipient, releaseAt);
        if (limitReason != 0) {
            emit LibOutflowLimiter.OutflowQueuedByLimit(
                account, asset, id, amount, uint256(limitValue) * 1e18, limitReason, releaseAt
            );
        }
    }
    /// @notice Cancel queued payout `id`, releasing its earmark. The asset
    ///         never left the vault, so nothing moves. It is the owner's
    ///         (their own withdrawal, debited from the depository ledger when
    ///         queued, or a protocol payout to them), so it is credited to the
    ///         depository ledger for a later withdrawal.
    function cancelPayout(uint256 id, address by) internal {
        LibVaipakam.Storage storage s = _s();
        LibVaipakam.PendingPayout storage p = s.pendingPayouts[id];
        if (p.state != ROW_QUEUED) revert RowNotQueued(id);
        p.state = ROW_CANCELLED;
        s.pendingPayoutIds[p.user].remove(id);
        s.openPayoutIds.remove(id);
        LibVaultLedger.adjust(p.user, LibVaultLedger.HELD, p.asset, p.tokenId, p.amount, false);
        LibDepositoryLedger.credit(p.user, p.asset, p.tokenId, p.amount);
        LibOutflowLimiter.unreserve(p.user, p.limitValue);
        emit PayoutCancelled(p.user, id, by);
    }

    /// @notice Take `part` of queued payout `id` for its release: the earmark
    ///         is lowered first, so the withdraw route's free-balance check
    ///         sees the amount as free again, and the route is bound to this
    ///         one payment. When `part` is the whole row it leaves the queue;
    ///         otherwise (#3206, the withdrawal limit's rooms allowed only a
    ///         part) the row keeps the rest, its time and its place, and
    ///         `limitShare` of its recorded value leaves it. The caller then
    ///         calls the route and records what was delivered with
    ///         {recordReleased}.
    function beginRelease(uint256 id, uint256 part, uint128 limitShare)
        internal
        returns (LibVaipakam.PendingPayout storage p)
    {
        LibVaipakam.Storage storage s = _s();
        p = s.pendingPayouts[id];
        if (p.state != ROW_QUEUED) revert RowNotQueued(id);
        if (block.timestamp < p.releaseAt) revert PayoutNotDue(id, p.releaseAt);
        if (core(p.user).locked) revert ProtectedVaultLocked(p.user);
        // #3415 — an unverified destination needs a co-signature when the
        // account has signers, whatever the account's own co-sign setting.
        // The account's own co-sign setting binds only while it has a signer
        // (removing the last one leaves nobody to co-sign, Codex #3489 r1).
        if (cosignNeeded(p.user, p.recipient) && !hasCountingCosign(id)) revert CosignRequired(id);
        if (part >= p.amount) {
            part = p.amount;
            p.state = ROW_RELEASED;
            s.pendingPayoutIds[p.user].remove(id);
            s.openPayoutIds.remove(id);
        } else {
            p.amount -= part;
            p.limitValue = p.limitValue > limitShare ? p.limitValue - limitShare : 0;
        }
        LibVaultLedger.adjust(p.user, LibVaultLedger.HELD, p.asset, p.tokenId, part, false);
        bindRelease(p.user, p.asset, p.tokenId, part, p.recipient);
    }

    /// @notice Record what the release of `part` of payout `id` delivered.
    ///         A row still queued reports what is left in it.
    function recordReleased(uint256 id, uint256 part, uint256 delivered) internal {
        LibVaipakam.PendingPayout storage p = _s().pendingPayouts[id];
        p.delivered += delivered;
        if (p.state == ROW_QUEUED) {
            emit PayoutPartlyReleased(p.user, id, p.asset, part, delivered, p.amount, p.recipient);
        } else {
            emit PayoutReleased(p.user, id, p.asset, part, delivered, p.recipient);
        }
    }

    /// @notice Cancel every queued row of `account` (a lock, a replacement,
    ///         a removed destination). Bounded by `MAX_OPEN_ROWS`.
    function cancelAllRows(address account, address by) internal {
        LibVaipakam.Storage storage s = _s();
        EnumerableSet.UintSet storage payouts = s.pendingPayoutIds[account];
        while (payouts.length() != 0) cancelPayout(payouts.at(payouts.length() - 1), by);
    }

    /// @notice Cancel every queued payout of `account` queued before its
    ///         vault's lock number `lockCount` (Codex #3489 r12): the rows a
    ///         lock invalidates. A row queued after an unlock carries the
    ///         current number and is kept, so applying an old lock late never
    ///         cancels a request made after the account was unlocked.
    function cancelRowsBeforeLock(address account, uint64 lockCount, address by) internal {
        LibVaipakam.Storage storage s = _s();
        EnumerableSet.UintSet storage payouts = s.pendingPayoutIds[account];
        uint256 i = payouts.length();
        while (i != 0) {
            --i;
            uint256 id = payouts.at(i);
            if (s.pendingPayouts[id].lockGen < lockCount) cancelPayout(id, by);
        }
    }
}
