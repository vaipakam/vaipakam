// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibPausable} from "../libraries/LibPausable.sol";
import {LibSettingsVersion} from "../libraries/LibSettingsVersion.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {ConfidenceTierFacet} from "./ConfidenceTierFacet.sol";
import {LibRiskAccess} from "../libraries/LibRiskAccess.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibRateAuction} from "../libraries/LibRateAuction.sol";
import {TestnetChains} from "../compliance/TestnetChains.sol";
import {LibAccessControl, DiamondAccessControl} from
    "../libraries/LibAccessControl.sol";

/**
 * @title RiskAccessFacet
 * @author Vaipakam Developer Team
 * @notice Self-sovereign progressive risk-access controls (#671 — see
 *         `docs/DesignsAndPlans/ProgressiveRiskAccessDesign.md`). Every vault
 *         starts at the safest tier (`BlueChipOnly`, zero-init) and opts UP only
 *         by its OWNER, by a direct call (`msg.sender == vault`). There is no
 *         relayed or signature-based setter (removed while prelive, #3238:
 *         nothing used it, and a grant that could be held and submitted later
 *         was a standing phishing surface). There is NO
 *         governance allow-list of who may reach a tier; the only admin levers
 *         are the global terms version, the opt-up cooldown, and the
 *         protocol-managed-vault exemption set.
 *
 * @dev    A dedicated facet (not a fold into `ProfileFacet`) keeps the risk-access
 *         setters off an already-large facet and within EIP-170. The gate
 *         LOGIC lives in `LibRiskAccess` and is consumed at the transaction
 *         chokepoints (create / accept / match); this facet only WRITES the
 *         per-vault state and exposes plain state views. The read-only PREVIEW
 *         cluster + the two cross-facet gate asserts (`assertMatchAllowed`,
 *         `assertObligationTransferAllowed`) live in the sibling
 *         `RiskPreviewFacet` (#1104 split), which shares this facet's
 *         `LibRiskAccess` gate logic through the diamond — keeping both facets
 *         under EIP-170 with header room to grow.
 *
 *         The setters are intentionally NOT sanctions-gated: opting a tier is
 *         pure config that moves no funds and creates no position — a sanctioned
 *         wallet is already blocked at the Tier-1 `createOffer` / `acceptOffer`
 *         chokepoints regardless of its recorded tier.
 */
