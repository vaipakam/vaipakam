// src/libraries/LibAccessControl.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibDiamond} from "@diamond-3/libraries/LibDiamond.sol";

/**
 * @title LibAccessControl
 * @notice Diamond-safe role-based access control using ERC-7201 namespaced storage.
 * @dev Replaces OpenZeppelin's AccessControl inheritance which uses regular storage
 *      slots that collide across facets in a diamond proxy.
 *      Follows the OpenZeppelin AccessControl pattern: roles, admin roles, grant/revoke.
 *      Storage position is derived from keccak256("vaipakam.storage.AccessControl").
 */
library LibAccessControl {
    /// @dev ERC-7201 namespaced storage slot.
    ///      keccak256(abi.encode(uint256(keccak256("vaipakam.storage.AccessControl")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private constant ACCESS_CONTROL_STORAGE_POSITION =
        0xc48a173852129618ce28c4cefb1235c11826e47de4a4b918e1a2ff7ad659ae00;

    // ─── Role Constants ──────────────────────────────────────────────────
    bytes32 internal constant DEFAULT_ADMIN_ROLE = 0x00;
    bytes32 internal constant ADMIN_ROLE = keccak256("ADMIN_ROLE");
    bytes32 internal constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    /// @dev asymmetric pause split. PAUSER_ROLE is the
    ///      fast incident lever — widely-distributed signers OK because
    ///      the worst case is a freeze that hurts protocol UX but never
    ///      drains funds. UNPAUSER_ROLE is the deliberate reset gate —
    ///      held by the Timelock at handover so unpausing a real
    ///      incident waits its `minDelay` review window. The split
    ///      means a single compromised Pauser key cannot un-do its own
    ///      mistaken pause; recovery requires the slower Timelock
    ///      surface, which gives observers time to confirm the
    ///      incident is genuinely resolved before traffic resumes.
    ///      Granted to admin during DeployDiamond + renounced at
    ///      handover (matches PAUSER's lifecycle).
    bytes32 internal constant UNPAUSER_ROLE = keccak256("UNPAUSER_ROLE");
    bytes32 internal constant KYC_ADMIN_ROLE = keccak256("KYC_ADMIN_ROLE");
    bytes32 internal constant ORACLE_ADMIN_ROLE = keccak256("ORACLE_ADMIN_ROLE");
    bytes32 internal constant RISK_ADMIN_ROLE = keccak256("RISK_ADMIN_ROLE");
    bytes32 internal constant VAULT_ADMIN_ROLE = keccak256("VAULT_ADMIN_ROLE");
    /// @dev Off-chain anomaly-watcher role (Phase 1 follow-up). Granted
    ///      to the Cloudflare Worker / cron EOA that monitors the
    ///      protocol for incident-class anomaly signals (treasury
    ///      drain rate, liquidation spike, etc.) and fires
    ///      `AdminFacet.autoPause(...)` to freeze the protocol for
    ///      `cfgAutoPauseDurationSeconds()` while humans investigate.
    ///      Strictly write-only-pause: the role can call autoPause
    ///      but NOT unpause — UNPAUSER_ROLE retains the unpause
    ///      lever, so a compromised watcher's worst case is a
    ///      max-window freeze (capped at 2h via the duration
    ///      ceiling), not indefinite lockup.
    bytes32 internal constant WATCHER_ROLE = keccak256("WATCHER_ROLE");
    /// @dev T-032 — Notification-bill writer role. Granted to the
    ///      off-chain hf-watcher Worker so it can call
    ///      `NotificationFeeFacet.markNotifBilled(loanId, isLenderSide)` on the
    ///      first PaidPush-tier notification fired for a loan-side.
    ///      That call debits the user's VPFI vault by
    ///      the flat notification fee into DIAMOND CUSTODY, which then
    ///      credits the recycle bucket (#1346). The pre-#1346 wording here
    ///      said "→ treasury directly (no Diamond custody)" and cited
    ///      `LibNotificationFee` as its authority — the very file that
    ///      refutes it.
    ///      Distinct from `WATCHER_ROLE` because the operations have
    ///      different blast radii: WATCHER's worst case is a 2h freeze
    ///      (recoverable by PAUSER_ROLE); NOTIF_BILLER's worst case is
    ///      an early bill: since #2721 it can charge only a wallet that
    ///      consented on-chain and reads clean on the sanctions oracle, at
    ///      most the cap that wallet chose, once per side of a loan that is
    ///      still active. Rotating one without
    ///      the other lets the operator respond proportionally to a
    ///      compromise on either side.
    bytes32 internal constant NOTIF_BILLER_ROLE = keccak256("NOTIF_BILLER_ROLE");
    /// @dev Depth-tiered-LTV liquidity-confidence relay role (Piece B —
    ///      docs/DesignsAndPlans/MarketRateWidgetAndDepthTieredLTV.md
    ///      §4.1.b item 2). Granted to the `apps/keeper` Worker EOA that
    ///      periodically queries 0x / 1inch for the realized swap slippage
    ///      at the configured tier sizes and calls
    ///      `ConfidenceTierFacet.holdTier(asset, tier, reason)` (#4083) —
    ///      holding an asset below the tier the chain has proven where the
    ///      routes clear less. The tier itself is earned on chain from
    ///      readings anyone may record. Strictly bounded: a hold only
    ///      LOWERS the proven tier and lapses after the confidence age, so a
    ///      compromised keeper can only ever *lower* an asset's tier (down
    ///      to none, where an asset with no proven tier starts) — never raise an
    ///      asset above the on-chain slippage ceiling and never below the
    ///      `Liquid`/`Illiquid` gate. Same lifecycle as `WATCHER_ROLE` /
    ///      `NOTIF_BILLER_ROLE`: granted to the deployer at init, handed
    ///      to the operator's keeper EOA during the post-deploy handover.
    bytes32 internal constant KEEPER_ROLE = keccak256("KEEPER_ROLE");
    /// @dev Incident-response role (#934, owner decision D1 2026-10-16).
    ///      Its ONLY power is `AccessControlFacet.emergencyRevokeRole` —
    ///      strip a role from a compromised hot key without waiting out
    ///      the Timelock's delay. It cannot grant, cannot revoke
    ///      `DEFAULT_ADMIN_ROLE`, and cannot revoke anything from the
    ///      Diamond owner (the Timelock after handover), so a compromised
    ///      holder can neither take governance nor lock it out.
    ///      It is never granted at init (see `initializeAccessControl`)
    ///      and is not in `grantableRoles()`: `Handover.s.sol` grants it
    ///      to the governance Safe and nothing else holds it.
    ///      Post-handover it sits on the governance Safe, while
    ///      `DEFAULT_ADMIN_ROLE` itself sits on the Timelock: before D1
    ///      the Safe held `DEFAULT_ADMIN_ROLE` directly, which let it
    ///      re-grant any Timelock-held role (or `transferAdmin` the whole
    ///      Diamond) in one zero-delay transaction.
    bytes32 internal constant EMERGENCY_REVOKER_ROLE =
        keccak256("EMERGENCY_REVOKER_ROLE");

    /// @notice Every role this library defines — the ONE list of Diamond
    ///         roles. The handover gate checks each one's holders against
    ///         the governance plan, and the launch gate refuses while the
    ///         deploy key holds any of them. Add a new role constant here as
    ///         well, or neither check will see it.
    function knownRoles() internal pure returns (bytes32[] memory r) {
        r = new bytes32[](12);
        r[0] = DEFAULT_ADMIN_ROLE;
        r[1] = ADMIN_ROLE;
        r[2] = PAUSER_ROLE;
        r[3] = UNPAUSER_ROLE;
        r[4] = KYC_ADMIN_ROLE;
        r[5] = ORACLE_ADMIN_ROLE;
        r[6] = RISK_ADMIN_ROLE;
        r[7] = VAULT_ADMIN_ROLE;
        r[8] = WATCHER_ROLE;
        r[9] = NOTIF_BILLER_ROLE;
        r[10] = KEEPER_ROLE;
        r[11] = EMERGENCY_REVOKER_ROLE;
    }

    struct RoleData {
        mapping(address => bool) hasRole;
        bytes32 adminRole;
    }

    /// @dev APPEND-ONLY POST-LAUNCH. New fields go at the end; never reorder,
    ///      rename, or change types of existing fields on live diamonds.
    struct AccessControlStorage {
        mapping(bytes32 => RoleData) roles;
        // #945 (Codex #2686 r9 P1) — a strictly monotonic count of role-table
        // changes: every grant or revoke that changes a holder, every
        // renounce that does, every role-admin assignment. The ROLE EPOCH a
        // launch decision is bound to: the handover gate proves the exact
        // holder of every role from the role events at epoch N, and the
        // launch the Timelock executes after its delay refuses unless the
        // epoch is still N, so no grant (or revoke) lands unreviewed between
        // that proof and users being admitted. The holder sets themselves
        // are not enumerable on-chain; this count is what makes "unchanged
        // since the proof" checkable there.
        uint64 roleTransitions;
    }

    // ─── Events ──────────────────────────────────────────────────────────
    /// @custom:event-category informational/admin
    event RoleGranted(bytes32 indexed role, address indexed account, address indexed sender);
    /// @custom:event-category informational/admin
    event RoleRevoked(bytes32 indexed role, address indexed account, address indexed sender);
    /// @custom:event-category informational/admin
    event RoleAdminChanged(bytes32 indexed role, bytes32 indexed previousAdminRole, bytes32 indexed newAdminRole);

    // ─── Errors ──────────────────────────────────────────────────────────
    error AccessControlUnauthorizedAccount(address account, bytes32 neededRole);
    error AccessControlBadConfirmation();
    /// @dev Removing `DEFAULT_ADMIN_ROLE` from the current Diamond owner
    ///      (#906). The owner is the root of governance — it gates
    ///      `diamondCut` and every owner-gated setter — and the protocol
    ///      keeps it a `DEFAULT_ADMIN_ROLE` holder at all times so the
    ///      ERC-173 owner and the role root can never drift apart. Move
    ///      ownership first (`transferOwnership` / `transferAdmin`), then
    ///      the old owner may give up the role.
    error CannotRemoveOwnerRootAdmin(address owner);

    // ─── Storage Access ──────────────────────────────────────────────────

    function _storage() private pure returns (AccessControlStorage storage acs) {
        bytes32 position = ACCESS_CONTROL_STORAGE_POSITION;
        assembly {
            acs.slot := position
        }
    }

    // ─── Core Functions ──────────────────────────────────────────────────

    function hasRole(bytes32 role, address account) internal view returns (bool) {
        return _storage().roles[role].hasRole[account];
    }

    function checkRole(bytes32 role, address account) internal view {
        if (!hasRole(role, account)) {
            revert AccessControlUnauthorizedAccount(account, role);
        }
    }

    function getRoleAdmin(bytes32 role) internal view returns (bytes32) {
        return _storage().roles[role].adminRole;
    }

    /// @dev The role epoch: the count of role-table changes ({AccessControlStorage}).
    function roleTransitions() internal view returns (uint64) {
        return _storage().roleTransitions;
    }

    function grantRole(bytes32 role, address account) internal {
        if (!hasRole(role, account)) {
            AccessControlStorage storage acs = _storage();
            acs.roles[role].hasRole[account] = true;
            ++acs.roleTransitions;
            emit RoleGranted(role, account, msg.sender);
        }
    }

    function revokeRole(bytes32 role, address account) internal {
        _assertNotOwnerRootRemoval(role, account);
        if (hasRole(role, account)) {
            AccessControlStorage storage acs = _storage();
            acs.roles[role].hasRole[account] = false;
            ++acs.roleTransitions;
            emit RoleRevoked(role, account, msg.sender);
        }
    }

    function renounceRole(bytes32 role, address callerConfirmation) internal {
        if (callerConfirmation != msg.sender) {
            revert AccessControlBadConfirmation();
        }
        _assertNotOwnerRootRemoval(role, msg.sender);
        if (hasRole(role, msg.sender)) {
            AccessControlStorage storage acs = _storage();
            acs.roles[role].hasRole[msg.sender] = false;
            ++acs.roleTransitions;
            emit RoleRevoked(role, msg.sender, msg.sender);
        }
    }

    /// @dev The one rule that keeps ERC-173 ownership and the role root in
    ///      step (#906): `DEFAULT_ADMIN_ROLE` can never be taken from the
    ///      address that is currently the Diamond owner, by revoke or by
    ///      renounce. Its counterpart is `OwnershipFacet.transferOwnership`,
    ///      which only hands ownership to an address that already holds the
    ///      role. Together they make "the owner holds `DEFAULT_ADMIN_ROLE`"
    ///      hold from the moment access control is initialised.
    function _assertNotOwnerRootRemoval(bytes32 role, address account) private view {
        if (role == DEFAULT_ADMIN_ROLE && account == LibDiamond.contractOwner()) {
            revert CannotRemoveOwnerRootAdmin(account);
        }
    }

    function setRoleAdmin(bytes32 role, bytes32 adminRole) internal {
        bytes32 previousAdminRole = getRoleAdmin(role);
        AccessControlStorage storage acs = _storage();
        acs.roles[role].adminRole = adminRole;
        ++acs.roleTransitions;
        emit RoleAdminChanged(role, previousAdminRole, adminRole);
    }

    /**
     * @notice Initializes access control with the owner as DEFAULT_ADMIN and all sub-roles.
     * @dev Should be called once during diamond initialization (e.g., in DiamondInit).
     *      Grants the owner all administrative roles.
     * @param owner The initial admin/owner address.
     */
    function initializeAccessControl(address owner) internal {
        grantRole(DEFAULT_ADMIN_ROLE, owner);
        grantRole(ADMIN_ROLE, owner);
        grantRole(PAUSER_ROLE, owner);
        // asymmetric pause split — UNPAUSER_ROLE
        // is granted at init alongside PAUSER so the deploy handover
        // can rotate it to the Timelock without an extra step.
        grantRole(UNPAUSER_ROLE, owner);
        grantRole(KYC_ADMIN_ROLE, owner);
        grantRole(ORACLE_ADMIN_ROLE, owner);
        grantRole(RISK_ADMIN_ROLE, owner);
        grantRole(VAULT_ADMIN_ROLE, owner);
        // WATCHER_ROLE was previously declared but never granted at init —
        // see Findings 00010. Without this grant `AdminFacet.autoPause`
        // (the always-armed safety net documented in CLAUDE.md) is
        // unreachable on a fresh deploy until governance grants the role
        // explicitly. Granting at init mirrors the rest of the role list
        // and lets `DeployDiamond`'s post-init handover loop transfer it
        // to the operator's admin EOA the same way every other role gets
        // transferred. If a deploy doesn't want WATCHER on the deployer
        // EOA, the handover loop renounces it from the deployer at the
        // end of step 6 just like every other role.
        grantRole(WATCHER_ROLE, owner);
        // T-032 — same shape as WATCHER_ROLE: granted at init, handed
        // over to the operator's notification-bill bot during the
        // post-deploy handover loop.
        grantRole(NOTIF_BILLER_ROLE, owner);
        // Piece B (depth-tiered LTV) — same shape: granted at init,
        // handed to the operator's keeper EOA during the post-deploy
        // handover loop. The keeper *process* (the periodic 0x/1inch
        // slippage check that drives `ConfidenceTierFacet.holdTier`,
        // #4083) runs beside the deploy; this just lands the role so the
        // handover wiring and the `holdTier` access gate exist up front.
        grantRole(KEEPER_ROLE, owner);
        // #934 / D1 — EMERGENCY_REVOKER_ROLE is deliberately NOT granted
        // here. It is a post-handover role only: `Handover.s.sol` grants
        // it straight to the governance Safe. Granting it at init would
        // put it on the deployer EOA, and any handover path that did not
        // know to rotate it would leave a hot key able to strip roles
        // with no delay. Pre-handover the deployer holds the role root,
        // which already covers every revocation.

        // Set DEFAULT_ADMIN_ROLE as admin for all roles
        setRoleAdmin(ADMIN_ROLE, DEFAULT_ADMIN_ROLE);
        setRoleAdmin(PAUSER_ROLE, DEFAULT_ADMIN_ROLE);
        setRoleAdmin(UNPAUSER_ROLE, DEFAULT_ADMIN_ROLE);
        setRoleAdmin(KYC_ADMIN_ROLE, DEFAULT_ADMIN_ROLE);
        setRoleAdmin(ORACLE_ADMIN_ROLE, DEFAULT_ADMIN_ROLE);
        setRoleAdmin(RISK_ADMIN_ROLE, DEFAULT_ADMIN_ROLE);
        setRoleAdmin(VAULT_ADMIN_ROLE, DEFAULT_ADMIN_ROLE);
        setRoleAdmin(WATCHER_ROLE, DEFAULT_ADMIN_ROLE);
        setRoleAdmin(NOTIF_BILLER_ROLE, DEFAULT_ADMIN_ROLE);
        setRoleAdmin(KEEPER_ROLE, DEFAULT_ADMIN_ROLE);
        setRoleAdmin(EMERGENCY_REVOKER_ROLE, DEFAULT_ADMIN_ROLE);
    }

    /**
     * @notice Canonical list of every role this library defines that
     *         should be granted to the initial owner at init time AND
     *         transferred to the operator-admin during deploy handover.
     * @dev Single source of truth that closes the drift hazard called
     *      out in Findings 00010 — when a new role is added to the
     *      library and to `initializeAccessControl` but missed in
     *      `DeployDiamond`'s handover array (or vice-versa), the deploy
     *      ships a Diamond where the role is unowned (or stays on the
     *      deployer post-handover). Both sites should now consume this
     *      list. Tests assert the library's grants match this list.
     *      `DEFAULT_ADMIN_ROLE` is the first entry — handover code that
     *      renounces in reverse keeps DEFAULT_ADMIN until last so an
     *      earlier-step revert leaves the deployer recoverable.
     *      `EMERGENCY_REVOKER_ROLE` is NOT in this list: it is never
     *      granted at init, and `transferAdmin` must not move it, because
     *      it belongs to the governance Safe rather than to whoever holds
     *      the role root (#934 / D1).
     */
    function grantableRoles() internal pure returns (bytes32[] memory) {
        bytes32[] memory roles = new bytes32[](11);
        roles[0] = DEFAULT_ADMIN_ROLE;
        roles[1] = ADMIN_ROLE;
        roles[2] = PAUSER_ROLE;
        roles[3] = UNPAUSER_ROLE;
        roles[4] = KYC_ADMIN_ROLE;
        roles[5] = ORACLE_ADMIN_ROLE;
        roles[6] = RISK_ADMIN_ROLE;
        roles[7] = VAULT_ADMIN_ROLE;
        roles[8] = WATCHER_ROLE;
        roles[9] = NOTIF_BILLER_ROLE;
        roles[10] = KEEPER_ROLE;
        return roles;
    }
}

/**
 * @dev Thin abstract contract providing the onlyRole modifier
 *      backed by LibAccessControl's namespaced storage. Has zero state
 *      variables, so it's safe to inherit in diamond facets without
 *      storage collisions.
 */
abstract contract DiamondAccessControl {
    modifier onlyRole(bytes32 role) {
        LibAccessControl.checkRole(role, msg.sender);
        _;
    }
}
