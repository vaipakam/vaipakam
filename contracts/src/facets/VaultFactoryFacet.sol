// src/facets/VaultFactoryFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultProtectionReads} from "../vault/VaultProtectionReads.sol";
import {LibSettingsVersion} from "../libraries/LibSettingsVersion.sol";
import {LibDepositoryLedger} from "../libraries/LibDepositoryLedger.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibRewardCustody} from "../libraries/LibRewardCustody.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibVaultArrival} from "../libraries/LibVaultArrival.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";

import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibAssetKind} from "../libraries/LibAssetKind.sol";
import {LibReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibPausable} from "../libraries/LibPausable.sol";
import {LibTreasury} from "../libraries/LibTreasury.sol";
import {VaipakamVaultImplementation} from "../VaipakamVaultImplementation.sol";
import {BeaconProxy} from "@openzeppelin/contracts/proxy/beacon/BeaconProxy.sol";
import {VaultBeacon} from "../VaultBeacon.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";


import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";


/**
 * @title VaultFactoryFacet
 * @author Vaipakam Developer Team
 * @notice This facet creates each user's vault and hosts the platform's own calls into it.
 * @dev This contract is part of the Diamond Standard (EIP-2535) and uses shared storage from LibVaipakam.
 *      It deploys one BeaconProxy per user; every proxy resolves its code through the VaultBeacon (#3204).
 *      Which code a vault runs is the VaultBeacon's to say, never the Diamond's.
 *      Provides public helpers for ERC20, ERC721, and ERC1155 deposit/withdraw, as well as ERC-4907 rental functions (setUser, userOf, userExpires).
 *      All operations forward calls to the user's proxy (delegated to implementation).
 *      Custom errors for gas efficiency and clarity. No reentrancy needed as calls are forwarded or view-based.
 *      Events emitted for key actions like creation and upgrades.
 *      Access to sensitive functions (init/upgrade) restricted to Diamond owner (initially deployer, later multi-sig/governance).
 *      For ERC721 rentals: Assumes operator approval for setUser (NFT may not be held in vault).
 *      For ERC1155: Assumes tokens are held in vault for operations.
 */
