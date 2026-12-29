// src/facets/VaultPayoutFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibPausable} from "../libraries/LibPausable.sol";
import {LibVaultWithdraw} from "../libraries/LibVaultWithdraw.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibOutflowLimiter} from "../libraries/LibOutflowLimiter.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibDepositoryLedger} from "../libraries/LibDepositoryLedger.sol";
import {LibVaultLedger} from "../libraries/LibVaultLedger.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";

/// @dev The vault withdraw routes, reached by self-call so a release pays
///      through exactly the code (lien guard, measured delivery, tracked
///      ledger) every other payout uses.
interface IVaultWithdrawRoutes {
}

/**
 * @title VaultPayoutFacet
 * @author Vaipakam Developer Team
 * @notice The payout queue of protected account mode: releasing, co-signing
 *         and cancelling queued payouts, the vault credit that replaces a
 *         wallet payment to a protected owner, and the escape route that
 *         lets every user reach their own free assets during a long pause.
 * @dev    Rows are created by the vault withdraw routes' gate and by
 *         `VaultDepositoryFacet.withdrawFromVault`, through
 *         `LibProtectedAccount`. A release lowers the earmark, binds the one
 *         route call it makes, and pays through that route, so the lien
 *         guard, the measured delivery and the tracked ledger apply to it
 *         exactly as to any other payout.
 */
