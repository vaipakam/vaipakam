// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {TxGas} from "./lib/TxGas.sol";
import {console} from "forge-std/console.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {RewardCustodyFacet} from "../src/facets/RewardCustodyFacet.sol";
import {RewardReporterFacet} from "../src/facets/RewardReporterFacet.sol";
import {RewardRemittanceLensFacet} from "../src/facets/RewardRemittanceLensFacet.sol";
import {RewardStagingDomainFacet} from "../src/facets/RewardStagingDomainFacet.sol";
import {RewardStagingViewFacet} from "../src/facets/RewardStagingViewFacet.sol";
import {InteractionRewardsLensFacet} from "../src/facets/InteractionRewardsLensFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {Deployments} from "./lib/Deployments.sol";
import {Signers, Signer} from "./lib/Signers.sol";
import {RewardCustodyCeremonyBase} from "./lib/RewardCustodyCeremonyBase.sol";
import {EnvNumbers} from "./lib/EnvNumbers.sol";

/**
 * @title  ActivateRewardCustody — the per-chain custody cutover ceremony
 *         (#1566 slice 4 PR B, design §5d "the migration ceremony per
 *         deployment")
 * @notice Runs ONCE per chain whose reward role is ACTIVE (`Canonical` or
 *         `Mirror` — a `Detached` chain waits for slice 4 PR C's era
 *         registry, whose ingress gates the activation needs), after the
 *         facet refresh that cut PR B and
 *         after the holder is bound, under the MANUAL pause. It reconciles
 *         every ledger figure the holder must back into the holder's rows —
 *         each by an EXPLICIT operator answer, never a default — and then
 *         switches this chain's reward reads and debits onto the holder.
 *         An `Unconfigured` deployment (a single-chain deploy) never runs
 *         it: its column stays at Diamond custody by design.
 *
 *  Figures and their answers (per row; a ZERO figure needs no answer, a
 *  non-zero one refuses without exactly one that makes the row EQUAL it):
 *    recycled  `recycleBucket`                     — REWARD_CUSTODY_RELOCATE_RECYCLED (historical inventory,
 *                                                     out of the Diamond's balance, with REWARD_CUSTODY_PROVENANCE)
 *                                                     and/or REWARD_CUSTODY_FUND_RECYCLED (replacement funding
 *                                                     from the signer's own VPFI)
 *    recovery  `recovered − redispatched`          — REWARD_CUSTODY_RELOCATE_RECOVERY / REWARD_CUSTODY_FUND_RECOVERY
 *    overage   `strandedReturnOverage`             — REWARD_CUSTODY_RELOCATE_OVERAGE / REWARD_CUSTODY_FUND_OVERAGE
 *    held      `rewardSanctionsHeldTotal`          — REWARD_CUSTODY_RELOCATE_SANCTIONS_HELD / REWARD_CUSTODY_FUND_SANCTIONS_HELD
 *                                                     (the reward set apart for flagged wallets before activation;
 *                                                     it rests in the Diamond's balance like the bucket — #1566,
 *                                                     Codex #2489 r8)
 *    live      Mirror only: `received − paid`      — REWARD_CUSTODY_FUND_LIVE_FRESH (never a relocation: an imported
 *                                                     gap is history, not money), OR
 *                                                     REWARD_CUSTODY_WRITE_DOWN_MIRROR_GAP=true to write `received`
 *                                                     down to `paid + liveRow` (the design's other executable form)
 *  plus REWARD_CUSTODY_PAUSE_EPOCH — the pause library's transition count at
 *  which the answers were established under the manual pause (the contract
 *  refuses a stale one; this script pauses once more and states `+ 1`).
 *
 *  - `run()`    — DIRECT: `ADMIN_PRIVATE_KEY` holds `ADMIN_ROLE` and
 *                 `PAUSER_ROLE`. Pauses (always, immediately before), applies
 *                 the answers, activates, leaves a ceremony record. Leaves
 *                 the Diamond PAUSED; funding forward (`fundRewardPool`) is
 *                 for after the unpause.
 *  - `stage()`  — STAGED, after governance handover: broadcasts nothing;
 *                 writes the calldata the Pauser Safe and the Timelock
 *                 execute (pause; VPFI approvals + row credits; activate).
 *  - `fresh()`  — the FRESH DEPLOY's activation (#3971): run by the
 *                 configure step while the Diamond is still in its born-in
 *                 pause; refuses unless every figure above is zero, adds no
 *                 pause of its own and writes the durable record directly.
 *  - `check()`  — validate a pending record and write nothing.
 *  - `record()` — after the transactions confirmed: verifies the chain
 *                 reports the custody ACTIVATED, keeps the record as
 *                 `reward-custody-activated.json` beside the artifact (the
 *                 figures and answers, durable), removes the pending one.
 *                 The artifact itself is not written: activation is chain
 *                 state (`rewardCustodyActivated()`), and a refresh never
 *                 re-runs this.
 */
