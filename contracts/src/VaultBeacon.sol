// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibChangeLapse} from "./libraries/LibChangeLapse.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {OwnerEpoch} from "./governance/OwnerEpoch.sol";
import {IBeacon} from "@openzeppelin/contracts/proxy/beacon/IBeacon.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {BeaconProxy} from "@openzeppelin/contracts/proxy/beacon/BeaconProxy.sol";

/// @dev The one Diamond read the beacon makes: whether the protocol is paused.
///      A faulty facet can only set it to paused, which lets the guardian move
///      vaults to code that is already registered, and nothing more.
interface IDiamondPauseView {
    function paused() external view returns (bool);
}

/// @dev What every registered vault implementation must answer.
interface IVaultCode {
    /// @notice The storage-layout identity of the vault family.
    function vaultLayoutId() external view returns (bytes32);
    /// @notice The vault's own part of the withdrawal limit, zero when that
    ///         code has none (`VaipakamVaultImplementation.LIMIT`).
    function LIMIT() external view returns (address);
}

/// @dev What the limit part of a registered vault implementation must answer.
interface IVaultLimitCode {
    /// @notice The record of paused time its waiting withdrawals are dated by.
    function PAUSES() external view returns (address);
}

/// @dev What every vault (a proxy running a registered implementation) answers.
interface IVaultOwnerRecord {
    /// @notice The owner wallet the vault recorded at creation.
    function vaultOwner() external view returns (address);
    /// @notice The vault's protection posture (VaipakamVaultImplementation.protectionState).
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
    /// @notice The vault's protection epoch: it rises at every lock,
    ///         replacement, switch-off and clawback, and never falls.
    function protectionEpoch() external view returns (uint64);
}

/**
 * @title  VaultBeacon
 * @author Vaipakam Developer Team
 * @notice The one place that decides which code every user vault runs (#3204,
 *         `docs/DesignsAndPlans/VaultCentralImplementationDesign.md`). Each
 *         vault is an OpenZeppelin `BeaconProxy` pointing here; on every call
 *         the proxy asks {implementation}, and the answer is given for the
 *         CALLING vault by {resolvedVersionOf}: its pinned version while that
 *         version is live, a security patch named for it once it is revoked,
 *         otherwise the current version.
 *
 * @dev    Why a separate contract and not the Diamond: every facet runs in the
 *         Diamond's storage, so a faulty facet could overwrite a pointer kept
 *         there and every vault would run its code. No facet's storage write
 *         reaches this contract. The Diamond's only entries here are the pin
 *         requests (each carrying the vault owner's signature, verified here),
 *         a cancel (which can only refuse a change), and a capped raise of a
 *         vault's pin delay.
 *
 *         Rules this contract holds by itself, whatever its owner's own
 *         configuration says:
 *         - It is not upgradeable. A different rule set is a new deploy.
 *         - Setting the current version and revoking one are two steps, a
 *           proposal and an execution no sooner than {MIN_CODE_DELAY} later.
 *         - The guardian (the Pauser Safe) may cancel a pending proposal and,
 *           only while the Diamond reports paused, revoke a version onto code
 *           already registered. It can never register or propose code.
 *         - No version becomes current until {MIN_CODE_DELAY} after it was
 *           registered, on every path, the guardian's emergency revoke
 *           included (#3436). So new code is always visible in the registry
 *           for longer than any protected payout delay before any unpinned
 *           vault runs it; the guardian's speed only applies to code that has
 *           already been visible that long.
 *           The constructor's first version is the one exception: a fresh
 *           deploy has no vault yet, and the factory needs code to point at.
 *         - A change of owner voids the pending code proposal ({OwnerEpoch}).
 *           What a vault's own owner asked for (a pin) is theirs and stays.
 *         - Revocation is final. One resolution rule: a vault runs its pinned
 *           version while it is live; a revoked pin follows the security
 *           patches named for it (each a security version that patches the
 *           one before it, at most {MAX_SUCCESSOR_HOPS} steps) to a live one;
 *           otherwise the vault runs the current version. A feature version
 *           never overrides a pin (owner decision 2026-11-09, #3428).
 *         - The guardian's emergency revoke may only name, as the successor,
 *           a security version that patches the version it revokes, and that
 *           version has been registered {MIN_CODE_DELAY} or more (#3536).
 *         - A pin change (pin, re-pin, unpin) waits the vault's own pin delay,
 *           held here, so a facet holding a valid owner signature can neither
 *           execute it early nor after a cancel.
 *         - A pin, a removal of one and any change of the pin delay are
 *           neither asked nor applied while the vault is locked or in a new
 *           owner's cool-down ({_requireVaultOpen}, asked of the vault). Only
 *           a cancel stays open. {implementation} asks the vault nothing, so
 *           no answer of a vault can stop it running.
 *         - A version is the code it was registered with: its code hash is
 *           recorded and compared again wherever the version is about to run.
 *
 *         Every signature is checked against the owner wallet the vault names
 *         now, the first or a replacement.
 */
