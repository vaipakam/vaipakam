// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {OwnerEpoch} from "./governance/OwnerEpoch.sol";
import {LibChangeLapse} from "./libraries/LibChangeLapse.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {ERC721Enumerable} from "@openzeppelin/contracts/token/ERC721/extensions/ERC721Enumerable.sol";
import {IERC2981} from "@openzeppelin/contracts/interfaces/IERC2981.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {BeaconProxy} from "@openzeppelin/contracts/proxy/beacon/BeaconProxy.sol";

/// @notice The pluggable part that draws a position NFT. It can only answer
///         reads; nothing it returns can move a token.
interface IPositionRenderer {
    function tokenURI(uint256 tokenId) external view returns (string memory);
    function contractURI() external view returns (string memory);
    function royaltyInfo(uint256 tokenId, uint256 salePrice) external view returns (address receiver, uint256 amount);
}

/// @notice The pluggable part that may refuse a transfer. Called after the
///         core has recorded the move and before a safe transfer's receiver
///         hook; a revert refuses the transfer. It cannot move a token: the
///         core grants it no right to call any mutating entry.
interface IPositionTransferCheck {
    function checkPositionTransfer(address operator, address from, address to, uint256 tokenId) external;
}

/// @notice The parts of a holder's vault record this contract reads to tell
///         whether a protected-account replacement retired the holder
///         (#3526). Every read is a view.
interface IPositionHolderVault {
    function vaultDiamond() external view returns (address);
    function vaultCreationOwner() external view returns (address);
    function protectionCore()
        external
        view
        returns (bool enabled, bool locked, uint32 delay, address owner, bool retired);
    function positionMoveState() external view returns (bool open, uint64 readyAt);
    function positionLockState()
        external
        view
        returns (address servedDiamond, address createdFor, bool decides, bool held, uint64 lockCount);
}

/// @notice The vault beacon's own record of the Diamond it serves.
interface IPositionVaultBeacon {
    function diamond() external view returns (address);
}

/**
 * @title  PositionNFT
 * @author Vaipakam Developer Team
 * @notice The ownership record of every Vaipakam position (lender and borrower
 *         sides of an offer or a loan), held outside the Diamond (#3205,
 *         `docs/DesignsAndPlans/VaultOutflowPolicyDesign.md` §3.9). Before
 *         #3205 the owners lived in Diamond storage, so a faulty facet could
 *         rewrite who holds a position, and every payout follows the holder.
 *
 * @dev    Rules this contract holds by itself, whatever the Diamond does:
 *         - It is not upgradeable, so no upgrade can rewrite owners.
 *         - The Diamond (an immutable) may MINT a new position's token, and
 *           nothing else that moves one: it cannot transfer, approve or burn.
 *           No token is ever burned; a closed position's token stays with its
 *           holder as a receipt, and the Diamond reads the position as closed.
 *         - Every transfer adds one to the token's {transferCount}, which only
 *           ever rises. A protocol route records it when it starts and
 *           requires it unchanged at completion, so a position that moved
 *           (even away and back) cannot complete a route its earlier holder
 *           opened. That replaces the route locks the Diamond used to hold.
 *         - Approval is per token only (#3721): an approval over all of a
 *           holder's tokens is refused, so one prompt from a dishonest site
 *           cannot hand over every position a holder has. A token's approval
 *           is cleared when it moves. Nothing in the platform relies on an
 *           operator approval: its sales and handovers re-mint.
 *         - A holder may LOCK their own tokens (protected account mode's NFT
 *           protection): a locked holder's tokens do not move, they grant no
 *           approval, and approvals they gave before the lock are not honoured.
 *           Locking is immediate; unlocking waits the holder's lock delay.
 *         - A holder is HELD while its own lock is on, or while its own vault
 *           says so (the account is locked, or was replaced or recovered:
 *           the vault answers). A held holder's tokens make no plain move and
 *           grant no approval, and an approval is dead once a lock of either
 *           kind was taken after it. The vault is asked at the moment of the
 *           move; no copy of its lock is kept here. A vault can hold its own
 *           account's tokens and never free them, and one whose answer cannot
 *           be read holds them too. Asking never stands in the way of a
 *           tightening step ({lock}, {cancelUnlock}, a longer delay).
 *           A waiting unlock or shorter delay may be applied by anyone for
 *           {LAPSE} after its wait is over, and then counts for nothing: it
 *           is asked again and waits in full.
 *           While the holder's own vault decides on this lock (its protected
 *           mode is on, or it is locked: the vault answers), the unlock is
 *           asked and applied at that vault, under its delay, its cancels and
 *           its lock, and only that vault lifts the lock here
 *           ({unlockByVault}); this contract then takes no unlock and no
 *           shorter delay from the holder's wallet or from anyone.
 *           The Diamond may lock a holder, raise their delay up to
 *           {MAX_DIAMOND_LOCK_DELAY} and void a pending unlock or delay
 *           lowering (the powers protected mode needs, mirroring the
 *           VaultBeacon's pin-delay powers). It can never unlock a holder or
 *           lower a delay.
 *         - The renderer and the transfer check are each replaced only by the
 *           owner (the Timelock), in two steps no less than
 *           {MIN_COMPONENT_DELAY} apart; the owner or the guardian may cancel a
 *           pending replacement. A renderer only draws; a check can only
 *           refuse a transfer.
 *         - Ownership can never be renounced.
 *
 *         - A holder whose own vault records a primary replacement (#3526,
 *           protected account mode) is RETIRED: its old wallet may not ask to
 *           unlock, and anyone may move its tokens to the wallet that vault
 *           now names ({recover}), even while the holder lock is on. This
 *           contract reads the replacement from the vault itself, found at
 *           the address the Diamond's vault factory must have created it at
 *           (CREATE2 from the Diamond, salted by the holder, through the one
 *           vault beacon recorded here once at deploy). The Diamond's word is
 *           never taken for it, so the Diamond still cannot move a token.
 */
