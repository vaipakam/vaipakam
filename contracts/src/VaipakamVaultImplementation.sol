// src/VaipakamVaultImplementation.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultLimit} from "./vault/VaultLimit.sol";
import {ERC165Upgradeable} from "@openzeppelin/contracts-upgradeable/utils/introspection/ERC165Upgradeable.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {IERC1155Receiver} from "@openzeppelin/contracts/token/ERC1155/IERC1155Receiver.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {ERC1967Utils} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Utils.sol";
import {VaultProtectionReads} from "./vault/VaultProtectionReads.sol";
import {LibVaultProtectionStorage} from "./vault/LibVaultProtectionStorage.sol";

/// @dev The one Diamond read a vault makes: whether an address is a Vaipakam
///      vault (`VaultDepositoryFacet.getVaultOwner`, zero if not).
interface IVaultRegistryView {
    function getVaultOwner(address vault) external view returns (address user);
}
import {IERC4907} from "./interfaces/IERC4907.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {VaultOutflowTypes} from "./vault/VaultOutflowTypes.sol";
import {VaultListingLockers} from "./vault/VaultListingLockers.sol";
import {LibVaultLockersStorage} from "./vault/LibVaultLockersStorage.sol";
import {LibVaultCommitmentsStorage} from "./vault/LibVaultCommitmentsStorage.sol";
import {OrderComponents, ISeaportOrderHash} from "./seaport/ISeaportOrderHash.sol";
import {IOrderMixin} from "@1inch/limit-order-protocol/contracts/interfaces/IOrderMixin.sol";
import {AddressLib, Address as LopAddress} from "@1inch/solidity-utils/contracts/libraries/AddressLib.sol";
import {VaultLedger} from "./vault/VaultLedger.sol";
import {VaultOutsideCalls} from "./vault/VaultOutsideCalls.sol";
import {VaultNftArrival} from "./vault/VaultNftArrival.sol";
import {IVaultCodeSet} from "./vault/IVaultCodeSet.sol";

/// @dev The one PositionNFT read a vault makes: who holds a position now.
interface IPositionHolderView {
    function holderOf(uint256 tokenId) external view returns (address);
}

/// @dev The one read a vault makes of another vault: its recorded owner.
interface IVaultOwnerView {
    function vaultOwner() external view returns (address);
    function vaultCreationOwner() external view returns (address);
}

/// @dev #3393 — the init-code hash every vault proxy of a beacon shares.
interface IVaultBeaconInitHash {
    function PROXY_INIT_CODE_HASH() external view returns (bytes32);
}

/**
 * @title VaipakamVaultImplementation
 * @author Vaipakam Developer Team
 * @notice The code every per-user vault runs, resolved through the VaultBeacon (#3204).
 * @dev Each vault is a `BeaconProxy`; the code it runs changes only through the
 *      beacon's timelocked registration and the owner's own pin, never through
 *      an upgrade entry on the vault. One rule says who may move assets:
 *      only the Diamond recorded at creation ({onlyDiamond}); the vault
 *      itself is not trusted by it (#3432). The one self-call, the
 *      protection code updating the owner record, has its own named gate
 *      ({setOwnerFromProtection}).
 *      It handles ERC20 deposits and NFT (ERC721/1155) deposits. Every movement
 *      OUT passes {transferOut} or {grantAllowance}, which check the
 *      destination themselves (#3205 part 2, `VaultOutflowPolicyDesign.md` §3).
 *      Supports ERC-4907 for rentable NFTs: setUser, userOf, userExpires (calls on external NFT contracts).
 *      Implements IERC721Receiver and IERC1155Receiver for safe transfers.
 *      For ERC721 rentals: Vault calls setUser without necessarily holding the NFT (assumes operator approval).
 *      For ERC1155: Holds tokens, calls setUser if the contract supports IERC4907 (try-catch to handle non-support).
 *      Custom errors for gas efficiency.
 *      Reentrancy: an NFT outflow calls the receiver's hook and a grant hands
 *      control to its spender, so asset moves are NOT atomic by themselves.
 *      The vault carries no guard of its own; every gated entry is reached
 *      only from a Diamond path that holds the Diamond's reentrancy guard,
 *      and a hook that re-enters the Diamond is refused there (#3432;
 *      `VaultReentrancyTest` holds it for the outflow and grant entries).
 *      A proxy's initialize records the Diamond and the owner wallet; the
 *      implementation itself is never initialized (its constructor disables
 *      that, #905).
 *      Expand for Phase 2 (e.g., multi-asset batches).
 */
