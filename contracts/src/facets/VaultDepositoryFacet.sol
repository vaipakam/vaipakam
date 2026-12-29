// src/facets/VaultDepositoryFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibSettingsVersion} from "../libraries/LibSettingsVersion.sol";
import {LibOwnAdditions} from "../libraries/LibOwnAdditions.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAssetKind} from "../libraries/LibAssetKind.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibProtectedAccount, IVaultProtectionRead} from "../libraries/LibProtectedAccount.sol";
import {LibDepositoryLedger} from "../libraries/LibDepositoryLedger.sol";
import {LibBatchCredit} from "../libraries/LibBatchCredit.sol";
import {LibVaultWithdraw} from "../libraries/LibVaultWithdraw.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IListedLotHome} from "../interfaces/IListedLotHome.sol";
import {IVaultListingLockers} from "../interfaces/IVaultListingLockers.sol";
import {LibListingEscrow} from "../libraries/LibListingEscrow.sol";
import {VaultBeacon} from "../VaultBeacon.sol";

/// @dev The vault deposit and withdraw routes, reached by self-call.
interface IVaultRoutes {
    function vaultDepositERC20(address user, address token, uint256 amount) external;
}

/**
 * @title VaultDepositoryFacet
 * @author Vaipakam Developer Team
 * @notice The vault as plain storage, for every user whether or not they
 *         run protected account mode: deposit, withdraw, adopt an asset that
 *         arrived outside the protocol, disown one, and pin the vault's
 *         implementation.
 * @dev    The withdraw is bounded twice: by the depository ledger
 *         (`LibDepositoryLedger`: what the owner deposited, adopted or was
 *         paid into the vault, less what they withdrew or spent), and by the
 *         free-holding rule the protocol's own payouts use (the tracked
 *         holding minus every lien minus the protected-mode earmark). A
 *         balance a loan, an offer, a claim or a reserve holds never enters
 *         the depository ledger, so it cannot leave through this facet
 *         whether or not it is liened.
 *
 *         Deposits come only from the depositor's own wallet into the
 *         depositor's own vault. An asset that arrives in a vault any other
 *         way is not tracked and cannot leave until its owner ADOPTS it:
 *         declares where it came from, signs the acknowledgement, and passes
 *         the on-chain sanctions screen of that source (a flagged source
 *         bans the vault instead). Adoption credits the tracked ledger and
 *         moves nothing; the asset then leaves only through
 *         {withdrawFromVault}, like any other. This replaces the T-054
 *         recovery, whose exit paid the wallet directly outside every
 *         payout rule (see VaultStuckRecoveryDesign.md, superseded).
 */