contract VaultBeacon is IBeacon, OwnerEpoch, EIP712 {
    // ─── Constants ───────────────────────────────────────────────────────

    /// @notice The minimum wait between proposing and executing a change to
    ///         the current version, or a revoke. A constant, so no later
    ///         configuration (of this contract or of the Timelock) can shorten
    ///         the window in which owners see a change coming and pin.
    /// @dev    RULE (owner decision 2026-11-09, #3421): this must always be
    ///         LONGER than the longest payout delay a protected account may
    ///         choose (`LibProtectedAccount.MAX_DELAY`, 5 days). New vault code
    ///         can move a vault's assets, so a change that executed sooner than
    ///         an owner's own delay would reach the vault before that delay
    ///         could protect it; at 7 days every proposed change is visible for
    ///         longer than any protected delay, so an owner who is alerted
    ///         always has time to pin. If the protected-delay range ever grows,
    ///         this constant must grow with it, which is a new beacon (this
    ///         contract is not upgradeable). `VaultBeaconTest` pins the rule.
    uint256 public constant MIN_CODE_DELAY = 7 days;

    /// @notice The highest pin delay the Diamond can set without the owner's
    ///         signature. Strictly below {MIN_CODE_DELAY}, so a pin requested
    ///         as soon as a code change is proposed can always execute before
    ///         that change does, whatever a faulty Diamond raised it to.
    uint256 public constant MAX_DIAMOND_PIN_DELAY = 2 days;

    /// @notice The longest pin delay any path may set, the owner's own
    ///         signature included. Bounds every stored waiting time, so no
    ///         delay can overflow the time it is added to.
    uint256 public constant MAX_PIN_DELAY = 30 days;

    /// @notice The most security patches a revoked pin is followed through.
    ///         Past it the vault runs the current version. Bounds the walk
    ///         every vault call makes. No revoke is refused for the length of
    ///         a chain, so an old pin never keeps a version in use;
    ///         {patchesInto} is what an operator reads before one.
    uint256 public constant MAX_SUCCESSOR_HOPS = 32;

    /// @notice The layout identity every registered implementation must report.
    bytes32 public constant VAULT_LAYOUT_ID = keccak256("vaipakam.vault.layout.v1");

    bytes32 private constant PIN_CHANGE_TYPEHASH =
        keccak256("PinChange(address vault,uint256 target,uint256 nonce,uint64 expiry)");
    bytes32 private constant CANCEL_PIN_TYPEHASH =
        keccak256("CancelPin(address vault,uint256 nonce,uint64 expiry)");
    bytes32 private constant PIN_DELAY_TYPEHASH =
        keccak256("PinDelay(address vault,uint256 delay,uint256 nonce,uint64 expiry)");

    // ─── Types ───────────────────────────────────────────────────────────

    enum VersionStatus { None, Registered, Revoked }
    /// @dev A feature version adds or changes behaviour and reaches a vault
    ///      only as the current version of an unpinned vault, or by its owner's
    ///      pin. A security version patches one named version and also reaches
    ///      the vaults pinned to it once that version is revoked onto it.
    enum VersionClass { Feature, Security }
    enum ProposalKind { None, CurrentVersion, Revoke }

    /// @dev `registeredAt` is when the version entered the registry. A
    ///      version may become current, or be named as a successor, only
    ///      {MIN_CODE_DELAY} after it, on every path (#3436 invariant 1).
    ///      `class_`, `patches` and `reviewNote` are fixed at registration
    ///      (#3428): a security version names the version it patches and the
    ///      hash of its review note. `successor` is set when the version is
    ///      revoked onto one (0 = none named). `codeHash` is the hash of the
    ///      implementation's code at registration.
    struct Version {
        address implementation;
        VersionStatus status;
        uint64 registeredAt;
        VersionClass class_;
        uint64 patches;
        uint64 successor;
        bytes32 reviewNote;
        bytes32 codeHash;
    }

    struct Proposal {
        ProposalKind kind;
        uint64 id;
        uint64 successorId;
        uint64 executableAt;
        /// @dev The {ownerEpoch} it was asked in.
        uint64 epoch;
    }

    /// @dev A requested pin change. `target` 0 means unpin; `executableAt` 0
    ///      means nothing is pending; `epoch` is the vault's protection epoch
    ///      it was asked in ({_sameEpoch}).
    struct PendingPin {
        uint64 target;
        uint64 executableAt;
        uint64 epoch;
    }

    /// @dev A requested lowering of a vault's pin delay.
    struct PendingDelay {
        uint64 delay;
        uint64 executableAt;
        uint64 epoch;
    }

    // ─── Storage ─────────────────────────────────────────────────────────

    /// @notice The Diamond: the only caller of the pin request entries, and
    ///         the source of the paused flag.
    address public immutable diamond;
    /// @notice The Pauser Safe: may cancel proposals and, while paused, revoke.
    address public guardian;

    mapping(uint256 => Version) private _versions;
    /// @notice The highest version id. Ids start at 1.
    uint256 public versionCount;
    /// @notice The version every unpinned vault runs.
    uint256 public currentVersionId;
    /// @dev The single waiting code proposal ({pendingProposal}).
    Proposal private _proposal;

    /// @notice The version a vault's owner pinned (0 = not pinned).
    mapping(address => uint256) public pinnedVersion;
    /// @dev The pin delay last set for a vault; {pinDelay} is what counts.
    mapping(address => uint256) private _pinDelay;
    /// @dev The owner wallet that set a delay above {MAX_DIAMOND_PIN_DELAY};
    ///      0 for any other.
    mapping(address => address) private _pinDelaySetBy;
    mapping(address => PendingPin) private _pendingPin;
    mapping(address => PendingDelay) private _pendingDelay;
    /// @notice Per-vault nonce for every owner-signed change; each use consumes one.
    mapping(address => uint256) public nonces;

    // ─── Events ──────────────────────────────────────────────────────────

    /// @dev `patches` and `reviewNote` are 0 for a feature version. `codeHash`
    ///      is the hash of the code registered.
    event VaultVersionRegistered(
        uint256 indexed id,
        address indexed implementation,
        VersionClass class_,
        uint256 patches,
        bytes32 reviewNote,
        bytes32 codeHash
    );
    event CurrentVaultVersionProposed(
        uint256 indexed id, uint256 executableAt, VersionClass class_, uint256 patches, bytes32 reviewNote
    );
    event CurrentVaultVersionSet(uint256 indexed oldId, uint256 indexed newId);
    /// @dev The successor's class, the version it patches and its review note
    ///      are carried so a vault owner sees what their pinned vault would run.
    event VaultRevokeProposed(
        uint256 indexed id,
        uint256 indexed successorId,
        uint256 executableAt,
        VersionClass successorClass,
        uint256 successorPatches,
        bytes32 successorReviewNote
    );
    /// @dev `by` is this contract for a proposal that had lapsed.
    event VaultCodeProposalCancelled(uint8 indexed kind, uint256 indexed id, address indexed by);
    event VaultVersionRevoked(uint256 indexed id, uint256 indexed successorId, bool byGuardian);
    event VaultPinRequested(address indexed vault, uint256 indexed target, uint256 executableAt);
    event VaultVersionPinned(address indexed vault, uint256 indexed id);
    event VaultVersionUnpinned(address indexed vault);
    event VaultPinCancelled(address indexed vault, uint256 indexed target, address indexed by);
    event VaultPinDelaySet(address indexed vault, uint256 oldDelay, uint256 newDelay);
    event VaultPinDelayLowerRequested(address indexed vault, uint256 newDelay, uint256 executableAt);
    event VaultPinDelayLowerCancelled(address indexed vault, uint256 newDelay, address indexed by);
    event GuardianSet(address indexed oldGuardian, address indexed newGuardian);
    /// @notice #3973 (VLT-183) — `vault`'s owner voided pin signature nonce `nonce`.
    event PinNonceVoided(address indexed vault, uint256 nonce);

    // ─── Errors ──────────────────────────────────────────────────────────

    error ZeroAddress();
    error NotGuardian(address caller);
    error NotOwnerOrGuardian(address caller);
    error NotDiamond(address caller);
    error NoCode(address implementation);
    error NotAVaultImplementation(address implementation);
    error AlreadyRegistered(address implementation);
    /// @notice `implementation` dates waiting withdrawals by another pause
    ///         record (`found`) than the code registered before it (`kept`).
    error PauseRecordChanged(address implementation, address kept, address found);
    error VersionNotLive(uint256 id);
    error ProposalPending();
    error NoProposal();
    error TooEarly(uint256 executableAt);
    error BadSuccessor(uint256 id, uint256 successorId);
    error NotPaused();
    error PinChangePending(address vault);
    error NoPinChange(address vault);
    error InvalidSignature(address vault, address signer);
    error DelayNotHigher(uint256 current, uint256 requested);
    error DelayAboveDiamondCap(uint256 requested, uint256 cap);
    error NoDelayChange(address vault);
    error RenounceDisabled();
    error DelayTooLong(uint256 requested, uint256 max);
    error VersionTooNew(uint256 id, uint256 usableAt);
    /// @notice #3973 (PLT-112) — a pin signature past its expiry, or with none (zero).
    error SignatureExpired(uint64 expiry);
    /// @notice Only the vault's own owner voids its pin signatures.
    error NotVaultOwner(address vault, address caller);
    error NoReviewNote();
    /// @notice `vault` is locked: its pin and its pin delay stay as they are.
    error VaultIsLocked(address vault);
    /// @notice `vault` has a new owner whose cool-down ends at `until`: its pin
    ///         and its pin delay stay as they are until then.
    error VaultCoolingDown(address vault, uint256 until);
    /// @notice `implementation` is a wallet that delegates to code, not code.
    error DelegatedWallet(address implementation);
    /// @notice Version `id` no longer has the code it was registered with.
    error VersionCodeChanged(uint256 id, bytes32 registered, bytes32 found);
    error NotASecurityPatch(uint256 id, uint256 successorId);

    // ─── Construction ────────────────────────────────────────────────────

    /// @notice #3393 — the init-code hash of every vault proxy this beacon
    ///         serves: a BeaconProxy pointing here, constructed with no call
    ///         data (the factory initializes it in the same transaction). With
    ///         the Diamond as deployer and the creation owner as salt, a
    ///         vault's address is a function of its creation owner alone, so a
    ///         vault can tell a genuine vault from a look-alike by address.
    bytes32 public immutable PROXY_INIT_CODE_HASH;

    /// @param owner_    The Timelock.
    /// @param diamond_  The Diamond.
    /// @param guardian_ The Pauser Safe.
    /// @param firstImplementation The first vault implementation; registered
    ///        as version 1 and made current at once (a fresh deploy has no
    ///        vault to protect yet, and the factory needs code to point at).
    constructor(address owner_, address diamond_, address guardian_, address firstImplementation)
        Ownable(owner_)
        EIP712("Vaipakam VaultBeacon", "1")
    {
        if (diamond_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        diamond = diamond_;
        guardian = guardian_;
        PROXY_INIT_CODE_HASH =
            keccak256(abi.encodePacked(type(BeaconProxy).creationCode, abi.encode(address(this), bytes(""))));
        emit GuardianSet(address(0), guardian_);
        uint256 id = _register(firstImplementation, VersionClass.Feature, 0, bytes32(0));
        currentVersionId = id;
        emit CurrentVaultVersionSet(0, id);
    }

    // ─── Resolution ──────────────────────────────────────────────────────

    /// @inheritdoc IBeacon
    /// @dev Answered for `msg.sender`, the calling vault proxy, by
    ///      {resolvedVersionOf}. Any other caller gets the current version.
    function implementation() external view returns (address) {
        return _versions[resolvedVersionOf(msg.sender)].implementation;
    }

    /// @notice The version `vault` runs now: its pinned version while live; a
    ///         revoked pin follows its named security patches to a live one
    ///         (at most {MAX_SUCCESSOR_HOPS}); otherwise the current version.
    /// @dev    A successor is followed only while it is a security version
    ///         that patches the version before it, so a feature version never
    ///         overrides a pin. A patch is registered after the version it
    ///         patches, so the walk only moves to higher ids and cannot loop.
    function resolvedVersionOf(address vault) public view returns (uint256) {
        uint256 v = _pinRuns(pinnedVersion[vault]);
        return v == 0 ? currentVersionId : v;
    }

    /// @dev The version a pin to `v` runs: `v` while live, else the live patch
    ///      its revokes lead to. 0 when there is none, or no pin.
    function _pinRuns(uint256 v) private view returns (uint256) {
        for (uint256 hops; v != 0 && hops <= MAX_SUCCESSOR_HOPS; ++hops) {
            Version storage x = _versions[v];
            if (x.status == VersionStatus.Registered) return v;
            uint256 next = x.successor;
            if (next == 0 || !_isPatchOf(next, v)) break;
            v = next;
        }
        return 0;
    }

    /// @notice The most patches a pin is followed through to reach version
    ///         `id` now. Revoking `id` onto its own patch makes it one more;
    ///         above {MAX_SUCCESSOR_HOPS} the pins furthest back run the
    ///         current version instead.
    /// @dev    A version patches at most one other, so the chain is walked back
    ///         through the versions revoked onto it.
    function patchesInto(uint256 id) external view returns (uint256 hops) {
        while (_versions[id].class_ == VersionClass.Security) {
            uint256 before = _versions[id].patches;
            if (_versions[before].successor != id) break;
            ++hops;
            id = before;
        }
    }

    /// @notice A version's implementation and status.
    function versionOf(uint256 id) external view returns (address implementation_, VersionStatus status) {
        Version storage v = _versions[id];
        return (v.implementation, v.status);
    }

    /// @notice A version's class and lineage: whether it is a security
    ///         version, the version it patches, the hash of its review note,
    ///         the successor it was revoked onto, and when it was registered.
    function versionLineage(uint256 id)
        external
        view
        returns (VersionClass class_, uint256 patches, bytes32 reviewNote, uint256 successor, uint256 registeredAt)
    {
        Version storage v = _versions[id];
        return (v.class_, v.patches, v.reviewNote, v.successor, v.registeredAt);
    }

    /// @notice The hash of the code version `id` was registered with (0 = no
    ///         such version).
    function versionCodeHash(uint256 id) external view returns (bytes32) {
        return _versions[id].codeHash;
    }

    /// @notice The code proposal waiting now (`kind` None = none). One that
    ///         lapsed, or that an earlier owner asked for, reads as none: it
    ///         will never apply.
    function pendingProposal()
        external
        view
        returns (ProposalKind kind, uint64 id, uint64 successorId, uint64 executableAt)
    {
        Proposal memory p = _proposal;
        if (!_waits(p.executableAt, p.epoch)) return (ProposalKind.None, 0, 0, 0);
        return (p.kind, p.id, p.successorId, p.executableAt);
    }

    /// @notice The last moment the waiting proposal may be applied (0 = none waits).
    function proposalLapsesAt() external view returns (uint256) {
        Proposal memory p = _proposal;
        return _waits(p.executableAt, p.epoch) ? LibChangeLapse.lapsesAt(p.executableAt) : 0;
    }

    /// @notice How long a pin change on `vault` waits. A delay above
    ///         {MAX_DIAMOND_PIN_DELAY} is its owner's own choice and counts
    ///         only while that wallet is the vault's owner; for a later owner
    ///         the delay is {MAX_DIAMOND_PIN_DELAY} until it sets its own.
    function pinDelay(address vault) public view returns (uint256) {
        uint256 delay = _pinDelay[vault];
        if (delay <= MAX_DIAMOND_PIN_DELAY) return delay;
        return IVaultOwnerRecord(vault).vaultOwner() == _pinDelaySetBy[vault] ? delay : MAX_DIAMOND_PIN_DELAY;
    }

    /// @notice The earliest time version `id` may become current (0 = no such version).
    function versionUsableAt(uint256 id) external view returns (uint256) {
        uint64 at = _versions[id].registeredAt;
        return at == 0 ? 0 : uint256(at) + MIN_CODE_DELAY;
    }

    /// @notice A vault's pending pin change (`executableAt` 0 = none; `target` 0 = unpin).
    ///         A change that lapsed ({_lapsed}) reads as none: it will never
    ///         apply (VLT-231, VLT-233), so there is nothing to cancel.
    function pendingPinOf(address vault) external view returns (uint256 target, uint256 executableAt) {
        PendingPin memory p = _pendingPin[vault];
        if (_lapsed(vault, p)) return (0, 0);
        return (p.target, p.executableAt);
    }

    /// @notice A vault's pending pin-delay lowering (`executableAt` 0 = none).
    ///         One asked before a lock or a replacement reads as none.
    function pendingPinDelayOf(address vault) external view returns (uint256 delay, uint256 executableAt) {
        PendingDelay memory p = _pendingDelay[vault];
        if (!_loweringWaits(vault, p)) return (0, 0);
        return (p.delay, p.executableAt);
    }

    // ─── Version registry (the Timelock) ─────────────────────────────────

    /// @notice Register a new vault implementation. It runs nowhere until a
    ///         proposal makes it current or an owner pins it.
    /// @dev    The implementation must report {VAULT_LAYOUT_ID}, so a contract
    ///         that is not a vault cannot be registered by mistake. That its
    ///         initializers are disabled cannot be read on-chain; the deploy
    ///         script and a test check it.
    function registerVersion(address impl) external onlyOwner returns (uint256 id) {
        id = _register(impl, VersionClass.Feature, 0, bytes32(0));
    }

    /// @notice Register a security version: a patch of the live version
    ///         `patches`, with the hash of its audit or review note. When
    ///         `patches` is revoked onto it, the vaults pinned to `patches`
    ///         run it and keep the feature set their owner chose. Like every
    ///         version it may be named as a successor, by the Timelock or by
    ///         the guardian's emergency revoke, only {MIN_CODE_DELAY} after
    ///         this registration (#3536).
    function registerSecurityVersion(address impl, uint256 patches, bytes32 reviewNote)
        external
        onlyOwner
        returns (uint256 id)
    {
        _requireLive(patches);
        if (reviewNote == bytes32(0)) revert NoReviewNote();
        id = _register(impl, VersionClass.Security, patches, reviewNote);
    }

    /// @notice Propose making `id` the current version.
    function proposeCurrentVersion(uint256 id) external onlyOwner {
        _requireLive(id);
        _openProposal(ProposalKind.CurrentVersion, id, 0);
        Version storage v = _versions[id];
        emit CurrentVaultVersionProposed(id, _proposal.executableAt, v.class_, v.patches, v.reviewNote);
    }

    /// @notice Execute the pending current-version proposal, after its delay
    ///         and before it lapses ({LibChangeLapse}). Anyone.
    function executeCurrentVersion() external {
        Proposal memory p = _takeProposal(ProposalKind.CurrentVersion);
        _requireLive(p.id);
        _requireSeasoned(p.id);
        _requireSameCode(p.id);
        uint256 old = currentVersionId;
        currentVersionId = p.id;
        emit CurrentVaultVersionSet(old, p.id);
    }

    /// @notice Propose revoking `id`. Revoking the current version needs a
    ///         live `successorId`, which becomes current in the same step.
    ///         Revoking any other version may name a security version that
    ///         patches it, which the vaults pinned to `id` then run; with
    ///         `successorId` 0 they run the current version.
    function proposeRevoke(uint256 id, uint256 successorId) external onlyOwner {
        _checkRevoke(id, successorId);
        _openProposal(ProposalKind.Revoke, id, successorId);
        Version storage v = _versions[successorId];
        emit VaultRevokeProposed(id, successorId, _proposal.executableAt, v.class_, v.patches, v.reviewNote);
    }

    /// @notice Execute the pending revoke, after its delay and before
    ///         it lapses ({LibChangeLapse}). Anyone.
    function executeRevoke() external {
        Proposal memory p = _takeProposal(ProposalKind.Revoke);
        _revoke(p.id, p.successorId, false);
    }

    /// @notice Cancel the pending proposal. The Timelock or the guardian.
    function cancelProposal() external {
        if (msg.sender != owner() && msg.sender != guardian) revert NotOwnerOrGuardian(msg.sender);
        Proposal memory p = _proposal;
        if (!_counts(p.executableAt, p.epoch)) revert NoProposal();
        _endProposal(p);
    }

    /// @notice The emergency path: revoke `id` at once, only while the Diamond
    ///         is paused, and only onto a security version that patches `id`
    ///         and has been registered {MIN_CODE_DELAY} or more (#3536). The
    ///         guardian can never move a vault onto a feature version, nor
    ///         onto code that has not been visible for the full code delay.
    function guardianRevokeVersion(uint256 id, uint256 successorId) external {
        if (msg.sender != guardian) revert NotGuardian(msg.sender);
        if (!IDiamondPauseView(diamond).paused()) revert NotPaused();
        if (!_isPatchOf(successorId, id)) revert NotASecurityPatch(id, successorId);
        _revoke(id, successorId, true);
        _endProposalNaming(id, successorId);
    }

    /// @dev VLT-224: the waiting proposal ends with the guardian's revoke when
    ///      it could never apply afterwards: it names the revoked version (as
    ///      its subject or its successor), it waits to make current the version
    ///      the revoke made current, or it waits to revoke that version naming
    ///      none to follow it. Left in place it would hold the one proposal
    ///      slot until it lapsed or someone cancelled it.
    function _endProposalNaming(uint256 id, uint256 successorId) private {
        Proposal memory p = _proposal;
        if (!_counts(p.executableAt, p.epoch)) return;
        bool names = p.id == id || p.successorId == id;
        if (!names && p.id == successorId) {
            names = p.kind == ProposalKind.CurrentVersion
                || (p.successorId == 0 && currentVersionId == successorId);
        }
        if (!names) return;
        _endProposal(p);
    }

    /// @dev End the pending proposal `p` unapplied.
    function _endProposal(Proposal memory p) private {
        delete _proposal;
        _closeWait();
        emit VaultCodeProposalCancelled(uint8(p.kind), p.id, msg.sender);
    }

    /// @notice Ownership can never be renounced: an ownerless beacon could
    ///         never register or revoke a version again, freezing every
    ///         vault's code. Ownership moves only by the two-step transfer.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    /// @notice Set the guardian. The Timelock only.
    function setGuardian(address newGuardian) external onlyOwner {
        if (newGuardian == address(0)) revert ZeroAddress();
        emit GuardianSet(guardian, newGuardian);
        guardian = newGuardian;
    }

    // ─── Pins (the owner's choice, held here) ────────────────────────────

    /// @notice Request pinning `vault` to version `id`, with its owner's
    ///         signature over (vault, id, nonce, expiry), submitted no later
    ///         than `expiry` (#3973). The Diamond only. A version
    ///         registered less than {MIN_CODE_DELAY} ago is refused with
    ///         `VersionTooNew(id, usableAt)`, the time from which it can be
    ///         pinned (#3983), so a pin can never run code that was not
    ///         visible in the registry for the full wait.
    function requestPin(address vault, uint256 id, uint64 expiry, bytes calldata signature) external onlyDiamond {
        _requireLive(id);
        // Version 1 is the code a fresh deployment starts with, current from
        // the deploy before any vault exists: the one exception to the wait.
        if (id != 1) _requireSeasoned(id);
        _requireSameCode(id);
        _requestPinChange(vault, id, expiry, signature);
    }

    /// @notice Request unpinning `vault`, with its owner's signature over
    ///         (vault, 0, nonce, expiry). The Diamond only.
    function requestUnpin(address vault, uint64 expiry, bytes calldata signature) external onlyDiamond {
        _requestPinChange(vault, 0, expiry, signature);
    }

    /// @notice Apply a requested pin change once its delay has passed. Anyone;
    ///         refused while the vault is locked or cooling down.
    function executePin(address vault) external {
        PendingPin memory p = _pendingPin[vault];
        if (p.executableAt == 0) revert NoPinChange(vault);
        if (block.timestamp < p.executableAt) revert TooEarly(p.executableAt);
        delete _pendingPin[vault];
        // A request that lapsed while it waited changes nothing, and cannot
        // hold the vault's pin slot forever.
        if (_lapsed(vault, p)) {
            emit VaultPinCancelled(vault, p.target, address(this));
            return;
        }
        _requireVaultOpen(vault);
        // The wait and the code are checked again at the apply (VLT-231).
        if (p.target != 0) {
            if (p.target != 1) _requireSeasoned(p.target);
            _requireSameCode(p.target);
        }
        _applyPin(vault, p.target);
    }

    /// @notice Cancel everything waiting for `vault`: a requested pin change,
    ///         a requested lowering of its pin delay, or both. The Diamond (its
    ///         protected-mode cancel path; `expiry` and `signature` are then
    ///         ignored), or anyone carrying the owner's signature over (vault,
    ///         nonce, expiry) before `expiry`. Cancelling only ever refuses a
    ///         change, so it stays open for a locked vault too.
    function cancelPin(address vault, uint64 expiry, bytes calldata signature) external {
        PendingPin memory p = _pendingPin[vault];
        bool pinWaits = p.executableAt != 0 && !_lapsed(vault, p);
        bool loweringWaits = _loweringWaits(vault, _pendingDelay[vault]);
        if (!pinWaits && !loweringWaits) revert NoPinChange(vault);
        if (msg.sender != diamond) {
            _consumeSignature(
                vault, keccak256(abi.encode(CANCEL_PIN_TYPEHASH, vault, nonces[vault], expiry)), expiry, signature
            );
        }
        if (pinWaits) {
            delete _pendingPin[vault];
            emit VaultPinCancelled(vault, p.target, msg.sender);
        }
        if (loweringWaits) _dropLowering(vault, msg.sender);
    }

    /// @notice Void every change pending for `vault`: a pin change and a
    ///         pin-delay lowering. The Diamond only, whenever the vault's
    ///         protected state begins or ends (switching protection on, a lock,
    ///         a primary replacement, a switch-off), so no change requested
    ///         under one posture can mature under the next. A change asked
    ///         before a lock or a replacement never applies even without this
    ///         call ({_sameEpoch}). Cancelling only ever refuses a change; it
    ///         moves nothing.
    function voidPending(address vault) external onlyDiamond {
        PendingPin memory p = _pendingPin[vault];
        if (p.executableAt != 0) {
            delete _pendingPin[vault];
            emit VaultPinCancelled(vault, p.target, msg.sender);
        }
        _dropLowering(vault, msg.sender);
    }

    /// @notice Raise `vault`'s pin delay without the owner's signature, up to
    ///         {MAX_DIAMOND_PIN_DELAY}. The Diamond only (turning protected
    ///         mode on). Only ever raises, and stays open for a locked vault.
    function raisePinDelay(address vault, uint256 delay) external onlyDiamond {
        if (delay > MAX_DIAMOND_PIN_DELAY) revert DelayAboveDiamondCap(delay, MAX_DIAMOND_PIN_DELAY);
        _checkDelay(delay);
        uint256 old = pinDelay(vault);
        if (delay <= old) revert DelayNotHigher(old, delay);
        _setDelay(vault, old, delay);
    }

    /// @notice Change `vault`'s pin delay with its owner's signature over
    ///         (vault, delay, nonce, expiry). Anyone may submit it before
    ///         `expiry`. A raise takes effect at once, up to {MAX_PIN_DELAY}; a
    ///         lowering waits the current delay and is then applied by
    ///         {executePinDelay}. Either ends a lowering that waited, by event.
    ///         Refused while the vault is locked or cooling down.
    function setPinDelay(address vault, uint256 delay, uint64 expiry, bytes calldata signature) external {
        _checkDelay(delay);
        _consumeSignature(
            vault, keccak256(abi.encode(PIN_DELAY_TYPEHASH, vault, delay, nonces[vault], expiry)), expiry, signature
        );
        _requireVaultOpen(vault);
        _dropLowering(vault, _loweringWaits(vault, _pendingDelay[vault]) ? msg.sender : address(this));
        uint256 old = pinDelay(vault);
        if (delay >= old) {
            if (delay != old) _setDelay(vault, old, delay);
            return;
        }
        uint64 at = _at(old);
        _pendingDelay[vault] = PendingDelay({
            delay: SafeCast.toUint64(delay),
            executableAt: at,
            epoch: IVaultOwnerRecord(vault).protectionEpoch()
        });
        emit VaultPinDelayLowerRequested(vault, delay, at);
    }

    /// @notice Apply a requested lowering once the delay that held it has
    ///         passed. Anyone; refused while the vault is locked or cooling
    ///         down. One asked before a lock or a replacement lowers nothing
    ///         and is cleared here.
    function executePinDelay(address vault) external {
        PendingDelay memory p = _pendingDelay[vault];
        if (p.executableAt == 0) revert NoDelayChange(vault);
        if (block.timestamp < p.executableAt) revert TooEarly(p.executableAt);
        if (!_loweringWaits(vault, p)) {
            _dropLowering(vault, address(this));
            return;
        }
        _requireVaultOpen(vault);
        delete _pendingDelay[vault];
        _setDelay(vault, pinDelay(vault), p.delay);
    }

    /// @notice The EIP-712 digest an owner signs to pin (`target` = id) or
    ///         unpin (`target` = 0), usable until `expiry`.
    function pinChangeDigest(address vault, uint256 target, uint64 expiry) external view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(PIN_CHANGE_TYPEHASH, vault, target, nonces[vault], expiry)));
    }

    /// @notice The EIP-712 digest an owner signs to cancel a pending pin
    ///         change, usable until `expiry`.
    function cancelPinDigest(address vault, uint64 expiry) external view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(CANCEL_PIN_TYPEHASH, vault, nonces[vault], expiry)));
    }

    /// @notice The EIP-712 digest an owner signs to set the pin delay,
    ///         usable until `expiry`.
    function pinDelayDigest(address vault, uint256 delay, uint64 expiry) external view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(PIN_DELAY_TYPEHASH, vault, delay, nonces[vault], expiry)));
    }

    /// @notice #3973 (VLT-183) — the vault's own owner voids every unused pin
    ///         signature it gave out, by moving the vault's nonce on by one.
    ///         A direct call; open while the platform is paused (the beacon
    ///         reads no pause for it). It only ever refuses a change.
    function voidPinNonce(address vault) external {
        address owner = IVaultOwnerRecord(vault).vaultOwner();
        if (owner == address(0) || msg.sender != owner) revert NotVaultOwner(vault, msg.sender);
        uint256 voided = nonces[vault];
        unchecked {
            nonces[vault] = voided + 1;
        }
        emit PinNonceVoided(vault, voided);
    }

    // ─── Internals ───────────────────────────────────────────────────────

    modifier onlyDiamond() {
        if (msg.sender != diamond) revert NotDiamond(msg.sender);
        _;
    }

    function _register(address impl, VersionClass class_, uint256 patches, bytes32 reviewNote)
        private
        returns (uint256 id)
    {
        uint256 size = impl.code.length;
        if (size == 0) revert NoCode(impl);
        // A wallet that delegates to code answers as that code does and can
        // change it at any time (EIP-7702: 23 bytes, 0xef0100 and an address).
        if (size == 23 && bytes3(impl.code) == 0xef0100) revert DelegatedWallet(impl);
        bytes32 layoutId;
        try IVaultCode(impl).vaultLayoutId() returns (bytes32 l) {
            layoutId = l;
        } catch {
            revert NotAVaultImplementation(impl);
        }
        if (layoutId != VAULT_LAYOUT_ID) revert NotAVaultImplementation(impl);
        uint256 n = versionCount;
        for (uint256 i = 1; i <= n; ++i) {
            if (_versions[i].implementation == impl) revert AlreadyRegistered(impl);
        }
        if (n != 0) _requireSamePauseRecord(impl, _versions[n].implementation);
        id = n + 1;
        versionCount = id;
        _versions[id] = Version({
            implementation: impl,
            status: VersionStatus.Registered,
            registeredAt: SafeCast.toUint64(block.timestamp),
            class_: class_,
            patches: SafeCast.toUint64(patches),
            successor: 0,
            reviewNote: reviewNote,
            codeHash: impl.codehash
        });
        emit VaultVersionRegistered(id, impl, class_, patches, reviewNote, impl.codehash);
    }

    /// @dev A withdrawal waiting in a vault keeps the paused time its pause
    ///      record showed when it was asked, and its dates are counted from
    ///      that figure. Under code naming another record those dates would
    ///      mean something else, so a change of vault code never changes the
    ///      record (VLT-704): each version is held to the one before it, and
    ///      so all of them to the first.
    function _requireSamePauseRecord(address impl, address before) private view {
        address kept = _pauseRecordOf(before);
        address found = _pauseRecordOf(impl);
        if (found != kept) revert PauseRecordChanged(impl, kept, found);
    }

    /// @dev The pause record vault code `impl` counts by; zero when that code
    ///      has no part of the limit.
    function _pauseRecordOf(address impl) private view returns (address) {
        address limit = IVaultCode(impl).LIMIT();
        return limit == address(0) ? address(0) : IVaultLimitCode(limit).PAUSES();
    }

    /// @dev Whether something asked in `epoch` was asked under the posture
    ///      `vault` has now. A lock, a replacement, a switch-off and a clawback
    ///      each start a new epoch, so what waited before one never resumes,
    ///      an unlock included, whether or not the platform's own void ran.
    function _sameEpoch(address vault, uint64 epoch) private view returns (bool) {
        return IVaultOwnerRecord(vault).protectionEpoch() == epoch;
    }

    /// @dev Whether `d` is a lowering of `vault`'s pin delay that may still apply.
    function _loweringWaits(address vault, PendingDelay memory d) private view returns (bool) {
        return d.executableAt != 0 && _sameEpoch(vault, d.epoch);
    }

    /// @dev Whether a waiting pin change of `vault` has lapsed, and so never
    ///      applies: one asked before a lock or a replacement, a pin to a version revoked since it was asked, or a
    ///      removal of a pin that no longer runs any version of its own (a
    ///      revoke has already moved the vault to the current version).
    function _lapsed(address vault, PendingPin memory p) private view returns (bool) {
        if (p.executableAt == 0) return false;
        if (!_sameEpoch(vault, p.epoch)) return true;
        if (p.target != 0) return _versions[p.target].status != VersionStatus.Registered;
        uint256 pinned = pinnedVersion[vault];
        return pinned != 0 && _pinRuns(pinned) == 0;
    }

    /// @dev THE gate every owner-signed pin change and change of the pin delay
    ///      passes, asked for and applied (the Diamond's void, cancel and
    ///      capped raise only tighten, and pass none): refused while the vault is locked or in a
    ///      new owner's cool-down. A recovered vault is locked for good; one
    ///      whose owner was replaced is its new owner's once the cool-down
    ///      ends (VLT-232). Asked of the vault itself; an answer that cannot
    ///      be read refuses. Never asked by {implementation}.
    function _requireVaultOpen(address vault) private view {
        (, bool locked,, uint64 cooldownUntil,,,) = IVaultOwnerRecord(vault).protectionState();
        if (locked) revert VaultIsLocked(vault);
        if (block.timestamp < cooldownUntil) revert VaultCoolingDown(vault, cooldownUntil);
    }

    function _requireLive(uint256 id) private view {
        if (_versions[id].status != VersionStatus.Registered) revert VersionNotLive(id);
    }

    /// @dev THE rule for code becoming current: registered at least
    ///      {MIN_CODE_DELAY} ago. Checked when the change executes, so a
    ///      proposal may name a fresh version (its own wait covers it).
    function _requireSeasoned(uint256 id) private view {
        uint256 usableAt = uint256(_versions[id].registeredAt) + MIN_CODE_DELAY;
        if (block.timestamp < usableAt) revert VersionTooNew(id, usableAt);
    }

    /// @dev A version runs only the code it was registered with. Checked where
    ///      a version is about to become current, to follow another, or to be
    ///      pinned. A proxy's own hash never changes, so the review of a
    ///      registration refuses one; this cannot.
    function _requireSameCode(uint256 id) private view {
        Version storage v = _versions[id];
        bytes32 found = v.implementation.codehash;
        if (found != v.codeHash) revert VersionCodeChanged(id, v.codeHash, found);
    }

    /// @dev One proposal at a time; one that lapsed is cleared here, by event.
    function _openProposal(ProposalKind kind, uint256 id, uint256 successorId) private {
        Proposal memory old = _proposal;
        if (_waits(old.executableAt, old.epoch)) revert ProposalPending();
        if (_counts(old.executableAt, old.epoch)) {
            _closeWait();
            emit VaultCodeProposalCancelled(uint8(old.kind), old.id, address(this));
        }
        _proposal = Proposal({
            kind: kind,
            id: SafeCast.toUint64(id),
            successorId: SafeCast.toUint64(successorId),
            executableAt: _at(MIN_CODE_DELAY),
            epoch: _openWait()
        });
    }

    function _takeProposal(ProposalKind kind) private returns (Proposal memory p) {
        p = _proposal;
        if (p.kind != kind) revert NoProposal();
        _requireThisOwner(p.epoch);
        if (block.timestamp < p.executableAt) revert TooEarly(p.executableAt);
        LibChangeLapse.requireOpen(p.executableAt);
        delete _proposal;
        _closeWait();
    }

    /// @dev Whether `candidate` is a security version that patches `id`.
    function _isPatchOf(uint256 candidate, uint256 id) private view returns (bool) {
        Version storage c = _versions[candidate];
        return id != 0 && c.class_ == VersionClass.Security && c.patches == id;
    }

    /// @dev The successor rule (#3428): revoking the current version needs a
    ///      live successor, which becomes current. Revoking any other version
    ///      may name a live successor only if it is a security version that
    ///      patches it; a feature successor would override a pin, so it is
    ///      refused.
    function _checkRevoke(uint256 id, uint256 successorId) private view {
        _requireLive(id);
        if (successorId == id) revert BadSuccessor(id, successorId);
        if (id == currentVersionId) {
            _requireLive(successorId);
        } else if (successorId != 0) {
            _requireLive(successorId);
            if (!_isPatchOf(successorId, id)) revert BadSuccessor(id, successorId);
        }
    }

    function _revoke(uint256 id, uint256 successorId, bool byGuardian) private {
        _checkRevoke(id, successorId);
        // Every named successor has been visible the full code delay, on
        // every path (#3436 invariant 1).
        if (successorId != 0) {
            _requireSeasoned(successorId);
            _requireSameCode(successorId);
        }
        _versions[id].status = VersionStatus.Revoked;
        _versions[id].successor = SafeCast.toUint64(successorId);
        if (id == currentVersionId) {
            currentVersionId = successorId;
            emit CurrentVaultVersionSet(id, successorId);
        }
        emit VaultVersionRevoked(id, successorId, byGuardian);
    }

    function _requestPinChange(address vault, uint256 target, uint64 expiry, bytes calldata signature) private {
        PendingPin memory waiting = _pendingPin[vault];
        if (waiting.executableAt != 0) {
            // A lapsed request is cleared here rather than blocking a new ask
            // (VLT-231).
            if (!_lapsed(vault, waiting)) revert PinChangePending(vault);
            delete _pendingPin[vault];
            emit VaultPinCancelled(vault, waiting.target, address(this));
        }
        _consumeSignature(
            vault, keccak256(abi.encode(PIN_CHANGE_TYPEHASH, vault, target, nonces[vault], expiry)), expiry, signature
        );
        _requireVaultOpen(vault);
        uint256 delay = pinDelay(vault);
        if (delay == 0) {
            emit VaultPinRequested(vault, target, block.timestamp);
            _applyPin(vault, target);
            return;
        }
        uint64 at = _at(delay);
        _pendingPin[vault] = PendingPin({
            target: SafeCast.toUint64(target),
            executableAt: at,
            epoch: IVaultOwnerRecord(vault).protectionEpoch()
        });
        emit VaultPinRequested(vault, target, at);
    }

    function _applyPin(address vault, uint256 target) private {
        if (target == 0) {
            delete pinnedVersion[vault];
            emit VaultVersionUnpinned(vault);
        } else {
            pinnedVersion[vault] = target;
            emit VaultVersionPinned(vault, target);
        }
    }

    /// @dev THE pin-delay bound, applied by every path that sets one (the
    ///      Diamond's raise, the owner's raise and the owner's lowering).
    function _checkDelay(uint256 delay) private pure {
        if (delay > MAX_PIN_DELAY) revert DelayTooLong(delay, MAX_PIN_DELAY);
    }

    /// @dev The one place a waiting time becomes a stored timestamp: computed
    ///      at full width and narrowed with a checked cast, never truncated.
    function _at(uint256 wait) private view returns (uint64) {
        return SafeCast.toUint64(block.timestamp + wait);
    }

    /// @dev End a waiting lowering, if any, with its own record. `by` is this
    ///      contract for one that could no longer apply.
    function _dropLowering(address vault, address by) private {
        PendingDelay memory d = _pendingDelay[vault];
        if (d.executableAt == 0) return;
        delete _pendingDelay[vault];
        emit VaultPinDelayLowerCancelled(vault, d.delay, by);
    }

    function _setDelay(address vault, uint256 old, uint256 delay) private {
        // Any raise also drops a pending lowering, so an older lowering can
        // never undo a later raise (protected mode turned on in between).
        if (delay > old) _dropLowering(vault, msg.sender);
        _pinDelay[vault] = delay;
        _pinDelaySetBy[vault] =
            delay > MAX_DIAMOND_PIN_DELAY ? IVaultOwnerRecord(vault).vaultOwner() : address(0);
        emit VaultPinDelaySet(vault, old, delay);
    }

    /// @dev Verify the vault owner's signature (EOA or ERC-1271) over `structHash`
    ///      and consume the vault's nonce. The owner is the wallet the vault
    ///      itself recorded at creation, never an answer from the Diamond.
    ///      #3973 (PLT-112): refused past `expiry`, and when `expiry` is zero.
    ///      The expiry bounds when the signature may be submitted; a change
    ///      it requested keeps its own delay.
    function _consumeSignature(address vault, bytes32 structHash, uint64 expiry, bytes calldata signature)
        private
    {
        if (expiry == 0 || block.timestamp > expiry) revert SignatureExpired(expiry);
        address signer = IVaultOwnerRecord(vault).vaultOwner();
        if (signer == address(0) || !SignatureChecker.isValidSignatureNow(signer, _hashTypedDataV4(structHash), signature)) {
            revert InvalidSignature(vault, signer);
        }
        unchecked {
            ++nonces[vault];
        }
    }
}
