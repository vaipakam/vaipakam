// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {LibVaultCommitmentsStorage} from "./LibVaultCommitmentsStorage.sol";
import {LibVaultLockersStorage as K} from "./LibVaultLockersStorage.sol";
import {ListingEscrow} from "./ListingEscrow.sol";
import {VaultOutflowTypes} from "./VaultOutflowTypes.sol";

/// @dev The vault reads this code runs on, through the vault's own entries.
interface ILockersVaultSelf {
    function vaultOwner() external view returns (address);
    function vaultDiamond() external view returns (address);
    function isAcceptedConduit(address conduit) external view returns (bool);
}

/**
 * @title  VaultListingLockers
 * @author Vaipakam Developer Team
 * @notice The vault's listing lockers (VLT-350 to VLT-355): opening one for a
 *         listing, moving the lot in, ending the listing, bringing back a lot
 *         its token held, and taking out anything else somebody sent there.
 *
 *         What moves, and to whom: a lot goes from this vault into its own
 *         locker and back, and nowhere else; only the marketplace conduit, while
 *         the listing lives, can take it elsewhere. Every figure recorded here
 *         is measured at the token, and each step says in one event what moved.
 *
 *         One listing, one locker. Its address comes from the subject and the
 *         number of that subject's listings that have ended, so an order that
 *         named an earlier locker can never fill from a later one.
 *
 *         Ending a listing never depends on its token. The locker ends first,
 *         which nothing can refuse. Withdrawing the approval and returning the
 *         lot are then two separate attempts. What a token holds back stays in
 *         the ended locker, is counted as this vault's ({LibVaultLockersStorage})
 *         and stays under whatever lien the lot is under; {bringBackLot}
 *         returns it once the token lets it go.
 * @dev    Stateless and not upgradeable; every vault delegatecalls it, so it
 *         writes the calling vault's own storage and creates lockers as that
 *         vault, and a direct call refuses. Created by the vault code's
 *         constructor and fixed in it. A code contract of its own for the
 *         contract size limit.
 */