contract VaultDepositoryFacet is DiamondReentrancyGuard, DiamondPausable, IListedLotHome {
    error AmountZero();
    /// @notice Only the Diamond itself may ask for this step.
    error OnlyDiamondInternal();
    /// @notice An NFT is never taken from a wallet: send it to your vault.
    error NftIsSentToVault(address asset, uint256 tokenId);
    /// @notice The caller is not a vault this platform made.
    error NotGenuineVault(address caller);
    /// @dev #3205 part 2 — without protected mode a withdrawal pays only the
    ///      account's own wallet.
    error RecipientNotOwnWallet(address account, address recipient);
    error InvalidAssetKind(uint8 kind);
    error NotUntracked(address asset, uint256 tokenId);
    /// @notice #3204 — `account` has no vault to pin or unpin.
    error NoVaultToPin(address account);

    /// @notice `amount` of `asset` / `tokenId` entered `account`'s vault from
    ///         the account's own wallet.
    /// @custom:event-category state-change/vault-mutation
    event VaultDeposited(address indexed account, address indexed asset, uint8 kind, uint256 tokenId, uint256 amount);
    /// @notice A free asset left `account`'s vault at the owner's request
    ///         (paid at once, or queued when protected mode is on: see
    ///         `PayoutQueued` in the same transaction).
    /// @custom:event-category state-change/vault-mutation
    event VaultWithdrawRequested(
        address indexed account,
        address indexed asset,
        uint8 kind,
        uint256 tokenId,
        uint256 amount,
        address recipient,
        bool queued
    );
    /// @notice An untracked asset in `account`'s vault was adopted: credited
    ///         to the tracked ledger on the owner's declaration of
    ///         `declaredSource`. Nothing moved.
    /// @custom:event-category state-change/vault-mutation
    event UntrackedAdopted(
        address indexed account,
        address indexed asset,
        address indexed declaredSource,
        uint8 kind,
        uint256 tokenId,
        uint256 amount,
        uint256 nonce
    );
    /// @notice An adoption declared a sanctions-flagged source: the vault is
    ///         banned under the sanctions policy until the source is
    ///         de-listed. Nothing was credited and nothing moved.
    /// @custom:event-category informational/admin
    event VaultBannedFromAdoption(
        address indexed account,
        address indexed asset,
        address indexed declaredSource,
        uint256 tokenId,
        uint256 amount
    );
    /// @notice The owner disowned an untracked asset. Event-only.
    /// @custom:event-category state-change/vault-mutation
    event UntrackedDisowned(
        address indexed account,
        address indexed asset,
        uint256 tokenId,
        uint256 observedAmount,
        uint256 blockNumber
    );

    /// @dev EIP-712 domain for the adoption acknowledgement, separate from
    ///      every other domain the Diamond signs under.
    bytes32 private constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant EIP712_DOMAIN_NAME_HASH = keccak256("Vaipakam Vault Adoption");
    bytes32 private constant EIP712_DOMAIN_VERSION_HASH = keccak256("1");

    /// @dev The signed acknowledgement, bound to the exact warning text.
    bytes32 private constant ADOPTION_TYPEHASH = keccak256(
        "AdoptionAcknowledgment(address user,address asset,uint8 kind,uint256 tokenId,address declaredSource,uint256 amount,uint256 nonce,uint256 deadline,bytes32 ackTextHash)"
    );

    /// @dev keccak256 of the warning the app shows and the wallet signs.
    bytes32 internal constant ADOPTION_ACK_TEXT_HASH = keccak256(
        bytes(
            "I am declaring that the source address belongs to a wallet I"
            " control or authorized. The asset will be credited to my vault"
            " and will leave it only through an ordinary vault withdrawal."
            " If the source is on the sanctions list, my vault will be locked"
            " under the protocol's sanctions policy until the address is"
            " de-listed."
        )
    );

    // ─── Deposit and withdraw ────────────────────────────────────────────

    /**
     * @notice Deposit a token from your own wallet into your own vault.
     * @dev    ERC-20 only: `amount` units, pulled on the Diamond's allowance
     *         and refused unless all of it arrives. An NFT is never taken from
     *         a wallet (VLT-081): its owner sends it to the vault, which books
     *         it through {creditNftArrival}, so an NFT kind is refused here by
     *         name. Tier-1. Records the tracked ledger (and the VPFI fee tier
     *         for VPFI).
     * @param kind    `AssetType` as a uint8.
     */
    function depositToVault(uint8 kind, address asset, uint256 tokenId, uint256 amount)
        external
        nonReentrant
        whenNotPaused
    {
        _requireMayDeposit(msg.sender);
        if (kind == uint8(LibVaipakam.AssetType.ERC721) || kind == uint8(LibVaipakam.AssetType.ERC1155)) {
            revert NftIsSentToVault(asset, tokenId);
        }
        if (kind != uint8(LibVaipakam.AssetType.ERC20)) revert InvalidAssetKind(kind);
        if (amount == 0) revert AmountZero();
        IVaultRoutes(address(this)).vaultDepositERC20(msg.sender, asset, amount);
        _creditDeposit(msg.sender, asset, kind, 0, amount);
        LibOwnAdditions.add(msg.sender, asset, amount);
    }

    /**
     * @notice Book the NFTs a vault's owner has just sent to it from the
     *         owner's own wallet, as the owner's to withdraw.
     * @dev    Called by a genuine vault only, from its receive hook
     *         (`VaultNftArrival`), inside the token's own transfer. The vault
     *         has checked who sent the token, measured what arrived and raised
     *         its own record; this step asks every check a deposit asks (the
     *         pause, the sanctions screen, who may act for the account, the
     *         kind of asset) and credits the depository record. A refusal
     *         here undoes the transfer, so the token stays in the wallet.
     *         Inside another step of the platform it is refused with that
     *         step's guard.
     * @param kind     `AssetType` as a uint8 (ERC-721 or ERC-1155).
     * @param asset    The token contract.
     * @param tokenIds The ids that arrived.
     * @param amounts  How many of each (one for an ERC-721).
     * @param shown    The settings version the send names, plus one; 0 where
     *                 its data names none, which counts as what the owner named
     *                 for this transaction (VLT-752). It binds this send only:
     *                 the token contract is its one witness.
     */
    function creditNftArrival(
        uint8 kind,
        address asset,
        uint256[] calldata tokenIds,
        uint256[] calldata amounts,
        uint256 shown
    ) external nonReentrant whenNotPaused {
        address user = LibVaipakam.storageSlot().vaultUserOf[msg.sender];
        if (user == address(0)) revert NotGenuineVault(msg.sender);
        LibSettingsVersion.requireShown(user, shown == 0 ? LibSettingsVersion.named(user) : shown - 1);
        _requireMayDeposit(user);
        LibPositionNFT.requireNotPositionToken(asset);
        LibAssetKind.requireKind(asset, LibVaipakam.AssetType(kind));
        for (uint256 i; i < tokenIds.length; ++i) {
            if (amounts[i] == 0) revert AmountZero();
            _creditDeposit(user, asset, kind, tokenIds[i], amounts[i]);
        }
    }

    /// @notice A lot whose lien had ended came home and is `owner`'s free
    ///         balance now.
    event ReleasedLotReturned(
        address indexed owner, bytes32 indexed key, address indexed asset, uint256 tokenId, uint256 units
    );
    /// @notice `owner`'s vault has no lot of this loan's or offer's listing away.
    error NoLotAway(address owner, bytes32 key);

    /**
     * @notice Bring an NFT lot back into `owner`'s vault that its token kept in
     *         the ended listing locker of loan `ref` (of offer `ref` where
     *         `offerKeyed`).
     * @dev    Anyone may run it, in a pause too and whatever list names the
     *         owner: the lot moves from the vault's own locker into the vault
     *         and nowhere else. A lot still under its lien stays under it, and a
     *         step that pays it out brings it back by itself. Units whose lien
     *         has ended become the owner's free balance here. Refuses with the
     *         token's reason while the token still refuses.
     * @return returned The units that came home, measured at the vault.
     */
    function bringBackListedLot(address owner, bool offerKeyed, uint256 ref)
        external
        nonReentrant
        returns (uint256 returned)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        bytes32 key = LibListingEscrow.key(offerKeyed, ref);
        address vault = s.userVaipakamVaults[owner];
        if (vault == address(0)) revert NoLotAway(owner, key);
        (address locker, bool open,,,) = IVaultListingLockers(vault).listingLot(key);
        if (locker == address(0) || open) revert NoLotAway(owner, key);
        returned = _bringLotHome(vault, key);
    }

    /// @inheritdoc IListedLotHome
    /// @dev    Diamond-only. No guard of its own: every step that needs a lot
    ///         home already holds the Diamond's.
    function bringListedLotHome(address vault, bytes32 key) external override returns (uint256 returned) {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        returned = _bringLotHome(vault, key);
    }

    /// @dev THE one call of the vault's `bringBackLot`. Units whose lien had
    ///      ended (`releasedLotAway`) are the vault owner's free balance from the
    ///      moment they are home, whichever step brought them, so a step that
    ///      goes on to pay out of the vault finds them booked. What comes home
    ///      first counts towards them, and the note is never more than the units
    ///      still away: a lot of a later listing is never counted against it.
    function _bringLotHome(address vault, bytes32 key) private returns (uint256 returned) {
        returned = IVaultListingLockers(vault).bringBackLot(key);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 released = s.releasedLotAway[vault][key];
        if (released == 0) return returned;
        (,, address asset, uint256 tokenId, uint256 away) = IVaultListingLockers(vault).listingLot(key);
        uint256 freed = returned < released ? returned : released;
        uint256 left = released - freed;
        s.releasedLotAway[vault][key] = left < away ? left : away;
        if (freed == 0) return returned;
        address owner = s.vaultUserOf[vault];
        LibDepositoryLedger.credit(owner, asset, tokenId, freed);
        emit ReleasedLotReturned(owner, key, asset, tokenId, freed);
    }

    /// @notice The lot of loan `ref`'s listing (of offer `ref`'s where
    ///         `offerKeyed`) that is in one of `owner`'s listing lockers: the
    ///         locker (0 = none), whether the listing is open, the units there,
    ///         and those among them whose lien has ended.
    function listedLotAway(address owner, bool offerKeyed, uint256 ref)
        external
        view
        returns (address locker, bool open, address asset, uint256 tokenId, uint256 units, uint256 released)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address vault = s.userVaipakamVaults[owner];
        if (vault == address(0)) return (locker, open, asset, tokenId, units, released);
        bytes32 key = LibListingEscrow.key(offerKeyed, ref);
        (locker, open, asset, tokenId, units) = IVaultListingLockers(vault).listingLot(key);
        released = s.releasedLotAway[vault][key];
    }

    /// @dev Who may put an asset of its own into its vault. A retired wallet
    ///      funds nothing: what it deposited would be its controller's to
    ///      withdraw, never its own.
    function _requireMayDeposit(address user) private view {
        LibVaipakam.assertMayOpenScreen(user);
        address m = LibProtectedAccount.manager(user);
        if (m != user) revert LibProtectedAccount.NotAccountManager(user, user);
    }

    /// @dev What a deposit brought in is the owner's to withdraw.
    function _creditDeposit(address user, address asset, uint8 kind, uint256 tokenId, uint256 amount) private {
        LibDepositoryLedger.credit(user, asset, tokenId, amount);
        emit VaultDeposited(user, asset, kind, tokenId, amount);
    }

    /**
     * @notice Withdraw an asset that is yours from `account`'s vault to
     *         `recipient`.
     * @dev    Caller: the account's own wallet, or, for a retired protected
     *         account, its controller. Bounded by {withdrawableNow}: the
     *         depository holding, never more than the free holding (tracked
     *         minus liens minus earmark). Anything a loan, offer, claim,
     *         intent or reserve holds is refused. Without protected mode the asset is paid at once,
     *         and only to the account's own wallet (#3205 part 2, owner decision 2026-11-06:
     *         any other address needs protected mode's allowlist and its delay). With it, the
     *         payout is QUEUED: `recipient`
     *         must be the manager wallet or an allowlisted destination, the
     *         account must not be locked, and the asset leaves after the delay
     *         through `VaultPayoutFacet.releasePayout`. During a pause it opens
     *         for every owner once the escape opens (VLT-091,
     *         `LibProtectedAccount.requireLiveOrEscape`), and then pays only a
     *         recovery address in force, which `recipient` must name. Tier-1.
     * @param  leastArrives The least of `amount` that has to reach the
     *         recipient, at most `amount` (all of it for an NFT). When less
     *         arrives, as with a token that charges on transfer, the payment
     *         is refused and nothing moves. A queued payout keeps the figure.
     * @return queuedId The pending payout id, or zero when paid at once.
     */
    function withdrawFromVault(
        address account,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address recipient,
        uint256 leastArrives
    ) external nonReentrant returns (uint256 queuedId) {
        if (kind > uint8(LibVaipakam.AssetType.ERC1155)) revert InvalidAssetKind(kind);
        if (kind == uint8(LibVaipakam.AssetType.ERC20)) tokenId = 0;
        if (kind == uint8(LibVaipakam.AssetType.ERC721)) amount = 1;
        return LibVaultWithdraw.withdraw(account, kind, asset, tokenId, amount, recipient, leastArrives);
    }

    /**
     * @notice "And withdraw" (payout rule, PayoutDestinationRuleDesign.md
     *         §4.4): as the last item of a `multicall` batch, withdraw to
     *         your own wallet what the batch's earlier items credited to
     *         your free balance in this asset (a claim, a cancel, a
     *         release), so a one-transaction "collect and withdraw" never
     *         has to state an amount it cannot know in advance.
     * @dev    Takes the lesser of the batch figure (`LibBatchCredit`) and
     *         {withdrawableNow}, then runs the ordinary Withdraw for
     *         `msg.sender` to `recipient`: same pause rule, same manager
     *         and sanctions checks, same protected-account queue. Returns
     *         zero, moving nothing, outside a batch or when nothing was
     *         credited. The figure sizes the withdrawal and grants nothing.
     *         Tier-1.
     * @param recipient Who is paid, by the ordinary Withdraw's own rule.
     * @param leastArrives The least that has to reach the recipient. The
     *                  amount can't be known in advance, so the largest
     *                  number there is (`type(uint256).max`) means all of it;
     *                  any other figure follows the ordinary Withdraw's rule
     *                  and is refused above the amount.
     * @return amount   What was withdrawn (paid or queued).
     * @return queuedId The pending payout id for a protected account, else 0.
     */
    function withdrawCredited(uint8 kind, address asset, uint256 tokenId, address recipient, uint256 leastArrives)
        external
        nonReentrant
        returns (uint256 amount, uint256 queuedId)
    {
        if (kind > uint8(LibVaipakam.AssetType.ERC1155)) revert InvalidAssetKind(kind);
        if (kind == uint8(LibVaipakam.AssetType.ERC20)) tokenId = 0;
        amount = LibBatchCredit.credited(asset, tokenId);
        if (amount == 0) return (0, 0);
        uint256 free = withdrawableNow(msg.sender, kind, asset, tokenId);
        if (amount > free) amount = free;
        if (kind == uint8(LibVaipakam.AssetType.ERC721) && amount > 1) amount = 1;
        if (amount == 0) return (0, 0);
        if (leastArrives == type(uint256).max) leastArrives = amount;
        queuedId = LibVaultWithdraw.withdraw(msg.sender, kind, asset, tokenId, amount, recipient, leastArrives);
    }

    // ─── Adopt and disown ────────────────────────────────────────────────

    /**
     * @notice Adopt an asset that reached `account`'s vault outside the protocol
     *         (a plain transfer from your wallet or an exchange, a
     *         hook-skipping mint): declare its source, sign the
     *         acknowledgement, and have it credited to the account's tracked
     *         holding. Caller: the account's manager (its own wallet, or the
     *         wallet that replaced it).
     * @dev    Nothing moves: the asset is already in the vault. The cap is
     *         the untracked part only (chain balance minus tracked; for an
     *         ERC-721, a token the vault owns and the ledger does not), so an
     *         adoption can never reach a protocol-managed balance. The
     *         declared source is screened on-chain and fail-closed: oracle
     *         unset or failing refuses; a flagged source BANS the vault under
     *         the sanctions policy (recorded, not reverted, so the ban
     *         persists) and credits nothing. Replay-protected by a nonce and
     *         a deadline. Tier-1.
     * @param account        The account whose vault holds the asset.
     * @param kind           `AssetType` as a uint8.
     * @param asset          The token.
     * @param tokenId        Zero for an ERC-20.
     * @param amount         Units (one for an ERC-721).
     * @param declaredSource Where the caller says the asset came from.
     * @param deadline       Signature deadline.
     * @param signature      EIP-712 signature by the caller over the
     *                       acknowledgement (see {adoptionDigest}), which names
     *                       `account`: a key's
     *                       65-byte signature, or for a contract wallet
     *                       whatever its ERC-1271 `isValidSignature`
     *                       accepts for that digest.
     */
    function adoptUntracked(
        address account,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address declaredSource,
        uint256 deadline,
        bytes calldata signature
    ) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // The wallet that acts and, where it replaced another, the account.
        LibVaipakam.assertMayOpenScreen(msg.sender);
        if (account != msg.sender) LibVaipakam.assertMayOpenScreen(account);
        // Only the owner wallet the vault names now (VLT-175): a replaced
        // wallet lost every right over its account, adoption included (an
        // adoption from a flagged source would ban the vault).
        LibProtectedAccount.requireManager(account);
        LibSettingsVersion.requireNamed(account); // VLT-752
        if (kind > uint8(LibVaipakam.AssetType.ERC1155)) revert InvalidAssetKind(kind);
        if (kind == uint8(LibVaipakam.AssetType.ERC20)) tokenId = 0;
        if (kind == uint8(LibVaipakam.AssetType.ERC721)) amount = 1;
        if (amount == 0) revert IVaipakamErrors.RecoveryAmountZero();
        if (block.timestamp > deadline) revert IVaipakamErrors.RecoveryDeadlineExpired();
        LibAssetKind.requireKind(asset, LibVaipakam.AssetType(kind));

        uint256 nonce = s.recoveryNonce[account];
        bytes32 digest = adoptionDigest(account, kind, asset, tokenId, declaredSource, amount, nonce, deadline);
        // #3780 — the caller's own signature, by key or by contract: a
        // contract wallet (a group or team account) answers through
        // ERC-1271, the same checker every other signature entry uses. A
        // malformed signature is refused here rather than by the library.
        if (!SignatureChecker.isValidSignatureNow(msg.sender, digest, signature)) {
            revert IVaipakamErrors.RecoverySignatureInvalid();
        }

        if (s.userVaipakamVaults[account] == address(0)) revert IVaipakamErrors.RecoveryUserHasNoVault();
        uint256 untracked = untrackedHolding(account, kind, asset, tokenId);
        if (amount > untracked) revert IVaipakamErrors.RecoveryAmountExceedsUnsolicited(amount, untracked);

        // Asked of the platform's own list first: only its flag bans, and only
        // its flag is ever confirmed (PLT-067).
        LibVaipakam.SanctionsRead source = LibVaipakam.ownListRead(declaredSource);
        if (source == LibVaipakam.SanctionsRead.Unavailable) revert IVaipakamErrors.SanctionsOracleUnavailable();
        // An adoption brings new money in, so a source the own list clears is
        // asked of the whole screen too: one only a second screen flags, or a
        // second screen that cannot be read, refuses with no ban recorded.
        if (source == LibVaipakam.SanctionsRead.Clean) {
            LibVaipakam.SanctionsRead whole = LibVaipakam.openingListRead(declaredSource);
            if (whole == LibVaipakam.SanctionsRead.Unavailable) revert IVaipakamErrors.SanctionsOracleUnavailable();
            if (whole == LibVaipakam.SanctionsRead.Flagged) revert LibVaipakam.SanctionedAddress(declaredSource);
        }
        unchecked {
            s.recoveryNonce[account] = nonce + 1;
        }
        if (source == LibVaipakam.SanctionsRead.Flagged) {
            // Returns rather than reverts so the ban persists. The ban is the
            // vault's (keyed by the account, so it binds the owner wallet in
            // force, VLT-173) and lasts while the SOURCE stays flagged: every
            // read of the account folds the source in (`sanctionsStatus`).
            // The SOURCE is registered in the confirmed-flagged registry from
            // this authoritative read, so through a later oracle outage the
            // account stays barred (`LibVaipakam.confirmedFlagged`), and a
            // de-list clears it by the ordinary refresh of that source.
            s.vaultBannedSource[account] = declaredSource;
            s.sanctionsConfirmedFlagged[declaredSource] = true;
            emit VaultBannedFromAdoption(account, asset, declaredSource, tokenId, amount);
            return;
        }
        LibVaipakam.recordVaultDeposit(account, asset, tokenId, amount);
        LibDepositoryLedger.credit(account, asset, tokenId, amount);
        emit UntrackedAdopted(account, asset, declaredSource, kind, tokenId, amount, nonce);
    }

    /**
     * @notice Publicly disown an untracked asset in `account`'s vault, without
     *         adopting it. Event-only; nothing changes or moves. Tier-2: a
     *         banned vault may still disown. Caller: the vault's manager, so
     *         a wallet that was replaced states nothing about it (VLT-175).
     *         A vault that holds none of it untracked has nothing to disown.
     */
    function disownUntracked(address account, uint8 kind, address asset, uint256 tokenId) external {
        if (LibVaipakam.storageSlot().userVaipakamVaults[account] == address(0)) {
            revert IVaipakamErrors.RecoveryUserHasNoVault();
        }
        LibProtectedAccount.requireManager(account);
        if (kind == uint8(LibVaipakam.AssetType.ERC20)) tokenId = 0;
        uint256 observed = untrackedHolding(account, kind, asset, tokenId);
        if (observed == 0) revert IVaipakamErrors.RecoveryAmountZero();
        emit UntrackedDisowned(account, asset, tokenId, observed, block.number);
    }

    // ─── Version pin (#3204) ─────────────────────────────────────────────

    /**
     * @notice Request pinning `account`'s vault to version `id` of the vault
     *         code: the vault then runs that version until its owner changes
     *         the pin, or until governance revokes it. Caller: the account's
     *         manager.
     * @dev    The VaultBeacon holds the pin, verifies `signature` (the vault
     *         owner's, over vault, id, the beacon's nonce and `expiry`, and
     *         refused after `expiry`, #3973) against the
     *         owner wallet the vault recorded, and applies the change at once,
     *         or after the vault's pin delay (raised by protected mode).
     *         Refused here while the account is locked or in a new
     *         controller's cool-down; the beacon's own delay holds regardless.
     *         A pin change is a safety setting, so it stays open while the
     *         platform is paused (#3969, VLT-232). It needs the vault to
     *         exist already: asking for a pin never creates one.
     */
    function pinVaultVersion(address account, uint256 id, uint64 expiry, bytes calldata signature)
        external
        nonReentrant
    {
        LibProtectedAccount.requireManager(account);
        address vault = LibVaipakam.storageSlot().userVaipakamVaults[account];
        if (vault == address(0)) revert NoVaultToPin(account);
        _requirePinnable(account);
        VaultBeacon(LibVaipakam.storageSlot().vaultBeacon).requestPin(vault, id, expiry, signature);
    }

    /**
     * @notice Request removing `account`'s vault pin, so the vault runs the
     *         current version again. Caller: the account's manager. Same
     *         beacon rules as {pinVaultVersion}, and likewise open while
     *         the platform is paused (#3969, VLT-232).
     */
    function unpinVaultVersion(address account, uint64 expiry, bytes calldata signature) external nonReentrant {
        LibProtectedAccount.requireManager(account);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address vault = s.userVaipakamVaults[account];
        if (vault == address(0)) revert NoVaultToPin(account);
        _requirePinnable(account);
        VaultBeacon(s.vaultBeacon).requestUnpin(vault, expiry, signature);
    }

    /// @dev A protected account asks for no pin change while locked or during
    ///      a new controller's cool-down. A faulty facet could skip this
    ///      refusal, but never the beacon's delay or a direct cancel there.
    function _requirePinnable(address account) private view {
        // #3379 B2 — read from the vault's own record.
        address vault = LibVaipakam.storageSlot().userVaipakamVaults[account];
        if (vault == address(0)) return;
        (bool enabled, bool locked,, uint64 cooldownUntil,,,) = IVaultProtectionRead(vault).protectionState();
        if (!enabled) return;
        if (block.timestamp < cooldownUntil) revert LibProtectedAccount.PrimaryInCooldown(cooldownUntil);
        if (locked) revert LibProtectedAccount.ProtectedVaultLocked(account);
    }

    // ─── Views ───────────────────────────────────────────────────────────

    /// @notice What of `asset` / `tokenId` in `user`'s vault
    ///         {withdrawFromVault} may take now: the depository holding, never
    ///         more than {freeHolding}.
    function withdrawableNow(address user, uint8 kind, address asset, uint256 tokenId)
        public
        view
        returns (uint256)
    {
        return LibVaultWithdraw.withdrawableNow(user, kind, asset, tokenId);
    }

    /// @notice `user`'s depository holding of `asset` / `tokenId`: what they
    ///         deposited, adopted or were paid into the vault, less what they
    ///         withdrew or spent from it (see `LibDepositoryLedger`). Part of
    ///         it may be committed for now (an earmarked payout, a vault-backed
    ///         offer); {withdrawableNow} is what may leave.
    function getDepositoryHolding(address user, address asset, uint256 tokenId) external view returns (uint256) {
        return LibDepositoryLedger.holding(user, asset, tokenId);
    }

    /// @notice The user `vault` was created for, or zero if `vault` is not a
    ///         Vaipakam vault. A vault reads it to accept an NFT delivered by
    ///         another Vaipakam vault (only the Diamond can make a vault move
    ///         anything, so such a delivery is always a protocol move).
    function getVaultOwner(address vault) external view returns (address user) {
        return LibVaipakam.storageSlot().vaultUserOf[vault];
    }

    /// @notice A page of the asset contracts ever credited to `user`'s
    ///         depository holding (deposits, adoptions, payments into the
    ///         vault), in first-credit order, and the list's length. Lets the
    ///         app find a deposited asset that no loan or offer names. An
    ///         asset stays listed after its holding returns to zero; read the
    ///         holding for what is there now. The list names the contract
    ///         only, not an NFT's token ids.
    function getDepositoryAssets(address user, uint256 offset, uint256 limit)
        external
        view
        returns (address[] memory page, uint256 total)
    {
        return LibDepositoryLedger.assets(user, offset, limit);
    }

    /// @notice What of `asset` / `tokenId` in `user`'s vault is not held by a
    ///         lien or an earmark: the tracked holding (for an ERC-20, never
    ///         more than the vault holds) minus liens minus earmark. Never more than
    ///         the owner's own holding ({getDepositoryHolding}) while the vault
    ///         holds what it recorded; {withdrawableNow} is what may leave.
    function freeHolding(address user, uint8 kind, address asset, uint256 tokenId) public view returns (uint256) {
        // THE vault free-balance rule, shared with the outflow policy
        // (#3205 part 2): an ERC-20 capped at the vault's balance, an NFT at
        // its tracked holding (an escrowed listing lot is still the vault's).
        return LibEncumbrance.vaultFree(user, kind == uint8(LibVaipakam.AssetType.ERC20), asset, tokenId);
    }

    /// @notice What of `asset` / `tokenId` sits in `user`'s vault outside the
    ///         tracked ledger (adoptable or disownable).
    function untrackedHolding(address user, uint8 kind, address asset, uint256 tokenId)
        public
        view
        returns (uint256)
    {
        uint256 held = _chainHolding(user, kind, asset, tokenId);
        uint256 tracked = LibVaipakam.trackedHolding(user, asset, tokenId);
        return held > tracked ? held - tracked : 0;
    }

    function _chainHolding(address user, uint8 kind, address asset, uint256 tokenId) private view returns (uint256) {
        address proxy = LibVaipakam.storageSlot().userVaipakamVaults[user];
        if (proxy == address(0)) return 0;
        if (kind == uint8(LibVaipakam.AssetType.ERC20)) return IERC20(asset).balanceOf(proxy);
        if (kind == uint8(LibVaipakam.AssetType.ERC721)) {
            try IERC721(asset).ownerOf(tokenId) returns (address o) {
                return o == proxy ? 1 : 0;
            } catch {
                return 0;
            }
        }
        // A listed lot in one of the vault's own lockers counts as held.
        return IVaultListingLockers(proxy).unitsHeld(asset, tokenId);
    }

    /// @notice The EIP-712 domain separator of the adoption acknowledgement.
    function adoptionDomainSeparator() public view returns (bytes32) {
        return keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH, EIP712_DOMAIN_NAME_HASH, EIP712_DOMAIN_VERSION_HASH, block.chainid, address(this)
            )
        );
    }

    /// @notice keccak256 of the warning text the acknowledgement binds.
    function adoptionAckTextHash() external pure returns (bytes32) {
        return ADOPTION_ACK_TEXT_HASH;
    }

    /// @notice `user`'s next adoption nonce.
    function adoptionNonce(address user) external view returns (uint256) {
        return LibVaipakam.storageSlot().recoveryNonce[user];
    }

    /// @notice The sanctioned source that banned `user`'s vault through an
    ///         adoption (zero if none). The ban lifts when it is de-listed.
    function vaultBannedSource(address user) external view returns (address) {
        return LibVaipakam.storageSlot().vaultBannedSource[user];
    }

    /// @notice The digest signed to adopt into `user`'s vault, by the wallet
    ///         that manages it.
    function adoptionDigest(
        address user,
        uint8 kind,
        address asset,
        uint256 tokenId,
        address declaredSource,
        uint256 amount,
        uint256 nonce,
        uint256 deadline
    ) public view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                ADOPTION_TYPEHASH,
                user,
                asset,
                kind,
                tokenId,
                declaredSource,
                amount,
                nonce,
                deadline,
                ADOPTION_ACK_TEXT_HASH
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", adoptionDomainSeparator(), structHash));
    }
}
