// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {console} from "forge-std/console.sol";
import {LibAccessControl} from "../../src/libraries/LibAccessControl.sol";
import {ChainContracts} from "./ChainContracts.sol";
import {LaunchRows} from "./LaunchRows.sol";
import {TestnetChains} from "../../src/compliance/TestnetChains.sol";
import {VaipakamFeedRegistry} from "../../src/oracle/VaipakamFeedRegistry.sol";
import {MockRateSource} from "../../src/oracle/reference/MockRateSource.sol";

/**
 * @title HandoverPlan
 * @notice The ONE statement of what the governance handover produces on a
 *         chain: which Diamond role goes to which principal, and which
 *         two-step-owned contracts move to the Timelock.
 *
 * @dev `Handover.s.sol` performs this plan and `HandoverGate.s.sol` verifies
 *      the live chain against it. Both read it from here, so the gate can
 *      never check a different topology from the one the handover built: a
 *      role or a target added to the handover and forgotten by the gate would
 *      pass the gate while the admin key still held it (#944).
 *
 *      The owned contracts come in two parts ({targets}). `read` lists the
 *      contracts a chain MUST carry, from its `addresses.json`: per the
 *      omit-keys policy, canonical and mirror keys are mutually exclusive on
 *      one chain. A key the chain's role does not call for is left out when
 *      absent; a key it DOES call for stays in the list with a zero address,
 *      so an incomplete artifact is a finding rather than a smaller plan.
 *      `read` also says which of them must carry the Pauser Safe as
 *      guardian. Everything ELSE the chain's contracts include that answers
 *      `owner()` is found, not listed (#2743): `ChainContracts.walk` covers
 *      the artifact and the contracts the Diamond itself names (its
 *      registered swap adapters, its rate model, its satellites), so an
 *      owned contract nobody thought to list cannot stay on the admin key
 *      through the handover.
 */