contract PositionNFT is ERC721Enumerable, IERC2981, OwnerEpoch {
    using EnumerableSet for EnumerableSet.AddressSet;

    // ─── Constants ───────────────────────────────────────────────────────

    /// @notice The minimum wait between proposing and executing a renderer or
    ///         transfer-check replacement. A constant, so no configuration can
    ///         shorten the window in which holders see a change coming.
    uint256 public constant MIN_COMPONENT_DELAY = 3 days;

    /// @notice How long a waiting unlock or shorter lock delay may still be
    ///         applied once its wait is over. A constant: a holder chooses
    ///         their own delay, from nothing to {MAX_LOCK_DELAY}, so the time
    ///         left to finish does not follow it.
    uint256 public constant LAPSE = 7 days;

    /// @notice Which rule this contract follows for a holder whose vault holds
    ///         its tokens: 1, the vault is asked at every plain move, approval
    ///         and unlock ({holdOf}). Read by the launch check.
    uint256 public constant ACCOUNT_LOCK_RULE = 1;

    /// @notice The longest lock delay any path may set, the holder's own
    ///         included. Bounds every stored waiting time.
    uint256 public constant MAX_LOCK_DELAY = 30 days;

    /// @notice The highest lock delay the Diamond can set for a holder: the
    ///         longest protected-account delay (`LibProtectedAccount.MAX_DELAY`,
    ///         5 days), so protected mode can match the account's own delay.
    /// @dev    This bounds the delay, not the hold: the Diamond may also lock
    ///         a holder and void a pending unlock, and each void restarts the
    ///         holder's wait. Protected mode voids on its lock, replacement,
    ///         switch-off and re-enable, which a signer or a keeper with the
    ///         lock right can trigger, so a holder can be held longer than one
    ///         delay. That is the intended protection against a stolen key; it
    ///         also means a faulty Diamond can keep a holder locked, never move
    ///         or unlock its tokens.
    uint256 public constant MAX_DIAMOND_LOCK_DELAY = 5 days;

    // ─── Types ───────────────────────────────────────────────────────────

    /// @dev The two replaceable parts.
    enum Component { Renderer, TransferCheck }

    /// @dev A pending replacement. `executableAt` 0 means none; `epoch` is
    ///      the {ownerEpoch} it was asked in, and one of an earlier owner is
    ///      void.
    struct PendingComponent {
        address target;
        uint64 executableAt;
        uint64 epoch;
    }

    /// @dev A holder's lock. `unlockAt` is a pending unlock (0 = none);
    ///      `lowerDelay`/`lowerAt` a pending lowering of `delay` (`lowerAt`
    ///      0 = none). `epoch` rises on every lock, also of a holder already
    ///      locked, which retires every approval the holder granted before it
    ///      and every request made elsewhere under an earlier lock.
    struct HolderLock {
        bool locked;
        uint64 delay;
        uint64 unlockAt;
        uint64 lowerDelay;
        uint64 lowerAt;
        uint64 epoch;
        /// @dev The lock count ({_lockCountOf}) the waiting unlock, and the
        ///      waiting lowering, were asked under: a later lock ends each.
        uint64 unlockCount;
        uint64 lowerCount;
    }

    /// @dev What a holder's own vault answers about its position tokens. No
    ///      vault reads as `known` and nothing else.
    struct VaultAnswer {
        bool known;
        bool decides;
        bool held;
        uint64 lockCount;
    }

    // ─── Storage ─────────────────────────────────────────────────────────

    /// @notice The Diamond: the only minter, and the holder of the narrow
    ///         lock powers above.
    address public immutable diamond;
    /// @notice The Pauser Safe: may cancel a pending component replacement.
    address public guardian;
    /// @notice The contract that draws tokens (tokenURI, contractURI, royalty).
    address public renderer;
    /// @notice The contract that may refuse a transfer (0 = none).
    address public transferCheck;

    mapping(Component => PendingComponent) private _pendingComponent;
    /// @notice How many times each token has moved since it was minted.
    mapping(uint256 => uint256) public transferCount;
    /// @notice #4211 — when each token's current holder took it: written
    ///         here, in the one transfer hook, on its mint, every transfer
    ///         and every {recover} move. A step its borrower-side holder
    ///         chooses that pays from a vault waits the withdrawal delay from
    ///         the later of this and the loan's opening.
    mapping(uint256 => uint64) public heldSince;
    mapping(address => HolderLock) private _locks;
    /// @dev The holder's lock count a per-token approval was granted under.
    mapping(uint256 => uint64) private _tokenApprovalCount;
    /// @dev Every holder with a pending unlock (`unlockAt` != 0). Kept in step
    ///      by {_setUnlockAt}, the one writer of `unlockAt`, so a keeper can
    ///      find every unlock that will mature without replaying events.
    EnumerableSet.AddressSet private _pendingUnlocks;
    /// @dev Every holder with a pending delay lowering (`lowerAt` != 0). Kept
    ///      in step by {_setLowering}, the one writer of `lowerAt`.
    EnumerableSet.AddressSet private _pendingDelayChanges;
    /// @notice #3526 — the vault beacon every user vault is created through,
    ///         handed over once by the Diamond through {adoptVaultBeacon} (it
    ///         is deployed after this contract, so it cannot be a constructor
    ///         input). 0 until then, and while 0 no holder reads as retired.
    address public vaultBeacon;
    /// @dev The init-code hash of a user vault proxy for {vaultBeacon}: the
    ///      factory creates every vault with exactly this code.
    bytes32 private _vaultInitCodeHash;
    /// @dev Set only for the length of one {recover} move, so the move may
    ///      leave a locked holder. Transient: never seen by another call.
    bool private transient _recovering;

    // ─── Events ──────────────────────────────────────────────────────────

    /// @custom:event-category informational/governance
    event ComponentProposed(Component indexed kind, address indexed target, uint256 executableAt);
    /// @custom:event-category informational/governance
    event ComponentSet(Component indexed kind, address indexed oldTarget, address indexed newTarget);
    /// @custom:event-category informational/governance
    event ComponentProposalCancelled(Component indexed kind, address indexed target, address by);
    /// @custom:event-category informational/governance
    event GuardianSet(address indexed oldGuardian, address indexed newGuardian);
    /// @custom:event-category state-change/nft-mutation
    event HolderLocked(address indexed holder, address indexed by);
    /// @custom:event-category state-change/nft-mutation
    event HolderUnlockRequested(address indexed holder, uint256 executableAt);
    /// @custom:event-category state-change/nft-mutation
    event HolderUnlockCancelled(address indexed holder, address indexed by);
    /// @custom:event-category state-change/nft-mutation
    event HolderUnlocked(address indexed holder);
    /// @custom:event-category state-change/nft-mutation
    event LockDelaySet(address indexed holder, uint256 oldDelay, uint256 newDelay);
    /// @custom:event-category state-change/nft-mutation
    event LockDelayLowerRequested(address indexed holder, uint256 newDelay, uint256 executableAt);
    /// @custom:event-category state-change/nft-mutation
    event LockDelayLowerCancelled(address indexed holder, uint256 newDelay, address indexed by);
    /// @custom:event-category informational/governance
    event VaultBeaconSet(address indexed beacon);
    /// @notice #3526 — a retired holder's token moved to the wallet its vault
    ///         names as the replacement.
    /// @custom:event-category state-change/nft-mutation
    event PositionRecovered(address indexed from, address indexed to, uint256 indexed tokenId, address by);
    /// @notice ERC-4906: token `_tokenId`'s metadata changed (#3710). Sent
    ///         when a figure the token renders changed, so a marketplace
    ///         reads it again before showing or filling it.
    /// @custom:event-category informational/nft-metadata
    event MetadataUpdate(uint256 _tokenId);

    // ─── Errors ──────────────────────────────────────────────────────────

    error ZeroAddress();
    error NoCode(address target);
    error NotDiamond(address caller);
    error NotOwnerOrGuardian(address caller);
    error RenounceDisabled();
    error ProposalPending(Component kind);
    error NoProposal(Component kind);
    error TooEarly(uint256 executableAt);
    error HolderIsLocked(address holder);
    /// @notice #3721 — position tokens are approved one token at a time.
    error OperatorApprovalRefused();
    error HolderNotLocked(address holder);
    error UnlockPending(address holder);
    error NoUnlockPending(address holder);
    error NoDelayChange(address holder);
    error DelayTooLong(uint256 requested, uint256 max);
    error DelayAboveDiamondCap(uint256 requested, uint256 cap);
    error DelayNotHigher(uint256 current, uint256 requested);
    error VaultBeaconAlreadySet(address beacon);
    error VaultBeaconNotForDiamond(address beacon);
    error HolderRetired(address holder);
    error HolderNotRetired(address holder);
    /// @notice `holder`'s own vault decides on this lock ({vaultDecides}): its
    ///         tokens are unlocked only through that vault, and their lock
    ///         delay is not lowered here.
    error HolderVaultDecides(address holder);
    /// @notice `holder`'s own vault holds its tokens: the account is locked,
    ///         or was replaced or recovered.
    error HolderHeldByVault(address holder);
    /// @notice `holder`'s own vault does not answer what it is asked about its
    ///         position tokens, so they stay.
    error HolderVaultUnreadable(address holder);
    /// @notice What was asked could be applied until `lapsedAt` and no longer:
    ///         ask again.
    error Lapsed(uint256 lapsedAt);
    /// @notice `caller` is not the vault the platform created for `holder`.
    error NotHolderVault(address holder, address caller);
    /// @notice #3246 part 2 — a replaced account's positions move only under
    ///         the replacing wallet's request, matured and not expired, while
    ///         the account is not locked. `readyAt` is the pending request's
    ///         maturity (0 = none alive).
    error PositionMoveNotOpen(address holder, uint256 readyAt);

    // ─── Construction ────────────────────────────────────────────────────

    /// @param owner_     The Timelock (the deployer's admin until handover).
    /// @param diamond_   The Diamond: the only minter.
    /// @param guardian_  The Pauser Safe.
    /// @param renderer_  The first renderer (the Diamond's metadata facets).
    /// @param check_     The first transfer check (the Diamond), or 0.
    constructor(address owner_, address diamond_, address guardian_, address renderer_, address check_)
        ERC721("Vaipakam NFT", "VAIPAK")
        Ownable(owner_)
    {
        if (diamond_ == address(0) || guardian_ == address(0) || renderer_ == address(0)) revert ZeroAddress();
        if (renderer_.code.length == 0) revert NoCode(renderer_);
        if (check_ != address(0) && check_.code.length == 0) revert NoCode(check_);
        diamond = diamond_;
        guardian = guardian_;
        renderer = renderer_;
        transferCheck = check_;
        emit GuardianSet(address(0), guardian_);
        emit ComponentSet(Component.Renderer, address(0), renderer_);
        emit ComponentSet(Component.TransferCheck, address(0), check_);
    }

    // ─── Reads ───────────────────────────────────────────────────────────

    /// @notice The holder of `tokenId`, or 0 if it was never minted. Never
    ///         reverts (no token is ever burned, so 0 means "not minted").
    function holderOf(uint256 tokenId) external view returns (address) {
        return _ownerOf(tokenId);
    }

    /// @notice A holder's lock: whether it is on, its delay, a pending unlock
    ///         time and a pending delay lowering (0 = none pending), and the
    ///         last moment each may be applied.
    function lockOf(address holder)
        external
        view
        returns (
            bool locked,
            uint256 delay,
            uint256 unlockAt,
            uint256 lowerDelay,
            uint256 lowerAt,
            uint256 unlockLapsesAt,
            uint256 lowerLapsesAt
        )
    {
        HolderLock storage l = _locks[holder];
        (locked, delay) = (l.locked, l.delay);
        (uint64 u, uint64 w) = _waiting(holder);
        (unlockAt, unlockLapsesAt) = (u, _lapsesAt(u));
        if (w != 0) (lowerDelay, lowerAt, lowerLapsesAt) = (l.lowerDelay, w, _lapsesAt(w));
    }

    /// @dev When `holder`'s waiting unlock and waiting lowering may be applied,
    ///      each 0 when nothing waits or a lock since has ended it. An
    ///      unreadable vault is not asked about: what was asked is shown, and
    ///      applying it refuses.
    function _waiting(address holder) private view returns (uint64 unlockAt, uint64 lowerAt) {
        HolderLock storage l = _locks[holder];
        (unlockAt, lowerAt) = (l.unlockAt, l.lowerAt);
        if (unlockAt == 0 && lowerAt == 0) return (0, 0);
        VaultAnswer memory v = _askVault(holder);
        if (!v.known) return (unlockAt, lowerAt);
        uint64 count = _lockCountOf(holder, v);
        if (l.unlockCount != count) unlockAt = 0;
        if (l.lowerCount != count) lowerAt = 0;
    }

    /// @notice #3526 — the vault the Diamond's factory creates (or created)
    ///         for `holder`, or 0 while {vaultBeacon} is not recorded. The
    ///         address is fixed by the holder alone; it may hold no code yet.
    function vaultOf(address holder) public view returns (address) {
        bytes32 h = _vaultInitCodeHash;
        if (h == bytes32(0)) return address(0);
        return address(
            uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), diamond, bytes32(uint256(uint160(holder))), h))))
        );
    }

    /// @notice #3526 — whether a primary replacement retired `holder`, read
    ///         from the holder's own vault, and the wallet that vault names
    ///         now (0 when not retired). A holder with no vault, a vault
    ///         another account created, or one serving another Diamond, is
    ///         not retired.
    function retiredRecordOf(address holder) public view returns (bool retired, address replacement) {
        IPositionHolderVault vault = _genuineVault(holder);
        if (address(vault) == address(0)) return (false, address(0));
        (,,, address owner, bool isRetired) = vault.protectionCore();
        if (!isRetired || owner == address(0) || owner == holder) return (false, address(0));
        return (true, owner);
    }

    /// @notice Whether `holder`'s own vault decides on this lock, as that
    ///         vault answers; the cases are the vault's to state. False for a
    ///         holder with no vault. Reverts for a vault that cannot be read.
    function vaultDecides(address holder) public view returns (bool) {
        return _requireAnswer(holder).decides;
    }

    /// @notice Whether `holder`'s tokens make no plain move now, and why. Never
    ///         reverts. A holder with no vault, and one whose vault is neither
    ///         locked, replaced nor recovered, is held by its own lock alone.
    /// @return held        Any of the three below.
    /// @return ownLock     The lock the holder, or the Diamond for it, put on
    ///                     here ({lock}).
    /// @return vaultHolds  The holder's own vault holds them: the account is
    ///                     locked, or was replaced or recovered.
    /// @return vaultUnread The holder has a vault that does not answer.
    function holdOf(address holder)
        external
        view
        returns (bool held, bool ownLock, bool vaultHolds, bool vaultUnread)
    {
        VaultAnswer memory v = _askVault(holder);
        ownLock = _locks[holder].locked;
        vaultHolds = v.held;
        vaultUnread = !v.known;
        held = ownLock || vaultHolds || vaultUnread;
    }

    /// @dev THE question to `holder`'s own vault, found by derivation: only the
    ///      Diamond can create code there, so no code is no vault. An answer
    ///      counts only if it is whole, well formed and names this contract's
    ///      Diamond and `holder`; anything else, a revert and too little gas
    ///      included, leaves `known` false. Never reverts.
    function _askVault(address holder) private view returns (VaultAnswer memory v) {
        address vault = vaultOf(holder);
        if (vault == address(0) || vault.code.length == 0) {
            v.known = true;
            return v;
        }
        (bool ok, bytes memory ret) = vault.staticcall(abi.encodeCall(IPositionHolderVault.positionLockState, ()));
        if (!ok || ret.length != 160) return v;
        uint256[5] memory a = abi.decode(ret, (uint256[5]));
        if (
            a[0] != uint256(uint160(diamond)) || a[1] != uint256(uint160(holder)) || a[2] > 1 || a[3] > 1
                || a[4] > type(uint64).max
        ) return v;
        v = VaultAnswer({known: true, decides: a[2] == 1, held: a[3] == 1, lockCount: uint64(a[4])});
    }

    /// @dev As {_askVault}, refusing where there is no answer.
    function _requireAnswer(address holder) private view returns (VaultAnswer memory v) {
        v = _askVault(holder);
        if (!v.known) revert HolderVaultUnreadable(holder);
    }

    /// @dev Refuses while `holder` is held, its own lock first.
    function _requireNotHeld(address holder) private view returns (VaultAnswer memory v) {
        if (_locks[holder].locked) revert HolderIsLocked(holder);
        v = _requireAnswer(holder);
        if (v.held) revert HolderHeldByVault(holder);
    }

    /// @dev Every lock of `holder`'s tokens so far: its own here and its
    ///      vault's, together. Both only rise, so what is stamped with the sum
    ///      ends at the next lock of either kind.
    function _lockCountOf(address holder, VaultAnswer memory v) private view returns (uint64) {
        return SafeCast.toUint64(uint256(_locks[holder].epoch) + v.lockCount);
    }

    /// @dev `holder`'s vault when it exists, serves this contract's Diamond
    ///      and was created for `holder`; 0 otherwise.
    function _genuineVault(address holder) private view returns (IPositionHolderVault vault) {
        address v = vaultOf(holder);
        if (v == address(0) || v.code.length == 0) return IPositionHolderVault(address(0));
        vault = IPositionHolderVault(v);
        if (vault.vaultDiamond() != diamond || vault.vaultCreationOwner() != holder) {
            return IPositionHolderVault(address(0));
        }
    }

    /// @dev The one gate of the wallet's own loosening steps here. Returns the
    ///      holder's lock count.
    function _requireVaultSilent(address holder) private view returns (uint64) {
        VaultAnswer memory v = _requireAnswer(holder);
        if (v.decides) revert HolderVaultDecides(holder);
        return _lockCountOf(holder, v);
    }

    /// @dev The one gate of applying what waited: from `at`, when its wait is
    ///      over, until {LAPSE} later.
    function _requireInTime(uint64 at) private view {
        if (block.timestamp < at) revert TooEarly(at);
        uint256 lapses = _lapsesAt(at);
        if (block.timestamp > lapses) revert Lapsed(lapses);
    }

    /// @dev The last moment something whose wait ends at `at` may be applied;
    ///      0 for nothing asked.
    function _lapsesAt(uint64 at) private pure returns (uint256) {
        return at == 0 ? 0 : uint256(at) + LAPSE;
    }

    /// @notice How many holders have an unlock pending.
    function pendingUnlockCount() external view returns (uint256) {
        return _pendingUnlocks.length();
    }

    /// @notice Up to `limit` holders with an unlock pending, from position
    ///         `offset`, with each one's `unlockAt` and the last moment it may
    ///         be applied (a lapsed one stays listed until it is asked again,
    ///         cancelled or cleared; one a lock of the account ended reads 0). Order is not stable
    ///         across a change to the set; a keeper re-reads from 0 each pass.
    function pendingUnlocks(uint256 offset, uint256 limit)
        external
        view
        returns (address[] memory holders, uint256[] memory unlockAt, uint256[] memory lapsesAt)
    {
        holders = _page(_pendingUnlocks, offset, limit);
        unlockAt = new uint256[](holders.length);
        lapsesAt = new uint256[](holders.length);
        for (uint256 i; i < holders.length; ++i) {
            (uint64 at,) = _waiting(holders[i]);
            unlockAt[i] = at;
            lapsesAt[i] = _lapsesAt(at);
        }
    }

    /// @notice How many holders have a lock-delay lowering pending.
    function pendingDelayChangeCount() external view returns (uint256) {
        return _pendingDelayChanges.length();
    }

    /// @notice Up to `limit` holders with a lock-delay lowering pending, from
    ///         position `offset`, with each one's new delay, `lowerAt` and the last
    ///         moment it may be applied.
    function pendingDelayChanges(uint256 offset, uint256 limit)
        external
        view
        returns (
            address[] memory holders,
            uint256[] memory lowerDelay,
            uint256[] memory lowerAt,
            uint256[] memory lapsesAt
        )
    {
        holders = _page(_pendingDelayChanges, offset, limit);
        lowerDelay = new uint256[](holders.length);
        lowerAt = new uint256[](holders.length);
        lapsesAt = new uint256[](holders.length);
        for (uint256 i; i < holders.length; ++i) {
            (, uint64 at) = _waiting(holders[i]);
            if (at == 0) continue;
            lowerDelay[i] = _locks[holders[i]].lowerDelay;
            lowerAt[i] = at;
            lapsesAt[i] = _lapsesAt(at);
        }
    }

    /// @notice `holder`'s lock count: it rises on every lock, also of a holder
    ///         already locked, so a standing
    ///         permission stamped with it ends at the next lock and is not
    ///         revived when the lock lifts (#3790 K2, a lender's sale
    ///         instruction).
    function lockEpochOf(address holder) external view returns (uint256) {
        return _locks[holder].epoch;
    }

    /// @notice Whether `holder`'s own lock is on. {holdOf} says whether its
    ///         tokens may move, for this and for its vault's reasons.
    function isLocked(address holder) public view returns (bool) {
        return _locks[holder].locked;
    }

    /// @notice A pending component replacement (`executableAt` 0 = none; one
    ///         an earlier owner asked for is void, and one past its time to
    ///         apply has lapsed, so either reads as none).
    function pendingComponentOf(Component kind) external view returns (address target, uint256 executableAt) {
        PendingComponent storage p = _pendingComponent[kind];
        if (!_waits(p.executableAt, p.epoch)) return (address(0), 0);
        return (p.target, p.executableAt);
    }

    /// @inheritdoc ERC721
    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        return IPositionRenderer(renderer).tokenURI(tokenId);
    }

    /// @notice The collection metadata, drawn by the renderer.
    function contractURI() external view returns (string memory) {
        return IPositionRenderer(renderer).contractURI();
    }

    /// @inheritdoc IERC2981
    function royaltyInfo(uint256 tokenId, uint256 salePrice) external view returns (address, uint256) {
        return IPositionRenderer(renderer).royaltyInfo(tokenId, salePrice);
    }

    /// @inheritdoc IERC165
    function supportsInterface(bytes4 interfaceId) public view override(ERC721Enumerable, IERC165) returns (bool) {
        return interfaceId == type(IERC2981).interfaceId || interfaceId == ERC4906_INTERFACE_ID
            || super.supportsInterface(interfaceId);
    }

    /// @notice ERC-4906's interface id (#3710).
    bytes4 public constant ERC4906_INTERFACE_ID = 0x49064906;

    /// @inheritdoc ERC721
    /// @dev #3721 — always false: no operator approval can be granted.
    function isApprovedForAll(address, address) public pure override(ERC721, IERC721) returns (bool) {
        return false;
    }

    // ─── Minting (the Diamond) ───────────────────────────────────────────

    /// @notice Mint a new position's token to `to`. The Diamond only. A token
    ///         minted to a locked holder is locked from the start.
    /// @dev    The receiver is not asked and none of its code runs: a mint is
    ///         one step of opening or moving a position that others take part
    ///         in, so it depends on no answer of the receiver. A contract that
    ///         cannot send an ERC-721 keeps the position all the same: what
    ///         the position is owed goes to its vault and it claims as any
    ///         holder does. A holder's own transfer may still ask
    ///         (`safeTransferFrom`).
    function mint(address to, uint256 tokenId) external onlyDiamond {
        _mint(to, tokenId);
    }

    // ─── Metadata refresh (the Diamond) ──────────────────────────────────

    /// @notice Emit ERC-4906 {MetadataUpdate} for `tokenA` and `tokenB` (0 =
    ///         none). The Diamond only; changes nothing (#3710). The Diamond
    ///         sends it at every value-out and every other change to a figure
    ///         the token renders.
    function refreshMetadata(uint256 tokenA, uint256 tokenB) external onlyDiamond {
        if (tokenA != 0) emit MetadataUpdate(tokenA);
        if (tokenB != 0 && tokenB != tokenA) emit MetadataUpdate(tokenB);
    }

    // ─── Holder lock ─────────────────────────────────────────────────────

    /// @notice Lock the caller's tokens now. Drops a pending unlock and a
    ///         pending shorter delay.
    function lock() external {
        _lock(msg.sender);
    }

    /// @notice Ask to unlock the caller's tokens. Waits the caller's lock
    ///         delay; immediate when the delay is 0. Refused for a holder a
    ///         primary replacement retired (#3526): that wallet has lost every
    ///         right over the account, and its tokens leave only by {recover}.
    ///         Refused for a holder whose vault decides on this lock, who asks
    ///         at the vault ({unlockByVault}).
    function requestUnlock() external {
        (bool retired,) = retiredRecordOf(msg.sender);
        if (retired) revert HolderRetired(msg.sender);
        uint64 count = _requireVaultSilent(msg.sender);
        HolderLock storage l = _locks[msg.sender];
        if (!l.locked) revert HolderNotLocked(msg.sender);
        // One that lapsed, or that a lock since has ended, counts for nothing:
        // this one takes its place.
        if (l.unlockAt != 0 && l.unlockCount == count && block.timestamp <= _lapsesAt(l.unlockAt)) {
            revert UnlockPending(msg.sender);
        }
        if (l.delay == 0) {
            _unlock(msg.sender);
            return;
        }
        uint64 at = _at(l.delay);
        _setUnlockAt(msg.sender, at);
        l.unlockCount = count;
        emit HolderUnlockRequested(msg.sender, at);
    }

    /// @notice Withdraw the caller's pending unlock.
    function cancelUnlock() external {
        HolderLock storage l = _locks[msg.sender];
        if (l.unlockAt == 0) revert NoUnlockPending(msg.sender);
        _setUnlockAt(msg.sender, 0);
        emit HolderUnlockCancelled(msg.sender, msg.sender);
    }

    /// @notice Apply `holder`'s requested unlock once its delay has passed and
    ///         for {LAPSE} after. Anyone. Refused for a holder whose vault
    ///         decides on this lock.
    function executeUnlock(address holder) external {
        uint64 count = _requireVaultSilent(holder);
        HolderLock storage l = _locks[holder];
        if (l.unlockAt == 0 || l.unlockCount != count) revert NoUnlockPending(holder);
        _requireInTime(l.unlockAt);
        _unlock(holder);
    }

    /**
     * @notice Unlock `holder`'s tokens now. Only `holder`'s own vault may call,
     *         and it does so when its owner applies a position unlock that has
     *         waited there. Refused for a holder a replacement retired.
     */
    function unlockByVault(address holder) external {
        IPositionHolderVault vault = _genuineVault(holder);
        if (msg.sender != address(vault)) revert NotHolderVault(holder, msg.sender);
        (bool retired,) = retiredRecordOf(holder);
        if (retired) revert HolderRetired(holder);
        if (!_locks[holder].locked) revert HolderNotLocked(holder);
        _unlock(holder);
    }

    /// @notice Set the caller's lock delay. A raise (or an equal value) takes
    ///         effect at once and drops a pending lowering; a lowering waits
    ///         the current delay and is applied by {executeLockDelay}. A
    ///         lowering is refused while the caller's vault decides on this
    ///         lock.
    function setLockDelay(uint256 delay) external {
        _checkDelay(delay);
        HolderLock storage l = _locks[msg.sender];
        uint256 old = l.delay;
        if (delay >= old) {
            _dropLowering(msg.sender, msg.sender);
            if (delay != old) _setDelay(msg.sender, old, delay);
            return;
        }
        uint64 count = _requireVaultSilent(msg.sender);
        uint64 at = _at(old);
        _setLowering(msg.sender, SafeCast.toUint64(delay), at);
        l.lowerCount = count;
        emit LockDelayLowerRequested(msg.sender, delay, at);
    }

    /// @notice Apply `holder`'s requested lowering once the delay that held it
    ///         has passed and for {LAPSE} after. Anyone. Refused for a holder
    ///         whose vault decides on this lock.
    function executeLockDelay(address holder) external {
        uint64 count = _requireVaultSilent(holder);
        HolderLock storage l = _locks[holder];
        if (l.lowerAt == 0 || l.lowerCount != count) revert NoDelayChange(holder);
        _requireInTime(l.lowerAt);
        uint256 newDelay = l.lowerDelay;
        _setLowering(holder, 0, 0);
        _setDelay(holder, l.delay, newDelay);
    }

    // ─── Recovery of a retired holder's tokens (#3526) ───────────────────

    /// @notice Move each of `tokenIds` from its holder to the wallet that
    ///         holder's vault names as its replacement. Anyone may call it:
    ///         the destination is fixed by the vault's record, never by the
    ///         caller. Allowed while the holder lock is on (a replacement
    ///         locks the old wallet's tokens), and shown to the transfer check
    ///         like any move, which may refuse it (a token cooling down after
    ///         value left its position, a sanctioned wallet). Reverts
    ///         {HolderNotRetired} for a token whose holder is not retired, and
    ///         {PositionMoveNotOpen} unless the replacing wallet asked for the
    ///         move, it has waited the account's delay and not expired, and
    ///         the account is not locked (#3246 part 2, owner decision
    ///         2026-11-18). A keeper pass backs it, disarmed.
    function recover(uint256[] calldata tokenIds) external {
        for (uint256 i; i < tokenIds.length; ++i) {
            uint256 tokenId = tokenIds[i];
            address holder = _requireOwned(tokenId);
            (bool retired, address replacement) = retiredRecordOf(holder);
            if (!retired) revert HolderNotRetired(holder);
            // #3246 part 2 — only under the replacing wallet's request, once
            // it has waited the account's delay, while the account is not
            // locked (owner decision 2026-11-18).
            (bool open, uint64 readyAt) = IPositionHolderVault(vaultOf(holder)).positionMoveState();
            if (!open) revert PositionMoveNotOpen(holder, readyAt);
            _recovering = true;
            _update(replacement, tokenId, address(0));
            _recovering = false;
            emit PositionRecovered(holder, replacement, tokenId, msg.sender);
        }
    }

    /// @notice Lock `holder`'s tokens. The Diamond only (protected mode).
    function lockFor(address holder) external onlyDiamond {
        _lock(holder);
    }

    /// @notice Raise `holder`'s lock delay, up to {MAX_DIAMOND_LOCK_DELAY}.
    ///         The Diamond only. Only ever raises.
    function raiseLockDelay(address holder, uint256 delay) external onlyDiamond {
        if (delay > MAX_DIAMOND_LOCK_DELAY) revert DelayAboveDiamondCap(delay, MAX_DIAMOND_LOCK_DELAY);
        uint256 old = _locks[holder].delay;
        if (delay <= old) revert DelayNotHigher(old, delay);
        _setDelay(holder, old, delay);
    }

    /// @notice Void `holder`'s pending unlock and pending delay lowering. The
    ///         Diamond only, whenever the holder's protected state begins or
    ///         ends, so nothing requested under one posture matures under the
    ///         next. Only ever refuses a change.
    function voidPending(address holder) external onlyDiamond {
        HolderLock storage l = _locks[holder];
        if (l.unlockAt != 0) {
            _setUnlockAt(holder, 0);
            emit HolderUnlockCancelled(holder, msg.sender);
        }
        _dropLowering(holder, msg.sender);
    }

    // ─── Components (the Timelock) ───────────────────────────────────────

    /// @notice Propose replacing a component. Executable after {MIN_COMPONENT_DELAY}
    ///         for the time every waiting change has ({LibChangeLapse}).
    ///         A renderer must be a contract; a transfer check may be 0 (none).
    function proposeComponent(Component kind, address target) external onlyOwner {
        if (kind == Component.Renderer && target == address(0)) revert ZeroAddress();
        // A code-less target would make every read (renderer) or every
        // transfer (check) revert; refuse it at the proposal.
        if (target != address(0) && target.code.length == 0) revert NoCode(target);
        PendingComponent storage p = _pendingComponent[kind];
        if (_waits(p.executableAt, p.epoch)) revert ProposalPending(kind);
        if (_counts(p.executableAt, p.epoch)) _closeWait();
        uint64 at = _at(MIN_COMPONENT_DELAY);
        p.target = target;
        p.executableAt = at;
        p.epoch = _openWait();
        emit ComponentProposed(kind, target, at);
    }

    /// @notice Execute a pending replacement after its delay. Anyone.
    function executeComponent(Component kind) external {
        PendingComponent memory p = _pendingComponent[kind];
        if (p.executableAt == 0) revert NoProposal(kind);
        _requireThisOwner(p.epoch);
        if (block.timestamp < p.executableAt) revert TooEarly(p.executableAt);
        LibChangeLapse.requireOpen(p.executableAt);
        delete _pendingComponent[kind];
        _closeWait();
        if (kind == Component.Renderer) {
            emit ComponentSet(kind, renderer, p.target);
            renderer = p.target;
        } else {
            emit ComponentSet(kind, transferCheck, p.target);
            transferCheck = p.target;
        }
    }

    /// @notice Cancel a pending replacement, a lapsed one included. The
    ///         Timelock or the guardian.
    function cancelComponent(Component kind) external {
        if (msg.sender != owner() && msg.sender != guardian) revert NotOwnerOrGuardian(msg.sender);
        PendingComponent memory p = _pendingComponent[kind];
        if (!_counts(p.executableAt, p.epoch)) revert NoProposal(kind);
        delete _pendingComponent[kind];
        _closeWait();
        emit ComponentProposalCancelled(kind, p.target, msg.sender);
    }

    /// @notice Record the vault beacon every user vault is created through
    ///         (#3526). The Diamond only, once: it calls this from the step
    ///         that records the same beacon in its own storage, which is
    ///         write-once too, so the two records cannot differ and no account
    ///         chooses the address. The beacon must name this contract's
    ///         Diamond.
    function adoptVaultBeacon(address beacon) external {
        if (msg.sender != diamond) revert NotDiamond(msg.sender);
        if (vaultBeacon != address(0)) revert VaultBeaconAlreadySet(vaultBeacon);
        if (beacon.code.length == 0) revert NoCode(beacon);
        if (IPositionVaultBeacon(beacon).diamond() != diamond) revert VaultBeaconNotForDiamond(beacon);
        vaultBeacon = beacon;
        _vaultInitCodeHash = keccak256(abi.encodePacked(type(BeaconProxy).creationCode, abi.encode(beacon, bytes(""))));
        emit VaultBeaconSet(beacon);
    }

    /// @notice Set the guardian. The Timelock only.
    function setGuardian(address newGuardian) external onlyOwner {
        if (newGuardian == address(0)) revert ZeroAddress();
        emit GuardianSet(guardian, newGuardian);
        guardian = newGuardian;
    }

    /// @notice Ownership can never be renounced: an ownerless contract could
    ///         never replace a faulty renderer or transfer check.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    // ─── ERC-721 hooks ───────────────────────────────────────────────────

    /// @dev Every move passes here. A transfer (not a mint) is refused out of
    ///      a locked holder (except a {recover} move), counts one move, and is
    ///      then shown to the transfer check, which may refuse it. Burning has
    ///      no entry.
    function _update(address to, uint256 tokenId, address auth) internal override returns (address from) {
        from = super._update(to, tokenId, auth);
        // #4211 — the holding starts with every arrival (mint, transfer,
        // recovery), so a replacement wallet waits again.
        if (to != address(0)) heldSince[tokenId] = uint64(block.timestamp);
        if (from != address(0)) {
            if (!_recovering) _requireNotHeld(from);
            unchecked {
                ++transferCount[tokenId];
            }
            address check = transferCheck;
            if (check != address(0)) {
                IPositionTransferCheck(check).checkPositionTransfer(auth, from, to, tokenId);
            }
        }
    }

    /// @dev A per-token approval is refused while the holder is held and is
    ///      stamped with the holder's lock count, so a later lock retires it.
    function _approve(address to, uint256 tokenId, address auth, bool emitEvent) internal override {
        if (to != address(0)) {
            address holder = _requireOwned(tokenId);
            _tokenApprovalCount[tokenId] = _lockCountOf(holder, _requireNotHeld(holder));
        }
        super._approve(to, tokenId, auth, emitEvent);
    }

    /// @dev #3721 — an approval over all of a holder's tokens is refused.
    ///      Revoking (approved = false) is a no-op that still succeeds, so a
    ///      wallet's routine "revoke all" clean-up never fails here.
    function _setApprovalForAll(address holder, address operator, bool approved) internal override {
        if (approved) revert OperatorApprovalRefused();
        super._setApprovalForAll(holder, operator, false);
    }

    /// @dev A per-token approval granted before a lock of the holder's tokens
    ///      of either kind, or any approval while the holder is held, is not
    ///      honoured. A read: it answers "none" rather than revert.
    function _getApproved(uint256 tokenId) internal view override returns (address) {
        address approved = super._getApproved(tokenId);
        if (approved == address(0)) return address(0);
        address holder = _ownerOf(tokenId);
        if (_locks[holder].locked) return address(0);
        VaultAnswer memory v = _askVault(holder);
        if (!v.known || v.held || _tokenApprovalCount[tokenId] != _lockCountOf(holder, v)) return address(0);
        return approved;
    }

    // ─── Internals ───────────────────────────────────────────────────────

    modifier onlyDiamond() {
        if (msg.sender != diamond) revert NotDiamond(msg.sender);
        _;
    }

    function _lock(address holder) private {
        HolderLock storage l = _locks[holder];
        // A lock ends what waits, as the count would.
        _setUnlockAt(holder, 0);
        _dropLowering(holder, msg.sender);
        l.locked = true;
        unchecked {
            ++l.epoch;
        }
        emit HolderLocked(holder, msg.sender);
    }

    function _unlock(address holder) private {
        HolderLock storage l = _locks[holder];
        l.locked = false;
        _setUnlockAt(holder, 0);
        emit HolderUnlocked(holder);
    }

    function _dropLowering(address holder, address by) private {
        HolderLock storage l = _locks[holder];
        if (l.lowerAt == 0) return;
        emit LockDelayLowerCancelled(holder, l.lowerDelay, by);
        _setLowering(holder, 0, 0);
    }

    /// @dev THE writer of `unlockAt`: keeps {_pendingUnlocks} in step.
    function _setUnlockAt(address holder, uint64 at) private {
        _locks[holder].unlockAt = at;
        if (at == 0) _pendingUnlocks.remove(holder);
        else _pendingUnlocks.add(holder);
    }

    /// @dev THE writer of a pending lowering: keeps {_pendingDelayChanges}
    ///      in step. `at` 0 clears it.
    function _setLowering(address holder, uint64 newDelay, uint64 at) private {
        HolderLock storage l = _locks[holder];
        l.lowerDelay = newDelay;
        l.lowerAt = at;
        if (at == 0) _pendingDelayChanges.remove(holder);
        else _pendingDelayChanges.add(holder);
    }

    /// @dev A page of `set` from `offset`, at most `limit` long.
    function _page(EnumerableSet.AddressSet storage set, uint256 offset, uint256 limit)
        private
        view
        returns (address[] memory out)
    {
        uint256 n = set.length();
        if (offset >= n) return new address[](0);
        uint256 len = n - offset;
        if (limit < len) len = limit;
        out = new address[](len);
        for (uint256 i; i < out.length; ++i) out[i] = set.at(offset + i);
    }

    /// @dev THE lock-delay bound, applied by every path that sets one.
    function _checkDelay(uint256 delay) private pure {
        if (delay > MAX_LOCK_DELAY) revert DelayTooLong(delay, MAX_LOCK_DELAY);
    }

    function _setDelay(address holder, uint256 old, uint256 delay) private {
        _checkDelay(delay);
        // Any raise drops a pending lowering, so an older lowering can never
        // undo a later raise (protected mode turned on in between).
        if (delay > old) _dropLowering(holder, msg.sender);
        _locks[holder].delay = SafeCast.toUint64(delay);
        emit LockDelaySet(holder, old, delay);
    }

    /// @dev The one place a waiting time becomes a stored timestamp: computed
    ///      at full width and narrowed with a checked cast.
    function _at(uint256 wait) private view returns (uint64) {
        return SafeCast.toUint64(block.timestamp + wait);
    }
}