contract ActivateRewardCustody is RewardCustodyCeremonyBase {
    string internal constant KIND = "activation";

    /// @dev The DURABLE record's kind, distinct from {KIND}: the pending
    ///      record (`reward-custody-activation.json`) is consumed and removed
    ///      by `record()`, while this one (`reward-custody-activated.json`)
    ///      outlives the ceremony as its receipt. Two files, never one.
    ///
    ///      A kind rather than a path (#2261 r2 P2). This receipt used to
    ///      compose its own `Deployments.namedPath(...)` inline, which made it
    ///      a SECOND place that decided where a ceremony artifact lives — so a
    ///      regression here could not be caught by the test covering
    ///      {RewardCustodyCeremonyBase._recordPath}, and the PR claimed a
    ///      coverage it did not have. Routing it through the base class's one
    ///      composition point removes the second site instead of adding a
    ///      second probe for it.
    string internal constant DURABLE_KIND = "activated";

    struct Figures {
        uint8 role;
        uint256 received;
        uint256 paid;
        uint256 bucket;
        uint256 position;
        uint256 overage;
        uint256 heldTotal;
        uint256 rowLive;
        uint256 rowRecycled;
        uint256 rowRecovery;
        uint256 rowOverage;
        uint256 rowHeld;
    }

    struct Answers {
        uint64 pauseEpoch;
        bool writeDown;
        uint256 fundLive;
        uint256 fundRecycled;
        uint256 relocRecycled;
        uint256 fundRecovery;
        uint256 relocRecovery;
        uint256 fundOverage;
        uint256 relocOverage;
        uint256 fundHeld;
        uint256 relocHeld;
        string provenance;
    }

    // ─── Reads ──────────────────────────────────────────────────────────────

    function _boundNotActivated() internal view returns (address diamond, address holder) {
        (diamond, holder) = _diamondAndBound();
        require(holder != address(0), "ActivateRewardCustody: no holder is bound -- run DeployRewardCustodyHolder first");
        require(
            !RewardCustodyFacet(diamond).rewardCustodyActivated(),
            "ActivateRewardCustody: reward custody is already activated on this chain -- nothing to do"
        );
    }

    function _figures(address diamond) internal view returns (Figures memory f) {
        RewardCustodyFacet c = RewardCustodyFacet(diamond);
        f.role = RewardReporterFacet(diamond).getRewardRole();
        (f.received, f.paid) = c.armedFreshLedger();
        f.bucket = ConfigFacet(diamond).getRecycleBucket();
        (uint256 recovered, uint256 redispatched, uint256 overage) =
            RewardRemittanceLensFacet(diamond).getRecoveryPosition();
        f.position = recovered - redispatched;
        f.overage = overage;
        f.rowLive = c.rewardCustodyRow(LibVaipakam.RewardCustodyRow.LiveFresh);
        f.rowRecycled = c.rewardCustodyRow(LibVaipakam.RewardCustodyRow.Recycled);
        f.rowRecovery = c.rewardCustodyRow(LibVaipakam.RewardCustodyRow.Recovery);
        f.rowOverage = c.rewardCustodyRow(LibVaipakam.RewardCustodyRow.Overage);
        (, f.heldTotal) = InteractionRewardsLensFacet(diamond).getSanctionsHeldReward(address(0));
        f.rowHeld = c.rewardCustodyRow(LibVaipakam.RewardCustodyRow.SanctionsHeld);
    }

    function _answers() internal view returns (Answers memory a) {
        a.pauseEpoch = EnvNumbers.u64("REWARD_CUSTODY_PAUSE_EPOCH");
        a.writeDown = vm.envOr("REWARD_CUSTODY_WRITE_DOWN_MIRROR_GAP", false);
        a.fundLive = vm.envOr("REWARD_CUSTODY_FUND_LIVE_FRESH", uint256(0));
        a.fundRecycled = vm.envOr("REWARD_CUSTODY_FUND_RECYCLED", uint256(0));
        a.relocRecycled = vm.envOr("REWARD_CUSTODY_RELOCATE_RECYCLED", uint256(0));
        a.fundRecovery = vm.envOr("REWARD_CUSTODY_FUND_RECOVERY", uint256(0));
        a.relocRecovery = vm.envOr("REWARD_CUSTODY_RELOCATE_RECOVERY", uint256(0));
        a.fundOverage = vm.envOr("REWARD_CUSTODY_FUND_OVERAGE", uint256(0));
        a.relocOverage = vm.envOr("REWARD_CUSTODY_RELOCATE_OVERAGE", uint256(0));
        a.fundHeld = vm.envOr("REWARD_CUSTODY_FUND_SANCTIONS_HELD", uint256(0));
        a.relocHeld = vm.envOr("REWARD_CUSTODY_RELOCATE_SANCTIONS_HELD", uint256(0));
        a.provenance = vm.envOr("REWARD_CUSTODY_PROVENANCE", string(""));
    }

    // ─── Pre-flight: every refusal the chain would raise, before anything is sent ─

    function _preflight(address diamond, Figures memory f, Answers memory a) internal view {
        (bool manual, , , uint64 live) =
            LibPausable.decodePausableSlot(vm.load(diamond, LibPausable.PAUSABLE_STORAGE_POSITION));
        require(manual, "ActivateRewardCustody: the Diamond is not under the MANUAL pause -- establish the figures under AdminFacet.pause() and state REWARD_CUSTODY_PAUSE_EPOCH");
        require(
            a.pauseEpoch == live,
            "ActivateRewardCustody: REWARD_CUSTODY_PAUSE_EPOCH is not the live pause epoch -- the pause moved since the figures were established; re-establish them under the current pause"
        );
        require(
            f.role != uint8(LibVaipakam.RewardRole.Unconfigured),
            "ActivateRewardCustody: this deployment's reward role is Unconfigured -- it keeps Diamond custody by design and never activates; configure the role first if it is meant to have one"
        );
        require(
            f.role != uint8(LibVaipakam.RewardRole.Detached),
            "ActivateRewardCustody: this deployment is Detached -- activation waits for slice 4 PR C (the receive ingresses do not yet refuse by role, and the freeze would block re-attachment); re-attach first, or wait"
        );
        // 3b-ii-A2 (Codex #2308 r7, r9) — the activation refuses while a
        // staging record is resolving, and a resolving record's pages cannot
        // run under the manual pause this ceremony needs; read it here, before
        // the pause, the approval and the row funding go out, so the operator
        // never discovers it after a partly executed ceremony. Unpause, drive
        // the record's remaining pages (permissionless; it only completes),
        // re-establish the figures under a fresh pause, and rerun.
        {
            uint256 encumbered = RewardStagingViewFacet(diamond).getStagingEncumberedCount();
            require(
                encumbered == 0,
                "ActivateRewardCustody: a staging record holds a RESERVATION (reserved or resolving) -- its reservations count against this balance and a resolving record's consumed epoch value rests here under no attribution until its last page pays it, so the activation would strand it; unpause, settle the records (resolveStagedDayPage) or unwind them (unwindStagedDayPage) -- both permissionless -- re-establish the figures under a fresh pause, then rerun"
            );
        }
        // …and the staged EARMARK itself (Codex #2308 r18, r20): a record that
        // is merely Staging holds no reservation, so the count above reads
        // zero, yet its staged epoch value rests in this balance and the
        // activation refuses on it (`RewardCustodyActivationBlockedByStagedEarmark`).
        // The same two figures the contract's gate reads, read before the
        // pause, the approval and the row funding go out.
        {
            (, , , , , uint256 stagedEarmark, , ) = InteractionRewardsLensFacet(diamond).getRewardReservations();
            require(
                stagedEarmark == 0,
                "ActivateRewardCustody: transport-epoch value is STAGED (a staging record, reserved or not, holds it) -- it rests in this balance under the staging earmark and the activation would strand it; unpause, settle the records (resolveStagedDayPage) or unwind them (unwindStagedDayPage) -- both permissionless -- re-establish the figures under a fresh pause, then rerun"
            );
        }
        // Mirrors the contract's complete-cut gate BEFORE anything is sent
        // (Codex #2186 r4 P1): activation and the bootstrap writers refuse
        // unless the routing — every facet with its selectors — is the one a
        // complete refresh recorded under this tree's custody protocol
        // version.
        {
            (uint32 stampedV, uint32 requiredV, bytes32 stampedRouting, bytes32 currentRouting) =
                RewardCustodyFacet(diamond).rewardCustodyCutoverStatus();
            require(
                stampedV == requiredV && stampedRouting == currentRouting,
                "ActivateRewardCustody: the routing is not the one a COMPLETE refresh recorded (RefreshAllFacetsInPlace / DeployDiamond) -- the custody facet was cut alone, a partial cut of a facet or a selector ran since, or the record is from an older tree; run the complete refresh, then activate"
            );
        }
        // Mirrors the activation's HOLDER-WIDE check BEFORE anything is sent
        // (Codex #2193 r6): the holder's balance in the configured token
        // must be readable and must cover the total of every attribution —
        // the row equalities below can all hold while this refuses.
        {
            (, , bool balanceKnown, uint256 held, uint256 attributed) =
                RewardCustodyFacet(diamond).rewardCustodySnapshot();
            require(
                balanceKnown,
                "ActivateRewardCustody: the holder's balance in the configured VPFI token cannot be read (unbound holder, unset or non-conforming token) -- activation would refuse after the row credits had mined"
            );
            require(
                held >= attributed,
                "ActivateRewardCustody: the holder holds less than its attributed rows -- custody left the holder; reconcile (sweep or fund) before activating"
            );
        }
        _requireRowAnswer("recycled", f.bucket, f.rowRecycled, a.fundRecycled, a.relocRecycled, "REWARD_CUSTODY_FUND_RECYCLED", "REWARD_CUSTODY_RELOCATE_RECYCLED");
        _requireRowAnswer("recovery", f.position, f.rowRecovery, a.fundRecovery, a.relocRecovery, "REWARD_CUSTODY_FUND_RECOVERY", "REWARD_CUSTODY_RELOCATE_RECOVERY");
        _requireRowAnswer("overage", f.overage, f.rowOverage, a.fundOverage, a.relocOverage, "REWARD_CUSTODY_FUND_OVERAGE", "REWARD_CUSTODY_RELOCATE_OVERAGE");
        _requireRowAnswer("sanctions-held", f.heldTotal, f.rowHeld, a.fundHeld, a.relocHeld, "REWARD_CUSTODY_FUND_SANCTIONS_HELD", "REWARD_CUSTODY_RELOCATE_SANCTIONS_HELD");
        if (a.relocRecycled + a.relocRecovery + a.relocOverage + a.relocHeld != 0) {
            require(
                bytes(a.provenance).length != 0,
                "ActivateRewardCustody: a relocation out of the Diamond's balance needs REWARD_CUSTODY_PROVENANCE (the census / ceremony reference proving the inventory is this ledger's) -- slice 0's provenance bar"
            );
        }
        if (f.role == uint8(LibVaipakam.RewardRole.Canonical)) {
            require(
                f.received == f.paid,
                "ActivateRewardCustody: canonical baseline not verified (received != paid) -- a fresh deploy starts at received = paid; examine the ledger before activating"
            );
            require(f.rowLive == 0 && a.fundLive == 0, "ActivateRewardCustody: a canonical chain activates with an EMPTY live-fresh row -- fund forward through fundRewardPool after the unpause, never here");
            require(!a.writeDown, "ActivateRewardCustody: REWARD_CUSTODY_WRITE_DOWN_MIRROR_GAP applies to a Mirror only");
        } else if (f.role == uint8(LibVaipakam.RewardRole.Mirror)) {
            uint256 gap = f.received > f.paid ? f.received - f.paid : 0;
            uint256 liveAfter = f.rowLive + a.fundLive;
            if (a.writeDown) {
                require(liveAfter < gap, "ActivateRewardCustody: REWARD_CUSTODY_WRITE_DOWN_MIRROR_GAP=true but the live-fresh row would not be below the imported gap -- nothing to write down; drop the flag");
            } else {
                require(
                    liveAfter == gap,
                    "ActivateRewardCustody: the mirror's imported received - paid gap is not backed by the live-fresh row -- state REWARD_CUSTODY_FUND_LIVE_FRESH (custody-only replacement funding, up to the gap) or REWARD_CUSTODY_WRITE_DOWN_MIRROR_GAP=true to write received down to what the holder backs"
                );
            }
        }
    }

    function _requireRowAnswer(
        string memory name,
        uint256 figure,
        uint256 row,
        uint256 fund,
        uint256 reloc,
        string memory fundVar,
        string memory relocVar
    ) internal pure {
        uint256 required = figure > row ? figure - row : 0;
        require(
            row <= figure,
            string.concat("ActivateRewardCustody: the ", name, " row already exceeds its ledger figure -- custody no ledger describes; examine before activating")
        );
        require(
            fund + reloc == required,
            string.concat(
                "ActivateRewardCustody: the ", name, " figure is not backed by its row and the stated answers do not close the gap exactly -- set ",
                fundVar, " (replacement funding) and/or ", relocVar, " (historical relocation) so they sum to the shortfall; a zero shortfall takes no answer"
            )
        );
    }

    /// @dev The VPFI token the ceremony approves and funds in: the artifact's,
    ///      REQUIRED to be the Diamond's configured one (Codex #2186 r4 P2).
    ///      A pre-activation rotation is permitted and leaves `addresses.json`
    ///      stale; an approval serialised against the stale token would let
    ///      the pause and the relocations mine before a funded row failed
    ///      for lack of allowance — a partially applied ceremony. Refused
    ///      here, before anything is sent or staged, exactly as the holder is.
    function _vpfiToken(address diamond) internal view returns (address vpfi) {
        vpfi = Deployments.readVpfiToken();
        address live = VPFITokenFacet(diamond).getVPFIToken();
        require(
            vpfi == live,
            "ActivateRewardCustody: the artifact's vpfiToken is not the Diamond's configured VPFI token -- a rotation ran since the artifact was written; re-export the artifact (or correct VPFI_TOKEN_ADDRESS) before approving or staging against it"
        );
    }

    function _totalFunding(Answers memory a) internal pure returns (uint256) {
        return a.fundLive + a.fundRecycled + a.fundRecovery + a.fundOverage + a.fundHeld;
    }

    // ─── Direct ─────────────────────────────────────────────────────────────

    function run() external {
        Signer memory adminSigner = Signers.role("ADMIN");
        address admin = adminSigner.addr;
        (address diamond, address holder) = _boundNotActivated();
        _requireNoPendingRecord(KIND);
        AccessControlFacet acl = AccessControlFacet(diamond);
        require(
            acl.hasRole(LibAccessControl.ADMIN_ROLE, admin),
            "ActivateRewardCustody: ADMIN_PRIVATE_KEY does not hold ADMIN_ROLE -- after governance handover use stage() / record()"
        );
        require(
            acl.hasRole(LibAccessControl.PAUSER_ROLE, admin),
            "ActivateRewardCustody: ADMIN_PRIVATE_KEY does not hold PAUSER_ROLE -- the ceremony pauses immediately before it activates; after governance handover use stage() / record()"
        );
        Figures memory f = _figures(diamond);
        Answers memory a = _answers();
        _preflight(diamond, f, a);
        address vpfi = _vpfiToken(diamond);
        uint256 funding = _totalFunding(a);
        if (funding != 0) {
            require(
                IERC20(vpfi).balanceOf(admin) >= funding,
                "ActivateRewardCustody: the signer does not hold the VPFI the stated replacement funding needs"
            );
        }

        console.log("=== Reward custody activation (direct) ===");
        console.log("Diamond:", diamond);
        console.log("Holder: ", holder);
        console.log("Role:   ", f.role);
        _logFigures(f, a);

        Signers.start(adminSigner);
        AdminFacet(diamond).pause(); // always, immediately before: counted, so the activation states epoch + 1
        if (funding != 0) IERC20(vpfi).approve(diamond, funding);
        _applyAnswers(diamond, a);
        RewardCustodyFacet(diamond).activateRewardCustody{gas: TxGas.WHOLE_ROUTING}(a.pauseEpoch + 1, a.writeDown);
        vm.stopBroadcast();

        string memory json = _serialize(diamond, holder, f, a, "direct");
        _writeRecord(KIND, json, true);
        console.log("The Diamond is left PAUSED. Once record() has confirmed the activation, resume service by a fresh Unpauser decision, then fund forward through fundRewardPool.");
    }

    /// @notice The FRESH DEPLOY's activation (#3971), run by the configure
    ///         step (`DiamondConfigSpell`) right after the reward role is set,
    ///         while the Diamond is still in the pause it was born in.
    /// @dev    A fresh Diamond's reward ledger is empty: every figure the
    ///         ceremony reconciles is zero, so no row needs an answer and
    ///         nothing is funded or relocated. This entry REQUIRES that and
    ///         refuses otherwise: a chain whose ledger has moved goes through
    ///         the ceremony (`run` / `stage`), where each figure gets an
    ///         explicit answer. It adds no pause of its own (the born-in
    ///         pause is the manual pause the activation needs, and a second
    ///         one would only add a pause interval), and states the live
    ///         pause epoch. Every refusal the chain would raise is read first
    ///         by the ceremony's own preflight.
    ///
    ///         Idempotent for a re-run of the configure step: an activated
    ///         chain is left alone. An Unconfigured deployment (no reward
    ///         stack) keeps Diamond custody by design and is left alone too;
    ///         the launch check states both.
    ///         Signs through `Signers` (the one signing seam, #3891), so a
    ///         deploy rehearsal runs it with the admin's address and no key.
    ///
    ///         Writes no record: {recordFresh} does, once the transactions
    ///         are confirmed.
    function fresh() external returns (bool activated) {
        return _fresh(Signers.role("ADMIN"));
    }

    /// @notice {fresh} with the signer's key passed in (tests, composed
    ///         scripts that already hold it).
    function freshWith(uint256 adminKey) public returns (bool activated) {
        return _fresh(Signers.fromKey("ADMIN", adminKey));
    }

    function _fresh(Signer memory adminSigner) internal returns (bool activated) {
        (address diamond, address holder) = _diamondAndBound();
        require(holder != address(0), "ActivateRewardCustody: no holder is bound -- the fresh deploy binds one in DeployDiamond step 5d-ii");
        if (RewardCustodyFacet(diamond).rewardCustodyActivated()) {
            console.log("[ActivateRewardCustody] reward custody is already active on this chain -- nothing to do");
            return false;
        }
        Figures memory f = _figures(diamond);
        if (f.role == uint8(LibVaipakam.RewardRole.Unconfigured)) {
            console.log("[ActivateRewardCustody] reward role Unconfigured -- this deployment keeps Diamond custody by design; nothing to activate");
            return false;
        }
        _requireNoPendingRecord(KIND);
        require(
            AccessControlFacet(diamond).hasRole(LibAccessControl.ADMIN_ROLE, adminSigner.addr),
            "ActivateRewardCustody: ADMIN_PRIVATE_KEY does not hold ADMIN_ROLE -- the fresh activation runs in the configure step, before the governance handover"
        );
        require(
            f.received == 0 && f.paid == 0 && f.bucket == 0 && f.position == 0 && f.overage == 0 && f.heldTotal == 0
                && f.rowLive == 0 && f.rowRecycled == 0 && f.rowRecovery == 0 && f.rowOverage == 0 && f.rowHeld == 0,
            "ActivateRewardCustody: the reward ledger is not empty -- this is not a fresh deploy; activate through the ceremony (run / stage), which takes an explicit answer for every figure"
        );
        Answers memory a;
        (, , , a.pauseEpoch) =
            LibPausable.decodePausableSlot(vm.load(diamond, LibPausable.PAUSABLE_STORAGE_POSITION));
        _preflight(diamond, f, a);

        console.log("=== Reward custody activation (fresh deploy) ===");
        console.log("Diamond:", diamond);
        console.log("Holder: ", holder);
        console.log("Role:   ", f.role);
        console.log("Pause epoch (born-in pause):", a.pauseEpoch);

        Signers.start(adminSigner);
        RewardCustodyFacet(diamond).activateRewardCustody{gas: TxGas.WHOLE_ROUTING}(a.pauseEpoch, false);
        vm.stopBroadcast();
        activated = true;

        // No receipt here: a broadcasting script writes its files in the trial
        // run, before the first transaction is sent, so a receipt written now
        // would also stand for an activation that never reached the chain.
        console.log("Next: once the transactions are confirmed, run recordFresh() -- it reads the chain and writes the durable activation record (the configure phase does this itself).");
        console.log("The Diamond stays PAUSED; fund forward through fundRewardPool, and launch through the launch phase.");
    }

    /// @notice The receipt of {fresh}: run without `--broadcast` after the
    ///         configure step's transactions are confirmed. Writes
    ///         `reward-custody-activated.json` from what the chain says now,
    ///         and refuses while the chain does not report the activation.
    /// @dev    Sends nothing. Leaves a receipt that already names this Diamond
    ///         and holder as it is, so a re-run of the configure step, or a
    ///         run after one that stopped before this step, only fills in what
    ///         is missing; refuses to replace another deployment's receipt. A
    ///         deployment with no reward role has nothing to record.
    function recordFresh() external {
        (address diamond, address holder) = _diamondAndBound();
        RewardCustodyFacet c = RewardCustodyFacet(diamond);
        if (RewardReporterFacet(diamond).getRewardRole() == uint8(LibVaipakam.RewardRole.Unconfigured)) {
            console.log("[ActivateRewardCustody] reward role Unconfigured -- nothing was activated and nothing is recorded");
            return;
        }
        require(
            c.rewardCustodyActivated(),
            "ActivateRewardCustody: the Diamond does not report the custody activated -- the configure step's activation did not reach the chain; run it again, then recordFresh()"
        );
        string memory durable = _recordPath(DURABLE_KIND);
        if (vm.isFile(durable)) {
            string memory kept = vm.readFile(durable);
            require(
                vm.parseJsonAddress(kept, ".diamond") == diamond && vm.parseJsonAddress(kept, ".holder") == holder,
                "ActivateRewardCustody: reward-custody-activated.json records another Diamond or holder -- archive the old deployment's records first"
            );
            console.log("Durable activation record is already there:", durable);
            return;
        }
        if (!_nonBroadcastWritesEnabled()) {
            console.log("writes are off for this run -- durable activation record NOT written:", durable);
            return;
        }
        string memory obj = "freshReceipt";
        vm.serializeAddress(obj, "diamond", diamond);
        vm.serializeAddress(obj, "holder", holder);
        vm.serializeString(obj, "mode", "fresh-deploy");
        vm.writeJson(_serializeConfirmed(obj, diamond), durable);
        console.log("Durable activation record (confirmed chain state):", durable);
    }

    /// @dev What the chain says about an activated custody, under the
    ///      `confirmed*` names every durable record uses. Added to the JSON
    ///      object `obj`; returns the object.
    function _serializeConfirmed(string memory obj, address diamond) internal returns (string memory) {
        Figures memory f = _figures(diamond);
        RewardCustodyFacet c = RewardCustodyFacet(diamond);
        vm.serializeAddress(obj, "confirmedHolder", c.rewardCustodyHolder());
        vm.serializeUint(obj, "confirmedRole", f.role);
        vm.serializeBool(obj, "confirmedActivated", c.rewardCustodyActivated());
        vm.serializeUint(obj, "confirmedReceived", f.received);
        vm.serializeUint(obj, "confirmedPaid", f.paid);
        vm.serializeUint(obj, "confirmedRowLiveFresh", f.rowLive);
        vm.serializeUint(obj, "confirmedRowRecycled", f.rowRecycled);
        vm.serializeUint(obj, "confirmedRowRecovery", f.rowRecovery);
        vm.serializeUint(obj, "confirmedRowOverage", f.rowOverage);
        vm.serializeUint(obj, "confirmedRowSanctionsHeld", f.rowHeld);
        return vm.serializeUint(obj, "confirmedAtBlock", block.number);
    }

    function _applyAnswers(address diamond, Answers memory a) internal {
        RewardCustodyFacet c = RewardCustodyFacet(diamond);
        if (a.fundLive != 0) c.fundRewardCustodyRow(LibVaipakam.RewardCustodyRow.LiveFresh, a.fundLive);
        if (a.fundRecycled != 0) c.fundRewardCustodyRow(LibVaipakam.RewardCustodyRow.Recycled, a.fundRecycled);
        if (a.relocRecycled != 0) c.relocateRewardCustodyRow(LibVaipakam.RewardCustodyRow.Recycled, a.relocRecycled);
        if (a.fundRecovery != 0) c.fundRewardCustodyRow(LibVaipakam.RewardCustodyRow.Recovery, a.fundRecovery);
        if (a.relocRecovery != 0) c.relocateRewardCustodyRow(LibVaipakam.RewardCustodyRow.Recovery, a.relocRecovery);
        if (a.fundOverage != 0) c.fundRewardCustodyRow(LibVaipakam.RewardCustodyRow.Overage, a.fundOverage);
        if (a.relocOverage != 0) c.relocateRewardCustodyRow(LibVaipakam.RewardCustodyRow.Overage, a.relocOverage);
        if (a.fundHeld != 0) c.fundRewardCustodyRow(LibVaipakam.RewardCustodyRow.SanctionsHeld, a.fundHeld);
        if (a.relocHeld != 0) c.relocateRewardCustodyRow(LibVaipakam.RewardCustodyRow.SanctionsHeld, a.relocHeld);
    }

    // ─── Check / stage / record ─────────────────────────────────────────────

    function check() external view {
        _checkRecord(KIND);
    }

    function stage() external {
        (address diamond, address holder) = _boundNotActivated();
        _requireNoPendingRecord(KIND);
        Figures memory f = _figures(diamond);
        Answers memory a = _answers();
        _preflight(diamond, f, a);
        address vpfi = _vpfiToken(diamond);
        uint256 funding = _totalFunding(a);

        console.log("=== Reward custody activation (staged) ===");
        console.log("Diamond:", diamond);
        console.log("Holder: ", holder);
        _logFigures(f, a);
        console.log("Execute, in this order:");
        console.log("  1. Pauser Safe  AdminFacet.pause()  -- immediately before the rest; counted, so the activation below states epoch + 1");
        bytes memory pauseCall = abi.encodeCall(AdminFacet.pause, ());
        console.logBytes(pauseCall);
        string memory obj = "ceremony";
        vm.serializeBytes(obj, "step1_pauserSafe_pause", pauseCall);
        if (funding != 0) {
            bytes memory approveCall = abi.encodeCall(IERC20.approve, (diamond, funding));
            console.log("  2. Timelock  VPFI.approve(diamond, funding)  against the VPFI token", vpfi);
            console.logBytes(approveCall);
            vm.serializeBytes(obj, "step2_timelock_vpfiApprove", approveCall);
        }
        // Every non-zero answer is serialised as the EXACT calldata the
        // Timelock executes against the Diamond, one entry per call, in the
        // order to execute them (Codex #2186 r1 P2): an operator executes
        // the record, never reconstructs a fund-moving call from amounts.
        console.log("  3. Timelock  one call per non-zero answer, against the Diamond, in this order:");
        vm.serializeAddress(obj, "target_diamond", diamond);
        vm.serializeAddress(obj, "target_vpfi", vpfi);
        _stageRowCall(obj, "step3a_timelock_fundRewardCustodyRow_liveFresh", LibVaipakam.RewardCustodyRow.LiveFresh, a.fundLive, false);
        _stageRowCall(obj, "step3b_timelock_fundRewardCustodyRow_recycled", LibVaipakam.RewardCustodyRow.Recycled, a.fundRecycled, false);
        _stageRowCall(obj, "step3c_timelock_relocateRewardCustodyRow_recycled", LibVaipakam.RewardCustodyRow.Recycled, a.relocRecycled, true);
        _stageRowCall(obj, "step3d_timelock_fundRewardCustodyRow_recovery", LibVaipakam.RewardCustodyRow.Recovery, a.fundRecovery, false);
        _stageRowCall(obj, "step3e_timelock_relocateRewardCustodyRow_recovery", LibVaipakam.RewardCustodyRow.Recovery, a.relocRecovery, true);
        _stageRowCall(obj, "step3f_timelock_fundRewardCustodyRow_overage", LibVaipakam.RewardCustodyRow.Overage, a.fundOverage, false);
        _stageRowCall(obj, "step3g_timelock_relocateRewardCustodyRow_overage", LibVaipakam.RewardCustodyRow.Overage, a.relocOverage, true);
        _stageRowCall(obj, "step3h_timelock_fundRewardCustodyRow_sanctionsHeld", LibVaipakam.RewardCustodyRow.SanctionsHeld, a.fundHeld, false);
        _stageRowCall(obj, "step3i_timelock_relocateRewardCustodyRow_sanctionsHeld", LibVaipakam.RewardCustodyRow.SanctionsHeld, a.relocHeld, true);
        bytes memory activateCall = abi.encodeCall(RewardCustodyFacet.activateRewardCustody, (a.pauseEpoch + 1, a.writeDown));
        console.log("  4. Timelock  activateRewardCustody(epoch + 1, writeDown)");
        console.logBytes(activateCall);
        vm.serializeBytes(obj, "step4_timelock_activateRewardCustody", activateCall);
        vm.serializeAddress(obj, "diamond", diamond);
        vm.serializeAddress(obj, "holder", holder);
        vm.serializeString(obj, "mode", "staged");
        vm.serializeUint(obj, "stagedAtBlock", block.number);
        vm.serializeUint(obj, "role", f.role);
        vm.serializeUint(obj, "pauseEpochStated", a.pauseEpoch);
        vm.serializeBool(obj, "writeDownMirrorGap", a.writeDown);
        string memory json = vm.serializeString(obj, "provenance", a.provenance);
        _writeRecord(KIND, json, false);
    }

    /// @dev One executable row call in the staged record: the calldata for
    ///      `fundRewardCustodyRow` or `relocateRewardCustodyRow` against the
    ///      Diamond, logged and serialised under `key`; nothing for a zero
    ///      answer.
    function _stageRowCall(
        string memory obj,
        string memory key,
        LibVaipakam.RewardCustodyRow row,
        uint256 amount,
        bool relocate
    ) internal {
        if (amount == 0) return;
        bytes memory data = relocate
            ? abi.encodeCall(RewardCustodyFacet.relocateRewardCustodyRow, (row, amount))
            : abi.encodeCall(RewardCustodyFacet.fundRewardCustodyRow, (row, amount));
        console.log("    ", key, amount);
        console.logBytes(data);
        vm.serializeBytes(obj, key, data);
    }

    /// @notice After the transactions confirmed: verify the chain against
    ///         the pending record BEFORE anything is promoted, and keep a
    ///         durable record that separates what was STAGED from what the
    ///         chain CONFIRMED (Codex #2186 r1 P2): the pending record's
    ///         figures and answers are intent; the live holder, role,
    ///         activation, ledger and rows are read now and written beside
    ///         them under their own names, so a superseded or partially
    ///         executed bundle can never be filed as fact.
    function record() external {
        string memory json = _readRecord(KIND);
        address diamond = vm.parseJsonAddress(json, ".diamond");
        address stagedHolder = vm.parseJsonAddress(json, ".holder");
        uint256 stagedRole = vm.parseJsonUint(json, ".role");
        bool stagedWriteDown = vm.parseJsonBool(json, ".writeDownMirrorGap");
        console.log("=== Reward custody activation (record) ===");
        console.log("Diamond:", diamond);
        RewardCustodyFacet c = RewardCustodyFacet(diamond);
        require(
            c.rewardCustodyActivated(),
            "ActivateRewardCustody: the Diamond does not report the custody activated -- the bundle has not executed"
        );
        address liveHolder = c.rewardCustodyHolder();
        require(
            liveHolder == stagedHolder,
            "ActivateRewardCustody: the bound holder is not the one the ceremony record names -- a replacement ran meanwhile; the record does not describe this activation"
        );
        uint8 liveRole = RewardReporterFacet(diamond).getRewardRole();
        require(
            uint256(liveRole) == stagedRole,
            "ActivateRewardCustody: the reward role is not the one the ceremony record names -- the record does not describe this activation"
        );
        (uint256 received, uint256 paid) = c.armedFreshLedger();
        (bool activated, uint256 live, uint256 recycled, uint256 recovery, uint256 overage, , , , , ) = c.rewardCustodyLedger();
        // Codex #2489 r12 — the ledger tuple predates the row; read it directly
        // so the durable record carries the confirmed figure like every other.
        uint256 held = c.rewardCustodyRow(LibVaipakam.RewardCustodyRow.SanctionsHeld);
        // The one ledger fact a write-down leaves behind: `received` equals
        // `paid + live row` at the moment of activation. Checked for a
        // write-down record only while nothing has moved the ledger since
        // (received still at or below paid + live); a record that claims a
        // write-down over a chain whose ledger shows none refuses.
        if (stagedWriteDown) {
            require(
                received <= paid + live,
                "ActivateRewardCustody: the record claims a mirror-gap write-down but the live ledger still carries received above paid + live row -- the write-down did not execute as staged"
            );
        }
        console.log("Confirmed -- activated:", activated);
        console.log("Confirmed -- received / paid:", received, paid);
        console.log("Confirmed rows -- live / recycled:", live, recycled);
        console.log("Confirmed rows -- recovery / overage:", recovery, overage);
        console.log("Confirmed row  -- sanctions-held:", held);
        string memory durable = _recordPath(DURABLE_KIND);
        if (_nonBroadcastWritesEnabled()) {
            string memory obj = "confirmed";
            _serializeConfirmed(obj, diamond);
            string memory confirmed = vm.serializeString(obj, "stagedRecord", json);
            vm.writeFile(durable, confirmed);
            console.log("Durable activation record (staged intent + confirmed chain state):", durable);
        } else {
            console.log("writes are off for this run -- durable activation record NOT written:", durable);
        }
        _removeRecord(KIND);
    }

    // ─── Serialisation / logging ────────────────────────────────────────────

    function _serialize(
        address diamond,
        address holder,
        Figures memory f,
        Answers memory a,
        string memory mode
    ) internal returns (string memory json) {
        string memory obj = "ceremony";
        vm.serializeAddress(obj, "diamond", diamond);
        vm.serializeAddress(obj, "holder", holder);
        vm.serializeString(obj, "mode", mode);
        vm.serializeUint(obj, "preparedAtBlock", block.number);
        vm.serializeUint(obj, "role", f.role);
        vm.serializeUint(obj, "rowLiveFresh", f.rowLive);
        vm.serializeUint(obj, "rowRecycled", f.rowRecycled);
        vm.serializeUint(obj, "rowRecovery", f.rowRecovery);
        vm.serializeUint(obj, "rowOverage", f.rowOverage);
        vm.serializeUint(obj, "rowSanctionsHeld", f.rowHeld);
        vm.serializeUint(obj, "received", f.received);
        vm.serializeUint(obj, "paid", f.paid);
        vm.serializeUint(obj, "bucket", f.bucket);
        vm.serializeUint(obj, "recoveryPosition", f.position);
        vm.serializeUint(obj, "overage", f.overage);
        vm.serializeUint(obj, "sanctionsHeldTotal", f.heldTotal);
        vm.serializeUint(obj, "pauseEpochStated", a.pauseEpoch);
        vm.serializeBool(obj, "writeDownMirrorGap", a.writeDown);
        vm.serializeUint(obj, "fundLiveFresh", a.fundLive);
        vm.serializeUint(obj, "fundRecycled", a.fundRecycled);
        vm.serializeUint(obj, "relocateRecycled", a.relocRecycled);
        vm.serializeUint(obj, "fundRecovery", a.fundRecovery);
        vm.serializeUint(obj, "relocateRecovery", a.relocRecovery);
        vm.serializeUint(obj, "fundOverage", a.fundOverage);
        vm.serializeUint(obj, "relocateOverage", a.relocOverage);
        vm.serializeUint(obj, "fundSanctionsHeld", a.fundHeld);
        vm.serializeUint(obj, "relocateSanctionsHeld", a.relocHeld);
        json = vm.serializeString(obj, "provenance", a.provenance);
    }

    function _logFigures(Figures memory f, Answers memory a) internal pure {
        console.log("received / paid:", f.received, f.paid);
        console.log("bucket / recovery position / overage:", f.bucket, f.position, f.overage);
        console.log("rows live / recycled / recovery / overage:", f.rowLive, f.rowRecycled, f.rowRecovery);
        console.log("                                 overage:", f.rowOverage);
        console.log("answers: pause epoch", a.pauseEpoch, "write-down", a.writeDown);
        console.log("  fund live / recycled / recovery / overage:", a.fundLive, a.fundRecycled, a.fundRecovery);
        console.log("                                    overage:", a.fundOverage);
        console.log("  relocate recycled / recovery / overage:", a.relocRecycled, a.relocRecovery, a.relocOverage);
        console.log("sanctions-held total / row / fund / relocate:", f.heldTotal, f.rowHeld, a.fundHeld);
        console.log("                                     relocate:", a.relocHeld);
    }
}