library HandoverPlan {
    address private constant VM_ADDR = address(uint160(uint256(keccak256("hevm cheat code"))));
    Vm private constant CHEATS = Vm(VM_ADDR);

    // ── Roles ──────────────────────────────────────────────────────────────

    /// @dev OpenZeppelin AccessControl's root admin slot.
    bytes32 internal constant DEFAULT_ADMIN_ROLE = bytes32(0);
    /// @dev OpenZeppelin `TimelockController` roles.
    bytes32 internal constant PROPOSER_ROLE = keccak256("PROPOSER_ROLE");
    bytes32 internal constant EXECUTOR_ROLE = keccak256("EXECUTOR_ROLE");
    bytes32 internal constant CANCELLER_ROLE = keccak256("CANCELLER_ROLE");
    /// @dev The timelock role that approves one exact urgent fix (the Pauser Safe).
    bytes32 internal constant URGENT_APPROVER_ROLE = keccak256("URGENT_APPROVER_ROLE");

    /// @notice Whether the timelock goes live with NO urgent approver, so
    ///         the Pauser Safe may only pause and cancel and every fix waits
    ///         the standard delay (owner decision 2026-12-01: until the
    ///         governance and Pauser Safes have disjoint signers, the
    ///         48-hour urgent route stays off).
    /// @dev    `TIMELOCK_URGENT_APPROVER=true` names the Pauser Safe as the
    ///         urgent approver; unset, it is off on a production chain and
    ///         on elsewhere. `DeployTimelock`, `Handover` and the gate all
    ///         read it here, so the timelock they build, hand to and check
    ///         is the same one. Turning the route on later is a queued
    ///         timelock grant of URGENT_APPROVER_ROLE (the role's admin is
    ///         the timelock itself), after which this setting is set to true
    ///         so the gate expects the new holder.
    /// @param production `Deployments.requiresProductionGovernance()`.
    function noUrgentApprover(bool production) internal view returns (bool) {
        return !CHEATS.envOr("TIMELOCK_URGENT_APPROVER", !production);
    }

    /// @notice The Diamond roles that go to the Timelock besides the role
    ///         root: every action that should wait out the review window.
    /// @dev UNPAUSER_ROLE is here deliberately: PAUSER_ROLE stays on the
    ///      fast-key Pauser Safe and unpause waits for the Timelock, so a
    ///      compromised Pauser key cannot undo its own pause without the
    ///      delay. DEFAULT_ADMIN_ROLE is NOT in this list even though it also
    ///      goes to the Timelock (D1): the handover grants it first and the
    ///      admin renounces it last, outside the loops.
    function timelockRoles() internal pure returns (bytes32[] memory r) {
        r = new bytes32[](5);
        r[0] = LibAccessControl.ADMIN_ROLE;
        r[1] = LibAccessControl.UNPAUSER_ROLE;
        r[2] = LibAccessControl.KYC_ADMIN_ROLE;
        r[3] = LibAccessControl.RISK_ADMIN_ROLE;
        r[4] = LibAccessControl.VAULT_ADMIN_ROLE;
    }

    /// @notice The off-chain bot roles, in the order `botRoleEnvNames`
    ///         names their holders. Each goes to its own bot key at handover;
    ///         none of them carries authority over another role.
    function botRoles() internal pure returns (bytes32[] memory r) {
        r = new bytes32[](3);
        r[0] = LibAccessControl.KEEPER_ROLE;
        r[1] = LibAccessControl.WATCHER_ROLE;
        r[2] = LibAccessControl.NOTIF_BILLER_ROLE;
    }

    /// @notice Whether anything bills a wallet for a notification. False: no
    ///         service does, so nobody may hold `NOTIF_BILLER_ROLE`, on any
    ///         network, from the first day.
    /// @dev    The ONE place of this decision. The handover refuses a holder,
    ///         and the handover gate and the daily launch check expect none,
    ///         through {leftUnheld}. To start billing, set it to true in a
    ///         reviewed change: the handover then asks for
    ///         `NOTIF_BILLER_ADDRESS` as for the other bot keys. On a network
    ///         already handed over, a Timelock proposal grants the role too.
    bool internal constant NOTIFICATIONS_BILLED = false;

    /// @notice Whether the plan leaves bot role `role` without any holder.
    function leftUnheld(bytes32 role) internal pure returns (bool) {
        return role == LibAccessControl.NOTIF_BILLER_ROLE && !NOTIFICATIONS_BILLED;
    }

    /// @notice Each bot role's holder as the operator named it, parallel to
    ///         {botRoles}. A role the plan leaves unheld needs no variable;
    ///         every other one is REQUIRED, so an unset variable reverts
    ///         instead of leaving the role unheld without a word.
    function botHolders() internal view returns (address[] memory h) {
        bytes32[] memory r = botRoles();
        string[] memory n = botRoleEnvNames();
        h = new address[](r.length);
        for (uint256 i; i < r.length; ++i) {
            h[i] = leftUnheld(r[i]) ? CHEATS.envOr(n[i], address(0)) : CHEATS.envAddress(n[i]);
        }
    }

    /// @notice Every Diamond role the protocol defines
    ///         (`LibAccessControl.knownRoles()`, the one list). The handover
    ///         gate checks each one's holders against the plan; the launch
    ///         gate refuses while the deploy key holds any of them.
    function diamondRoles() internal pure returns (bytes32[] memory) {
        return LibAccessControl.knownRoles();
    }

    /// @notice The env variable naming each bot role's holder, parallel to
    ///         `botRoles()`. A zero address means the role is deliberately
    ///         left unheld after the handover.
    function botRoleEnvNames() internal pure returns (string[] memory n) {
        n = new string[](3);
        n[0] = "KEEPER_ADDRESS";
        n[1] = "WATCHER_ADDRESS";
        n[2] = "NOTIF_BILLER_ADDRESS";
    }

    // ── Two-step-owned targets ─────────────────────────────────────────────

    /// @notice How a target's pending owner can be read back.
    /// @dev `OpenZeppelin`: `Ownable2Step(Upgradeable)`, which exposes
    ///      `pendingOwner()`. `Chainlink`: CHAINLINK's `Ownable2Step` (the
    ///      CCIP `TokenPool`), whose pending owner is private and is only
    ///      observable from its `OwnershipTransferRequested` /
    ///      `OwnershipTransferred` events.
    enum OwnableKind {
        OpenZeppelin,
        Chainlink
    }

    /// @notice One two-step-owned contract in the plan.
    /// @dev `addr` is zero only for a `required` slot the artifact does not
    ///      record. A missing required contract is never read as "nothing to
    ///      hand over": the handover refuses it on a production chain and the
    ///      gate fails it there (reports it as not checked on a testnet).
    ///      `guardian` marks a contract whose `guardian()` holds a stop-only
    ///      power (a `GuardianPausable` contract's pause, or the feed
    ///      registry's veto, #2880); it must be readable and must be the
    ///      Pauser Safe.
    struct Target {
        string label;
        address addr;
        OwnableKind kind;
        bool required;
        bool guardian;
    }

    /// @notice Whether the current chain carries canonical VPFI (Base or
    ///         Base Sepolia). On canonical the token is `vpfiToken`; on a
    ///         mirror it is `vpfiMirror`.
    function isCanonical() internal view returns (bool) {
        return block.chainid == 8453 || block.chainid == 84532;
    }

    /// @notice The chain's VPFI ERC-20: the canonical token on Base, the
    ///         mirror token elsewhere. Zero when the artifact records neither.
    function vpfiToken(string memory json) internal view returns (address) {
        return isCanonical() ? readOptional(json, "vpfiToken") : readOptional(json, "vpfiMirror");
    }

    /// @notice Which chains a listed slot is REQUIRED on.
    /// @dev `Token`: every chain, unless it declares the platform token not
    ///      installed. `MirrorToken` / `CanonicalSide`: the mirror or the
    ///      canonical side of the token, under the same declaration.
    ///      `Everywhere`: every chain. `RateReference`: every chain, unless it
    ///      declares the rate reference not installed. `CanonicalToken`: the
    ///      canonical token, listed only on a canonical chain.
    enum SlotScope {
        Token,
        MirrorToken,
        CanonicalSide,
        Everywhere,
        RateReference,
        CanonicalToken
    }

    /// @notice How many slots {_slotSpec} defines.
    uint256 internal constant SLOT_COUNT = 18;
    /// @dev The reward messenger's slot, whose artifact key has a legacy
    ///      fallback (`rewardOApp`).
    uint256 private constant REWARD_MESSENGER_SLOT = 3;

    /// @notice The listed contracts: the ones this chain MUST carry, with
    ///         their guardian flags. {targets} adds every other owned one.
    /// @dev The slots are a table ({_slotSpec}) walked by one loop, so adding
    ///      a contract is one row, not another call. Which contracts a chain
    ///      MUST carry follows `DeployCrosschain` and `DeployDiamond`, and the
    ///      chain's own declaration (#3824): a chain whose `addresses.json`
    ///      declares a launch list row not installed (`notInstalled`, written
    ///      by `RecordLaunchList.s.sol` and checked against the chain by the
    ///      gate) is not required to carry that row's contracts. A required
    ///      contract the artifact lacks stays in the list with a zero
    ///      address, so an incomplete artifact is a finding rather than a
    ///      smaller plan. A contract recorded for the OTHER chain role, or
    ///      under a declaration, is still listed when present (not
    ///      required), so it is handed over rather than ignored.
    function read(string memory json) internal view returns (Target[] memory targets) {
        bool canonical = isCanonical();
        bool tokenInstalled = !LaunchRows.declares(json, LaunchRows.PLATFORM_TOKEN_AND_TRANSPORT);
        bool rateInstalled = !LaunchRows.declares(json, LaunchRows.RATE_REFERENCE);
        Target[] memory all = new Target[](SLOT_COUNT);
        uint256 n;
        for (uint256 i; i < SLOT_COUNT; ++i) {
            (Target memory t, bool listed) = _slotTarget(json, i, canonical, tokenInstalled, rateInstalled);
            if (listed) all[n++] = t;
        }
        targets = new Target[](n);
        for (uint256 i; i < n; ++i) {
            targets[i] = all[i];
        }
    }

    /// @dev One slot of {read}: the row's target as the artifact records it,
    ///      and whether it is listed (present, or required). Its own frame,
    ///      so the walk in {read} keeps only the loop and the result.
    function _slotTarget(string memory json, uint256 i, bool canonical, bool tokenInstalled, bool rateInstalled)
        private
        view
        returns (Target memory t, bool listed)
    {
        (string memory label, OwnableKind kind, SlotScope scope, bool guardian) = _slotSpec(i);
        if (scope == SlotScope.CanonicalToken && !canonical) return (t, false);
        address addr = readOptional(json, label);
        if (i == REWARD_MESSENGER_SLOT && addr == address(0)) addr = readOptional(json, "rewardOApp");
        bool required = _required(scope, canonical, tokenInstalled, rateInstalled);
        if (addr == address(0) && !required) return (t, false);
        t = Target({label: label, addr: addr, kind: kind, required: required, guardian: guardian});
        listed = true;
    }

    /// @notice One row of the listed-contract table: its artifact key (also
    ///         its label), how its pending owner is read, where it is
    ///         required, and whether its `guardian()` must be the Pauser Safe.
    /// @dev The guardian flags follow which contracts inherit
    ///      `GuardianPausable` (the CCIP pool does not; the canonical token
    ///      does since #937) or otherwise hold a stop-only power under
    ///      `guardian()`:
    ///        - `vpfiPoolRateGovernor`: its owner sets each token lane's
    ///          limit; its guardian may close one lane.
    ///        - #2880 `feedRegistry`: its owner changes feeds under the
    ///          delay; its guardian holds the veto.
    ///        - #3204 `vaultBeacon`: its owner registers and proposes vault
    ///          code; its guardian may cancel a proposal and, while paused,
    ///          revoke a version.
    ///        - #3205 `positionNFT`: its owner replaces the renderer and the
    ///          transfer check under the delay; its guardian may cancel.
    ///        - #3272 `protocolRegistry` and `priceGuard`: their owners
    ///          propose every change under a delay; their guardians may
    ///          cancel and stop a member or a secondary source.
    ///        - #3337 `rateReference`: its owner proposes series and sources
    ///          under its delay; its guardian may only mute a source. Not
    ///          installed on a chain that declares it so (#3824: mainnet at
    ///          launch).
    ///        - #3206 `outflowLimitConfig`: its owner sets the withdrawal
    ///          limit (a loosening waits its own delay); its guardian may
    ///          cancel a loosening.
    ///        - Deploy step 4 `collateralListingExecutor`: no guardian; its
    ///          owner upgrades it and edits its conduit list.
    ///      Every one of them moves to the Timelock.
    function _slotSpec(uint256 i)
        private
        pure
        returns (string memory label, OwnableKind kind, SlotScope scope, bool guardian)
    {
        if (i == 0) return ("ccipMessenger", OwnableKind.OpenZeppelin, SlotScope.Token, true);
        if (i == 1) return ("vpfiTokenPool", OwnableKind.Chainlink, SlotScope.Token, false);
        if (i == 2) return ("vpfiPoolRateGovernor", OwnableKind.OpenZeppelin, SlotScope.Token, true);
        if (i == 3) return ("rewardMessenger", OwnableKind.OpenZeppelin, SlotScope.Token, true);
        if (i == 4) return ("vpfiMirror", OwnableKind.OpenZeppelin, SlotScope.MirrorToken, true);
        if (i == 5) return ("buybackRemittanceReceiver", OwnableKind.OpenZeppelin, SlotScope.CanonicalSide, true);
        if (i == 6) return ("rewardRemittanceReceiver", OwnableKind.OpenZeppelin, SlotScope.MirrorToken, true);
        if (i == 7) return ("vpfiReturnSender", OwnableKind.OpenZeppelin, SlotScope.MirrorToken, true);
        if (i == 8) return ("vpfiReturnReceiver", OwnableKind.OpenZeppelin, SlotScope.CanonicalSide, true);
        if (i == 9) return ("feedRegistry", OwnableKind.OpenZeppelin, SlotScope.Everywhere, true);
        if (i == 10) return ("vaultBeacon", OwnableKind.OpenZeppelin, SlotScope.Everywhere, true);
        if (i == 11) return ("positionNFT", OwnableKind.OpenZeppelin, SlotScope.Everywhere, true);
        if (i == 12) return ("protocolRegistry", OwnableKind.OpenZeppelin, SlotScope.Everywhere, true);
        if (i == 13) return ("priceGuard", OwnableKind.OpenZeppelin, SlotScope.Everywhere, true);
        if (i == 14) return ("rateReference", OwnableKind.OpenZeppelin, SlotScope.RateReference, true);
        // Deploy step 4: the Seaport zone the prepay-listing path trusts. Its
        // owner can upgrade it and change its conduit list; it has no
        // guardian. Required everywhere, so a chain the deploy left without
        // one fails the gate.
        if (i == 15) return ("collateralListingExecutor", OwnableKind.OpenZeppelin, SlotScope.Everywhere, false);
        // #3206: the withdrawal limit settings. Its owner tightens at once and
        // loosens under its own delay; its guardian may cancel a loosening.
        if (i == 16) return ("outflowLimitConfig", OwnableKind.OpenZeppelin, SlotScope.Everywhere, true);
        // Canonical VPFI only: on a mirror the local ERC-20 IS `vpfiMirror`.
        return ("vpfiToken", OwnableKind.OpenZeppelin, SlotScope.CanonicalToken, true);
    }

    function _required(SlotScope scope, bool canonical, bool tokenInstalled, bool rateInstalled)
        private
        pure
        returns (bool)
    {
        if (scope == SlotScope.Everywhere) return true;
        if (scope == SlotScope.RateReference) return rateInstalled;
        if (!tokenInstalled) return false;
        if (scope == SlotScope.MirrorToken) return !canonical;
        if (scope == SlotScope.CanonicalSide) return canonical;
        return true; // Token, CanonicalToken (already filtered to canonical)
    }

    /// @notice The changes that would become void when the Timelock takes
    ///         `targets` over: per contract, how many its present owner has
    ///         waiting. Empty when none waits.
    /// @dev Read as `OwnerEpoch.waitingChanges()` where a contract answers it.
    ///      The feed registry keeps numbered proposals instead, of which only
    ///      the owner's own end with its ownership; each is named. A contract
    ///      the Timelock already owns is left out: what waits there is the
    ///      Timelock's (a handover run again after a partial one).
    function waitingChanges(Target[] memory targets, address timelock) internal view returns (string memory found) {
        for (uint256 i; i < targets.length; ++i) {
            address a = targets[i].addr;
            if (a.code.length == 0) continue;
            (bool ok, bytes memory ret) = a.staticcall(abi.encodeWithSignature("owner()"));
            if (!ok || ret.length != 32 || abi.decode(ret, (address)) == timelock) continue;
            (ok, ret) = a.staticcall(abi.encodeWithSignature("waitingChanges()"));
            if (ok && ret.length == 32) {
                uint256 n = abi.decode(ret, (uint256));
                if (n != 0) found = string.concat(found, targets[i].label, " has ", CHEATS.toString(n), " waiting; ");
            } else if (keccak256(bytes(targets[i].label)) == keccak256("feedRegistry")) {
                found = string.concat(found, _waitingFeedProposals(VaipakamFeedRegistry(a)));
            }
        }
    }

    /// @dev The feed registry's pending proposals its present owner made.
    ///      The registry itself reads one as pending only while its maker
    ///      holds the power it was made under and it has not lapsed.
    function _waitingFeedProposals(VaipakamFeedRegistry registry) private view returns (string memory found) {
        uint256 count = registry.proposalCount();
        for (uint256 id = 1; id <= count; ++id) {
            (,,,,, VaipakamFeedRegistry.State state, bool byOwner,,) = registry.proposals(id);
            if (byOwner && state == VaipakamFeedRegistry.State.Pending) found = string.concat(found, "feedRegistry proposal ", CHEATS.toString(id), " waits; ");
        }
    }

    /// @notice Every owned contract the handover moves to the Timelock and
    ///         the gate checks: the listed ones ({read}) followed by every
    ///         other contract `ChainContracts.walk` finds that answers
    ///         `owner()` (#2743).
    /// @dev A found contract is left out only when it is the Diamond or the
    ///      Timelock (each has its own leg), or when its owner is:
    ///        - the Diamond: its authority is exercised through Diamond
    ///          code, so it is governed by whoever governs the Diamond (the
    ///          aggregator adapter proxies);
    ///        - zero: nobody holds it (an implementation contract whose
    ///          initializers are disabled, or renounced ownership).
    ///      Anyone else, the admin before the handover and the Timelock
    ///      after it included, keeps it in the plan, so the gate checks it.
    ///      There is no list of contracts to skip, except the one listed
    ///      testnet exception, {isTestnetAdminHeld}. An artifact key naming a
    ///      third-party contract that answers `owner()` (today the artifact
    ///      names none: its tokens are WETH, and the only ownable testnet
    ///      mocks are the rate sources the listed exception covers) is
    ///      therefore reported rather than ignored, and the operator decides
    ///      about it.
    ///
    ///      A found contract's pending owner is read with `pendingOwner()`
    ///      where it answers (OpenZeppelin's two-step). Where it does not,
    ///      the contract is checked like CHAINLINK's shape, from its
    ///      `OwnershipTransferRequested` events: a one-step `Ownable` emits
    ///      none, so it always reads as settled, which is right, since its
    ///      `transferOwnership` takes effect at once.
    function targets(string memory json, address diamond, address timelock) internal view returns (Target[] memory all) {
        Target[] memory listed = read(json);
        ChainContracts.Found[] memory found = ChainContracts.walk(diamond, json);
        Target[] memory buf = new Target[](listed.length + found.length);
        uint256 n;
        for (uint256 i; i < listed.length; ++i) {
            buf[n++] = listed[i];
        }
        for (uint256 i; i < found.length; ++i) {
            address a = found[i].addr;
            if (a == diamond || a == timelock || _listed(listed, a)) continue;
            if (isTestnetAdminHeld(a)) continue;
            (bool owned, address owner_) = ownerOf(a);
            if (!owned || owner_ == diamond || owner_ == address(0)) continue;
            (bool readable,) = pendingOwnerOf(a);
            buf[n++] = Target({
                label: found[i].source,
                addr: a,
                kind: readable ? OwnableKind.OpenZeppelin : OwnableKind.Chainlink,
                required: false,
                // #3204 — derived, never listed: any found contract that
                // answers `guardian()` holds a stop-only power, so the
                // handover rotates it to the Pauser Safe and the gate checks
                // it, and a new guardian-bearing contract cannot be missed.
                guardian: answersGuardian(a)
            });
        }
        all = new Target[](n);
        for (uint256 i; i < n; ++i) {
            all[i] = buf[i];
        }
    }

    /// @notice The ONE listed exception to "everything owned moves" (design
    ///         ruling 2026-11-22, #3337): on a TESTNET chain id, the rate
    ///         reference's mock rate sources stay with the admin wallet. A
    ///         mock source's only power is its own test rate (`setRate`,
    ///         `setFailing`), each change a public event; the test admin moves
    ///         it to exercise the reference. What governance owns on mainnet
    ///         still moves as usual: the rate reference itself, so its source
    ///         bindings, unmutes, step limit and series changes.
    ///         A mock source cannot exist on a mainnet chain id (its
    ///         constructor refuses one), and this exception is false there
    ///         whatever code an address carries.
    /// @dev Matched by chain id and exact runtime code (the mock has no
    ///      immutables, so every deployment carries the same code), never by
    ///      artifact key or label.
    function isTestnetAdminHeld(address a) internal view returns (bool) {
        if (!TestnetChains.isTestnet(block.chainid) || a.code.length == 0) return false;
        return a.codehash == keccak256(type(MockRateSource).runtimeCode);
    }

    /// @notice The contracts {isTestnetAdminHeld} leaves with the admin on
    ///         this chain, for the handover and the gate to report by name.
    function testnetAdminHeld(string memory json, address diamond)
        internal
        view
        returns (ChainContracts.Found[] memory held)
    {
        ChainContracts.Found[] memory found = ChainContracts.walk(diamond, json);
        ChainContracts.Found[] memory buf = new ChainContracts.Found[](found.length);
        uint256 n;
        for (uint256 i; i < found.length; ++i) {
            if (isTestnetAdminHeld(found[i].addr)) buf[n++] = found[i];
        }
        held = new ChainContracts.Found[](n);
        for (uint256 i; i < n; ++i) {
            held[i] = buf[i];
        }
    }

    /// @notice Names every contract {isTestnetAdminHeld} leaves with the
    ///         admin, so neither the handover nor the gate passes over one
    ///         silently. Prints nothing on a chain with none.
    function logTestnetAdminHeld(string memory json, address diamond) internal view {
        ChainContracts.Found[] memory held = testnetAdminHeld(json, diamond);
        for (uint256 i; i < held.length; ++i) {
            console.log(
                string.concat(
                    "Listed testnet exception (#3337): ",
                    held[i].source,
                    " is a mock rate source and stays with the admin wallet:"
                ),
                held[i].addr
            );
        }
    }

    /// @notice Whether `a` answers `guardian()` with one address word.
    function answersGuardian(address a) internal view returns (bool) {
        (bool ok, bytes memory ret) = a.staticcall(abi.encodeWithSignature("guardian()"));
        return ok && ret.length == 32;
    }

    /// @notice `a.owner()`, and whether `a` answers it with one word.
    function ownerOf(address a) internal view returns (bool readable, address owner_) {
        if (a.code.length == 0) return (false, address(0));
        (bool ok, bytes memory ret) = a.staticcall(abi.encodeWithSignature("owner()"));
        if (!ok || ret.length != 32) return (false, address(0));
        uint256 w = abi.decode(ret, (uint256));
        if (w >> 160 != 0) return (false, address(0));
        return (true, address(uint160(w)));
    }

    /// @notice `a.pendingOwner()`, and whether `a` answers it with one word.
    function pendingOwnerOf(address a) internal view returns (bool readable, address pending) {
        if (a.code.length == 0) return (false, address(0));
        (bool ok, bytes memory ret) = a.staticcall(abi.encodeWithSignature("pendingOwner()"));
        if (!ok || ret.length != 32) return (false, address(0));
        uint256 w = abi.decode(ret, (uint256));
        if (w >> 160 != 0) return (false, address(0));
        return (true, address(uint160(w)));
    }

    function _listed(Target[] memory listed, address a) private pure returns (bool) {
        for (uint256 i; i < listed.length; ++i) {
            if (listed[i].addr == a) return true;
        }
        return false;
    }

    /// @notice `json.<key>` as an address, or zero when the key is absent.
    function readOptional(string memory json, string memory key) internal view returns (address) {
        try CHEATS.parseJsonAddress(json, string.concat(".", key)) returns (address a) {
            return a;
        } catch {
            return address(0);
        }
    }

    // ── The timelock's restart list ────────────────────────────────────────

    /// @dev `pause()`: the facet that routes it is the pause facet.
    bytes4 private constant PAUSE_SELECTOR = bytes4(keccak256("pause()"));

    /// @notice Why `timelock`'s restart list does not fit `diamond`, or ""
    ///         when it does. The list is (target, selector) pairs: the target
    ///         must be this Diamond, and the Diamond must route every
    ///         selector to the facet behind `pause()`, so the 48-hour route
    ///         can only ever reach the pause facet's unpause entries on the
    ///         contract the handover gives the timelock (design ruling on
    ///         #3828). A later diamond cut (itself a 7-day change) could move
    ///         them, so the scheduled launch-list check re-runs this (#3824). One statement, read by `DeployTimelock`,
    ///         `Handover` and `HandoverGate`.
    function restartListProblem(address timelock, address diamond) internal view returns (string memory) {
        if (diamond == address(0)) return "no Diamond to check the timelock's restart list against";
        address target = IRestartList(timelock).RESTART_TARGET();
        if (target != diamond) {
            return string.concat(
                "timelock RESTART_TARGET ", CHEATS.toString(target), " is not the Diamond ", CHEATS.toString(diamond)
            );
        }
        // The restart route is only as narrow as the code behind it, so every
        // restart selector must reach the facet that hosts `pause()`: the
        // pause facet, whose unpause entries only lift a pause. A selector
        // routed anywhere else would put other code on the 48-hour route.
        address pauseFacet;
        try IRestartLoupe(diamond).facetAddress(PAUSE_SELECTOR) returns (address f) {
            pauseFacet = f;
        } catch {
            return "the Diamond's loupe (facetAddress) cannot be read";
        }
        if (pauseFacet == address(0)) return "the Diamond does not route pause()";
        string memory problem =
            _notOnPauseFacet(diamond, pauseFacet, IRestartList(timelock).restartSelectors(), "restart selector ");
        if (bytes(problem).length != 0) return problem;
        // What the timelock asks before it calls something a restart: the same
        // facet must answer, or other code could say a pause is in force.
        return _notOnPauseFacet(
            diamond, pauseFacet, IRestartList(timelock).restartReadSelectors(), "restart read selector "
        );
    }

    /// @dev The first of `sels` the Diamond does not route to `pauseFacet`;
    ///      empty when it routes them all there.
    function _notOnPauseFacet(address diamond, address pauseFacet, bytes4[] memory sels, string memory what)
        private
        view
        returns (string memory)
    {
        for (uint256 i = 0; i < sels.length; ++i) {
            address facet = IRestartLoupe(diamond).facetAddress(sels[i]);
            if (facet == address(0)) {
                return string.concat(
                    "the Diamond does not route ", what, CHEATS.toString(abi.encodePacked(sels[i]))
                );
            }
            if (facet != pauseFacet) {
                return string.concat(
                    what,
                    CHEATS.toString(abi.encodePacked(sels[i])),
                    " is not routed to the pause facet (the facet behind pause())"
                );
            }
        }
        return "";
    }
}

/// @dev The timelock's restart list, as `restartListProblem` reads it.
interface IRestartList {
    function RESTART_TARGET() external view returns (address);
    function restartSelectors() external pure returns (bytes4[] memory);
    function restartReadSelectors() external pure returns (bytes4[] memory);
}

/// @dev The one loupe read `restartListProblem` needs.
interface IRestartLoupe {
    function facetAddress(bytes4 selector) external view returns (address);
}