contract VaultPayoutFacet is DiamondReentrancyGuard {
    using SafeERC20 for IERC20;
    using EnumerableSet for EnumerableSet.UintSet;

    error OnlySelf();
    error NoVaultForProtectedAccount(address owner);
    error EscapeNotForProtected(address account);

    /// @notice A user took free assets out of their own vault through the
    ///         escape route during a long pause.
    /// @custom:event-category state-change/vault-mutation
    event EscapeWithdrawal(address indexed account, address indexed asset, uint256 tokenId, uint256 amount);
    /// @notice A secondary signer co-signed queued payout `id`.
    /// @custom:event-category state-change/vault-mutation
    event PayoutCosigned(address indexed account, uint256 indexed id, address indexed signer);

    function _escapeOpen() private view returns (bool) {
        return LibProtectedAccount.escapeOpen();
    }

    // ─── Vault credit (self-call host for LibDelivery) ───────────────────

    /**
     * @notice Credit `amount` of `token`, held by the Diamond, to protected
     *         wallet `owner`'s vault instead of paying the wallet.
     * @dev    Self-call only (`LibDelivery.creditIfProtected`). Measured at
     *         the vault: the tracked ledger rises by what arrived, and the
     *         Diamond may lose no more than `amount`. A protected account
     *         always has a vault (enabling the mode creates it); the vault is
     *         read directly, never created and never refused for a pending
     *         mandatory upgrade, because a forced close-out must not stall on
     *         the payee's vault version.
     * @return received What the vault received, at most `amount`.
     */
    function creditOwnerVault(address token, address owner, uint256 amount) external returns (uint256 received) {
        if (msg.sender != address(this)) revert OnlySelf();
        address proxy = LibVaipakam.storageSlot().userVaipakamVaults[owner];
        if (proxy == address(0)) revert NoVaultForProtectedAccount(owner);
        received = LibDelivery.pushMeasured(token, proxy, amount);
        LibProtectedAccount.creditPayment(owner, token, 0, amount, received);
    }

    /**
     * @notice The payout gate every vault withdraw route consults for an
     *         account with protected mode on (`LibProtectedAccount.gate`).
     * @dev    Self-call only. True when the payout must not be paid now.
     *         `allowlisted`: the payout is the owner's, to an address on the
     *         account's allowlist (the OwnerAllowlisted class), which the gate
     *         holds like a payout to the owner's own wallet.
     */
    function applyPayoutGate(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address recipient,
        bool allowlisted
    ) external returns (bool held) {
        if (msg.sender != address(this)) revert OnlySelf();
        return LibProtectedAccount.gate(user, kind, asset, tokenId, amount, recipient, allowlisted);
    }

    // ─── Release, co-sign, cancel ────────────────────────────────────────

    /**
     * @notice Pay queued payout `id` once its delay has passed. Permissionless
     *         (the keeper backs it).
     * @dev    Refused while the account is locked, before the release time, or
     *         without a required co-sign. A payout whose destination is no
     *         longer allowed is CANCELLED instead of paid (the asset stays in
     *         the vault). The recipient is screened fail-closed, as a claim
     *         is: a flagged recipient's row stays queued, never lost, and so does
     *         the row of an account flagged since (the policy asks it). Runs
     *         during a long pause once the escape route is open (VLT-702).
     *         Refused when less arrives than the row's own figure asks for
     *         (its share, where only a part is paid): the row stays as it was,
     *         also after its last date, until its owner or a signer cancels
     *         it. Trying again changes nothing while the token still charges.
     * @param id The pending payout.
     * @return delivered What the recipient measurably received (the amount
     *         for an NFT); zero when the row was cancelled.
     */
    function releasePayout(uint256 id) external nonReentrant returns (uint256 delivered) {
        bool escaping = LibProtectedAccount.requireLiveOrEscape();
        LibVaipakam.PendingPayout storage row = LibVaipakam.storageSlot().pendingPayouts[id];
        if (LibProtectedAccount.releaseCancels(id)) {
            LibProtectedAccount.cancelPayout(id, address(this));
            return 0;
        }
        // Anyone may run a release but a flagged wallet (VLT-511). Asked
        // after the cancel above: a dead row stays anyone's to clear, since
        // nothing leaves the vault then.
        LibVaipakam.assertRecipientNotBarred(msg.sender);
        LibProtectedAccount.requireReleasable(id);
        // #3206 / #4230 — the withdrawal limit, the platform's line and the
        // vault's own: the whole row, or the smaller part the rooms allow now
        // (the rest keeps its place); refused while the price is
        // not vouched for, until the row's last date. The escape pays the
        // whole row and is counted.
        (uint256 part, uint128 share) = LibOutflowLimiter.hookRelease(
            LibProtectedAccount.heldRow(id, LibProtectedAccount.releaseStage(id, escaping), 0)
        );
        (LibVaipakam.PendingPayout storage p, uint256 least) = LibProtectedAccount.beginRelease(id, part, share);
        LibVaipakam.assertRecipientNotBarred(p.recipient);
        delivered = _pay(p.kind, p.user, p.asset, p.tokenId, part, p.recipient, least, OutflowReason.PAYOUT_RELEASE);
        LibProtectedAccount.recordReleased(id, part, delivered);
    }

    /// @dev #3205 part 2 — through the one policy: the owner's wallet (the
    ///      vault's owner record, so a retired account's controller) is the
    ///      Owner class; an allowlisted address is OwnerAllowlisted (the policy
    ///      re-checks the allowlist). The release this call pays is bound beforehand, so the
    ///      payout gate lets exactly it through. Refused when less than
    ///      `least` arrives.
    function _pay(
        uint8 kind,
        address user,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address recipient,
        uint256 least,
        uint8 reason
    ) private returns (uint256 delivered) {
        // #3379 B2 — the owner class pays the vault's owner record (the
        // controller once a replacement moved it); anyone else on the
        // allowlist is OwnerAllowlisted.
        if (recipient == LibProtectedAccount.manager(user)) {
            return LibVaultOutflow.toOwner(user, kind, asset, tokenId, amount, least, reason);
        }
        return LibVaultOutflow.toAllowlisted(user, kind, asset, tokenId, amount, recipient, least, reason);
    }

    /// @notice A secondary signer co-signs queued payout `id` (needed for its
    ///         release while the account requires co-signing).
    function cosignPayout(uint256 id) external nonReentrant {
        _cosign(id, msg.sender);
    }

    /// @notice {cosignPayout} by `signer`'s signed message (VLT-512).
    /// @dev    Self-call only: `SafetyStepFacet` has checked the message and
    ///         holds the guard.
    function cosignPayoutFor(uint256 id, address signer) external {
        if (msg.sender != address(this)) revert OnlySelf();
        _cosign(id, signer);
    }

    /// @dev The one co-sign rule, asked of `signer` whoever sent the step.
    function _cosign(uint256 id, address signer) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.PendingPayout storage p = s.pendingPayouts[id];
        if (p.state != LibProtectedAccount.ROW_QUEUED) revert LibProtectedAccount.RowNotQueued(id);
        if (!LibProtectedAccount.isSigner(p.user, signer)) revert LibProtectedAccount.NotSigner(p.user, signer);
        // A co-signature is a second key approving a payout to someone else:
        // a signer never co-signs a payout to itself, whichever order made it
        // both a signer and a destination.
        if (p.recipient == signer) revert LibProtectedAccount.CannotCosignOwnPayout(id);
        // A flagged signer gives nothing; a list that cannot be read is asked
        // again at the release, where the signer must read clean. Each
        // signer's own is kept: another may sign at any time, also while an
        // earlier one still counts.
        LibVaipakam.assertRecipientNotBarred(signer);
        p.cosigned = true;
        s.payoutCosigns[id][signer] = true;
        emit PayoutCosigned(p.user, id, signer);
    }

    /// @notice Cancel queued payout `id`; the asset stays in the vault. Works
    ///         during a pause. Caller: the account's manager or a signer
    ///         (VLT-705).
    function cancelPayout(uint256 id) external nonReentrant {
        _cancel(id, msg.sender);
    }

    /// @notice {cancelPayout} by `signer`'s signed message (VLT-512).
    /// @dev    Self-call only, as {cosignPayoutFor}.
    function cancelPayoutFor(uint256 id, address signer) external {
        if (msg.sender != address(this)) revert OnlySelf();
        _cancel(id, signer);
    }

    /// @dev The one cancel rule. It moves nothing out, so a flagged manager
    ///      or signer keeps it.
    function _cancel(uint256 id, address by) private {
        address account = LibVaipakam.storageSlot().pendingPayouts[id].user;
        if (by != LibProtectedAccount.manager(account) && !LibProtectedAccount.isSigner(account, by)) {
            revert LibProtectedAccount.NotManagerOrSigner(account, by);
        }
        LibProtectedAccount.cancelPayout(id, by);
    }

    // ─── Escape route ────────────────────────────────────────────────────

    /**
     * @notice During a manual pause that has lasted its escape period (#3173:
     *         the governance setting in force when the pause started, default
     *         7 days) after the Diamond's launch, take `amount` of a FREE asset out of your own
     *         vault to your own wallet.
     * @dev    For accounts without protected mode. A protected account's
     *         queued payouts keep releasing during the same window
     *         ({releasePayout}); its new payouts still queue through
     *         `VaultDepositoryFacet.withdrawFromVault`, which opens under the
     *         same escape rule for every owner (VLT-091). Bounded like the depository
     *         withdraw: by the depository ledger (what the user deposited,
     *         adopted or was paid into the vault) and by the tracked ledger
     *         minus liens and earmarks; nothing a loan, offer or claim holds
     *         can leave. It pays what arrives and asks for no figure: in a
     *         long pause a token that charges must not keep its owner in.
     * @param kind    `AssetType` as a uint8.
     * @param asset   The token.
     * @param tokenId Zero for an ERC-20.
     * @param amount  Units (one for an ERC-721).
     * @param recipient Who is paid: your recovery address in force where the
     *                account has one, else your own wallet. Any other is
     *                refused.
     */
    function escapeWithdraw(uint8 kind, address asset, uint256 tokenId, uint256 amount, address recipient)
        external
        nonReentrant
    {
        if (!_escapeOpen()) revert LibProtectedAccount.EscapeClosed(LibProtectedAccount.escapeOpensAt());
        if (LibProtectedAccount.core(msg.sender).locked) revert LibProtectedAccount.ProtectedVaultLocked(msg.sender);
        if (LibProtectedAccount.isProtected(msg.sender)) revert EscapeNotForProtected(msg.sender);
        // Funds out: a barred wallet does not escape with them either. When
        // the escape pays a recovery address in force (below), the owner
        // wallet is read on its own listing, as the clawback and the sweep
        // read it (#4379): those steps pay an address fixed in advance and
        // screened itself.
        address recovery = LibProtectedAccount.requirePayee(msg.sender, recipient, true);
        if (recovery == address(0) && recipient != msg.sender) {
            revert LibVaultWithdraw.RecipientNotOwnWallet(msg.sender, recipient);
        }
        if (recovery != address(0)) LibVaipakam.assertOwnerOwnListingClear(msg.sender, false);
        else LibVaipakam.assertRecipientNotBarred(msg.sender);
        if (kind == uint8(LibVaipakam.AssetType.ERC20)) tokenId = 0;
        if (kind == uint8(LibVaipakam.AssetType.ERC721)) amount = 1;
        // The route below enforces the free holding; this bounds the escape by
        // what is the user's own.
        uint256 own = LibDepositoryLedger.holding(msg.sender, asset, tokenId);
        if (amount > own) revert LibProtectedAccount.AmountExceedsFree(amount, own);
        LibDepositoryLedger.debit(msg.sender, asset, tokenId, amount);
        // #3206 — the escape never waits for the withdrawal limit; it is
        // counted, so the account's later withdrawals see it.
        LibOutflowLimiter.hookWithdraw(msg.sender, kind, asset, tokenId, amount, recipient, false, true);
        // #3246 part 2 — whenever a recovery address is in force (an account
        // that set one and then switched protected mode off keeps it), the
        // escape pays it and not the owner wallet (4.4).
        if (recovery != address(0)) {
            LibVaipakam.assertRecipientNotBarred(recovery);
            LibVaultOutflow.toRecovery(msg.sender, kind, asset, tokenId, amount, OutflowReason.ESCAPE);
        } else {
            _pay(kind, msg.sender, asset, tokenId, amount, msg.sender, 0, OutflowReason.ESCAPE);
        }
        emit EscapeWithdrawal(msg.sender, asset, tokenId, amount);
    }

    /// @notice Whether the escape route is open now.
    function isEscapeOpen() external view returns (bool) {
        return _escapeOpen();
    }

    /// @notice #3173 — when the escape route opens under the current manual
    ///         pause: the pause's start plus the escape period it started with.
    ///         Zero when no manual pause is in force or the Diamond has never
    ///         launched. A countdown reads this, never a hard-coded period.
    function escapeOpensAt() external view returns (uint256) {
        return LibProtectedAccount.escapeOpensAt();
    }

    /// @notice #4230 — the manual pause in force, for the record that keeps
    ///         its own time of it ({PauseRecord}): {escapeOpensAt}, and the
    ///         pause's number. Both zero when there is none to open an escape.
    ///         Two pauses may open the escape at the same second; no two share
    ///         a number, and pausing again during a pause changes neither.
    function escapePause() external view returns (uint256 opensAt, uint64 number) {
        opensAt = LibProtectedAccount.escapeOpensAt();
        if (opensAt != 0) number = LibPausable.manualPauses();
    }

    // ─── Views ───────────────────────────────────────────────────────────

    /// @notice Payout row `id`, in whatever state it is. For a queued row,
    ///         `cosigned` says whether its co-signature counts NOW, and
    ///         `releaseAt` is the time it may be released as things stand, a
    ///         raise of the account's delay since included: both by the rule
    ///         the release applies ({LibProtectedAccount.hasCountingCosign},
    ///         {LibProtectedAccount.releaseTime}).
    function getPendingPayout(uint256 id) external view returns (LibVaipakam.PendingPayout memory row) {
        LibVaipakam.PendingPayout storage p = LibVaipakam.storageSlot().pendingPayouts[id];
        row = p;
        if (row.state != LibProtectedAccount.ROW_QUEUED) return row;
        row.cosigned = LibProtectedAccount.hasCountingCosign(id);
        row.releaseAt = uint64(LibProtectedAccount.releaseTime(id));
    }

    /// @notice Whether releasing payout `id` now would CANCEL it instead of
    ///         paying it ({LibProtectedAccount.releaseCancels}, the rule the
    ///         release applies): its destination was removed or re-added
    ///         since it was queued, the account was replaced, or a lock was
    ///         taken after it (Codex #3489 r12). A review reads this so it
    ///         never describes a release as a payment it is not.
    function payoutReleaseCancels(uint256 id) external view returns (bool) {
        return LibProtectedAccount.releaseCancels(id);
    }

    /// @notice Whether queued payout `id` needs a secondary signer's
    ///         co-signature to be released, by the same rule the release
    ///         enforces ({LibProtectedAccount.cosignNeeded}): the account's
    ///         co-sign setting while it has a signer, or an unverified
    ///         allowlisted destination (#3415). False for a row that is not
    ///         queued, and for one the release would cancel because its
    ///         destination is no longer allowed
    ///         ({LibProtectedAccount.releaseCancels}). Whether the
    ///         co-signature was already given is the row's own `cosigned`.
    function payoutNeedsCosign(uint256 id) external view returns (bool) {
        LibVaipakam.PendingPayout storage p = LibVaipakam.storageSlot().pendingPayouts[id];
        if (p.state != LibProtectedAccount.ROW_QUEUED) return false;
        // The release cancels such a row before it reads the co-signature, so
        // anyone's release settles it (Codex #3489 r3).
        if (LibProtectedAccount.releaseCancels(id)) return false;
        return LibProtectedAccount.cosignNeeded(p.user, p.recipient);
    }

    /// @notice Ids of `account`'s queued payouts.
    function getPendingPayoutIds(address account) external view returns (uint256[] memory) {
        return LibVaipakam.storageSlot().pendingPayoutIds[account].values();
    }

    /// @notice #3361 — how many payouts are queued now, across all accounts.
    function getOpenPayoutCount() external view returns (uint256) {
        return LibVaipakam.storageSlot().openPayoutIds.length();
    }

    /**
     * @notice #3361 — up to `limit` queued payout ids, across all accounts,
     *         from position `offset` of the open set. The set's order is not
     *         stable: a release or cancel moves the last id into the freed
     *         position, so a reader paging through it may see an id twice or
     *         miss one that moved. A keeper re-reads each row
     *         ({getPendingPayout}) before acting, and pages again later.
     * @return ids The ids; shorter than `limit` at the end of the set.
     */
    function getOpenPayoutIds(uint256 offset, uint256 limit) external view returns (uint256[] memory ids) {
        EnumerableSet.UintSet storage open = LibVaipakam.storageSlot().openPayoutIds;
        uint256 len = open.length();
        if (offset >= len) return new uint256[](0);
        uint256 end = len - offset < limit ? len : offset + limit;
        ids = new uint256[](end - offset);
        for (uint256 i; i < ids.length; i++) ids[i] = open.at(offset + i);
    }

    /// @notice What `account`'s queued payouts hold back of `asset` / `tokenId`.
    function getPayoutEarmark(address account, address asset, uint256 tokenId) external view returns (uint256) {
        return LibVaultLedger.held(account, asset, tokenId);
    }

    /**
     * @notice The short code the app and every alert show beside row `id`
     *         (a payout), so a user can match a
     *         message to a request. 30 bits, rendered as six base32
     *         characters off-chain. Derived from the chain, the Diamond and
     *         the id, so a phishing message cannot reuse a real code for a
     *         different request.
     */
    function requestCode(uint256 id) external view returns (uint32) {
        return uint32(uint256(keccak256(abi.encode(block.chainid, address(this), id)))) & 0x3FFFFFFF;
    }
}