contract RiskAccessFacet is DiamondAccessControl {
    /// @notice Hard ceiling on the opt-up cooldown a governance setter may
    ///         configure, so a mis-set cooldown can never brick opt-ups.
    uint64 internal constant MAX_RISK_UNLOCK_COOLDOWN = 30 days;

    /// @notice #3717 — the least opt-up cooldown a mainnet may run. The wait is
    ///         what keeps a website from walking a new user through "raise
    ///         access, then deal" in one sitting, so a mainnet never runs it
    ///         at zero (the deploy sets 48 hours and the launch check refuses
    ///         a zero wait). A testnet (`TestnetChains.isTestnet`) may run any
    ///         value up to the ceiling, so its flows stay testable; any chain
    ///         that list does not name counts as a mainnet.
    uint64 internal constant MIN_MAINNET_RISK_UNLOCK_COOLDOWN = 1 hours;

    // ─── Events ──────────────────────────────────────────────────────────────

    /// @custom:event-category state-change/risk-access
    /// @notice A wallet set its asset-access level.
    /// @param vault       The wallet whose access changed (risk access is
    ///                    keyed by the owner wallet, which is the caller).
    /// @param level       The level now stored.
    /// @param previousLevel The level in effect just before (#3717).
    /// @param usableFrom  When the new level takes effect: after the opt-up
    ///                    wait for a raise, at once for a lowering (#3717).
    event VaultRiskTierSet(address indexed vault, uint8 level, uint8 previousLevel, uint64 usableFrom);
    /// @custom:event-category state-change/risk-access
    /// @notice A wallet gave or withdrew its consent to one illiquid pair.
    /// @param vault       The wallet (the caller; see {VaultRiskTierSet}).
    /// @param pairKey     The pair's key (types and token ids included).
    /// @param consent     Given (true) or withdrawn (false).
    /// @param lendAsset   The pair's lending asset (#3717), so an alert names it.
    /// @param collAsset   The pair's collateral asset (#3717).
    /// @param usableFrom  When a grant may first be used, after the opt-up
    ///                    wait; zero for a withdrawal (#3717).
    event IlliquidPairConsentSet(
        address indexed vault,
        bytes32 indexed pairKey,
        bool consent,
        address lendAsset,
        address collAsset,
        uint64 usableFrom
    );
    /// @custom:event-category informational/config
    event RiskTermsVersionBumped(uint64 newVersion, bytes32 newTermsHash);
    /// @custom:event-category informational/config
    event RiskTermsBumpCommitted(bytes32 commitment);
    /// @custom:event-category informational/config
    event RiskAccessUnlockCooldownSet(uint64 cooldownSec);
    /// @custom:event-category informational/config
    event ProtocolManagedVaultSet(address indexed vault, bool managed);
    /// @notice RD-1 strict mode (#728 PR-2d).
    /// @custom:event-category state-change/risk-access
    event RiskStrictModeSet(address indexed vault, bool enabled);
    /// @custom:event-category state-change/risk-access
    event MidTierPairAckSet(address indexed vault, bytes32 indexed pairKey);

    // ─── Errors ──────────────────────────────────────────────────────────────

    error InvalidRiskLevel(uint8 level);
    error RiskCooldownTooLong(uint64 requested, uint64 maxAllowed);
    /// @notice #3717 — a mainnet's opt-up cooldown below
    ///         {MIN_MAINNET_RISK_UNLOCK_COOLDOWN}.
    error RiskCooldownTooShort(uint64 requested, uint64 minAllowed);
    /// @notice The revealed terms hash was zero or unchanged from the live one
    ///         (#730) — every change must publish a fresh, non-zero anchor.
    error InvalidRiskTermsHash();
    /// @notice `revealRiskTermsBump` was called with no pending commitment (#730).
    error NoPendingRiskTermsCommitment();
    /// @notice The revealed `(hash, salt)` did not match the pending commitment
    ///         (#730).
    error RiskTermsRevealMismatch();
    /// @notice The revealed terms hash was already published once (#730) — each
    ///         hash is single-use, so rolling terms A→B→A can't revive a stale ack.
    error RiskTermsHashAlreadyUsed();
    /// @notice #1522 — {setVaultRiskTierChecked}'s expectations no longer match
    ///         the vault's live state: another tier write landed (the mutation
    ///         nonce moved) or governance revealed new terms (the live version
    ///         moved) between the client's reads and this transaction. Nothing
    ///         was changed; the client refetches and re-presents.
    error RiskTierStateMoved(uint64 currentTierNonce, uint64 currentTermsVersion);

    // ─── User-facing setters: direct (msg.sender == vault) ───────────────────

    /// @notice Set the caller's vault risk tier. Raising the tier (more risk)
    ///         is subject to the opt-up cooldown; lowering it takes effect
    ///         immediately.
    function setVaultRiskTier(uint8 level) external {
        _applyTier(msg.sender, level);
    }

    /// @notice #1522 — conditional variant of {setVaultRiskTier}: applies
    ///         `level` ONLY while the vault's tier state and the LIVE terms
    ///         version still equal what the client observed, reverting
    ///         {RiskTierStateMoved} otherwise. Closes the multi-client TOCTOU
    ///         the unconditional setter leaves open: two devices racing the
    ///         same raise both pass their pre-write reads, and the second
    ///         write's {_applyTier} re-raises a now-held-but-cooling tier —
    ///         RESTARTING its cooldown and charging for a redundant
    ///         transaction. The wallet-confirmation window is unbounded, so no
    ///         client-side revalidation can be atomic with the write; this
    ///         makes the observed-state assumption part of the transaction.
    /// @dev    `expectedTierNonce` is the per-vault MUTATION NONCE
    ///         ({getRiskTierMutationNonce}), bumped by every tier write — one
    ///         monotonic counter subsumes every field a write touches, so an
    ///         A→B→A sequence that restores the raw tier + anchor still
    ///         reverts (Codex #1528 r1 P2). `expectedTermsVersion` binds the
    ///         LIVE `currentRiskTermsVersion`: a governance terms reveal
    ///         landing after the client's reads reverts instead of letting
    ///         {_applyTier} silently re-affirm terms the signer never saw
    ///         (Codex #1528 r1 P1).
    function setVaultRiskTierChecked(
        uint8 level,
        uint64 expectedTierNonce,
        uint64 expectedTermsVersion
    ) external {
        _checkTierExpectations(
            msg.sender, expectedTierNonce, expectedTermsVersion
        );
        _applyTier(msg.sender, level);
    }

    /// @notice Grant or revoke the caller's explicit consent to a specific
    ///         illiquid pair (required for an `IlliquidCustom` vault). The pair
    ///         identity includes asset types + token ids, so a consent binds to
    ///         the exact NFT, not the whole collection.
    function setIlliquidPairConsent(
        LibRiskAccess.PairId calldata p,
        bool consent
    ) external {
        _applyIlliquidConsent(msg.sender, p, consent);
    }

    // ─── RD-1 strict mode (#728 PR-2d) ───────────────────────────────────────

    /// @notice Opt the caller's vault INTO or OUT of strict mode. In strict mode
    ///         the origination gate requires a fresh EXPLICIT per-pair ack
    ///         ({setMidTierPairAck}) for every mid-tier (BroadLiquid) pair too,
    ///         not just illiquid ones. Enabling is immediate (risk-reducing);
    ///         disabling stamps a cooldown anchor so the mid-tier ack requirement
    ///         lingers for `riskAccessUnlockCooldown` (zero by default ⇒ immediate),
    ///         closing the disable→exploit window.
    function setRiskStrictMode(bool enabled) external {
        _applyStrictMode(msg.sender, enabled);
    }

    /// @notice Record the caller's EXPLICIT acknowledgement of a specific mid-tier
    ///         pair (the strict-mode prerequisite). Carries the full pair identity
    ///         so it binds to the exact assets the signer reviewed. Stamps the live
    ///         terms version, so a later terms bump re-locks it.
    function setMidTierPairAck(LibRiskAccess.PairId calldata p) external {
        _applyMidTierAck(msg.sender, p);
    }

    // ─── Admin levers (ADMIN_ROLE → Timelock post-handover) ──────────────────

    /// @notice STEP 1 of a risk-terms change (#730 commit-reveal — see
    ///         `docs/DesignsAndPlans/AcceptAckFreshnessAnchorDesign.md`). Records a
    ///         HIDING commitment to the next anchor; reveals nothing about it.
    /// @dev    Held by `ADMIN_ROLE` (the slow / timelock-governed authority): the
    ///         *decision* to change terms is reviewable, but `commitment =
    ///         keccak256(abi.encode(termsAnchor))` is preimage-hiding, so the future
    ///         anchor is NOT exposed in the timelock's public queued calldata —
    ///         closing the pre-sign attack a cleartext anchor argument left open
    ///         (Codex #736 r5). A new commit supersedes any un-revealed one (lets
    ///         governance cancel/replace a queued change). The version + anchor only
    ///         move at {revealRiskTermsBump}.
    /// @param  commitment `keccak256(abi.encode(termsAnchor))`.
    function commitRiskTermsBump(bytes32 commitment)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        // Reject both the zero commitment AND a commitment to the zero anchor
        // (`keccak256(abi.encode(bytes32(0)))`) — the latter would only be caught
        // at reveal (anchor != 0), wasting a governance commit; fail fast (#736 r13).
        if (
            commitment == bytes32(0)
                || commitment == keccak256(abi.encode(bytes32(0)))
        ) {
            revert InvalidRiskTermsHash();
        }
        LibVaipakam.storageSlot().pendingRiskTermsCommitment = commitment;
        emit RiskTermsBumpCommitted(commitment);
    }

    /// @notice STEP 2 of a risk-terms change (#730 commit-reveal). Reveals the
    ///         committed anchor and atomically bumps the version + publishes it.
    ///         Read-time re-lock: every held tier / consent whose anchor is now
    ///         stale falls back to the safest tier with ZERO per-user writes (see
    ///         `LibRiskAccess`).
    /// @dev    Held by `PAUSER_ROLE` — the OFF-TIMELOCK operational guardian role,
    ///         deliberately NOT one of the roles `Handover.s.sol` moves to the
    ///         48h timelock (`ADMIN/UNPAUSER/KYC/ORACLE/RISK/VAULT_ADMIN`). `RISK_ADMIN_ROLE`
    ///         can't be used: it IS migrated to the timelock, so a reveal queued
    ///         through it would expose the secret for the delay (Codex #736 r7). The
    ///         publisher's power is BOUNDED — it can only reveal what `ADMIN` already
    ///         committed, never choose the anchor — so reusing the guardian role is
    ///         low-blast-radius. The secret `termsAnchor` is exposed only in this
    ///         tx's brief mempool window, and the reveal IS the activation (atomic).
    ///
    ///         `termsAnchor` is a fresh RANDOM SECRET, NOT the published risk-terms
    ///         document hash (Codex #736 r7): a doc hash is public once the document
    ///         is published for review, so binding to it would be pre-stampable. The
    ///         document hash is published SEPARATELY (off-chain); the on-chain anchor
    ///         is this unguessable secret. It becomes `currentRiskTermsHash`, the
    ///         value the signer-controlled #662 accept ack binds; required non-zero
    ///         and never-before-used (single-use, #736 r6) so every change re-locks
    ///         and rolling A→B→A can't revive a stale ack. The numeric version stays
    ///         the anchor for the contract-written tier / consent freshness.
    ///
    ///         MULTI-CHAIN (Codex #736 r13): governance MUST use a fresh, INDEPENDENT
    ///         secret per diamond/chain. The same secret cannot mix in a per-chain
    ///         value on-chain (chainid / `address(this)` are public, so any
    ///         derivation is computable), so reusing one anchor across chains and
    ///         revealing at different times would leak it from the first chain's
    ///         reveal and let it be pre-stamped on chains where it is still pending.
    ///         (The accept ack is already domain-bound to one diamond+chainid, so a
    ///         signed ack never cross-replays; this is purely about the SECRET's
    ///         reuse.) An operational requirement on the terms-publisher.
    /// @param  termsAnchor The secret anchor preimage of the pending commitment.
    function revealRiskTermsBump(bytes32 termsAnchor)
        external
        onlyRole(LibAccessControl.PAUSER_ROLE)
        returns (uint64 newVersion)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        bytes32 pending = s.pendingRiskTermsCommitment;
        if (pending == bytes32(0)) revert NoPendingRiskTermsCommitment();
        if (keccak256(abi.encode(termsAnchor)) != pending) {
            revert RiskTermsRevealMismatch();
        }
        if (termsAnchor == bytes32(0)) revert InvalidRiskTermsHash();
        // #736 r7+r8 — seed the OUTGOING live anchor into the single-use ledger
        // FIRST, BEFORE the used-check, so re-publishing the live anchor is rejected
        // every time — including the first reveal on a diamond upgraded from a
        // pre-ledger #730 build whose live anchor predates `riskTermsHashUsed`
        // (otherwise that reveal could re-publish the live hash, advancing the
        // version without re-locking). Normally idempotent.
        if (s.currentRiskTermsHash != bytes32(0)) {
            s.riskTermsHashUsed[s.currentRiskTermsHash] = true;
        }
        if (s.riskTermsHashUsed[termsAnchor]) revert RiskTermsHashAlreadyUsed();
        delete s.pendingRiskTermsCommitment;
        s.riskTermsHashUsed[termsAnchor] = true;
        newVersion = ++s.currentRiskTermsVersion;
        s.currentRiskTermsHash = termsAnchor;
        emit RiskTermsVersionBumped(newVersion, termsAnchor);
    }

    /// @notice The live risk-terms anchor the current #662 accept ack must bind
    ///         (#730). Zero before the first reveal. The dapp reads this to stamp
    ///         `AcceptTerms.riskTermsHash`.
    function getCurrentRiskTermsHash() external view returns (bytes32) {
        return LibVaipakam.storageSlot().currentRiskTermsHash;
    }

    /// @notice The pending (un-revealed) risk-terms commitment, or zero if none.
    ///         Ops visibility only — reveals nothing about the future hash.
    function getPendingRiskTermsCommitment() external view returns (bytes32) {
        return LibVaipakam.storageSlot().pendingRiskTermsCommitment;
    }

    /// @notice Set the opt-up cooldown (seconds). Storage default 0 ⇒ opt-ups
    ///         are immediate; the deploy sets it (48 hours on a mainnet,
    ///         #3717). Bounded by {MAX_RISK_UNLOCK_COOLDOWN}, and on a mainnet
    ///         from below by {MIN_MAINNET_RISK_UNLOCK_COOLDOWN}.
    function setRiskAccessUnlockCooldown(uint64 cooldownSec)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (cooldownSec > MAX_RISK_UNLOCK_COOLDOWN) {
            revert RiskCooldownTooLong(cooldownSec, MAX_RISK_UNLOCK_COOLDOWN);
        }
        if (cooldownSec < MIN_MAINNET_RISK_UNLOCK_COOLDOWN && !TestnetChains.isTestnet(block.chainid)) {
            revert RiskCooldownTooShort(cooldownSec, MIN_MAINNET_RISK_UNLOCK_COOLDOWN);
        }
        LibVaipakam.storageSlot().riskAccessUnlockCooldown = cooldownSec;
        emit RiskAccessUnlockCooldownSet(cooldownSec);
    }

    /// @notice Flag (or clear) a protocol-managed vault — a sale vehicle —
    ///         which reports its raw tier without the freshness /
    ///         cooldown gate.
    function setProtocolManagedVault(address vault, bool managed)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.storageSlot().protocolManagedVault[vault] = managed;
        emit ProtocolManagedVaultSet(vault, managed);
    }

    // ─── Views ───────────────────────────────────────────────────────────────

    /// @notice The raw opted-in tier (ignores freshness / cooldown).
    function getVaultRiskTier(address vault) external view returns (uint8) {
        return uint8(LibVaipakam.storageSlot().userRiskAccess[vault]);
    }

    /// @notice The currently-effective tier (read-time re-locked).
    function getEffectiveRiskTier(address vault)
        external
        view
        returns (uint8)
    {
        return uint8(
            LibRiskAccess.effectiveTier(LibVaipakam.storageSlot(), vault)
        );
    }

    function getCurrentRiskTermsVersion() external view returns (uint64) {
        return LibVaipakam.storageSlot().currentRiskTermsVersion;
    }

    function getRiskAccessUnlockCooldown() external view returns (uint64) {
        return LibVaipakam.storageSlot().riskAccessUnlockCooldown;
    }

    function getRiskTierUnlockAt(address vault)
        external
        view
        returns (uint64)
    {
        return LibVaipakam.storageSlot().riskTierUnlockAt[vault];
    }

    /// @notice The risk-terms version a vault's TIER opt-in was last anchored to
    ///         (#735). The gate honours the opted-in tier only while this is fresh
    ///         (`>= currentRiskTermsVersion`); a governance terms bump leaves it
    ///         stale until the vault re-affirms its tier. The dapp reads this
    ///         alongside `getCurrentRiskTermsVersion` + `getRiskTierUnlockAt` to tell
    ///         a tier that is merely COOLING DOWN (raise cooldown not yet elapsed)
    ///         from one made STALE by a terms bump — the latter offering an
    ///         in-place "re-affirm" instead of forcing a lower-then-raise.
    function getVaultRiskTierVersion(address vault)
        external
        view
        returns (uint64)
    {
        return LibVaipakam.storageSlot().riskTierVersionAt[vault];
    }

    /// @notice #1522 — the per-vault tier MUTATION NONCE: incremented by every
    ///         tier write, never reset. A client planning a
    ///         {setVaultRiskTierChecked} reads this (in the same pinned block
    ///         as its other tier reads) and passes it as `expectedTierNonce`;
    ///         any tier write landing in between moves the nonce and the
    ///         checked call reverts {RiskTierStateMoved} instead of silently
    ///         acting on state the user never saw.
    function getRiskTierMutationNonce(address vault)
        external
        view
        returns (uint64)
    {
        return LibVaipakam.storageSlot().riskTierMutation[vault];
    }

    function isProtocolManagedVault(address vault)
        external
        view
        returns (bool)
    {
        return LibVaipakam.storageSlot().protocolManagedVault[vault];
    }

    // ─── RD-1 strict mode views (#728 PR-2d) ─────────────────────────────────

    /// @notice The raw strict-mode flag (ignores the disable-cooldown).
    function getRiskStrictMode(address vault) external view returns (bool) {
        return LibVaipakam.storageSlot().riskStrictMode[vault];
    }

    /// @notice The strict-mode disable-linger EXPIRY (absolute timestamp the
    ///         vault stops being treated as strict after a disable; 0 if never
    ///         disabled / re-enabled). Frozen at disable-time.
    function getStrictModeStrictUntil(address vault)
        external
        view
        returns (uint64)
    {
        return LibVaipakam.storageSlot().strictModeStrictUntil[vault];
    }

    /// @notice Whether a strict-mode mid-tier origination of `p` by `vault` WOULD
    ///         be blocked right now (effective strict mode + no fresh, armed
    ///         explicit ack). False for non-mid-tier pairs, and false when the
    ///         master gate is off (Codex #733 P3 — the gate isn't enforced then,
    ///         so the view must not report a phantom block). Lets the frontend
    ///         collect the ack before submitting.
    function midTierStrictBlocked(
        address vault,
        LibRiskAccess.PairId calldata p
    ) external view returns (bool) {
        if (!LibVaipakam.cfgRiskAccessGateEnabled()) return false;
        return LibRiskAccess.midTierStrictBlock(
            LibVaipakam.storageSlot(), vault, p
        );
    }

    /// @notice Whether `vault` holds an EFFECTIVE illiquid-pair consent
    ///         (set + version-fresh + arming cooldown elapsed).
    function hasIlliquidPairConsent(
        address vault,
        LibRiskAccess.PairId calldata p
    ) external view returns (bool) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        bytes32 pk = LibRiskAccess.pairKey(p);
        return s.illiquidPairConsent[vault][pk]
            && s.illiquidPairVersionAt[vault][pk] >= s.currentRiskTermsVersion
            && block.timestamp >= s.pairConsentUnlockAt[vault][pk];
    }

    /// @notice #735 item 3 — whether `vault`'s illiquid-pair consent is PENDING:
    ///         recorded + version-current but its arming cooldown has not yet
    ///         elapsed. The dapp suppresses a repeat `setIlliquidPairConsent` while
    ///         this is true, since re-recording restamps the cooldown and pushes
    ///         the effective time out (Codex #740 r10).
    /// @dev    Computed against `block.timestamp` ON-CHAIN — the dapp must not
    ///         compare a raw unlock against its local wall clock, which can be
    ///         skewed ahead and re-enable a restamp (Codex #740 r13). False unless
    ///         the consent is SET and version-current: a REVOKE
    ///         (`setIlliquidPairConsent(.., false)`) clears the flag but leaves the
    ///         unlock, and a terms bump stales the version — both make the cooldown
    ///         obsolete (not pending), so the dapp offers a fresh consent rather
    ///         than wait out a dead cooldown (Codex #740 r11/r12).
    function isPairConsentPending(
        address vault,
        LibRiskAccess.PairId calldata p
    ) external view returns (bool) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        bytes32 pk = LibRiskAccess.pairKey(p);
        return s.illiquidPairConsent[vault][pk]
            && s.illiquidPairVersionAt[vault][pk] >= s.currentRiskTermsVersion
            && s.pairConsentUnlockAt[vault][pk] > block.timestamp;
    }

    /// @notice #735 item 3 — whether `vault`'s strict-mode mid-tier acknowledgement
    ///         is PENDING: recorded + version-current but its arming cooldown has
    ///         not elapsed. The dapp suppresses a repeat `setMidTierPairAck` while
    ///         true to avoid restamping the cooldown (Codex #740 r10). Computed
    ///         against `block.timestamp` on-chain (Codex #740 r13); false when the
    ///         ack's version is stale (a terms bump since — it can never clear the
    ///         gate, Codex #740 r11).
    function isMidTierAckPending(
        address vault,
        LibRiskAccess.PairId calldata p
    ) external view returns (bool) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        bytes32 pk = LibRiskAccess.pairKey(p);
        return s.midTierExplicitAckVersion[vault][pk] >= s.currentRiskTermsVersion
            && s.midTierAckUnlockAt[vault][pk] > block.timestamp;
    }

    /// @notice When `vault`'s recorded illiquid-pair consent for `p` starts to
    ///         count (#3229): the stored unlock time, or 0 when none was ever
    ///         recorded.
    /// @dev    The raw stored value. A revoked consent or one whose version a
    ///         terms bump has staled keeps its old unlock time, so read it with
    ///         {isPairConsentPending} / {hasIlliquidPairConsent}, which say
    ///         whether the consent is live.
    function getPairConsentUnlockAt(address vault, LibRiskAccess.PairId calldata p)
        external
        view
        returns (uint64)
    {
        return LibVaipakam.storageSlot().pairConsentUnlockAt[vault][LibRiskAccess.pairKey(p)];
    }

    /// @notice When `vault`'s recorded strict-mode mid-tier acknowledgement for
    ///         `p` starts to count (#3229): the stored unlock time, or 0 when
    ///         none was ever recorded.
    /// @dev    The raw stored value; a staled acknowledgement keeps it, so read
    ///         it with {isMidTierAckPending}, which says whether the
    ///         acknowledgement is current.
    function getMidTierAckUnlockAt(address vault, LibRiskAccess.PairId calldata p)
        external
        view
        returns (uint64)
    {
        return LibVaipakam.storageSlot().midTierAckUnlockAt[vault][LibRiskAccess.pairKey(p)];
    }

    /// @notice The minimum tier a vault must hold to transact this pair (the
    ///         riskier of the two legs governs; NFT rentals tier off the
    ///         prepay token). Surfaced so the frontend can pre-flight the gate.
    function pairRequiredRiskLevel(LibRiskAccess.PairId calldata p)
        external
        view
        returns (uint8)
    {
        return uint8(
            LibRiskAccess._pairRequiredLevel(p)
        );
    }

    /**
     * @notice PRC-661: the lowest level that admits `asset` as it stands now.
     *         The first admits an asset whose effective tier is one of the
     *         top two; also one that lost such a tier through a silence of
     *         the keeper alone, for the time
     *         {ConfidenceTierFacet.getKeptTier} gives and only while the
     *         asset's market passes that tier's test now. The second admits
     *         every other asset that has a price and passes the depth test at
     *         the floor size (PRC-500); the third the rest.
     * @dev    The one runtime copy of the rule: every gate, the instant
     *         market, the advance and the flash loan self-call it
     *         ({LibRiskAccess._assetRequiredLevel}). An asset whose price is
     *         distrusted reads the third level: what is not known is never
     *         read as admitted. It gives a level only; the figures of a loan
     *         read the effective tier (PRC-526).
     */
    function assetRiskLevel(address asset) external view returns (LibVaipakam.RiskAccessLevel) {
        if (asset == address(0)) return LibVaipakam.RiskAccessLevel.IlliquidCustom;
        OracleFacet oracle = OracleFacet(address(this));
        if (oracle.getEffectiveLiquidityTier(asset) >= LibVaipakam.FIRST_LEVEL_TIER) {
            return LibVaipakam.RiskAccessLevel.BlueChipOnly;
        }
        (uint8 kept,) = ConfidenceTierFacet(address(this)).getKeptTier(asset);
        if (kept >= LibVaipakam.FIRST_LEVEL_TIER && oracle.getLiquidityTier(asset) >= kept) {
            return LibVaipakam.RiskAccessLevel.BlueChipOnly;
        }
        (LibVaipakam.LiquidityStatus status,) = oracle.liquidityAnswer(asset);
        return status == LibVaipakam.LiquidityStatus.Liquid
            ? LibVaipakam.RiskAccessLevel.BroadLiquid
            : LibVaipakam.RiskAccessLevel.IlliquidCustom;
    }

    /// @notice Reverts with the gate's refusal when `actor` may not take a
    ///         position on the pair `p` now: its effective risk tier, its
    ///         per-pair consent and its strict mode, read live.
    /// @dev    The one runtime copy of {LibRiskAccess.assertActorMayTransact}
    ///         loan creation reaches: `LoanFacet` self-calls it for the offer's
    ///         creator, the accepting party and a sale's buyer, so it carries
    ///         no copy of the rule (EIP-170). Offer creation
    ///         (`LibOfferCreate`) and the match gate (`RiskPreviewFacet`) ask it
    ///         too. A view, so anyone may ask it; it reverts or returns nothing.
    ///         While a rate auction's loan is opening, a party of that loan is
    ///         held to the standing it recorded when it committed, not its
    ///         live one (#4132 AUC-065): the one place that exception lives.
    function requireActorMayTransact(address actor, LibRiskAccess.PairId calldata p) external view {
        _requireActorMayTransact(actor, p);
    }

    /// @notice Require that `actor` may take over the lender position of live
    ///         loan `loanId`: the lending asset with each asset its collateral
    ///         is made of, asked one pair at a time, so a basket's position
    ///         never reaches a party who may not enter one of its pairs
    ///         (#4537). Both lender-sale routes ask it of the buyer; the
    ///         exiting seller is exempt. Does nothing while the gate is off.
    /// @param actor  The incoming lender.
    /// @param loanId The loan whose position is bought.
    function requireActorMayTakePosition(address actor, uint256 loanId) external view {
        if (!LibVaipakam.cfgRiskAccessGateEnabled()) return;
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        bool basket = LibLoanCollateral.isBasket(loan);
        LibRiskAccess.PairId memory pair = LibRiskAccess.PairId({
            lendAsset: loan.principalAsset,
            lendType: loan.assetType,
            lendTokenId: loan.tokenId,
            collAsset: address(0),
            collType: basket ? LibVaipakam.AssetType.ERC20 : LibLoanCollateral.assetType(loan),
            collTokenId: basket ? 0 : LibLoanCollateral.tokenId(loan),
            prepayAsset: loan.prepayAsset
        });
        address[] memory assets = LibLoanCollateral.assets(loan);
        for (uint256 i; i < assets.length; ++i) {
            pair.collAsset = assets[i];
            _requireActorMayTransact(actor, pair);
        }
    }

    /// @notice The gate a bid in a rate auction passes (#4132): `actor` must
    ///         be admitted to the pair `p` at the level it asked for when the
    ///         auction opened (`openedAt`), or at the level it asks for now
    ///         where that is lower. So a market reading that makes the pair
    ///         riskier after the open never refuses a bid; what the pair asks
    ///         for when a loan opens is tested then.
    /// @dev    A view, so anyone may ask it; it reverts or returns nothing.
    function requireActorAtOpenedLevel(address actor, LibRiskAccess.PairId calldata p, uint8 openedAt)
        external
        view
    {
        LibVaipakam.RiskAccessLevel level = LibRiskAccess._pairRequiredLevel(p);
        if (uint8(level) > openedAt) level = LibVaipakam.RiskAccessLevel(openedAt);
        LibRiskAccess.assertActorAtLevel(LibVaipakam.storageSlot(), actor, p, level);
    }

    /// @notice The pair's level now against a standing recorded when a party
    ///         of a rate auction committed ({LibRateAuction.requireCommittedStanding}),
    ///         for the auction's preview. A view; it reverts or returns nothing.
    function requireCommittedStanding(address actor, uint8 standing, LibRiskAccess.PairId calldata p)
        external
        view
    {
        LibRateAuction.requireCommittedStanding(actor, standing, p);
    }

    /// @dev The one gate both entries above ask, per pair.
    function _requireActorMayTransact(address actor, LibRiskAccess.PairId memory p) private view {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        (bool committed, uint8 standing) = LibRateAuction.committedParty(s, actor);
        if (committed) LibRateAuction.requireCommittedStanding(actor, standing, p);
        else LibRiskAccess.assertActorMayTransact(s, actor, p);
    }

    // ─── Internals ───────────────────────────────────────────────────────────

    /// @dev #1522 — the shared expectation gate for both checked entry points.
    ///      Compares the vault's tier MUTATION NONCE and the LIVE terms
    ///      version against the client's observed values; view-only, so a
    ///      failed check reverts the whole transaction with nothing consumed.
    function _checkTierExpectations(
        address vault,
        uint64 expectedTierNonce,
        uint64 expectedTermsVersion
    ) private view {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint64 tierNonce = s.riskTierMutation[vault];
        uint64 termsVersion = s.currentRiskTermsVersion;
        if (
            tierNonce != expectedTierNonce
                || termsVersion != expectedTermsVersion
        ) {
            revert RiskTierStateMoved(tierNonce, termsVersion);
        }
    }

    /// @dev The caller's own choice of a level. A replaced account takes
    ///      none: its level went back to the first one with the replacement
    ///      (VLT-412), and it opens nothing any more.
    function _applyTier(address vault, uint8 level) private {
        if (level > uint8(LibVaipakam.RiskAccessLevel.IlliquidCustom)) {
            revert InvalidRiskLevel(level);
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.protectedAccount[vault].retired) revert LibProtectedAccount.AccountRetired(vault);
        // VLT-751 — a new vault's owner chooses a level once with no wait:
        // never while the account is locked, nor in a pause. Both setters are
        // the owner's own call.
        bool first = level > uint8(LibRiskAccess.effectiveTier(s, vault)) && !LibPausable.paused()
            && !LibProtectedAccount.core(vault).locked
            && LibSettingsVersion.takeFirstChoice(vault, LibSettingsVersion.CHOICE_RISK_LEVEL);
        LibRiskAccess.writeTier(s, vault, LibVaipakam.RiskAccessLevel(level), first);
    }

    function _applyIlliquidConsent(
        address vault,
        LibRiskAccess.PairId memory p,
        bool consent
    ) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        bytes32 pk = LibRiskAccess.pairKey(p);
        s.illiquidPairConsent[vault][pk] = consent;
        // Stamp the live version + arm the cooldown on a GRANT; a revoke needs no
        // fresh stamp (it only ever tightens — exempt from the stale-check).
        uint64 usableFrom;
        if (consent) {
            s.illiquidPairVersionAt[vault][pk] = s.currentRiskTermsVersion;
            usableFrom = uint64(block.timestamp) + s.riskAccessUnlockCooldown;
            s.pairConsentUnlockAt[vault][pk] = usableFrom;
            // VLT-752 — it loosens the vault when it applies.
            LibSettingsVersion.loosensAt(vault, uint192(uint256(pk)), usableFrom);
        } else {
            LibSettingsVersion.withdrawn(vault, uint192(uint256(pk)));
        }
        emit IlliquidPairConsentSet(vault, pk, consent, p.lendAsset, p.collAsset, usableFrom);
    }

    /// @dev Apply a strict-mode toggle. Enabling is immediate and clears any
    ///      pending disable-cooldown; disabling stamps `strictModeDisabledAt` so
    ///      the gate keeps treating the vault as strict for `riskAccessUnlockCooldown`
    ///      (closes the disable→exploit window; zero by default ⇒ immediate).
    function _applyStrictMode(address vault, bool enabled) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        bool was = s.riskStrictMode[vault];
        s.riskStrictMode[vault] = enabled;
        if (enabled) {
            s.strictModeStrictUntil[vault] = 0; // re-enable clears any linger
        } else if (was) {
            // Freeze the linger EXPIRY now (Codex #733 P2) so a later cooldown
            // change can't move it. Zero cooldown ⇒ expiry == now ⇒ immediate.
            s.strictModeStrictUntil[vault] =
                uint64(block.timestamp) + s.riskAccessUnlockCooldown;
        }
        emit RiskStrictModeSet(vault, enabled);
    }

    /// @dev Record an EXPLICIT mid-tier pair ack at the live terms version, and arm
    ///      it for `riskAccessUnlockCooldown` (Codex #733 P1 — no atomic
    ///      sign-and-use), mirroring the illiquid-consent arming anchor.
    function _applyMidTierAck(address vault, LibRiskAccess.PairId memory p)
        private
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        bytes32 pk = LibRiskAccess.pairKey(p);
        s.midTierExplicitAck[vault][pk] = uint64(block.timestamp);
        s.midTierExplicitAckVersion[vault][pk] = s.currentRiskTermsVersion;
        s.midTierAckUnlockAt[vault][pk] =
            uint64(block.timestamp) + s.riskAccessUnlockCooldown;
        emit MidTierPairAckSet(vault, pk);
    }
}