contract VaultListingLockers {
    /// @notice The gas each of the two attempts at a listing's end is given.
    ///         An approval or a transfer with its receive hook takes a fraction
    ///         of it. {bringBackLot} has no such bound, so a token that needs
    ///         more still gives the lot back.
    uint256 public constant LOCKER_ATTEMPT_GAS = 500_000;
    /// @dev The call's own cost, which the 63/64 rule applies after.
    uint256 private constant CALL_OVERHEAD_GAS = 10_000;

    /// @dev This contract's own address, to refuse a direct call.
    address internal immutable SELF;

    /// @notice A listing's locker opened, its conduit approved on it.
    event ListingEscrowOpened(bytes32 indexed key, address indexed escrow, address asset, address conduit);
    /// @notice A listing ended: `returned` units came back to this vault and
    ///         `kept` stay in the ended locker because the token refused.
    event ListingEscrowClosed(bytes32 indexed key, address indexed escrow, uint256 returned, uint256 kept);
    /// @notice Units a token had held back came home from an ended locker.
    event ListedLotBroughtBack(
        bytes32 indexed key, address indexed escrow, address asset, uint256 tokenId, uint256 returned, uint256 kept
    );
    /// @notice The owner took something out of a locker that was never the
    ///         listing's. It lies in this vault untracked.
    event LockerStrayTaken(
        address indexed escrow, address indexed asset, VaultOutflowTypes.AssetKind kind, uint256 tokenId, uint256 amount
    );
    /// @dev The same event `VaipakamVaultImplementation.transferOut` emits for
    ///      every movement out of a vault.
    event VaultTransferOut(
        VaultOutflowTypes.OutflowClass indexed class_,
        address indexed asset,
        address indexed to,
        uint256 tokenId,
        uint256 amount,
        uint256 ref
    );

    /// @notice A call that reached this code outside a vault's delegatecall.
    error NotDelegateCall();
    error LockersNotDiamond(address caller);
    error LockersNotOwner(address caller);
    /// @dev As the vault declares them.
    error GrantRefused(VaultOutflowTypes.GrantClass class_, address spender);
    error OutflowDestinationRefused(VaultOutflowTypes.OutflowClass class_, address to);
    error ZeroOutflow();
    /// @notice This loan or offer still has a lot in `locker`: its listing is
    ///         open, or its last one ended and the token kept the lot.
    error ListingLockerBusy(bytes32 key, address locker);
    /// @notice The locker received fewer units than the lot.
    error LotArrivedShort(uint256 stated, uint256 arrived);
    /// @notice Less gas was left than an attempt is given. The whole step
    ///         reverts, so no caller can make a lot stay behind by sending
    ///         little gas.
    error LotReturnOutOfGas();
    /// @notice The token said the lot came back and moved nothing.
    error LotStillKept(bytes32 key, address locker);
    error UnknownLocker(address locker);

    constructor() {
        SELF = address(this);
    }

    modifier delegated() {
        if (address(this) == SELF) revert NotDelegateCall();
        _;
    }

    modifier onlyDiamond() {
        if (msg.sender != ILockersVaultSelf(address(this)).vaultDiamond()) revert LockersNotDiamond(msg.sender);
        _;
    }

    // ─── One listing ────────────────────────────────────────────────────

    /**
     * @notice The locker of `key`'s current listing: the open one, or the one
     *         the next listing will get. An order names it as its offerer
     *         before it exists.
     */
    function listingEscrowAddress(bytes32 key) public view delegated returns (address) {
        return address(
            uint160(
                uint256(
                    keccak256(
                        abi.encodePacked(
                            bytes1(0xff), address(this), _salt(key), keccak256(type(ListingEscrow).creationCode)
                        )
                    )
                )
            )
        );
    }

    /**
     * @notice Create the locker for a new listing of `asset` #`tokenId` under
     *         `key`, and approve `conduit` on it. The lot moves in afterwards
     *         ({moveLotIn}).
     */
    function openListingEscrow(bytes32 key, address asset, uint256 tokenId, address conduit)
        external
        delegated
        onlyDiamond
        returns (address escrow)
    {
        if (key == bytes32(0)) revert ZeroOutflow();
        // The locker's approval is a spender right the vault causes, so it
        // passes the same rule as every grant.
        if (!ILockersVaultSelf(address(this)).isAcceptedConduit(conduit)) {
            revert GrantRefused(VaultOutflowTypes.GrantClass.Conduit, conduit);
        }
        K.Layout storage k = K.layout();
        K.Subject storage s = k.subjects[key];
        if (s.locker != address(0)) revert ListingLockerBusy(key, s.locker);
        escrow = address(new ListingEscrow{salt: _salt(key)}());
        s.open = true;
        s.locker = escrow;
        s.asset = asset;
        s.tokenId = tokenId;
        k.subjectOf[escrow] = key;
        ListingEscrow(escrow).open(asset, tokenId, conduit);
        emit ListingEscrowOpened(key, escrow, asset, conduit);
    }

    /**
     * @notice Move a listing's lot into its open locker. `o.positionToken`
     *         carries the listing key. Reached through the vault's
     *         `transferOut`, which checked the caller and that nothing else is
     *         under way.
     */
    function moveLotIn(VaultOutflowTypes.Outflow calldata o) external delegated onlyDiamond {
        K.Layout storage k = K.layout();
        K.Subject storage s = k.subjects[bytes32(o.positionToken)];
        if (
            !s.open || o.to != s.locker || o.asset != s.asset || o.tokenId != s.tokenId
                || o.kind != VaultOutflowTypes.AssetKind.ERC1155
        ) revert OutflowDestinationRefused(o.class_, o.to);
        LibVaultCommitmentsStorage.noteExit(o.asset, o.tokenId);
        uint256 before = IERC1155(o.asset).balanceOf(o.to, o.tokenId);
        IERC1155(o.asset).safeTransferFrom(address(this), o.to, o.tokenId, o.amount, "");
        uint256 held = IERC1155(o.asset).balanceOf(o.to, o.tokenId);
        uint256 arrived = held > before ? held - before : 0;
        if (arrived < o.amount) revert LotArrivedShort(o.amount, arrived);
        s.units += o.amount;
        k.units[o.asset][o.tokenId] += o.amount;
        emit VaultTransferOut(o.class_, o.asset, o.to, o.tokenId, o.amount, o.ref);
    }

    /**
     * @notice End `key`'s open listing (a cancel, an expiry, a change, a
     *         teardown, or its own fill) and bring back what its locker holds.
     *         A no-op when none is open.
     * @return returned Units that arrived here, by this vault's own balance.
     * @return kept     Units still in the ended locker.
     */
    function closeListingEscrow(bytes32 key)
        external
        delegated
        onlyDiamond
        returns (uint256 returned, uint256 kept)
    {
        K.Subject storage s = K.layout().subjects[key];
        if (!s.open) return (0, 0);
        address escrow = s.locker;
        // The end comes first and calls no token, so no token can refuse it.
        s.open = false;
        unchecked {
            ++s.ended;
        }
        ListingEscrow(escrow).end();
        address asset = s.asset;
        uint256 tokenId = s.tokenId;
        _requireAttemptGas();
        (bool read, uint256 before) = _balance(asset, tokenId, address(this));
        _attempt(escrow, ListingEscrow.revoke.selector);
        _attempt(escrow, ListingEscrow.sendBack.selector);
        _requireAttemptGas();
        (returned, kept) = _settleLot(s, escrow, asset, tokenId, read, before);
        emit ListingEscrowClosed(key, escrow, returned, kept);
    }

    /**
     * @notice Bring back the lot `key`'s last listing left behind because its
     *         token refused, and withdraw its approval again. A no-op when
     *         nothing stayed behind. Nothing becomes free by it: the units were
     *         counted as this vault's all along.
     * @dev    Reached through the Diamond, which anyone may ask
     *         (`VaultDepositoryFacet.bringBackListedLot`) and which asks by
     *         itself before a step pays the lot out. The Diamond's lock is held,
     *         so a token that calls back meets it closed. The return has all the
     *         gas there is and, still refused, reverts the step. None of it asks
     *         for a least amount of gas: the caller may run it inside an attempt
     *         of its own, whose rule decides what a shortfall means.
     */
    function bringBackLot(bytes32 key) external delegated onlyDiamond returns (uint256 returned) {
        K.Subject storage s = K.layout().subjects[key];
        address escrow = s.locker;
        if (escrow == address(0) || s.open) return 0;
        address asset = s.asset;
        uint256 tokenId = s.tokenId;
        (bool read, uint256 before) = _balance(asset, tokenId, address(this));
        _call(escrow, ListingEscrow.revoke.selector);
        ListingEscrow(escrow).sendBack();
        uint256 kept;
        (returned, kept) = _settleLot(s, escrow, asset, tokenId, read, before);
        if (returned == 0 && kept != 0) revert LotStillKept(key, escrow);
        emit ListedLotBroughtBack(key, escrow, asset, tokenId, returned, kept);
    }

    /**
     * @notice Take everything a locker of this vault holds of one asset that
     *         somebody sent there, into this vault. It arrives untracked, as
     *         anything pushed at the vault does; the owner then adopts it or
     *         leaves it.
     * @dev    Only the vault's owner wallet. Never the listed collection, open
     *         or ended (the locker refuses). It reaches this vault alone, so
     *         neither a pause nor a flag on the owner closes it. The vault's own
     *         entry refuses it while an allowance is open.
     * @return amount What arrived, by this vault's own balance.
     */
    function takeOutOfLocker(address locker, VaultOutflowTypes.AssetKind kind, address asset, uint256 tokenId)
        external
        delegated
        returns (uint256 amount)
    {
        if (msg.sender != ILockersVaultSelf(address(this)).vaultOwner()) revert LockersNotOwner(msg.sender);
        if (!K.isLocker(locker)) revert UnknownLocker(locker);
        if (kind == VaultOutflowTypes.AssetKind.ERC20) tokenId = 0;
        uint256 before = _held(kind, asset, tokenId);
        ListingEscrow(locker).takeOut(kind, asset, tokenId);
        uint256 held = _held(kind, asset, tokenId);
        if (held <= before) revert ZeroOutflow();
        amount = held - before;
        emit LockerStrayTaken(locker, asset, kind, tokenId, amount);
    }

    // ─── Reads ──────────────────────────────────────────────────────────

    /// @notice The locker that is open for `key` or still holds its lot (0 =
    ///         none), whether it is open, what is listed, and the units counted
    ///         as held there.
    function listingLot(bytes32 key)
        external
        view
        delegated
        returns (address locker, bool open, address asset, uint256 tokenId, uint256 units)
    {
        K.Subject storage s = K.layout().subjects[key];
        return (s.locker, s.open, s.asset, s.tokenId, s.units);
    }

    /// @notice What `key`'s own locker really holds of its lot now, by the
    ///         token's answer and never more than this vault counts there; 0
    ///         for another asset or id.
    function lotHeld(bytes32 key, address asset, uint256 tokenId) external view delegated returns (uint256) {
        K.Subject storage s = K.layout().subjects[key];
        if (s.locker == address(0) || s.asset != asset || s.tokenId != tokenId) return 0;
        uint256 held = IERC1155(asset).balanceOf(s.locker, tokenId);
        return held < s.units ? held : s.units;
    }

    /// @notice What this vault holds of a multi-unit NFT's id: its own balance
    ///         and what its lockers hold.
    function unitsHeld(address asset, uint256 tokenId) external view delegated returns (uint256) {
        return K.unitsHeld(asset, tokenId);
    }

    /// @notice The listing key `locker` was made for (0 = not this vault's).
    function lockerSubject(address locker) external view delegated returns (bytes32) {
        return K.layout().subjectOf[locker];
    }

    // ─── Internals ──────────────────────────────────────────────────────

    /// @dev The CREATE2 salt of `key`'s current or next listing.
    function _salt(bytes32 key) private view returns (bytes32) {
        return keccak256(abi.encode(key, K.layout().subjects[key].ended));
    }

    /// @dev After a return was tried: what came back is the change in this
    ///      vault's own balance, whatever the token said, and what stays is
    ///      what the locker still shows; neither above what was counted there.
    ///      The rest left by the marketplace, and the settlement books it. A
    ///      token that cannot be read has returned nothing. The total falls
    ///      with the subject's figure.
    function _settleLot(
        K.Subject storage s,
        address escrow,
        address asset,
        uint256 tokenId,
        bool read,
        uint256 before
    ) private returns (uint256 returned, uint256 kept) {
        uint256 units = s.units;
        uint256 v;
        if (read) (read, v) = _balance(asset, tokenId, address(this));
        if (read && v > before) returned = v - before < units ? v - before : units;
        kept = units - returned;
        (read, v) = _balance(asset, tokenId, escrow);
        if (read && v < kept) kept = v;
        s.units = kept;
        if (kept == 0) s.locker = address(0);
        K.layout().units[asset][tokenId] -= units - kept;
    }

    /// @dev Refuse the step unless a whole attempt's gas can reach the next call.
    function _requireAttemptGas() private view {
        if (gasleft() < LOCKER_ATTEMPT_GAS + LOCKER_ATTEMPT_GAS / 63 + CALL_OVERHEAD_GAS) revert LotReturnOutOfGas();
    }

    /// @dev One attempt at a locker's step with {LOCKER_ATTEMPT_GAS}, made only
    ///      when that much can reach it.
    function _attempt(address escrow, bytes4 step) private {
        _requireAttemptGas();
        _call(escrow, step);
    }

    /// @dev A locker's step with at most {LOCKER_ATTEMPT_GAS}. Its answer is not
    ///      read: what happened is measured afterwards.
    function _call(address escrow, bytes4 step) private {
        uint256 gasGiven = LOCKER_ATTEMPT_GAS;
        // Scratch space only, and no return data is copied.
        assembly ("memory-safe") {
            mstore(0x00, step)
            pop(call(gasGiven, escrow, 0, 0x00, 0x04, 0x00, 0x00))
        }
    }

    /// @dev `holder`'s units of an id, or that they cannot be read, within the
    ///      same bound as an attempt.
    function _balance(address asset, uint256 tokenId, address holder) private view returns (bool ok, uint256 units) {
        bytes memory call_ = abi.encodeCall(IERC1155.balanceOf, (holder, tokenId));
        uint256 gasGiven = LOCKER_ATTEMPT_GAS;
        // Writes one word of scratch space, and reads the encoded call.
        assembly ("memory-safe") {
            ok := staticcall(gasGiven, asset, add(call_, 0x20), mload(call_), 0x00, 0x20)
            ok := and(ok, gt(returndatasize(), 0x1f))
            if ok { units := mload(0x00) }
        }
    }

    function _held(VaultOutflowTypes.AssetKind kind, address asset, uint256 tokenId) private view returns (uint256) {
        if (kind == VaultOutflowTypes.AssetKind.ERC20) return IERC20(asset).balanceOf(address(this));
        if (kind == VaultOutflowTypes.AssetKind.ERC721) return IERC721(asset).ownerOf(tokenId) == address(this) ? 1 : 0;
        return IERC1155(asset).balanceOf(address(this), tokenId);
    }
}