contract VaipakamVaultImplementation is ERC165Upgradeable {
    using SafeERC20 for IERC20;
    address private diamond;
    /// @dev The vault's owner wallet, recorded once at creation (#3204). The
    ///      VaultBeacon verifies every pin, unpin, pin-delay and cancel
    ///      signature against it, so which code a vault runs never depends on
    ///      the Diamond's word about who owns it. Replacing it on a protected
    ///      primary replacement arrives with #3205.
    address private ownerWallet;

    /// @notice The PositionNFT core (#3205): who holds each position. A holder
    ///         payout is checked against it, never against the Diamond's word.
    address public immutable POSITION_NFT;
    /// @notice #3431 — the endpoints this vault code may pay or approve,
    ///         fixed in the CODE (no registry, no Diamond write can move them).
    ///         Changing one is new vault code through the VaultBeacon. A zero
    ///         endpoint leaves its class closed.
    /// @dev    TREASURY: the only treasury-class payee. SEAPORT / ORDER_PROTOCOL: the only
    ///         callers this vault's ERC-1271 answers, each for the orders it
    ///         hashed. CONDUIT / CONDUIT_KEY: the one listing conduit a vault
    ///         or its escrow approves for new listings, and its key.
    ///         PRICE_GUARD: the standalone price guard new loans use (#3447),
    ///         read from #3268 on. The PRIOR_* constants (#3437 step 5) are
    ///         the earlier guards and conduits open loans still use, accepted
    ///         beside the current ones; zero is an unused slot.
    address public immutable TREASURY;
    address public immutable SEAPORT;
    address public immutable ORDER_PROTOCOL;
    address public immutable CONDUIT;
    bytes32 public immutable CONDUIT_KEY;
    address public immutable PRICE_GUARD;
    /// @notice #3379 B2 — the protected-mode code this vault delegatecalls.
    address public immutable PROTECTION;
    /// @notice #4230 — the vault's own line of the withdrawal limit
    ///         (`VaultLimit`), which this vault delegatecalls inside every
    ///         payment to its owner's wallet, a listed address or its recovery
    ///         address.
    address public immutable LIMIT;
    /// @notice #3379 B3 — the balance-record code this vault delegatecalls
    ///         (`VaultLedger`). Read once, at construction, from the code set
    ///         (`VaultCodeSet`) that created it with `COMMITMENTS`, so the two
    ///         always come from one build and no deploy can omit one.
    address public immutable LEDGER;
    /// @notice The swap and flash-loan bodies this vault delegatecalls
    ///         (`VaultOutsideCalls`, #3431 / #3748). Created by this code's own
    ///         constructor, so it is this build's and nothing can be passed
    ///         in for it.
    address public immutable OUTSIDE_CALLS;

    /// @notice The reads of the protected record that no fund step of this
    ///         code needs, created by this code's constructor. They answer at
    ///         the vault's own address ({fallback}).
    address public immutable PROTECTION_READS;
    /// @notice #3379 B3 part 2 — the commitments code this vault delegatecalls
    ///         (`VaultCommitments`). From the code set like `LEDGER`.
    address public immutable COMMITMENTS;
    /// @notice The NFT receive hooks this vault delegatecalls
    ///         (`VaultNftArrival`), created by this code's constructor.
    address public immutable NFT_ARRIVAL;

    /// @notice The code of this vault's listing lockers (`VaultListingLockers`),
    ///         run by delegatecall and created by this constructor.
    address public immutable LISTING_LOCKERS;
    address public immutable PRIOR_PRICE_GUARD_0;
    address public immutable PRIOR_PRICE_GUARD_1;
    address public immutable PRIOR_CONDUIT_0;
    address public immutable PRIOR_CONDUIT_1;
    bytes32 public immutable PRIOR_CONDUIT_KEY_0;
    bytes32 public immutable PRIOR_CONDUIT_KEY_1;

    /// @dev Vault-side rental wrapper state. Authoritative for this platform:
    ///      external integrators SHOULD query the vault (via the factory
    ///      wrappers) rather than the underlying NFT, since not all rented
    ///      NFTs implement IERC4907. One (nftContract, tokenId) slot holds a
    ///      list of concurrent rentals so ERC-1155 can expose the active
    ///      aggregate quantity and the minimum active expiry. ERC-721
    ///      rentals always collapse to a single entry with quantity = 1.
    ///      Storage kept at the tail of the layout so a new vault version registered on the beacon keeps it.
    ///      `rentalId` (#902) keys an ERC-1155 row to the one rental (the
    ///      Diamond's loan id) it records, so concurrent rentals of the same
    ///      token are separate rows and closing one leaves the others; it is
    ///      zero on an ERC-721 row. It packs into the slot `quantity` already
    ///      occupies, so the entry's two-slot stride is unchanged.
    struct RentalEntry {
        address user;
        uint64 expires;
        uint128 quantity;
        uint128 rentalId;
    }
    mapping(address => mapping(uint256 => RentalEntry[])) private _rentalEntries;

    /// @notice #902 — the most ACTIVE ERC-1155 rentals one (nftContract,
    ///         tokenId) may carry in this vault at once.
    /// @dev    Every write to a token's rental list, the closes included,
    ///         walks the whole list, and the Diamond reads it twice more for
    ///         {VaultRentalUpdated}'s aggregate. Without a bound, enough
    ///         concurrent rentals of one token would make a repayment, default
    ///         or handover of any of them cost more than a block allows, and
    ///         that rental could then never close. The bound is enforced where
    ///         a row is added (the accept), so a close always stays within it.
    ///         Expired rows are pruned before the count, so only rentals that
    ///         still confer rights take a place. A constant, not a knob:
    ///         raising it is a code change measured against the close path's
    ///         gas, never a setting.
    uint256 public constant MAX_CONCURRENT_RENTALS_1155 = 64;

    /// @notice The most gas each call this vault makes to a rented item's
    ///         collection may use (the ERC-4907 probe and `setUser`).
    /// @dev    A collection is outside code the item's lender chose. Capped,
    ///         a call that burns its gas leaves the rest of the caller's
    ///         step enough to finish. 150k covers a `setUser` that writes
    ///         its slot and emits its event with room for a hook.
    uint256 public constant COLLECTION_CALL_GAS = 150_000;

    /// @notice A rental ended in this vault's record, but the collection
    ///         refused, or ran out of gas on, the copy of that clearing on
    ///         its own user role. The collection's copy ends by itself at the
    ///         expiry set when the rental began; this vault's record (and the
    ///         Diamond's event) is the authority either way.
    event RenterForwardFailed(address indexed nftContract, uint256 indexed tokenId);

    /// @dev A rental could not begin because the collection refused, or ran
    ///      out of gas on, the user role this vault set on it. An opening
    ///      fails closed.
    error RenterForwardRefused(address nftContract, uint256 tokenId);

    /// @dev Too little gas was left to give the collection its full
    ///      {COLLECTION_CALL_GAS}. Refused so that a caller cannot starve the
    ///      call and make a clearing's copy fail on purpose.
    error CollectionCallGasShort();

    /// @dev RETIRED by #3431 (Stage B1): no longer written or read; the
    ///      slot is kept so the layout stays append-only. Order hashes now
    ///      live in {_orderVerifier}, keyed to the protocol that may ask.
    ///      Former role: T-086 step 7 — Seaport prepay-collateral-listing support,
    ///      and since #1566 S3e the 1inch swap-to-repay order this vault
    ///      makes (validator = the Diamond's `isOrderValid`).
    ///      Maps a Seaport `orderHash` to the executor singleton
    ///      address that recorded it. Populated by
    ///      {registerListingOrderHash} (called by the diamond's
    ///      `NFTPrepayListingFacet.postPrepayListing` /
    ///      `updatePrepayListing`); cleared by
    ///      {revokeListingOrderHash} (called by every cancel path
    ///      + the post-fill finalization). Consumed by this
    ///      contract's {isValidSignature} (ERC-1271) to delegate
    ///      Seaport's sign-time signature verification to the
    ///      executor's `isOrderValid`.
    ///
    ///      Per-vault scope: each per-user vault holds the
    ///      orderHash → executor bindings for ITS borrower's
    ///      listings only. The mapping is sparse and small.
    ///
    ///      Storage layout note: appended to the tail of the
    ///      pre-gap layout, paired with a corresponding decrement
    ///      of `__gap` below to keep the overall slot footprint
    ///      constant across vault versions.
    mapping(bytes32 => address) private _listingExecutor;

    // Custom errors for clarity and gas efficiency.
    /// @dev Caller is not the Diamond this vault recorded at creation.
    error NotAuthorized();
    error InvalidAmount();
    error TransferFailed();
    /// @dev Caller passed a quantity value that would overflow `uint128`
    ///      when packed into a {RentalEntry}. Replaces
    ///      `"quantity overflow"`.
    error QuantityOverflow();
    /// @dev #902 — a new ERC-1155 rental would take (nftContract, tokenId)
    ///      past {MAX_CONCURRENT_RENTALS_1155} active rows in this vault.
    ///      Raised only when a row is ADDED; updating or removing a rental's
    ///      own row never reverts with it.
    error TooManyConcurrentRentals(address nftContract, uint256 tokenId);

    /// @dev The one check for "who may call the vault": the Diamond recorded
    ///      at creation, and nothing else (#3432). The vault is not exempt: an
    ///      entry that needs a self-call names that one call with its own gate
    ///      ({setOwnerFromProtection}) rather than widen this rule.
    /// @dev Extracted modifier body to keep the modifier itself a thin
    ///      wrapper — every call site inlines the modifier, so the
    ///      check living in a private function dedupes the bytecode.
    function _checkDiamond() private view {
        if (msg.sender != diamond) {
            revert NotAuthorized();
        }
    }

    modifier onlyDiamond() {
        _checkDiamond();
        _;
    }

    /**
     * @notice Locks the implementation contract itself (#905).
     * @dev Only a proxy is ever initialized. The implementation's own
     *      storage is never used, so its initializer is disabled at
     *      construction: nobody can call `initialize` on it to name a
     *      Diamond of their choosing, whatever path deployed it. This used to depend on
     *      every deployer remembering to initialize the template in the
     *      same transaction; `upgradeVaultImplementation` checks only that
     *      the new implementation has code, so a template deployed without
     *      that step was open to whoever called first.
     *      #3205 part 2 / #3431 — `positionNft` and every endpoint are
     *      immutables of the CODE, so every vault running this version reads
     *      the same contracts, and no Diamond write can redirect them.
     *      #3379 B3 part 2c-2 — `codeSet` is the `VaultCodeSet` deployed
     *      beside this code, from the same build: the balance-record and
     *      commitments code are read from it once, here. The outside-calls
     *      code is created here.
     * @custom:oz-upgrades-unsafe-allow constructor
     */
    constructor(address positionNft, VaultOutflowTypes.VaultEndpoints memory e, address codeSet) {
        _disableInitializers();
        // Every fee a vault pays goes here, and nothing can change it later.
        // The other endpoints may be zero: a network may lack them.
        if (e.treasury == address(0)) revert TreasuryZero();
        POSITION_NFT = positionNft;
        TREASURY = e.treasury;
        SEAPORT = e.seaport;
        ORDER_PROTOCOL = e.orderProtocol;
        CONDUIT = e.conduit;
        CONDUIT_KEY = e.conduitKey;
        PRICE_GUARD = e.priceGuard;
        PROTECTION = e.protection;
        LIMIT = e.limit;
        // #3379 B3 part 2c-2 — the two large code contracts come from one
        // code set, deployed beside this code; a set missing either refuses.
        // The small ones are created here: the set's creation code has no
        // room for them (EIP-3860), and this code's has.
        address ledger = IVaultCodeSet(codeSet).LEDGER();
        address commitments = IVaultCodeSet(codeSet).COMMITMENTS();
        if (ledger.code.length == 0 || commitments.code.length == 0) {
            revert VaultCodeSetIncomplete(codeSet);
        }
        LEDGER = ledger;
        OUTSIDE_CALLS = address(new VaultOutsideCalls());
        PROTECTION_READS = address(new VaultProtectionReads());
        NFT_ARRIVAL = address(new VaultNftArrival());
        LISTING_LOCKERS = address(new VaultListingLockers());
        COMMITMENTS = commitments;
        _requirePriorEndpoints(e);
        PRIOR_PRICE_GUARD_0 = e.priorPriceGuards[0];
        PRIOR_PRICE_GUARD_1 = e.priorPriceGuards[1];
        PRIOR_CONDUIT_0 = e.priorConduits[0];
        PRIOR_CONDUIT_1 = e.priorConduits[1];
        PRIOR_CONDUIT_KEY_0 = e.priorConduitKeys[0];
        PRIOR_CONDUIT_KEY_1 = e.priorConduitKeys[1];
    }

    /// @dev #3437 step 5 — the earlier lists are filled from the first slot,
    ///      name each entry once, never repeat the current entry, and pair
    ///      every conduit with its key. Checked once, at construction.
    function _requirePriorEndpoints(VaultOutflowTypes.VaultEndpoints memory e) private pure {
        address[2] memory c = e.priorConduits;
        bytes32[2] memory k = e.priorConduitKeys;
        bool bad = _badPriors(e.priorPriceGuards[0], e.priorPriceGuards[1], e.priceGuard)
            || _badPriors(c[0], c[1], e.conduit)
            || (k[0] != bytes32(0) && (k[0] == k[1] || k[0] == e.conduitKey))
            || (k[1] != bytes32(0) && k[1] == e.conduitKey)
            || (c[0] == address(0)) != (k[0] == bytes32(0))
            || (c[1] == address(0)) != (k[1] == bytes32(0));
        if (bad) revert PriorEndpointsInvalid();
    }

    /// @dev An earlier list of two is bad when its second slot is filled and
    ///      its first is not, when it names one entry twice, or when it
    ///      repeats the current entry.
    function _badPriors(address p0, address p1, address current) private pure returns (bool) {
        if (p0 == address(0)) return p1 != address(0);
        return p0 == p1 || p0 == current || (p1 != address(0) && p1 == current);
    }

    /// @notice #3437 step 5 — whether this vault code accepts `guard` as the
    ///         price guard a loan is on: the guard new loans use, or one of
    ///         the earlier guards this code lists. The guard itself refuses a
    ///         price version below its floor, whoever asks.
    function isAcceptedPriceGuard(address guard) public view returns (bool) {
        return guard != address(0)
            && (guard == PRICE_GUARD || guard == PRIOR_PRICE_GUARD_0 || guard == PRIOR_PRICE_GUARD_1);
    }

    /// @notice #3437 step 5 — whether this vault code accepts `conduit`, the
    ///         one new listings use or an earlier one this code lists.
    function isAcceptedConduit(address conduit) public view returns (bool) {
        return conduit != address(0)
            && (conduit == CONDUIT || conduit == PRIOR_CONDUIT_0 || conduit == PRIOR_CONDUIT_1);
    }

    /// @notice #3437 step 5 — whether a listing may name `conduitKey`: the key
    ///         of the conduit new listings use, or of an earlier one listed.
    function isAcceptedConduitKey(bytes32 conduitKey) public view returns (bool) {
        return conduitKey != bytes32(0)
            && (conduitKey == CONDUIT_KEY || conduitKey == PRIOR_CONDUIT_KEY_0 || conduitKey == PRIOR_CONDUIT_KEY_1);
    }

    /// @notice #3431 — the endpoints fixed in this vault code, as one record.
    function vaultEndpoints() external view returns (VaultOutflowTypes.VaultEndpoints memory) {
        return VaultOutflowTypes.VaultEndpoints({
            treasury: TREASURY,
            seaport: SEAPORT,
            orderProtocol: ORDER_PROTOCOL,
            conduit: CONDUIT,
            conduitKey: CONDUIT_KEY,
            priceGuard: PRICE_GUARD,
            protection: PROTECTION,
            limit: LIMIT,
            priorPriceGuards: [PRIOR_PRICE_GUARD_0, PRIOR_PRICE_GUARD_1],
            priorConduits: [PRIOR_CONDUIT_0, PRIOR_CONDUIT_1],
            priorConduitKeys: [PRIOR_CONDUIT_KEY_0, PRIOR_CONDUIT_KEY_1]
        });
    }

    /**
     * @notice Initializes one user's vault proxy.
     * @dev Records the Diamond and the owner wallet. Called once, by the factory, in
     *      the proxy's construction ({VaultFactoryFacet.getOrCreateUserVault}).
     *      Never callable on the implementation itself (see the constructor).
     */
    function initialize(
        address diamondAddress,
        address vaultOwnerWallet
    ) external initializer {
        __ERC165_init();
        diamond = diamondAddress;
        ownerWallet = vaultOwnerWallet;
        creationOwner = vaultOwnerWallet;
    }

    /// @notice The storage-layout identity of the vault family. The
    ///         VaultBeacon registers only implementations that report it, so
    ///         a contract that is not a vault cannot be registered by mistake.
    ///         Every version keeps the vault's storage append-only.
    function vaultLayoutId() external pure returns (bytes32) {
        return keccak256("vaipakam.vault.layout.v1");
    }

    /// @notice The owner wallet this vault recorded at creation (#3204).
    function vaultOwner() external view returns (address) {
        return ownerWallet;
    }

    /**
     * @notice Deposits ERC-20 tokens into this vault.
     * @dev Safe transfer from the Diamond, which pulled the tokens first.
     * @param token The ERC-20 token address.
     * @param amount The amount to deposit.
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function depositERC20(address token, uint256 amount) external onlyDiamond {
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
    }

    // /**
    //  * @notice Gets a user's vault proxy.
    //  * @dev View function to get user's vault proxy address.
    //  * @param user The user address.
    //  * @return proxy The user's vault proxy address.
    //  */
    // function getUserVault(address user) public returns (address proxy) {
    //     LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
    //     proxy = s.userVaipakamVaults[user];
    // }


    // ─── T-086 step 7 — Seaport prepay-listing narrow entries ───────────


    /// @notice #3431 — this vault hashed an order it makes and will answer
    ///         ERC-1271 for it, to `verifier` only (Seaport or the 1inch
    ///         order protocol).
    event OrderHashRegistered(bytes32 indexed orderHash, address indexed verifier);

    /// @notice Emitted when the diamond clears an order hash (cancel /
    ///         cancelExpired / post-fill / teardown).
    event ListingOrderHashRevoked(bytes32 indexed orderHash);

    /// @dev #3431 — an order's terms name another maker or offerer than this
    ///      vault (or one of its own listing escrows).
    error OrderNotThisVaults(address maker);
    /// @dev #3431 — a listing names a conduit key this vault code does not
    ///      accept (#3437 step 5: the current one or an earlier one listed).
    error OrderConduitRefused(bytes32 conduitKey);
    /// @dev #3437 step 5 — the earlier guards or conduits given at
    ///      construction are out of order, repeated, repeat the current entry,
    ///      or leave a conduit without its key.
    error PriorEndpointsInvalid();
    /// @dev The vault code was built without a treasury to pay fees to.
    error TreasuryZero();
    /// @notice #3379 B3 part 2c-2 — the code set named at construction does
    ///         not hold both code contracts.
    error VaultCodeSetIncomplete(address codeSet);
    /// @dev #3431 — the protocol this order needs is not set in this code.
    error OrderProtocolUnset();
    /// @dev #3431 — {swapOut}'s adapter took more than offered, or delivered
    ///      less than the floor; or the adapter is refused.
    error SwapOutcomeRefused();


    /// @dev Caller-passed zero `orderHash` to a register / revoke.
    ///      Seaport never produces a zero hash so it's an obvious
    ///      sentinel the vault rejects.
    error ZeroOrderHash();



    /**
     * @notice #3431 — register a Seaport listing this vault (or one of its
     *         listing escrows) offers, from its TERMS. The vault checks the
     *         offerer and the conduit key and asks Seaport for the hash
     *         itself, so it can only ever answer for an order of that shape.
     * @dev    Diamond-gated. Stage B1 checks the offerer and the conduit;
     *         the payment legs are checked against the owner's signed terms
     *         from Stage B3 (the listing-hash rule). Until then the Diamond
     *         builds them and the listing's zone checks them at fill.
     * @param  c          The order components, `counter` included.
     * @param  escrowKey  0 for an order this vault offers; the listing key
     *                    when its offerer is this vault's escrow for it.
     * @return orderHash  Seaport's hash of `c`.
     */
    function registerSeaportOrder(OrderComponents calldata c, bytes32 escrowKey)
        external
        onlyDiamond
        returns (bytes32 orderHash)
    {
        address seaport = SEAPORT;
        if (seaport == address(0)) revert OrderProtocolUnset();
        address offerer = c.offerer;
        // Asked through this vault's own entry, which the lockers' code answers.
        if (
            offerer
                != (
                    escrowKey == bytes32(0)
                        ? address(this)
                        : VaultListingLockers(address(this)).listingEscrowAddress(escrowKey)
                )
        ) revert OrderNotThisVaults(offerer);
        if (!isAcceptedConduitKey(c.conduitKey)) revert OrderConduitRefused(c.conduitKey);
        orderHash = ISeaportOrderHash(seaport).getOrderHash(c);
        // Seaport asks a contract signer about the EIP-712 digest of the order,
        // never about the order hash (`SignatureVerification`, Seaport 1.6).
        (, bytes32 domainSeparator,) = ISeaportOrderHash(seaport).information();
        _recordOrder(orderHash, keccak256(abi.encodePacked(hex"1901", domainSeparator, orderHash)), seaport);
    }

    /**
     * @notice #3431 — register a 1inch limit order this vault makes (the
     *         swap-to-repay order), from its TERMS: the vault checks it is the
     *         maker and asks the order protocol for the hash itself.
     * @dev    Diamond-gated. The receiver is the Diamond, which repays the
     *         loan inside the fill's post-hook (stated in the design, B1 §7).
     */
    function registerLimitOrder(IOrderMixin.Order calldata o)
        external
        onlyDiamond
        returns (bytes32 orderHash)
    {
        address lop = ORDER_PROTOCOL;
        if (lop == address(0)) revert OrderProtocolUnset();
        address maker = AddressLib.get(o.maker);
        if (maker != address(this)) revert OrderNotThisVaults(maker);
        orderHash = IOrderMixin(lop).hashOrder(o);
        // The 1inch protocol's order hash is already the digest it asks about.
        _recordOrder(orderHash, orderHash, lop);
    }

    /// @dev The one place an order of this vault becomes answerable.
    /// @param orderHash The order's id: what the Diamond stores and revokes by.
    /// @param asked     What `verifier` will ask {isValidSignature} about.
    /// @param verifier  The one protocol answered for it.
    function _recordOrder(bytes32 orderHash, bytes32 asked, address verifier) private {
        if (orderHash == bytes32(0)) revert ZeroOrderHash();
        _orderAskedAs[asked] = orderHash;
        _orderVerifier[orderHash] = verifier;
        emit OrderHashRegistered(orderHash, verifier);
    }

    /**
     * @notice Clear an order hash so the vault's ERC-1271 stops answering
     *         for that order. Idempotent: clearing an already-cleared hash
     *         is a no-op.
     * @dev    This ends the vault's signature, not by itself every fill: an
     *         order somebody registered with `Seaport.validate()` before is
     *         never asked about again. What refuses such an order is its zone,
     *         the listing executor, whose record every cancel clears too.
     * @dev    Diamond-gated. Called by every cancel path
     *         (borrower cancel + permissionless grace-expired)
     *         and by the executor-finalize callback after a
     *         successful Seaport fill; and (#1566 S3e) by every
     *         swap-to-repay teardown and by its fill's post-hook.
     */
    function revokeListingOrderHash(bytes32 orderHash) external onlyDiamond {
        if (orderHash == bytes32(0)) revert ZeroOrderHash();
        delete _orderVerifier[orderHash];
        emit ListingOrderHashRevoked(orderHash);
    }


    // ─── #3205 part 2 — the one door out ───────────────────────────────

    /// @notice A movement out of this vault, as the vault checked and made it.
    event VaultTransferOut(
        VaultOutflowTypes.OutflowClass indexed class_,
        address indexed asset,
        address indexed to,
        uint256 tokenId,
        uint256 amount,
        uint256 ref
    );
    /// @notice A just-in-time allowance opened.
    event VaultGrantOpened(address indexed asset, address indexed spender, uint256 tokenId, uint256 amount, uint256 ref);
    /// @notice A just-in-time allowance closed; `consumed` is what the spender
    ///         took (ERC-20 units, or 1 for an ERC-721 that left).
    event VaultGrantClosed(address indexed asset, address indexed spender, uint256 tokenId, uint256 consumed, uint256 ref);

    /// @dev The destination is not one `class_` may reach.
    error OutflowDestinationRefused(VaultOutflowTypes.OutflowClass class_, address to);
    /// @dev A grant names a spender other than its class's constant, or an asset kind
    ///      the vault never grants (ERC-1155).
    error GrantRefused(VaultOutflowTypes.GrantClass class_, address spender);
    /// @dev A just-in-time allowance is open: nothing else leaves until it closes.
    error GrantOpen(uint256 ref);
    error ZeroOutflow();

    /// @dev The one open just-in-time allowance (§3.5 rule 2). `spender` 0 =
    ///      none. While it is open the vault refuses every other outflow and
    ///      grant, so an allowance can never be combined with a second door.
    struct OpenGrant {
        VaultOutflowTypes.AssetKind kind;
        address asset;
        uint256 tokenId;
        uint256 amount;
        address spender;
        uint8 lienClass;
        uint256 ref;
    }
    OpenGrant private _openGrant;

    /// @dev Set by {grantAllowance} for the rest of its transaction: within
    ///      the transaction that opened a grant only the Diamond may close it,
    ///      so a party reentering during the fill (a Seaport order's own
    ///      recipient, say) cannot close it first and leave the Diamond's
    ///      close nothing to book. Transient: no storage slot, gone at the end
    ///      of the transaction, after which anyone may close a leftover grant.
    bool private transient _grantOpenedThisTx;

    /// @dev #3431 — the order hashes this vault computed from terms it was
    ///      given, each with the one protocol whose ERC-1271 query it answers
    ///      (Seaport or the 1inch order protocol). 0 = not one of its orders.
    mapping(bytes32 => address) private _orderVerifier;

    /// @dev #3393 — the wallet this vault was created for; its CREATE2 salt.
    ///      Written once, at initialize.
    address private creationOwner;

    /// @dev What a protocol asks {isValidSignature} about => the order hash it
    ///      stands for: Seaport asks about the order's EIP-712 digest, the
    ///      1inch protocol about the order hash itself. Never cleared: an
    ///      entry answers nothing without its order's `_orderVerifier`, which
    ///      a revoke deletes, so a revoke needs only the order hash.
    mapping(bytes32 => bytes32) private _orderAskedAs;

    /**
     * @notice Move one asset out of this vault (#3205 part 2, §3.1). The ONLY
     *         way value leaves a vault at the Diamond's call.
     * @dev    Diamond-gated, and then checked here on the vault's own
     *         knowledge (layer 2, §3.3): the Diamond's policy host has
     *         already checked intent against loan state (layer 1). Stage A
     *         checks the destination; Stage B (#3379) adds the owner-signed
     *         lien bound on the amount. Refused while a grant is open.
     */
    function transferOut(VaultOutflowTypes.Outflow calldata o) external onlyDiamond {
        _requireIdle();
        if (o.amount == 0 || o.to == address(0)) revert ZeroOutflow();
        // A listing's lot goes into its own locker by the lockers' code, which
        // checks the locker, measures what arrived and records it.
        if (o.class_ == VaultOutflowTypes.OutflowClass.ListingEscrow) {
            _run(LISTING_LOCKERS, abi.encodeCall(VaultListingLockers.moveLotIn, (o)));
            return;
        }
        if (!_destinationAllowed(o)) revert OutflowDestinationRefused(o.class_, o.to);
        _requireOwnerPayment(o);
        // #4534 — a payment to the recovery address (an escape or a
        // clawback) ends every refill rule the owner signed before it.
        if (o.class_ == VaultOutflowTypes.OutflowClass.Recovery) {
            (bool ok, bytes memory ret) = LEDGER.delegatecall(abi.encodeCall(VaultLedger.noteRecoveryOut, ()));
            if (!ok) {
                assembly ("memory-safe") {
                    revert(add(ret, 0x20), mload(ret))
                }
            }
        }
        if (o.kind != VaultOutflowTypes.AssetKind.ERC20) {
            LibVaultCommitmentsStorage.noteExit(o.asset, o.tokenId);
        }
        if (o.kind == VaultOutflowTypes.AssetKind.ERC20) {
            IERC20(o.asset).safeTransfer(o.to, o.amount);
        } else if (o.kind == VaultOutflowTypes.AssetKind.ERC721) {
            IERC721(o.asset).safeTransferFrom(address(this), o.to, o.tokenId);
        } else {
            IERC1155(o.asset).safeTransferFrom(address(this), o.to, o.tokenId, o.amount, "");
        }
        emit VaultTransferOut(o.class_, o.asset, o.to, o.tokenId, o.amount, o.ref);
    }

    /// @notice Take something somebody sent to one of this vault's listing
    ///         lockers into this vault; see
    ///         `VaultListingLockers.takeOutOfLocker`. Only the owner wallet, and
    ///         refused while anything else has a claim on this vault's
    ///         balances: an open allowance, a sale or a loan within one call.
    function takeOutOfLocker(address, VaultOutflowTypes.AssetKind, address, uint256) external returns (uint256) {
        _requireIdle();
        _return(_delegate(LISTING_LOCKERS, msg.data));
    }

    /**
     * @notice Open a just-in-time allowance for the transaction that uses it
     *         (§3.5). One at a time; the Diamond closes it in the same
     *         transaction ({closeGrant}), and anyone may close a leftover one.
     * @dev    The spender must belong to the registry set its class names.
     *         ERC-20 and ERC-721 only: the vault never grants an operator-wide
     *         approval (rule 3); an ERC-1155 listing goes through an escrow.
     */
    function grantAllowance(VaultOutflowTypes.Grant calldata g) external onlyDiamond {
        _requireIdle();
        if (g.kind == VaultOutflowTypes.AssetKind.ERC1155) revert GrantRefused(g.class_, g.spender);
        _requireSpender(g.class_, g.spender);
        _openGrant = OpenGrant({kind: g.kind, asset: g.asset, tokenId: g.tokenId, amount: g.amount, spender: g.spender, lienClass: g.lienClass, ref: g.ref});
        _grantOpenedThisTx = true;
        if (g.kind == VaultOutflowTypes.AssetKind.ERC20) {
            IERC20(g.asset).forceApprove(g.spender, g.amount);
        } else {
            LibVaultCommitmentsStorage.noteExit(g.asset, g.tokenId);
            IERC721(g.asset).approve(g.spender, g.tokenId);
        }
        emit VaultGrantOpened(g.asset, g.spender, g.tokenId, g.amount, g.ref);
    }

    /**
     * @notice Close the open allowance, if any, and report what the spender
     *         took. Within the transaction that opened it only the Diamond
     *         may (it books what was taken); afterwards anyone may, since a
     *         leftover grant can only be reduced (§3.5 rule 2). It stays
     *         open while the platform is paused: it reads no pause, because
     *         closing can only reduce what the vault has exposed (#3969).
     * @dev    Consumption is measured from the approval itself, never from the
     *         vault's balance, so a donation in the meantime cannot mask a
     *         spend. ERC-721: if the vault no longer owns the token the token
     *         contract already cleared the approval, so nothing is called (an
     *         `approve` would revert and roll back a good fill).
     * @return consumed ERC-20 units taken, or 1 for an ERC-721 that left; 0
     *         when nothing was open.
     */
    function closeGrant() external returns (uint256 consumed) {
        OpenGrant memory g = _openGrant;
        if (g.spender == address(0)) return 0;
        if (_grantOpenedThisTx && msg.sender != diamond) revert NotAuthorized();
        delete _openGrant;
        if (g.kind == VaultOutflowTypes.AssetKind.ERC20) {
            uint256 left = IERC20(g.asset).allowance(address(this), g.spender);
            consumed = left >= g.amount ? 0 : g.amount - left;
            if (left != 0) IERC20(g.asset).forceApprove(g.spender, 0);
        } else if (IERC721(g.asset).ownerOf(g.tokenId) == address(this)) {
            IERC721(g.asset).approve(address(0), g.tokenId);
        } else {
            consumed = 1;
        }
        emit VaultGrantClosed(g.asset, g.spender, g.tokenId, consumed, g.ref);
    }

    /// @notice #3431 — a swap out of this vault, as the vault measured it.
    event VaultSwapOut(
        address indexed assetIn,
        address indexed assetOut,
        address indexed to,
        address adapter,
        uint256 spent,
        uint256 received,
        uint256 ref
    );

    /// @dev #3431 — set for the length of a {swapOut}: no other outflow,
    ///      grant or swap may run while the adapter holds an allowance.
    bool private transient _swapping;

    /**
     * @notice #3431 — sell at most `w.maxIn` of one ERC-20 through an adapter
     *         on the fixed swap interface, in one call, judged by its result.
     * @dev    Diamond-gated. This entry holds the recipient rule and the
     *         exclusion (refused while a grant is open, a swap or a flash
     *         runs) and marks the vault busy for the call. The body
     *         (`VaultOutsideCalls.swapOut`, by delegatecall, with this
     *         entry's own signature) refuses an adapter that is not a
     *         contract, this vault, the Diamond or either asset, and measures
     *         this vault's input balance and the recipient's output balance
     *         around the call, so the adapter can take no more than `maxIn`
     *         and must deliver at least `minOut`; the allowance is opened and
     *         closed inside the call.
     * @return spent    What the adapter took of `assetIn`.
     * @return received What the recipient's `assetOut` balance rose by.
     */
    function swapOut(VaultOutflowTypes.SwapOut calldata w) external onlyDiamond returns (uint256, uint256) {
        _requireIdle();
        address to = w.to;
        if (to != address(this) && (to != ownerWallet || _protectedLocked()) && !_isHolderVault(to, w.positionToken)) {
            revert OutflowDestinationRefused(VaultOutflowTypes.OutflowClass.SwapAdapter, to);
        }
        _swapping = true;
        bytes memory ret = _delegate(OUTSIDE_CALLS, msg.data);
        _swapping = false;
        _return(ret);
    }

    // ─── #3748 — lend for one transaction, judged by the outcome ─────────

    /// @notice #3748 — this vault lent `amount` of `asset` to `receiver` for
    ///         one transaction and ended it `gained` richer. Logged by the
    ///         `VaultOutsideCalls` body, which declares it byte-identical.
    event VaultFlashOut(address indexed asset, address indexed receiver, uint256 amount, uint256 fee, uint256 gained);

    /// @dev A flash call is running on this vault.
    error FlashRunning();
    /// @dev The flash call's receiver, delivery or closing balance was
    ///      refused (raised by the `VaultOutsideCalls` body).
    error FlashOutcomeRefused();

    /// @dev #3748 — set for the length of a {flashOut}: no other outflow,
    ///      grant, swap or flash may run while this vault's lent amount is out.
    bool private transient _flashing;

    /// @dev Nothing else holds this vault's funds or an allowance on them:
    ///      no open grant ({GrantOpen}), no swap ({SwapOutcomeRefused}) and no
    ///      flash ({FlashRunning}). Every outflow, grant, swap and flash
    ///      opens with it.
    function _requireIdle() private view {
        if (_openGrant.spender != address(0)) revert GrantOpen(_openGrant.ref);
        if (_swapping) revert SwapOutcomeRefused();
        if (_flashing) revert FlashRunning();
    }

    /**
     * @notice #3748 — lend `amount` of one ERC-20 to `receiver` for the rest
     *         of this call, and end the call holding at least what this vault
     *         held plus `fee`, or revert.
     * @dev    Diamond-gated (layer 1 chose the source and its consent). This
     *         entry holds the exclusion: refused while a grant is open, a swap
     *         runs or another flash runs on this vault, and it marks the vault
     *         busy for the call. The body (`VaultOutsideCalls.flashOut`, by delegatecall)
     *         measures the vault's own balance before and after, sends, calls
     *         the vault's own Diamond's `flashContinue()` between the send and
     *         the closing check, and refuses a receiver that is not a
     *         contract, is this vault, the Diamond or the asset, or does not
     *         receive the whole amount.
     * @return gained What this vault's balance rose by over the call (at
     *         least `fee`).
     */
    function flashOut(address, uint256, uint256, address) external onlyDiamond returns (uint256) {
        _requireIdle();
        _flashing = true;
        // The body (`VaultOutsideCalls.flashOut`) carries this entry's own
        // signature, so the call and its answer pass through unchanged.
        bytes memory ret = _delegate(OUTSIDE_CALLS, msg.data);
        _flashing = false;
        _return(ret);
    }

    /// @dev End the call returning `ret` as it came from the delegated body.
    function _return(bytes memory ret) private pure {
        assembly ("memory-safe") {
            return(add(ret, 0x20), mload(ret))
        }
    }

    /// @notice The open allowance, if any (`spender` 0 = none).
    function openGrant()
        external
        view
        returns (address asset, address spender, uint256 tokenId, uint256 amount, uint8 lienClass, uint256 ref)
    {
        OpenGrant storage g = _openGrant;
        return (g.asset, g.spender, g.tokenId, g.amount, g.lienClass, g.ref);
    }

    /// @dev Layer 2 (§3.3): whether `o.to` is a destination `o.class_` may
    ///      reach, on what this vault can establish without the Diamond.
    function _destinationAllowed(VaultOutflowTypes.Outflow calldata o) private view returns (bool) {
        VaultOutflowTypes.OutflowClass c = o.class_;
        if (c == VaultOutflowTypes.OutflowClass.Owner) {
            if (_protectedLocked()) return false;
            if (o.to == ownerWallet) return true;
            // Codex #3489 r5 — once a replacement moved the owner record, a
            // manager with protected mode on is paid into ITS OWN vault (the
            // outflow policy redirects it there), so its own delay and lock
            // still hold: the vault its owner record derives, never this one.
            return ownerWallet != creationOwner && o.to != address(this) && _isGenuineVault(o.to)
                && IVaultOwnerView(o.to).vaultCreationOwner() == ownerWallet;
        }
        // #3379 B2 — an allowlisted destination is one on this vault's OWN
        // protected record, finalized after its delay, while not locked.
        if (c == VaultOutflowTypes.OutflowClass.OwnerAllowlisted) {
            LibVaultProtectionStorage.Layout storage pl = LibVaultProtectionStorage.layout();
            // A replaced account pays only its manager (Codex #3489 r6).
            if (!pl.enabled || pl.locked || pl.retired) return false;
            if (pl.allow[o.to].active) return true;
            // Codex #3489 r1 — a destination that has protected mode on is
            // paid into ITS vault (the outflow policy redirects it there): the
            // vault created for an allowlisted wallet, which this vault proves
            // from the address its creation owner derives.
            if (!_isGenuineVault(o.to) || o.to == address(this)) return false;
            return pl.allow[IVaultOwnerView(o.to).vaultCreationOwner()].active;
        }
        if (
            c == VaultOutflowTypes.OutflowClass.PositionHolder || c == VaultOutflowTypes.OutflowClass.Counterparty
                || c == VaultOutflowTypes.OutflowClass.Consolidation || c == VaultOutflowTypes.OutflowClass.OfferHolder
                || c == VaultOutflowTypes.OutflowClass.AdvanceToHolder
        ) {
            return _isHolderVault(o.to, o.positionToken);
        }
        if (c == VaultOutflowTypes.OutflowClass.Treasury) return TREASURY != address(0) && o.to == TREASURY;
        // #4137 — the retired class pays no one.
        if (c == VaultOutflowTypes.OutflowClass.Retired11) return false;
        // #3431 — a swap leaves only through {swapOut}, judged by its result;
        // a plain transfer to an adapter is never a destination.
        if (c == VaultOutflowTypes.OutflowClass.SwapAdapter) return false;
        if (c == VaultOutflowTypes.OutflowClass.DiamondTransient) return o.to == diamond;
        if (
            c == VaultOutflowTypes.OutflowClass.ClaimCustody || c == VaultOutflowTypes.OutflowClass.PrincipalToBorrower
                || c == VaultOutflowTypes.OutflowClass.MatchedCounterparty
                || c == VaultOutflowTypes.OutflowClass.IntegratorShare
                || c == VaultOutflowTypes.OutflowClass.AdvanceRepayment
        ) {
            return _isGenuineVault(o.to);
        }
        // #3246 part 2 — the recovery address in force on this vault's OWN
        // record, or the genuine vault created for it when that address is
        // itself a protected account (the outflow policy redirects it there).
        // No trigger names it: the record does.
        if (c == VaultOutflowTypes.OutflowClass.Recovery) {
            address r = LibVaultProtectionStorage.recoveryInForce(LibVaultProtectionStorage.layout());
            if (r == address(0)) return false;
            if (o.to == r) return true;
            return o.to != address(this) && _isGenuineVault(o.to) && IVaultOwnerView(o.to).vaultCreationOwner() == r;
        }
        // Stage A residuals, checked by the Diamond only until Stage B3
        // (#3379): the incentive and liquidation-buyer actors (bounded by the
        // lien's budgets), a referral share's inviter (the Diamond derives it
        // from the new user's own binding, #3722) and a recorded seller (the
        // signed sale terms). None
        // may name this vault or the Diamond.
        return o.to != address(this) && o.to != diamond;
    }

    /// @dev Whether `to` is the vault of whoever holds `positionToken` now:
    ///      a genuine vault (the same BeaconProxy code as this one, §3.4) whose
    ///      own owner record is that holder, read from the PositionNFT core.
    ///      This vault itself qualifies when its own owner is the holder (two
    ///      positions of one holder).
    function _isHolderVault(address to, uint256 positionToken) private view returns (bool) {
        if (POSITION_NFT == address(0)) return false;
        address holder = IPositionHolderView(POSITION_NFT).holderOf(positionToken);
        if (holder == address(0)) return false;
        // #3379 B2 — a holder's vault is the one created for them: its
        // creation owner is the holder. A verified primary replacement moves
        // the owner record, not the vault, so positions held by the replaced
        // wallet keep paying the vault its new owner now controls.
        if (to == address(this)) return creationOwner == holder;
        if (!_isGenuineVault(to)) return false;
        return IVaultOwnerView(to).vaultCreationOwner() == holder;
    }

    /// @dev Whether `to` runs the same BeaconProxy code as this vault (§3.4):
    ///      every genuine vault has one code hash, set by the immutable beacon.
    function _isGenuineVault(address to) private view returns (bool) {
        if (to == address(this)) return true;
        if (to.code.length == 0 || to.codehash != address(this).codehash) return false;
        // #3393 — and its address is the one its own creation owner derives
        // (CREATE2 by the Diamond, salted by that owner, under this vault's
        // beacon): a BeaconProxy anyone else deployed, whatever owner record
        // it carries, sits at another address.
        try IVaultOwnerView(to).vaultCreationOwner() returns (address creator) {
            return creator != address(0) && to == vaultAddressOf(creator);
        } catch {
            return false;
        }
    }

    // ─── #3379 B2 — protected mode, held by the vault ─────────────────

    /// @dev The protection code is not set in this vault code.
    error ProtectionUnset();
    /// @dev Only the protection code, running in this vault, may write the owner.
    error NotProtection();

    /// @notice The owner record moved to `newOwner` on a verified primary
    ///         replacement.
    event VaultOwnerReplaced(address indexed previousOwner, address indexed newOwner);

    /**
     * @notice Run one protected-mode write: this vault delegatecalls its
     *         fixed `VaultProtection` code with `data`. Open to anyone: the
     *         protection code authorizes every write itself (a direct call
     *         from the key, or the key's signature), and it writes only this
     *         vault's protected record and, on a replacement, its owner.
     */
    function protect(bytes calldata data) external returns (bytes memory) {
        address code = PROTECTION;
        if (code == address(0)) revert ProtectionUnset();
        return _delegate(code, data);
    }

    /**
     * @notice #3379 B3 — run one write to this vault's balance record: this
     *         vault delegatecalls its fixed `VaultLedger` code with `data`.
     *         The ledger code authorizes every write itself.
     */
    function ledger(bytes calldata data) external returns (bytes memory) {
        return _delegate(LEDGER, data);
    }

    /**
     * @notice #4230 — run one step of, or read, this vault's own line of the
     *         withdrawal limit: this vault delegatecalls its fixed
     *         `VaultLimit` code with `data`. That code authorizes every step
     *         itself; the owner and each signer may end a waiting withdrawal
     *         here directly.
     */
    function limit(bytes calldata data) external returns (bytes memory) {
        return _delegate(_limitCode(), data);
    }

    /// @dev This vault code has no withdrawal limit to ask: no payment to a
    ///      wallet is made.
    error LimitUnset();

    function _limitCode() private view returns (address code) {
        code = LIMIT;
        if (code.code.length == 0) revert LimitUnset();
    }

    /// @dev An outflow to the owner (its wallet, an allowlisted address or its
    ///      recovery address) is checked twice here, by delegatecall, on this
    ///      vault's own records. #3379 B3: it takes only what the balance
    ///      record shows as free (`VaultLedger.requireOwnerFree`; the Diamond's
    ///      own check is the tighter one, it also keeps queued payouts back).
    ///      #4230: the vault's own line of the withdrawal limit lets it go
    ///      (`VaultLimit.limitPay`; `o.ref` is the waiting withdrawal it pays,
    ///      0 for none). Both hold when the Diamond's do not.
    function _requireOwnerPayment(VaultOutflowTypes.Outflow calldata o) private {
        VaultOutflowTypes.OutflowClass c = o.class_;
        if (
            c != VaultOutflowTypes.OutflowClass.Owner && c != VaultOutflowTypes.OutflowClass.OwnerAllowlisted
                && c != VaultOutflowTypes.OutflowClass.Recovery
        ) return;
        bool erc20 = o.kind == VaultOutflowTypes.AssetKind.ERC20;
        _run(LEDGER, abi.encodeCall(VaultLedger.requireOwnerFree, (erc20, o.asset, o.tokenId, o.amount)));
        _run(
            _limitCode(),
            abi.encodeCall(
                VaultLimit.limitPay,
                (o.ref, c == VaultOutflowTypes.OutflowClass.Recovery, erc20, o.asset, o.tokenId, o.amount, o.to)
            )
        );
    }

    function _run(address code, bytes memory data) private {
        (bool ok, bytes memory ret) = code.delegatecall(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }

    function _delegate(address code, bytes calldata data) private returns (bytes memory result) {
        bool ok;
        (ok, result) = code.delegatecall(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(result, 0x20), mload(result))
            }
        }
    }

    /// @notice The owner record follows a replacement the protection code
    ///         verified. Callable only by this vault itself (the protection
    ///         code, running here, calls it).
    function setOwnerFromProtection(address newOwner) external {
        if (msg.sender != address(this)) revert NotProtection();
        address previous = ownerWallet;
        ownerWallet = newOwner;
        emit VaultOwnerReplaced(previous, newOwner);
    }

    /// @notice The protected record's state, as the Diamond and the app read it.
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
        )
    {
        LibVaultProtectionStorage.Layout storage l = LibVaultProtectionStorage.layout();
        return (l.enabled, l.locked, l.delay, l.cooldownUntil, l.lockedBy, l.signers, l.allowlist);
    }

    /// @notice The Diamond this vault serves.
    function vaultDiamond() external view returns (address) {
        return diamond;
    }

    /// @notice The four facts every Diamond read of protected mode needs, in
    ///         one call: on, locked, the delay, and the owner record.
    ///      `retired` is the one-way latch the first replacement sets (Codex
    ///      #3489 r4), never derived from the owner record.
    function protectionCore()
        external
        view
        returns (bool enabled, bool locked, uint32 delay, address owner, bool retired)
    {
        LibVaultProtectionStorage.Layout storage l = LibVaultProtectionStorage.layout();
        return (l.enabled, l.locked, l.delay, ownerWallet, l.retired);
    }

    /// @notice #3246 part 2 — whether this replaced account's position tokens
    ///         may move to the wallet that replaced it now
    ///         ({LibVaultProtectionStorage.positionMoveOpen}), and the pending
    ///         request's maturity (0 = none alive). `PositionNFT.recover`
    ///         reads it.
    function positionMoveState() external view returns (bool open, uint64 readyAt) {
        LibVaultProtectionStorage.Layout storage l = LibVaultProtectionStorage.layout();
        return (LibVaultProtectionStorage.positionMoveOpen(l), LibVaultProtectionStorage.positionMovePending(l));
    }

    /**
     * @notice What this vault says about its account's position tokens, for
     *         the token contract, which asks it at every plain move, approval,
     *         unlock and shorter lock delay and keeps no list of the cases.
     * @dev    The shape is fixed for good: every version of the vault code
     *         answers it as here, because a pinned vault runs older code and
     *         the token contract never changes. A version without it freezes
     *         its vaults' plain moves.
     * @return servedDiamond The Diamond this vault serves.
     * @return createdFor    The account it was created for.
     * @return decides       The unlock is asked here, not at the token
     *                       contract: protected mode is on, or the account is
     *                       held.
     * @return held          The tokens make no plain move: the account is
     *                       locked, protected mode or not, or was replaced or
     *                       recovered.
     * @return lockCount     How many locks this vault has taken; only rises.
     */
    function positionLockState()
        external
        view
        returns (address servedDiamond, address createdFor, bool decides, bool held, uint64 lockCount)
    {
        LibVaultProtectionStorage.Layout storage l = LibVaultProtectionStorage.layout();
        held = l.locked || l.retired || l.recovered;
        return (diamond, creationOwner, l.enabled || held, held, l.lockCount);
    }

    /// @notice Codex #3489 r5 — how many locks the protection record has taken
    ///         (every lock call counts). The Diamond applies a lock's platform
    ///         effects once per count.
    function protectionLockCount() external view returns (uint64) {
        return LibVaultProtectionStorage.layout().lockCount;
    }

    /// @notice #3344 — the protection epoch: bumped by a lock, a replacement
    ///         and a switch-off. The Diamond's Ready balance counts only while
    ///         the epoch it was set in is current.
    function protectionEpoch() external view returns (uint64) {
        return LibVaultProtectionStorage.layout().epoch;
    }

    /// @notice How many times this record's signer set has gone from
    ///         non-empty to empty (Codex #3489 r14): the Diamond's co-sign
    ///         requirement binds only under the number it was set at.
    function protectionSignersEmptied() external view returns (uint64) {
        return LibVaultProtectionStorage.layout().signersEmptied;
    }

    /// @notice #3246 part 2 — the recovery address and the recovered state:
    ///         the address in force now (0 = none), a pending setting or
    ///         change still waiting and when it comes into force, and whether
    ///         (and since when) the account was clawed back.
    function protectionRecovery()
        external
        view
        returns (address inForce, address pending, uint64 pendingAt, bool recovered, uint64 recoveredAt)
    {
        LibVaultProtectionStorage.Layout storage l = LibVaultProtectionStorage.layout();
        inForce = LibVaultProtectionStorage.recoveryInForce(l);
        pending = LibVaultProtectionStorage.recoveryPending(l);
        if (pending != address(0)) pendingAt = l.pendingRecoveryAt;
        return (inForce, pending, pendingAt, l.recovered, l.recoveredAt);
    }

    /// @notice `key`'s next signature nonce for `purpose`.
    function protectionNonce(address key, uint8 purpose) external view returns (uint256) {
        return LibVaultProtectionStorage.layout().nonces[key][purpose];
    }

    /// @dev Whether a lock holds owner-class outflows now, protection on or
    ///      off (VLT-710).
    function _protectedLocked() private view returns (bool) {
        return LibVaultProtectionStorage.layout().locked;
    }

    /// @notice #3393 — the address of `owner`'s vault: CREATE2 by the
    ///         Diamond, salted by `owner`, of a BeaconProxy for this vault's
    ///         own beacon. Every genuine vault sits at the address its
    ///         creation owner derives.
    function vaultAddressOf(address owner) public view returns (address) {
        address beacon = ERC1967Utils.getBeacon();
        bytes32 initCodeHash = IVaultBeaconInitHash(beacon).PROXY_INIT_CODE_HASH();
        return address(
            uint160(
                uint256(
                    keccak256(abi.encodePacked(bytes1(0xff), diamond, bytes32(uint256(uint160(owner))), initCodeHash))
                )
            )
        );
    }

    /// @notice #3393 — the wallet this vault was created for. Fixed: it is
    ///         what the vault's address is derived from. The owner record
    ///         ({vaultOwner}) follows a verified primary replacement; this
    ///         does not.
    function vaultCreationOwner() external view returns (address) {
        return creationOwner;
    }

    /// @dev THE rule for every spender right this vault grants or causes (a
    ///      just-in-time allowance, a listing escrow's conduit approval): the
    ///      spender must be the constant its class names (#3431): an accepted
    ///      conduit (#3437 step 5) for a marketplace conduit, ORDER_PROTOCOL
    ///      for an order taker. No
    ///      approval path may skip it.
    function _requireSpender(VaultOutflowTypes.GrantClass c, address spender) private view {
        bool ok = c == VaultOutflowTypes.GrantClass.Conduit
            ? isAcceptedConduit(spender)
            : spender != address(0) && spender == ORDER_PROTOCOL;
        if (!ok) revert GrantRefused(c, spender);
    }

    /**
     * @notice ERC-1271 signature-verification callback for the orders this
     *         vault makes: a Seaport listing whose offerer is this vault or
     *         one of its listing escrows, and (#1566 S3e) the 1inch
     *         swap-to-repay order whose maker is this vault.
     * @dev    `hash` is what the asking protocol signs over: for Seaport the
     *         EIP-712 digest of the order (its plain order hash is refused),
     *         for the 1inch protocol the order hash.
     *         #3431 — valid only for a hash this vault computed itself from
     *         the order's terms ({registerSeaportOrder} /
     *         {registerLimitOrder}), and only when the protocol it was hashed
     *         for is the one asking: Seaport directly, or one of this vault's
     *         own listing escrows on Seaport's behalf (the escrow answers
     *         only Seaport), or the 1inch order protocol. Any other caller,
     *         any other hash, and any revoked hash gets the invalid value.
     *         The `signature` argument is ignored: the vault holds no key.
     *         While the platform is paused every hash gets the invalid value
     *         (VLT-066); the orders come back with the unpause.
     */
    function isValidSignature(bytes32 hash, bytes calldata /* signature */)
        external
        view
        returns (bytes4)
    {
        address verifier = _orderVerifier[_orderAskedAs[hash]];
        if (verifier == address(0)) return 0xffffffff;
        // VLT-066: while the platform is paused every order reads as unsigned,
        // so no order this vault made can fill during the pause, whether or not
        // its fill calls the platform. An unreadable pause reads as paused.
        if (_platformPaused()) return 0xffffffff;
        if (msg.sender == verifier || (verifier == SEAPORT && LibVaultLockersStorage.isLocker(msg.sender))) {
            return 0x1626ba7e;
        }
        return 0xffffffff;
    }

    /// @dev The platform's pause as the Diamond reports it; a failed or
    ///      malformed read counts as paused (the safe answer for a signature).
    function _platformPaused() private view returns (bool) {
        (bool ok, bytes memory ret) = diamond.staticcall(abi.encodeWithSignature("paused()"));
        return !ok || ret.length < 32 || abi.decode(ret, (bool));
    }

    /// @notice The protocol whose ERC-1271 query this vault answers for
    ///         `orderHash` (Seaport or the 1inch order protocol); 0 if none.
    function orderVerifier(bytes32 orderHash) external view returns (address) {
        return _orderVerifier[orderHash];
    }

    /**
     * @notice Sets the temporary user (renter) of a rented ERC-721.
     * @dev Single-slot: replaces the token's one row, or clears it when
     *      `user` is zero. Forwards to IERC4907.setUser when the NFT
     *      supports it, each collection call capped at
     *      {COLLECTION_CALL_GAS}: a refused forward reverts an opening
     *      ({RenterForwardRefused}) and only logs a clearing
     *      ({RenterForwardFailed}), so a collection can never hold a close-out.
     *      ERC-1155 rentals use {setRental1155} instead, whose
     *      rows are per rental (#902): this function wipes every row for the
     *      token, which is correct only for a token that can be rented once
     *      at a time.
     * @param nftContract The NFT contract address.
     * @param tokenId The token ID.
     * @param user The temporary user address.
     * @param expires The UNIX timestamp for expiration.
     */
    function setUser(
        address nftContract,
        uint256 tokenId,
        address user,
        uint64 expires
    ) external onlyDiamond {
        // ERC-721 single-slot semantics: replace the list with the new entry
        // (or clear it when `user` is zero, the reset path).
        delete _rentalEntries[nftContract][tokenId];
        if (user != address(0)) {
            _rentalEntries[nftContract][tokenId].push(
                RentalEntry({user: user, expires: expires, quantity: 1, rentalId: 0})
            );
        }
        if (!_supports4907(nftContract)) return;
        _requireCollectionGas();
        (bool ok, ) = nftContract.call{gas: COLLECTION_CALL_GAS}(
            abi.encodeCall(IERC4907.setUser, (tokenId, user, expires))
        );
        if (ok) return;
        // An opening fails closed. A clearing never does: the record above
        // has already ended the rental, so a collection that refuses the
        // copy (or burns its gas) cannot hold a repayment, an early close, a
        // handover or a default. Its copy lapses at the expiry set at the
        // start.
        if (user != address(0)) revert RenterForwardRefused(nftContract, tokenId);
        emit RenterForwardFailed(nftContract, tokenId);
    }

    /// @dev Whether `nftContract` says it carries the ERC-4907 user role.
    ///      A capped static call: a revert, a short or malformed answer, or a
    ///      call that runs out of its gas all read as "no".
    function _supports4907(address nftContract) private view returns (bool) {
        _requireCollectionGas();
        (bool ok, bytes memory ret) = nftContract.staticcall{gas: COLLECTION_CALL_GAS}(
            abi.encodeCall(IERC165.supportsInterface, (type(IERC4907).interfaceId))
        );
        return ok && ret.length >= 32 && abi.decode(ret, (uint256)) == 1;
    }

    /// @dev Refuse unless a collection call can get its whole cap (the
    ///      63/64 rule, plus the call's own overhead).
    function _requireCollectionGas() private view {
        if (gasleft() < (COLLECTION_CALL_GAS * 64) / 63 + 10_000) revert CollectionCallGasShort();
    }

    /**
     * @notice Records, updates or removes ONE ERC-1155 rental of
     *         (nftContract, tokenId) held in this vault, leaving every other
     *         concurrent rental of the same token as it is (#902).
     * @dev Rows are keyed by `rentalId` (the Diamond passes the loan id), not
     *      by renter: two rentals of the same token, even to the same renter,
     *      are two rows, and closing one removes only its own. Passing
     *      `quantity == 0` or `user == address(0)` removes the row for
     *      `rentalId` (a no-op when there is none). Expired rows of OTHER
     *      rentals met on the way are pruned to bound storage growth: an
     *      expired rental confers no rights, and its own later close finds no
     *      row to remove. Adding a row when the token already has
     *      {MAX_CONCURRENT_RENTALS_1155} active rows reverts
     *      {TooManyConcurrentRentals}; an update or a removal never does.
     *      IERC4907 forwarding is skipped: ERC-1155 has no
     *      standard per-quantity user interface, so this vault is the
     *      integration surface for ERC-1155 rental reads.
     * @param nftContract The ERC-1155 contract.
     * @param tokenId     The token id rented.
     * @param rentalId    The rental this row records (the Diamond's loan id).
     * @param user        The renter, or zero to remove the rental's row.
     * @param expires     When the renter's rights end.
     * @param quantity    Units rented, or zero to remove the rental's row.
     */
    function setRental1155(
        address nftContract,
        uint256 tokenId,
        uint256 rentalId,
        address user,
        uint64 expires,
        uint256 quantity
    ) external onlyDiamond {
        if (quantity > type(uint128).max) revert QuantityOverflow();
        uint128 key = SafeCast.toUint128(rentalId);
        RentalEntry[] storage list = _rentalEntries[nftContract][tokenId];

        // Compact expired rows of other rentals and locate this rental's row.
        uint256 write;
        uint256 existingIdx = type(uint256).max;
        uint256 listLen = list.length;
        for (uint256 read; read < listLen; ) {
            RentalEntry memory e = list[read];
            if (e.rentalId == key) {
                existingIdx = write;
            } else if (e.expires < block.timestamp) {
                // drop expired others
                unchecked { ++read; }
                continue;
            }
            if (write != read) {
                list[write] = e;
            }
            unchecked {
                ++write;
                ++read;
            }
        }
        while (list.length > write) {
            list.pop();
        }

        if (quantity == 0 || user == address(0)) {
            if (existingIdx != type(uint256).max) {
                uint256 last = list.length - 1;
                if (existingIdx != last) {
                    list[existingIdx] = list[last];
                }
                list.pop();
            }
            return;
        }

        RentalEntry memory row = RentalEntry({
            user: user,
            expires: expires,
            quantity: SafeCast.toUint128(quantity),
            rentalId: key
        });
        if (existingIdx != type(uint256).max) {
            list[existingIdx] = row;
        } else {
            if (list.length >= MAX_CONCURRENT_RENTALS_1155) {
                revert TooManyConcurrentRentals(nftContract, tokenId);
            }
            list.push(row);
        }
    }

    /**
     * @notice Gets the current user of a rentable NFT.
     * @dev Returns the first still-active entry. ERC-721 rentals collapse to
     *      a single entry so this preserves standard 4907 semantics. For
     *      ERC-1155 with concurrent renters this returns the first active
     *      user; integrators needing the full set should read the per-entry
     *      state via a future enumeration helper.
     */
    function userOf(
        address nftContract,
        uint256 tokenId
    ) external view returns (address) {
        RentalEntry[] storage list = _rentalEntries[nftContract][tokenId];
        uint256 listLen = list.length;
        for (uint256 i; i < listLen; ) {
            if (list[i].expires >= block.timestamp) return list[i].user;
            unchecked { ++i; }
        }
        return address(0);
    }

    /**
     * @notice Returns the minimum active expiry across all concurrent rentals
     *         for (nftContract, tokenId), or 0 if none are active.
     */
    function userExpires(
        address nftContract,
        uint256 tokenId
    ) external view returns (uint64) {
        RentalEntry[] storage list = _rentalEntries[nftContract][tokenId];
        uint256 listLen = list.length;
        uint64 minExp;
        for (uint256 i; i < listLen; ) {
            uint64 exp = list[i].expires;
            if (exp >= block.timestamp && (minExp == 0 || exp < minExp)) {
                minExp = exp;
            }
            unchecked { ++i; }
        }
        return minExp;
    }

    /**
     * @notice Returns the active aggregate rented quantity for (nftContract,
     *         tokenId). Expired entries are excluded. For ERC-721 this is
     *         either 0 or 1; for ERC-1155 it is the sum of concurrent
     *         active-renter quantities recorded via {setRental1155}.
     */
    function userQuantity(
        address nftContract,
        uint256 tokenId
    ) external view returns (uint256) {
        RentalEntry[] storage list = _rentalEntries[nftContract][tokenId];
        uint256 listLen = list.length;
        uint256 total;
        for (uint256 i; i < listLen; ) {
            if (list[i].expires >= block.timestamp) {
                unchecked {
                    total += list[i].quantity;
                }
            }
            unchecked { ++i; }
        }
        return total;
    }

    // Receiver hooks for safe transfers — accept ONLY when the operator
    // is the Diamond, a self-call, or another Vaipakam vault. A vault moves
    // nothing except at the Diamond's call, so a delivery from another
    // vault is always a protocol move between two users' vaults (a default
    // to the lender, a payment credited to a protected account's vault);
    // the Diamond's vault registry says which addresses are vaults. Any
    // other operator means the NFT was pushed in directly by a third party;
    // we revert so the transfer fails atomically (no orphan asset, no
    // off-ledger balance). The owner's own send is not in this rule:
    // `VaultCommitments`, which hosts the receive hooks, books it itself and
    // asks this rule for every other sender. ERC-20 cannot be gated this way (no
    // callback) — frontend warning + operational sweep are the controls
    // there.

    /// @notice Whether `operator` may deliver an NFT into this vault inside
    ///         a step of the platform. The owner's own send is accepted beside
    ///         this rule (VLT-161).
    function acceptsNftFrom(address operator) external view returns (bool) {
        if (operator == diamond || operator == address(this)) return true;
        // #3205 part 2 — one of this vault's own listing escrows returning a lot.
        if (LibVaultLockersStorage.isLocker(operator)) return true;
        // Fail closed: a Diamond that cannot answer (no registry route)
        // accepts nothing beyond its own and the vault's own deliveries.
        try IVaultRegistryView(diamond).getVaultOwner(operator) returns (address user) {
            return user != address(0);
        } catch {
            return false;
        }
    }
    /**
     * @notice Every selector this code does not carry runs by delegatecall in
     *         `VaultProtectionReads` where it is one of that code's reads,
     *         in `VaultNftArrival` where it is an NFT receive hook or the read
     *         of a send, in `VaultListingLockers` where it is a step or read of
     *         a listing's locker, and in `VaultCommitments` otherwise: the commitment
     *         steps. That code authorizes each step itself, and refuses
     *         anything it does not carry.
     */
    fallback() external {
        address code = _isProtectionRead(msg.sig)
            ? PROTECTION_READS
            : _isNftArrival(msg.sig)
                ? NFT_ARRIVAL
                : _isListingLocker(msg.sig) ? LISTING_LOCKERS : COMMITMENTS;
        // Uses memory past the free pointer as scratch only and ends the call,
        // which the memory-safety rule permits.
        assembly ("memory-safe") {
            let p := mload(0x40)
            calldatacopy(p, 0, calldatasize())
            let ok := delegatecall(gas(), code, p, calldatasize(), 0, 0)
            returndatacopy(p, 0, returndatasize())
            if iszero(ok) { revert(p, returndatasize()) }
            return(p, returndatasize())
        }
    }

    /// @dev The hooks and the read {VaultNftArrival} carries.
    function _isNftArrival(bytes4 sel) private pure returns (bool) {
        return sel == VaultNftArrival.onERC721Received.selector || sel == VaultNftArrival.onERC1155Received.selector
            || sel == VaultNftArrival.onERC1155BatchReceived.selector || sel == VaultNftArrival.nftSendOf.selector;
    }

    /// @dev The steps and reads {VaultListingLockers} carries, without the
    ///      two this vault's own entries run ({transferOut}, {takeOutOfLocker}).
    function _isListingLocker(bytes4 sel) private pure returns (bool) {
        return sel == VaultListingLockers.listingEscrowAddress.selector
            || sel == VaultListingLockers.openListingEscrow.selector
            || sel == VaultListingLockers.closeListingEscrow.selector
            || sel == VaultListingLockers.bringBackLot.selector || sel == VaultListingLockers.listingLot.selector
            || sel == VaultListingLockers.lotHeld.selector || sel == VaultListingLockers.unitsHeld.selector
            || sel == VaultListingLockers.lockerSubject.selector;
    }

    /// @dev The reads {VaultProtectionReads} carries.
    function _isProtectionRead(bytes4 sel) private pure returns (bool) {
        return sel == VaultProtectionReads.allowEntry.selector || sel == VaultProtectionReads.signerEntry.selector
            || sel == VaultProtectionReads.replacementProposal.selector
            || sel == VaultProtectionReads.replacementTally.selector
            || sel == VaultProtectionReads.pendingAdditions.selector
            || sel == VaultProtectionReads.protectionPending.selector
            || sel == VaultProtectionReads.changeAskedAt.selector
            || sel == VaultProtectionReads.changeDates.selector
            || sel == VaultProtectionReads.protectionRecoveryClaim.selector
            || sel == VaultProtectionReads.settingsRecord.selector;
    }

    // Supports interface for ERC165
    function supportsInterface(
        bytes4 interfaceId
    ) public view virtual override returns (bool) {
        return
            interfaceId == type(IERC721Receiver).interfaceId ||
            interfaceId == type(IERC1155Receiver).interfaceId ||
            super.supportsInterface(interfaceId);
    }

    /// @dev Storage gap reserved for future upgrade-safe state additions.
    ///      Each future storage var added to this contract must decrement
    ///      the array length by the number of slots it consumes so the
    ///      overall layout footprint stays constant. Without this gap,
    ///      a Phase-2 feature that introduces new vault state would
    ///      collide with storage slots already in use on per-user
    ///      ERC1967 proxies deployed during Phase 1. 50 slots ≈ room
    ///      for ~50 uint256-sized fields (or proportionally fewer
    ///      mappings / arrays / larger structs); sized conservatively.
    // forge-lint: disable-next-line(mixed-case-variable)
    uint256[42] private __gap;
}