contract VaultFactoryFacet is DiamondAccessControl, IVaipakamErrors {
    /// @dev Restricts to cross-facet calls only (msg.sender == diamond address).
    /// External users calling through the diamond's fallback have msg.sender = their EOA/contract,
    /// while cross-facet calls via address(this).call(...) have msg.sender = address(this).
    error OnlyDiamondInternal();
    /// @dev Extracted modifier body — keeps the modifier a thin wrapper
    ///      so each call site inlines one function call, deduping bytecode.
    function _checkDiamondInternal() private view {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
    }
    modifier onlyDiamondInternal() {
        _checkDiamondInternal();
        _;
    }


    using SafeERC20 for IERC20;



    /// @notice Emitted when a new user vault proxy is created.
    /// @param user The address of the user for whom the vault is created.
    /// @param proxy The address of the newly deployed proxy.
    /// @custom:event-category state-change/vault-mutation
    event UserVaultCreated(address indexed user, address proxy);

    /// @notice Emitted whenever the Vaipakam vault wrapper's rental state
    ///         changes for (lender, nftContract, tokenId). Mirrors ERC-4907's
    ///         UpdateUser intent but is emitted from the Diamond (a single,
    ///         stable address integrators can subscribe to) and always fires —
    ///         including for NFTs that do not natively implement IERC4907.
    ///         `loanId` (#902) names the one rental the update is for, which
    ///         is how a subscriber tells concurrent ERC-1155 rentals of the
    ///         same token apart, a revoke (zero `user` and `quantity`)
    ///         included. `user`, `expires` and `quantity` are that rental's
    ///         record after the update (its rented units, zero on a revoke),
    ///         while `activeTotalQuantity` / `minActiveExpires` reflect the
    ///         post-update aggregate across all active rentals of the same
    ///         (nftContract, tokenId) in the lender's vault.
    /// @custom:event-category state-change/vault-mutation
    event VaultRentalUpdated(
        address indexed lender,
        address indexed nftContract,
        uint256 indexed tokenId,
        uint256 loanId,
        address user,
        uint64 expires,
        uint256 quantity,
        uint256 activeTotalQuantity,
        uint64 minActiveExpires
    );

    /// @notice #3204 — the VaultBeacon new vaults point at was recorded.
    /// @custom:event-category informational/config
    event VaultBeaconSet(address indexed beacon);


    // Custom errors for better gas efficiency and clarity.
    error AlreadyInitialized();
    error ProxyCallFailed(string reason);
    error NoVault();
    /// @dev #902 — {vaultSetRentalUser} was asked to set the renter of an
    ///      ERC-20 loan, which rents nothing.
    error NotRentalLoan();
    /// @dev #3204 — the beacon handed to {initializeVaultBeacon} does not
    ///      name this Diamond.
    error VaultBeaconMismatch(address beacon);
    /// @notice #821 — a wind-down close-out tried to deposit a flagged
    ///         recipient's locked share but the recipient has no existing vault,
    ///         and the receive-side exemption refuses to mint one for a
    ///         sanctioned wallet. Unreachable for real loan parties (they all
    ///         have a vault by close-out time); a defensive backstop.
    error SanctionedRecipientHasNoVault(address recipient);
    /// @notice VLT-202: `who` cannot have a vault: the zero address, a vault,
    ///         or one of the platform's own addresses (the Diamond, the vault
    ///         beacon, the position token core, the treasury).
    error CannotHaveVault(address who);

    /**
     * @notice Records the VaultBeacon every user vault resolves its code
     *         through (#3204). One-shot, at deploy.
     * @dev VAULT_ADMIN_ROLE-only. The beacon must name this Diamond. Which
     *      code a vault runs is decided by the beacon (Timelock-owned, not
     *      upgradeable), never by Diamond storage: this pointer only tells
     *      the factory which beacon new vaults point at. The same call hands
     *      the beacon to the PositionNFT core (#3526), which reverts while
     *      the core is unset.
     */
    function initializeVaultBeacon(address beacon) external onlyRole(LibAccessControl.VAULT_ADMIN_ROLE) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.vaultBeacon != address(0)) revert AlreadyInitialized();
        if (beacon.code.length == 0 || VaultBeacon(beacon).diamond() != address(this)) {
            revert VaultBeaconMismatch(beacon);
        }
        s.vaultBeacon = beacon;
        s.diamondAddress = address(this);
        // #3526 — the PositionNFT core finds a retired holder's vault through
        // the same beacon, so it is handed over in this one write-once step.
        // The core exists by now: the vault code fixes it as an immutable.
        LibPositionNFT.core().adoptVaultBeacon(beacon);
        emit VaultBeaconSet(beacon);
    }

    /**
     * @notice Gets or creates a user's vault proxy.
     * @dev Deploys a new BeaconProxy (pointing at the VaultBeacon) if none exists.
     *      View function if exists; mutates if creates.
     *      Anyone may call it for any wallet; it is the one place a vault is
     *      made. Called by a platform step it makes a vault only for the
     *      wallet that sent that step, and refuses with
     *      {IVaipakamErrors.PayeeHasNoVault} for a payee without one
     *      (VLT-034). Emits UserVaultCreated on creation.
     * @param user The user address.
     * @return proxy The user's vault proxy address.
     */
    function getOrCreateUserVault(
        address user
    ) public returns (address proxy) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // Tier-1 sanctions gate (Findings 00010 follow-up). Don't
        // create an vault proxy for a sanctioned wallet — even an
        // empty vault shouldn't exist for them. See the policy
        // block on `LibVaipakam.isSanctionedAddress` for the full
        // Tier-1 / Tier-2 split. No-op when the oracle is unset.
        //
        // #594 Codex #659 P1/P2 — skipped ONLY for the EXACT departed (stored)
        // owner whose vault a consolidation move is currently resolving to push
        // their asset OUT to the already-sanctions-checked current holder.
        // Without this, a stored anchor flagged AFTER the position transferred
        // would brick the Tier-2 close-out here. The stored party is losing
        // custody, not receiving, so the receive-side gate does not apply; their
        // vault already exists so no proxy is created for a flagged wallet.
        //
        // Round-3: matched on the exact address (not a blanket flag) so a token
        // transfer that reenters mid-move cannot resolve a DIFFERENT flagged
        // wallet's vault through this exemption. `address(0)` exempts no one.
        // See the `consolidationMoveFromUser` natspec.
        address exemptUser = s.consolidationMoveFromUser;
        bool moveOutExempt = exemptUser != address(0) && user == exemptUser;
        // #821 — receive-side exemption: a wind-down close-out depositing the
        // flagged recipient's LOCKED share into their EXISTING vault. Skip the
        // screen for the exact pinned recipient (the proceeds are claim-gated —
        // see the `sanctionedDepositExemptUser` natspec), but NEVER mint a new
        // vault for a sanctioned wallet under it (guard below).
        address depositExempt = s.sanctionedDepositExemptUser;
        bool receiveExempt = depositExempt != address(0) && user == depositExempt;
        if (!moveOutExempt && !receiveExempt) {
            LibVaipakam._assertNotSanctioned(user);
        }
        proxy = s.userVaipakamVaults[user];
        if (proxy == address(0)) {
            // #821 / VLT-202 — no vault is created for a flagged wallet, even
            // under a close-out's exemption, which only lets an EXISTING vault
            // be resolved.
            if ((receiveExempt || moveOutExempt) && LibVaipakam.isSanctionedAddress(user)) {
                revert SanctionedRecipientHasNoVault(user);
            }
            // VLT-034 — a payment never creates the payee's vault. A platform
            // step makes one only for the wallet that sent the step itself; for
            // anyone else it refuses here, by name, and the step holds the
            // amount for them or refuses whole. A step someone else sent on a
            // wallet's signature is not that wallet's own step: whoever sends
            // it puts this function's public form first, in one transaction.
            if (msg.sender == address(this) && !LibReentrancyGuard.isOwnStepOf(user)) {
                revert IVaipakamErrors.PayeeHasNoVault(user);
            }
            _requireMayCreate(s, user);
            // #3204 — a BeaconProxy: on every call it asks the VaultBeacon
            // which code to run, so one timelocked change reaches every vault.
            // #3393 — created with CREATE2, salted by the owner wallet and
            // constructed with no call data, so its address is a function of
            // its creation owner alone; it is
            // initialized in this same transaction, recording that owner.
            proxy = address(new BeaconProxy{salt: bytes32(uint256(uint160(user)))}(s.vaultBeacon, ""));
            VaipakamVaultImplementation(proxy).initialize(s.diamondAddress, user);
            s.userVaipakamVaults[user] = proxy;
            s.vaultUserOf[proxy] = user;
            emit UserVaultCreated(user, proxy);
        }
    }

    /// @dev VLT-202 — the refusals of every creation: the public step's, and
    ///      one a platform step makes for its own sender. No vault for the
    ///      zero address, a vault, or the platform's own addresses. In a pause
    ///      the public step is refused, and only a payer's own vault is
    ///      created, inside a step a pause keeps open (a repayment or a
    ///      collateral top-up, PLT-041).
    function _requireMayCreate(LibVaipakam.Storage storage s, address user) private view {
        if (
            user == address(0) || s.vaultUserOf[user] != address(0) || user == address(this)
                || user == s.vaultBeacon || user == LibPositionNFT._storage().core
                || user == LibTreasury.currentOrZero()
        ) revert CannotHaveVault(user);
        if (msg.sender != address(this)) LibPausable.requireNotPaused();
    }

    // ─── The settings version (VLT-751, VLT-752) ─────────────────────────

    /**
     * @notice Name the version of `account`'s settings you were shown, for
     *         the steps of this transaction that add money or an NFT to its
     *         vault, or accept a loan paid into it. Send it before them in the same
     *         transaction (`MulticallFacet.multicall`, or a contract wallet's
     *         batch); it is kept for this transaction only. Needed once the
     *         vault was ever loosened: a step that names none counts as
     *         naming 0.
     * @dev    Only for an account the caller manages: its own, or one it
     *         replaced the wallet of. Moves nothing, writes no storage, and
     *         refuses a version that is not the present one.
     */
    function nameSettingsVersion(address account, uint64 version) external {
        LibProtectedAccount.requireManager(account);
        requireSettingsVersion(account, version);
        LibSettingsVersion.name(account, version);
    }

    /**
     * @notice The version of `owner`'s settings: how many changes that loosen
     *         its vault have applied. It never falls. One that still waits is
     *         not in it: the vault and the risk reads state those.
     * @dev    The vault's own count and the platform's, added. An owner with
     *         no vault has none of the first. A vault that does not answer
     *         refuses, so nothing is added to it unseen.
     */
    function settingsVersion(address owner) public view returns (uint256) {
        (uint256 loosened,) = _settingsRecord(owner);
        return loosened + LibSettingsVersion.count(owner);
    }

    /// @notice Refuse unless `owner`'s settings are at version `shown`.
    function requireSettingsVersion(address owner, uint256 shown) public view {
        uint256 current = settingsVersion(owner);
        if (current != shown) revert LibSettingsVersion.SettingsChanged(owner, shown, current);
    }

    /**
     * @notice Whether `owner`'s vault is new (VLT-751): no money or NFT was
     *         ever recorded in it, and the owner never held a position or an
     *         offer, posted one, or set Auto-lend. While it is, the owner's
     *         first higher threshold, first trusted address and first risk
     *         level apply at once, each once, by a direct call of its wallet.
     *         An owner with no vault yet has a new one.
     */
    function isNewVault(address owner) external view returns (bool) {
        if (LibVaipakam.storageSlot().settingsRecord[owner].used) return false;
        (, bool used) = _settingsRecord(owner);
        return !used;
    }

    /// @notice Which first choices of a new vault the platform has applied, a
    ///         bit each: 1 the threshold, 8 the trusted address, 16 the risk
    ///         level.
    function firstChoicesTaken(address owner) external view returns (uint8) {
        return LibVaipakam.storageSlot().settingsRecord[owner].firstChoices;
    }

    /// @dev The vault's own statement (`VaultProtectionReads.settingsRecord`).
    function _settingsRecord(address owner) private view returns (uint256 loosened, bool used) {
        address vault = LibVaipakam.storageSlot().userVaipakamVaults[owner];
        if (vault == address(0)) return (0, false);
        (bool ok, bytes memory ret) = vault.staticcall(abi.encodeCall(VaultProtectionReads.settingsRecord, ()));
        if (!ok || ret.length != 64) revert LibSettingsVersion.SettingsUnread(owner);
        return abi.decode(ret, (uint256, bool));
    }

    /**
     * @notice The single chokepoint for protocol-side ERC-20 deposits
     *         into a user's vault. Pulls `amount` directly from the
     *         user's wallet (using the Diamond's existing allowance)
     *         to the vault proxy, AND increments
     *         `protocolTrackedVaultBalance[user][token]` so the
     *         counter stays correct.
     *
     * @dev    onlyDiamondInternal — every protocol facet that previously
     *         did `IERC20(t).safeTransferFrom(user, vault, amount)`
     *         directly is migrated to call this instead. That keeps
     *         the counter the load-bearing safety boundary for the
     *         stuck-token recovery flow (T-054) and makes the Asset
     *         Viewer's `min(balanceOf, tracked)` display correct.
     *
     *         Auto-creates the user's vault proxy if missing. Pulls
     *         from `user` (NOT msg.sender — msg.sender is the
     *         Diamond on the cross-facet call) so the user's
     *         wallet-side approval to the Diamond is what authorises
     *         the transfer. This preserves the existing approval
     *         pattern for callers — a user that approved the
     *         Diamond once can be the funding source for any number
     *         of vault-deposit operations.
     *
     *         For Permit2-mediated transfers (where the funds movement
     *         happens via the signed permit, not via this allowance
     *         path), use {recordVaultDepositERC20} instead — it does
     *         the counter increment without re-issuing the transfer.
     *
     * @param user The user whose vault to credit (also the source
     *             of funds — the Diamond's allowance from this user
     *             is consumed).
     * @param token The ERC-20 token address.
     * @param amount The amount to deposit.
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function vaultDepositERC20(
        address user,
        address token,
        uint256 amount
    ) external onlyDiamondInternal {
        // #3667 part A: no route pulls a position token into a vault (an
        // ERC-20 `transferFrom` and an ERC-721 one share a selector).
        LibPositionNFT.requireNotPositionToken(token);
        LibAssetKind.requireFungible(token);
        LibSettingsVersion.requireNamed(user); // VLT-752
        address proxy = getOrCreateUserVault(user);
        // Direct user → vault transfer using the Diamond's existing
        // allowance from `user`. Token contract sees msg.sender =
        // Diamond (this facet runs in Diamond's context), checks
        // allowance[user][Diamond] >= amount, and moves amount from
        // user to proxy.
        // Slither flags `transferFrom` with non-msg.sender `from` as
        // "arbitrary-send-erc20", but `user` here is gated by the
        // Diamond's allowance: the user must have called
        // `IERC20.approve(diamond, ≥amount)` first, so they consented
        // to the move. The vault proxy receiving the funds is the
        // user's own vault (one-per-user, deterministic). Not a vuln.
        // #667 — measured at the proxy and refused unless it arrived in
        // full, so the tracked balance (and every lien and offer amount set
        // from `amount`) never exceeds what the vault holds.
        LibVaultArrival.heldPulledExact(user, user, proxy, token, amount);
    }

    /**
     * @notice Cross-payer variant of {vaultDepositERC20}. Pulls
     *         `amount` of `token` from `payer`'s wallet (using the
     *         Diamond's allowance from `payer`) and credits it to
     *         `user`'s vault — so the source of funds and the
     *         owner of the vault can differ. The
     *         protocolTrackedVaultBalance counter ticks up under
     *         `user`, matching where the funds land.
     *
     * @dev    Used by repay / preclose / refinance flows where the
     *         borrower pays the lender — borrower is the payer,
     *         lender owns the vault that receives. For the more
     *         common offer-creation / staking flows where the same
     *         party is both, prefer the simpler {vaultDepositERC20}.
     *
     *         onlyDiamondInternal. Asks for no settings version (VLT-752):
     *         a payment the platform sizes is not a step that adds the
     *         owner's own money, also when the payer is the vault's owner. A
     *         step that is one (a collateral top-up) asks for it itself.
     *
     * @param payer  Address whose allowance to the Diamond is consumed.
     * @param user   User whose vault is credited (counter increments
     *               under this address).
     * @param token  ERC-20 token address.
     * @param amount Amount to deposit.
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function vaultDepositERC20From(
        address payer,
        address user,
        address token,
        uint256 amount
    ) external onlyDiamondInternal {
        LibPositionNFT.requireNotPositionToken(token); // #3667 part A
        address proxy = getOrCreateUserVault(user);
        // Same shape as `vaultDepositERC20` — see the rationale block
        // there. `payer` consented via `IERC20.approve(diamond,≥amount)`;
        // the proxy receiving the funds is `user`'s own vault.
        // #1281-011 — measured and refused unless it arrived in full, so a
        // repayment can never record a lender's due above what reached the
        // lender's vault.
        LibVaultArrival.heldPulledExact(payer, user, proxy, token, amount);
    }

    /**
     * @notice #3178 — a CLOSE-OUT's payer-funded delivery into `user`'s vault
     *         (an early close's lender due): {vaultDepositERC20From} with
     *         `user`'s vault resolved as a RECEIVER, inside the receive-side
     *         window, so neither `user`'s vault version nor a sanctions flag on
     *         `user` can block the payer's close-out. A flagged `user`'s share
     *         is announced as locked proceeds, as every other close-out
     *         delivery's is.
     * @dev    onlyDiamondInternal. Kept apart from {vaultDepositERC20From},
     *         which also funds a party's OWN position (a collateral top-up)
     *         that must still pass the gate. Refused unless all of `amount`
     *         arrived.
     * @param loanId The loan whose close-out this is (named on the lock event).
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function vaultDeliverERC20From(
        address payer,
        address user,
        address token,
        uint256 amount,
        uint256 loanId
    ) external onlyDiamondInternal {
        // #2624 — the one implementation of a payer-funded close-out delivery.
        LibSanctionedLock.depositLockedFrom(LibVaipakam.storageSlot(), payer, user, loanId, token, amount);
    }

    /**
     * @notice Counter-only sibling of {vaultDepositERC20} — records
     *         that `amount` of `token` has just been credited to
     *         `user`'s vault, without re-issuing the transfer.
     *
     * @dev    Use immediately after a Permit2-mediated pull (or any
     *         other transfer mechanism that already routes funds to
     *         the user's vault). The caller is responsible for
     *         having actually moved the tokens; this function
     *         updates the counter only. Never invoke without a
     *         matching, just-completed transfer to the user's vault
     *         — doing so silently inflates the counter and corrupts
     *         the recovery cap.
     *
     *         onlyDiamondInternal — gated to cross-facet callers so
     *         no external party can write to the counter directly.
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function recordVaultDepositERC20(
        address user,
        address token,
        uint256 amount
    ) external onlyDiamondInternal {
        // Every caller books the wallet's own Permit2 pull for an opening
        // step or a deposit, so the asset is asked its kind here (PLT-110).
        LibAssetKind.requireFungible(token);
        LibSettingsVersion.requireNamed(user); // VLT-752
        LibVaipakam.recordVaultDeposit(user, token, amount);
    }

    /**
     * @notice RL-1 (VpfiRecyclingLoopClosureDesign §6) — the Diamond-funded
     *         vault credit primitive. Transfers `amount` of `token` from the
     *         DIAMOND's own balance into `user`'s vault proxy, then runs the
     *         same recording tail the user-funded deposit chokepoint runs:
     *         the `protocolTrackedVaultBalance` increment, which for VPFI
     *         refreshes the user's tier record (#1820) — so the credit counts
     *         toward fee-discount standing instead of being clamped out as
     *         unsolicited dust.
     *
     * @dev    NOT a variant of {vaultDepositERC20}: that chokepoint is
     *         user-funded (`safeTransferFrom(user, proxy, amount)` against
     *         the claimant's wallet allowance), while this pays from the
     *         Diamond's pre-funded balance — routing a protocol payout
     *         through the user-funded pull would revert for claimants with
     *         no matching wallet balance/allowance, or silently move the
     *         user's own tokens instead of the payout.
     *
     *         The vault is created when the claimant has none (payout
     *         rule, owner decision 2026-11-19: a reward is always paid into
     *         the vault, there is no wallet fallback). A failure at any step
     *         reverts, and the caller's claim with it, so the reward stays
     *         claimable.
     *
     *         The tier push this credit causes is not sent here: the claim
     *         holds the reentrancy guard, so the user is queued and pushed
     *         when the claim ends (#1820). Sanctions posture is the CALLER's concern
     *         (the claim entry point Tier-1-gates `msg.sender` already);
     *         onlyDiamondInternal keeps external parties out.
     *
     * @param user   User whose vault is credited (counter increments under
     *               this address).
     * @param token  ERC-20 token address (the tier record is refreshed only
     *               when this is the registered VPFI token).
     * @param amount Amount to credit from the Diamond's balance.
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function vaultCreditFromDiamondERC20(
        address user,
        address token,
        uint256 amount
    ) external onlyDiamondInternal {
        address proxy = getOrCreateUserVault(user);
        // A reward paid into the vault is the owner's, free: it joins the
        // depository holding, so the owner (or a replacement controller)
        // can withdraw it like a deposit. #2624 — refused unless it all
        // arrived, so the record never names tokens the vault lacks.
        LibVaultArrival.freeExact(user, proxy, token, amount);
    }

    /**
     * @notice #1566 slice 4 PR B — the HOLDER-sourced sibling of
     *         {vaultCreditFromDiamondERC20}: pay a reward claim into the
     *         claimant's vault out of the delivered reward custody, debiting
     *         the holder's live-fresh and recycled rows by exactly the two
     *         components and releasing their sum from the holder to the
     *         vault proxy, measured at both ends — then the same tracked-
     *         balance record (and tier refresh) as the Diamond-funded route.
     * @dev    ONE revert-isolated frame (design §5d): the caller invokes this
     *         through the Diamond's fallback, so a failure at ANY step — no
     *         vault, a row that cannot cover its
     *         component, a release either end cannot account for, the record,
     *         the tier refresh — rolls back the row debits AND the holder release
     *         before the caller's wallet fallback pays. Exactly one
     *         destination is ever paid. Same fallback triggers as the sibling
     *         (`NoVault` is not a failure); same
     *         onlyDiamondInternal posture. The token must be the configured
     *         VPFI: that is the only asset the holder's rows describe.
     * @param user     Claimant whose vault is credited.
     * @param token    The configured VPFI token.
     * @param fresh    The FRESH component, debited from the live-fresh row.
     * @param recycled The RECYCLED component, debited from the recycled row.
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function vaultCreditFromRewardCustodyERC20(
        address user,
        address token,
        uint256 fresh,
        uint256 recycled,
        uint256 epoch
    ) external onlyDiamondInternal {
        _vaultCreditFromRewardCustody(user, token, fresh, recycled, epoch);
    }

    /// @notice The four-argument vault credit the custody cutover shipped,
    ///         kept as a COMPATIBILITY entry (Codex #2276 r3 P1, r14 P2): on
    ///         a Diamond refreshed one facet at a time, a settle facet from
    ///         before the epoch leg still reaches the credit through this
    ///         signature, and it must land in the refreshed implementation —
    ///         with no epoch leg, since such a caller has none — rather than
    ///         in the previous one, or fall to wallet delivery once the route
    ///         is gone. Part of the facet's surface, so every refresh routes
    ///         it here; retiring it would need every caller cut atomically.
    // forge-lint: disable-next-line(mixed-case-function)
    function vaultCreditFromRewardCustodyERC20(
        address user,
        address token,
        uint256 fresh,
        uint256 recycled
    ) external onlyDiamondInternal {
        _vaultCreditFromRewardCustody(user, token, fresh, recycled, 0);
    }

    function _vaultCreditFromRewardCustody(
        address user,
        address token,
        uint256 fresh,
        uint256 recycled,
        uint256 epoch
    ) private {
        address proxy = getOrCreateUserVault(user);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        (address holder, address vpfi) = LibRewardCustody.boundHolderAndToken(s);
        if (token != vpfi) revert IVaipakamErrors.RewardCustodyPayoutTokenMismatch(vpfi, token);
        LibRewardCustody.debit(s, LibVaipakam.RewardCustodyRow.LiveFresh, fresh, proxy);
        LibRewardCustody.debit(s, LibVaipakam.RewardCustodyRow.Recycled, recycled, proxy);
        // #1566 transport epochs PR 3b-ii-A — the claim's epoch-paid legs,
        // released from the `Unclassified` row where an epoch's value rests.
        LibRewardCustody.debit(s, LibVaipakam.RewardCustodyRow.Unclassified, epoch, proxy);
        uint256 amount = fresh + recycled + epoch;
        LibRewardCustody.releaseMeasured(vpfi, holder, proxy, amount);
        LibVaipakam.recordVaultDeposit(user, token, amount);
        LibDepositoryLedger.credit(user, token, 0, amount);
    }

    /// @dev READ-ONLY resolution of an EXISTING vault (`NoVault` otherwise),
    ///      with no sanctions screen. Used by the swap fill's
    ///      {recordVaultOutflowERC20} (#1566 S3e).
    function _currentVault(
        LibVaipakam.Storage storage s,
        address user
    ) private view returns (address proxy) {
        proxy = s.userVaipakamVaults[user];
        if (proxy == address(0)) revert NoVault();
    }



    /**
     * @notice The tracked holding of `asset` / `tokenId` in `user`'s vault:
     *         what the protocol put in and has not taken out (zero `tokenId`
     *         for an ERC-20, the unit count for an ERC-1155, one for an
     *         ERC-721 the vault holds through the protocol).
     * @dev    The one ledger every vault withdraw route is bounded by. An
     *         asset that reached the vault outside the protocol is not in it
     *         until its owner adopts it (`VaultDepositoryFacet.adoptUntracked`).
     *         Display `min(chain balance, this)` to hide unsolicited assets.
     */
    function getTrackedHolding(
        address user,
        address asset,
        uint256 tokenId
    ) external view returns (uint256) {
        return LibVaipakam.trackedHolding(user, asset, tokenId);
    }

    /**
     * @notice Assigns, updates or revokes the renter of loan `loanId`'s
     *         rented NFT, in the lender's vault where the NFT is held. The one
     *         route every rental lifecycle step uses (#902): origination,
     *         each expiry refresh, an obligation handover and every close.
     * @dev onlyDiamondInternal. Reads the loan for the vault owner
     *      (`loan.lender`), the NFT, the token id and the asset type, so a
     *      caller cannot pass a quantity or token that disagrees with the loan.
     *      An ERC-721 rental goes to {VaipakamVaultImplementation.setUser},
     *      the token's single slot (forwarded to IERC4907 when supported). An
     *      ERC-1155 rental goes to {VaipakamVaultImplementation.setRental1155}
     *      as its own row keyed by `loanId` with the loan's `quantity`, so
     *      concurrent rentals of the same token from one vault coexist and
     *      closing one leaves the others' rights in place. `renter == 0`
     *      revokes this rental only. Every vault resolves its code through
     *      the VaultBeacon (#3204), so no per-vault catch-up upgrade is
     *      needed here. Reverts `NotRentalLoan` for an ERC-20
     *      loan, `NoVault` if the lender has no vault, or bubbles the vault's
     *      revert (else `ProxyCallFailed("Set rental user failed")`), which
     *      includes the vault's `TooManyConcurrentRentals` when a new ERC-1155
     *      rental would pass its per-token bound. Emits {VaultRentalUpdated}
     *      with `loanId` and the post-update aggregate.
     * @param loanId  The rental loan.
     * @param renter  The renter to record, or zero to revoke this rental.
     * @param expires When the renter's rights end (ignored on a revoke).
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function vaultSetRentalUser(
        uint256 loanId,
        address renter,
        uint64 expires
    ) external onlyDiamondInternal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.assetType == LibVaipakam.AssetType.ERC20) revert NotRentalLoan();
        address lender = loan.lender;
        address proxy = s.userVaipakamVaults[lender];
        if (proxy == address(0)) revert NoVault();
        address nftContract = loan.principalAsset;
        uint256 tokenId = loan.tokenId;

        uint256 quantity;
        bytes memory vaultCall;
        if (loan.assetType == LibVaipakam.AssetType.ERC1155) {
            quantity = renter == address(0) ? 0 : loan.quantity;
            vaultCall = abi.encodeWithSelector(
                VaipakamVaultImplementation.setRental1155.selector,
                nftContract,
                tokenId,
                loanId,
                renter,
                expires,
                quantity
            );
        } else {
            quantity = renter == address(0) ? 0 : 1;
            vaultCall = abi.encodeWithSelector(
                VaipakamVaultImplementation.setUser.selector,
                nftContract,
                tokenId,
                renter,
                expires
            );
        }
        (bool success, bytes memory returnData) = proxy.call(vaultCall);
        if (!success) {
            // Decode revert reason if available
            if (returnData.length > 0) {
                assembly {
                    let returndata_size := mload(returnData)
                    revert(add(32, returnData), returndata_size)
                }
            } else {
                revert ProxyCallFailed("Set rental user failed");
            }
        }
        (uint256 aggQty, uint64 minExp) = _readAggregate(proxy, nftContract, tokenId);
        emit VaultRentalUpdated(
            lender,
            nftContract,
            tokenId,
            loanId,
            renter,
            expires,
            quantity,
            aggQty,
            minExp
        );
    }

    /**
     * @notice Returns the stored amount for `offerId` from LibVaipakam storage.
     * @dev Convenience accessor used by vault-side integrations that prefer
     *      not to import LibVaipakam directly. For the full offer record
     *      use {OfferFacet.getOffer}.
     * @param offerId The offer ID.
     * @return amount The offer amount (0 if the offer does not exist).
     */
    function getOfferAmount(
        uint256 offerId
    ) external view returns (uint256 amount) {
        // Issue #169 follow-up — direct field SLOAD via storage pointer.
        // The previous shape (`LibVaipakam.Offer memory offer = ...;
        // return offer.amount;`) copied the FULL Offer struct into
        // memory just to return one field; on a non-existent offer that
        // was a cold SLOAD per struct slot. After #164 added slots 18
        // (`collateralAmountMax`) + 19 (`collateralAmountFilled`), that
        // showed up as the +8.3% gas regression on
        // `testGetOfferAmountReturnsZeroForNonExistent`. Collapsing to a
        // single SLOAD of the field actually read recovers that and
        // trims gas off the happy path too.
        return LibVaipakam.storageSlot().offers[offerId].amount;
    }

    /**
     * @notice Returns the Diamond's own address as recorded in LibVaipakam
     *         storage at {initializeVaultBeacon} time.
     * @dev Used by vault proxies to verify their authorized caller.
     * @return diamondAddress The Diamond proxy address.
     */
    function getDiamondAddress()
        external
        view
        returns (address diamondAddress)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return s.diamondAddress;
    }

    /**
     * @notice Returns the existing vault proxy for `user`, or the zero
     *         address if one has not been deployed yet.
     * @dev Pure read — unlike {getOrCreateUserVault} this never deploys,
     *      so it is safe for off-chain callers resolving "does this address
     *      belong to user X's vault?" (e.g. the frontend treating an
     *      NFT-in-vault holder as the vault's user during strategic flows).
     * @param user The user address to resolve.
     * @return proxy The user's vault proxy, or zero if not yet created.
     */
    function getUserVaultAddress(address user) external view returns (address proxy) {
        return LibVaipakam.storageSlot().userVaipakamVaults[user];
    }

    /**
     * @notice The VaultBeacon every user vault resolves its code through
     *         (#3204). Which version a vault runs, whether it is pinned and
     *         whether a code change is pending are read from the beacon itself.
     */
    function getVaultBeacon() external view returns (address) {
        return LibVaipakam.storageSlot().vaultBeacon;
    }

    /**
     * @notice Gets the current user of a rentable NFT from the specified user's vault.
     * @dev Low-level staticcall to the proxy's userOf function.
     *      Returns zero address on failure.
     *      View function; callable by anyone.
     * @param user The user whose vault to query.
     * @param nftContract The NFT contract address.
     * @param tokenId The token ID.
     * @return The current renter address (zero if none or failure).
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function vaultGetNFTUserOf(
        address user,
        address nftContract,
        uint256 tokenId
    ) external view returns (address) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address proxy = s.userVaipakamVaults[user];
        if (proxy == address(0)) return address(0);

        (bool success, bytes memory result) = proxy.staticcall(
            abi.encodeWithSelector(
                VaipakamVaultImplementation.userOf.selector,
                nftContract,
                tokenId
            )
        );
        if (!success) return address(0);
        return abi.decode(result, (address));
    }

    /**
     * @notice Gets the expiration timestamp for a rentable NFT's user from the specified user's vault.
     * @dev Low-level staticcall to the proxy's userExpires function.
     *      Returns 0 on failure.
     *      View function; callable by anyone.
     * @param user The user whose vault to query.
     * @param nftContract The NFT contract address.
     * @param tokenId The token ID.
     * @return The expiration timestamp (0 if none or failure).
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function vaultGetNFTUserExpires(
        address user,
        address nftContract,
        uint256 tokenId
    ) external view returns (uint64) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address proxy = s.userVaipakamVaults[user];
        if (proxy == address(0)) return 0;

        (bool success, bytes memory result) = proxy.staticcall(
            abi.encodeWithSelector(
                VaipakamVaultImplementation.userExpires.selector,
                nftContract,
                tokenId
            )
        );
        if (!success) return 0;
        return abi.decode(result, (uint64));
    }

    /// @dev Staticcalls the proxy for post-update aggregate state used in
    ///      VaultRentalUpdated. Returns zeros on any call failure so the
    ///      emit never blocks the mutating path.
    function _readAggregate(
        address proxy,
        address nftContract,
        uint256 tokenId
    ) private view returns (uint256 aggQty, uint64 minExp) {
        (bool okQ, bytes memory qData) = proxy.staticcall(
            abi.encodeWithSelector(
                VaipakamVaultImplementation.userQuantity.selector,
                nftContract,
                tokenId
            )
        );
        if (okQ) aggQty = abi.decode(qData, (uint256));
        (bool okE, bytes memory eData) = proxy.staticcall(
            abi.encodeWithSelector(
                VaipakamVaultImplementation.userExpires.selector,
                nftContract,
                tokenId
            )
        );
        if (okE) minExp = abi.decode(eData, (uint64));
    }

    /**
     * @notice Gets the rented quantity held in the specified user's vault
     *         for an NFT. For ERC-1155 this is the balance vaulted under
     *         the active rental; for ERC-721 it is 1 while active, else 0.
     * @dev Low-level staticcall to the proxy's userQuantity view. Returns 0
     *      if the vault is absent or the call fails. Enables the README's
     *      ERC-1155 quantity-read promise as a first-class integration
     *      surface.
     * @param user         The vault owner (lender).
     * @param nftContract  The NFT contract.
     * @param tokenId      The token id to query.
     * @return quantity    Rented quantity (0 if no active rental or lookup fails).
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function vaultGetNFTQuantity(
        address user,
        address nftContract,
        uint256 tokenId
    ) external view returns (uint256) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address proxy = s.userVaipakamVaults[user];
        if (proxy == address(0)) return 0;

        (bool success, bytes memory result) = proxy.staticcall(
            abi.encodeWithSelector(
                VaipakamVaultImplementation.userQuantity.selector,
                nftContract,
                tokenId
            )
        );
        if (!success) return 0;
        return abi.decode(result, (uint256));
    }
}
