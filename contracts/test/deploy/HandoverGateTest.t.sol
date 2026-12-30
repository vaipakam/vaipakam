// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibTestVaultEndpoints} from "../helpers/LibTestVaultEndpoints.sol";
import {VaultOutflowTypes} from "../../src/vault/VaultOutflowTypes.sol";
import {VaultBeacon} from "../../src/VaultBeacon.sol";
import {RegistryKeys} from "../../src/governance/RegistryKeys.sol";
import {ProtocolRegistry} from "../../src/governance/ProtocolRegistry.sol";
import {PriceGuard} from "../../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../../src/oracle/PriceGuardState.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {PriceGuardDeployment} from "../../script/lib/PriceGuardDeployment.sol";
import {VaipakamVaultImplementation} from "../../src/VaipakamVaultImplementation.sol";
import {Vm} from "forge-std/Vm.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {IERC173} from "@diamond-3/interfaces/IERC173.sol";

import {VaipakamDiamond} from "../../src/VaipakamDiamond.sol";
import {DiamondCutFacet} from "../../src/facets/DiamondCutFacet.sol";
import {OwnershipFacet} from "../../src/facets/OwnershipFacet.sol";
import {AccessControlFacet} from "../../src/facets/AccessControlFacet.sol";
import {DiamondLoupeFacet} from "../../src/facets/DiamondLoupeFacet.sol";
import {AdminFacet} from "../../src/facets/AdminFacet.sol";
import {LibAccessControl} from "../../src/libraries/LibAccessControl.sol";
import {VaipakamTimelock} from "../../src/governance/VaipakamTimelock.sol";
import {VPFIToken} from "../../src/token/VPFIToken.sol";
import {HelperTest} from "../HelperTest.sol";

import {Handover} from "../../script/Handover.s.sol";
import {HandoverGate} from "../../script/HandoverGate.s.sol";
import {HandoverPlan} from "../../script/lib/HandoverPlan.sol";
import {
    CrossChainGuardianHarness,
    GuardianOnlyHarness,
    PlainOwnable2StepHarness,
    ChainlinkStyleOwnable2StepHarness,
    TokenAdminRegistryStub
} from "../mocks/GovernanceHarnesses.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {PriceGuardDeployment} from "../../script/lib/PriceGuardDeployment.sol";
import {VaipakamFeedRegistry} from "../../src/oracle/VaipakamFeedRegistry.sol";
import {CollateralListingExecutor} from "../../src/seaport/CollateralListingExecutor.sol";
import {SanctionsList} from "../../src/compliance/SanctionsList.sol";

/// @dev Exposes the real handover body with an in-memory config, so the test
///      runs exactly what `--phase handover` runs without touching the
///      process environment other suites read.
contract HandoverProbe is Handover {
    function exec(Config memory c) external {
        _execute(c);
    }
}

/**
 * @title HandoverGateTest
 * @notice The live exit gate (#944, #669), proven against a chain built the
 *         way a real deploy builds it: the deployer bootstraps every role and
 *         hands it to the admin key (DeployDiamond step 6), the REAL
 *         `Handover` body runs as the admin, the Timelock accepts every
 *         two-step transfer, and `HandoverGate.evaluate` then reads the
 *         result from the role events and the contracts' own getters.
 *
 * @dev The pass case is the property; every other test removes one step of
 *      a correct handover, or adds one key nobody named, and requires the
 *      gate to name it. The predecessor gate (`DeployerZeroRolesTest`) could
 *      not fail any of these: it never read the chain.
 */
/// @dev Exposes the proof the gate prints for the deploy wrappers to record.
contract HandoverGateProofHarness is HandoverGate {
    function handoverProof(address diamond, address timelock) external view returns (uint64, uint64) {
        return _printHandoverProof(diamond, timelock);
    }
}

contract HandoverGateTest is Test {
    uint256 internal constant ADMIN_KEY = 0xA11CE;
    uint256 internal constant DELAY = 1 hours;

    address internal deployer = makeAddr("deployer");
    address internal admin = vm.addr(ADMIN_KEY);
    address internal governanceSafe = makeAddr("governanceSafe");
    address internal pauserSafe = makeAddr("pauserSafe");
    address internal keeperBot = makeAddr("keeperBot");
    address internal watcherBot = makeAddr("watcherBot");
    address internal billerBot = makeAddr("billerBot");
    address internal stranger = makeAddr("stranger");
    address internal sanctionsAdder = makeAddr("sanctionsAdder");
    address internal delistingTimelock = makeAddr("delistingTimelock");

    VaipakamDiamond internal diamond;
    VaipakamTimelock internal timelock;
    CrossChainGuardianHarness internal messenger;
    GuardianOnlyHarness internal rateGovernor;
    ChainlinkStyleOwnable2StepHarness internal tokenPool;
    /// @dev The REAL canonical token behind a proxy: since #937 the gate
    ///      reads its `guardian()`, which a stub would only imitate.
    VPFIToken internal vpfiToken;
    TokenAdminRegistryStub internal cctRegistry;
    /// @dev A registered swap adapter: a FOUND target (#2743), owned by the
    ///      Diamond's owner as `DeploySwapAdapters` builds it.
    /// @dev Any registered adapter with an owner. The platform's own have none.
    PlainOwnable2StepHarness internal swapAdapter;
    /// @dev The REAL feed registry (#2880), deployed as a testnet without a
    ///      Pauser Safe leaves it: the admin holds the veto, and the
    ///      handover's own leg rotates it.
    VaipakamFeedRegistry internal feedRegistry;
    VaultBeacon internal vaultBeacon;
    /// @dev #3272 — the protocol registry, deployed as DeployDiamond leaves it.
    ProtocolRegistry internal protocolRegistry;
    PriceGuard internal priceGuard;
    /// @dev Deploy step 4 — the collateral listing executor, required on
    ///      every chain, and (when a scenario asks) the sanctions list.
    CollateralListingExecutor internal listingExecutor;
    SanctionsList internal sanctionsList;

    HandoverGate internal gate;

    /// @dev What a scenario changes about an otherwise correct handover.
    struct Twist {
        bool extraRootHolder; // admin grants root to `stranger` before handover
        bool extraBiller; // admin grants NOTIF_BILLER_ROLE to `billerBot` before handover
        bool extraKeeper; // admin grants KEEPER_ROLE to `stranger` before handover
        bool extraProposer; // the Timelock is deployed with a second proposer
        bool wrongGuardian; // the messenger's guardian is not the Pauser Safe
        bool noTokenGuardian; // the canonical VPFIToken's guardian was never set (#937)
        bool skipMessengerAccept; // the Timelock never accepts the messenger
        bool skipPoolAccept; // the Timelock never accepts the CCIP pool
        bool skipCctAccept; // the Timelock never accepts the CCT administrator
        bool noWatcher; // WATCHER_ADDRESS = 0: role deliberately left unheld
        bool adapterOnDeployer; // the swap adapter was deployed owned by the deployer key (#2743)
        bool noListingExecutor; // deploy step 4: the artifact records no listing executor
        bool executorElsewhere; // deploy step 4: the Diamond trusts a different executor
        bool withSanctionsList; // deploy step 4: the chain records a sanctions list
        bool adminKeepsAdder; // deploy step 4: the admin is still a sanctions adder (handover skipped the list)
        bool noAutomatedAdder; // security review: the automated adder never received the role
        bool delisterNotRemover; // security review: the delisting timelock never received the remover role
        bool executorOtherSeaport; // security review: the executor serves a Seaport the vault code does not
        bool strayConduit; // security review: the executor's owner approved a second conduit
        bool strayConduitRevoked; // ... and revoked it afterwards
        bool noUrgentApprover; // launch posture (2026-12-01): the Timelock has no urgent approver, and the plan says so
        bool gateExpectsNoApprover; // the Timelock names the Pauser Safe, but the gate is told there is none
        bool gateExpectsApprover; // the Timelock has none, but the gate is told the Pauser Safe approves
    }

    function setUp() public {
        // Both Safes are contracts on this chain, as Handover requires.
        vm.etch(governanceSafe, hex"00");
        vm.etch(pauserSafe, hex"00");
        gate = new HandoverGate();
    }

    // ─── The proof a pass prints (#945, Codex #2686 r9 + r14) ──────────────

    /// @notice A pass prints the Diamond's role epoch and the Timelock's
    ///         executed-call count, both read in the state it proved: the
    ///         launch binds both, so a role change or ANY Timelock call
    ///         after this proof makes the launch proposal refuse.
    function test_Proof_CarriesTheRoleEpochAndTheTimelockCallCount() public {
        _build(_none());
        HandoverGateProofHarness h = new HandoverGateProofHarness();
        (uint64 epoch, uint64 calls) = h.handoverProof(address(diamond), address(timelock));
        assertEq(epoch, AccessControlFacet(address(diamond)).roleEpoch());
        assertEq(calls, timelock.executedCalls());
    }

    /// @notice A Timelock that does not count its calls cannot be bound,
    ///         so the gate refuses to print a proof for it.
    function test_Proof_RefusesATimelockWithoutACallCount() public {
        _build(_none());
        HandoverGateProofHarness h = new HandoverGateProofHarness();
        vm.expectRevert(
            bytes(
                "HandoverGate: the Timelock does not count its executed calls (executedCalls) - it predates the launch binding (#945); fresh deploy"
            )
        );
        h.handoverProof(address(diamond), stranger);
    }

    // ─── Scenarios ──────────────────────────────────────────────────────────

    function test_CorrectHandover_Passes() public {
        (string[] memory failures, string[] memory notChecked) = _evaluate(_build(_none()));
        _assertNoFailures(failures);
        assertEq(notChecked.length, 0, "nothing should be left notChecked");
    }

    // ─── The urgent route at launch (owner decision 2026-12-01) ───────────

    /// @notice The launch posture: the Timelock has no urgent approver, so
    ///         every fix waits the standard delay, and the gate accepts it.
    function test_NoUrgentApprover_Passes() public {
        Twist memory t;
        t.noUrgentApprover = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertNoFailures(failures);
        assertFalse(timelock.hasRole(HandoverPlan.URGENT_APPROVER_ROLE, pauserSafe));
    }

    /// @notice A Timelock that still lets the Pauser Safe approve an urgent
    ///         fix fails a gate told the route is off.
    function test_UrgentApproverPresentButOff_Fails() public {
        Twist memory t;
        t.gateExpectsNoApprover = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertContains(failures, "URGENT_APPROVER_ROLE");
    }

    /// @notice A Timelock with no urgent approver fails a gate told the
    ///         Pauser Safe approves.
    function test_UrgentApproverMissingButOn_Fails() public {
        Twist memory t;
        t.gateExpectsApprover = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertContains(failures, "URGENT_APPROVER_ROLE");
    }

    /// @notice The handover itself refuses, before the admin gives anything
    ///         up, a Timelock whose urgent approver disagrees with the
    ///         setting.
    function test_Handover_RefusesAnApproverTheSettingTurnsOff() public {
        _build(_none());
        Handover.Config memory c;
        c.adminKey = ADMIN_KEY;
        c.admin = admin;
        c.governanceSafe = governanceSafe;
        c.pauserSafe = pauserSafe;
        c.diamond = address(diamond);
        c.timelock = address(timelock);
        c.botHolders = new address[](3);
        c.noUrgentApprover = true;
        HandoverProbe probe = new HandoverProbe();
        vm.expectRevert(
            bytes(
                "timelock grants URGENT_APPROVER_ROLE to PAUSER_ADDRESS but TIMELOCK_URGENT_APPROVER is off - redeploy it with DeployTimelock"
            )
        );
        probe.exec(c);
    }

    // ─── Deploy step 4: the listing executor and the sanctions list ───────

    /// @notice A chain without a collateral listing executor fails the gate,
    ///         on a testnet too.
    function test_MissingListingExecutor_Fails() public {
        Twist memory t;
        t.noListingExecutor = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertContains(failures, "collateralListingExecutor is missing from addresses.json");
    }

    /// @notice The Diamond must trust the executor the artifact records.
    function test_DiamondTrustsAnotherExecutor_Fails() public {
        Twist memory t;
        t.executorElsewhere = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertContains(failures, "collateralListingExecutor: the Diamond trusts");
    }

    /// @notice The executor's ownership is handed to the Timelock like every
    ///         other target (two-step, accepted).
    function test_ListingExecutorOwnedByTheTimelock() public {
        _build(_none());
        assertEq(listingExecutor.owner(), address(timelock));
        assertEq(listingExecutor.pendingOwner(), address(0));
    }

    /// @notice With a sanctions list, the handover makes the governance Safe
    ///         its remover, takes the admin's roles away, and the Timelock
    ///         owns it: the gate passes.
    function test_SanctionsList_HandedOver_Passes() public {
        Twist memory t;
        t.withSanctionsList = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertNoFailures(failures);
        assertTrue(sanctionsList.isRemover(governanceSafe));
        assertFalse(sanctionsList.isAdder(admin));
        assertFalse(sanctionsList.isRemover(admin));
        assertEq(sanctionsList.owner(), address(timelock));
    }

    /// @notice A list whose roles the handover never rotated fails.
    function test_SanctionsList_AdminKeepsRoles_Fails() public {
        Twist memory t;
        t.withSanctionsList = true;
        t.adminKeepsAdder = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertContains(failures, "sanctionsList: the governance Safe is not its remover");
        _assertContains(failures, "sanctionsList: ADMIN_ADDRESS still holds the adder role");
        _assertContains(failures, "sanctionsList: ADMIN_ADDRESS still holds the remover role");
    }

    /// @notice Security review: an automated adder named but without the
    ///         role would freeze new listings; the gate refuses it.
    function test_SanctionsList_AdderWithoutRole_Fails() public {
        Twist memory t;
        t.withSanctionsList = true;
        t.noAutomatedAdder = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertContains(failures, "does not hold the adder role");
    }

    /// @notice Security review: a delisting timelock without the remover
    ///         role could never execute a delisting; the gate refuses it.
    function test_SanctionsList_DelisterWithoutRemover_Fails() public {
        Twist memory t;
        t.withSanctionsList = true;
        t.delisterNotRemover = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertContains(failures, "does not hold the remover role");
    }

    /// @notice No automated adder named: a production failure, reported as
    ///         not checked on a testnet.
    function test_SanctionsList_AdderUnset_FailsOnProduction() public {
        Twist memory t;
        t.withSanctionsList = true;
        HandoverGate.Inputs memory inp = _build(t);
        inp.sanctionsAdder = address(0);
        (string[] memory failures, string[] memory notChecked) = _evaluate(inp);
        _assertNoFailures(failures);
        _assertContains(notChecked, "SANCTIONS_ADDER_ADDRESS is not set");
        inp.production = true;
        (failures,) = _evaluate(inp);
        _assertContains(failures, "SANCTIONS_ADDER_ADDRESS is not set");
    }

    /// @notice Security review: the executor must serve the vault code's
    ///         Seaport.
    function test_ListingExecutor_OtherSeaport_Fails() public {
        Twist memory t;
        t.executorOtherSeaport = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertContains(failures, "collateralListingExecutor: serves Seaport");
    }

    /// @notice Security review: a second conduit approved and never revoked
    ///         fails; once revoked, the gate passes again.
    function test_ListingExecutor_StrayConduit_FailsUntilRevoked() public {
        Twist memory t;
        t.strayConduit = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertContains(failures, "and never revoked it");
        t.strayConduitRevoked = true;
        (failures,) = _evaluate(_build(t));
        _assertNoFailures(failures);
    }

    /// @notice Security review: the conduit the vault code names must be
    ///         allowed (the narrow stop shows up as a failure).
    function test_ListingExecutor_VaultConduitRevoked_Fails() public {
        HandoverGate.Inputs memory inp = _build(_none());
        vm.prank(address(timelock));
        listingExecutor.removeApprovedConduit(makeAddr("conduit"));
        (string[] memory failures,) = _evaluate(inp);
        _assertContains(failures, "does not allow the vault code's conduit");
    }

    /// @notice A production chain must record a sanctions list.
    function test_SanctionsList_MissingOnProduction_Fails() public {
        HandoverGate.Inputs memory inp = _build(_none());
        inp.production = true;
        (string[] memory failures,) = _evaluate(inp);
        _assertContains(failures, "sanctionsList is missing from addresses.json");
    }

    /// @notice The timelock's 48-hour route reaches only the Diamond it was
    ///         deployed for, and only calls that Diamond routes (#3828).
    function test_RestartList_FitsOnlyItsDiamondAndItsRoutes() public {
        _build(_none());
        assertEq(HandoverPlan.restartListProblem(address(timelock), address(diamond)), "");
        // Another Diamond: the restart target no longer matches.
        vm.startPrank(deployer);
        VaipakamDiamond other = _deployMinDiamond();
        vm.stopPrank();
        assertTrue(_has(HandoverPlan.restartListProblem(address(timelock), address(other)), "is not the Diamond"));
        // The Diamond stops routing a restart call.
        bytes4[] memory gone = new bytes4[](1);
        gone[0] = bytes4(keccak256("unpauseAssetIfPauseCount(address,uint64,bytes32)"));
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](1);
        cut[0] = IDiamondCut.FacetCut({
            facetAddress: address(0), action: IDiamondCut.FacetCutAction.Remove, functionSelectors: gone
        });
        address owner_ = IERC173(address(diamond)).owner();
        vm.prank(owner_);
        IDiamondCut(address(diamond)).diamondCut(cut, address(0), "");
        assertTrue(
            _has(HandoverPlan.restartListProblem(address(timelock), address(diamond)), "does not route restart selector")
        );
        // A restart selector routed to other code than the pause facet.
        cut[0] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(AdminFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: gone
        });
        vm.prank(owner_);
        IDiamondCut(address(diamond)).diamondCut(cut, address(0), "");
        assertTrue(
            _has(HandoverPlan.restartListProblem(address(timelock), address(diamond)), "is not routed to the pause facet")
        );
    }

    /// @notice The case `hasRole` on known addresses cannot see: a third key
    ///         holding the role root. Only the event history names it.
    function test_UnnamedRootHolder_Fails() public {
        Twist memory t = _none();
        t.extraRootHolder = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertMentions(failures, "DEFAULT_ADMIN_ROLE is held by", stranger);
    }

    function test_UnnamedBotRoleHolder_Fails() public {
        Twist memory t = _none();
        t.extraKeeper = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertMentions(failures, "KEEPER_ROLE is held by", stranger);
    }

    /// @notice Nothing bills a notification, so nobody holds that role after
    ///         a handover, and the gate names a holder it finds, also where
    ///         the operator's variable names that holder.
    function test_NotificationBiller_IsUnheld_AndAHolderFails() public {
        (string[] memory clean,) = _evaluate(_build(_none()));
        _assertNoFailures(clean);
        AccessControlFacet ac = AccessControlFacet(address(diamond));
        assertFalse(ac.hasRole(LibAccessControl.NOTIF_BILLER_ROLE, admin), "admin kept it");
        assertFalse(ac.hasRole(LibAccessControl.NOTIF_BILLER_ROLE, billerBot), "a bot key got it");

        Twist memory t = _none();
        t.extraBiller = true;
        HandoverGate.Inputs memory inp = _build(t);
        inp.botHolders[2] = billerBot;
        (string[] memory failures,) = _evaluate(inp);
        _assertMentions(failures, "NOTIF_BILLER_ROLE is held by", billerBot);
    }

    /// @notice The handover refuses a notification biller before the admin
    ///         gives anything up.
    function test_Handover_RefusesANotificationBiller() public {
        _build(_none());
        Handover.Config memory c;
        c.adminKey = ADMIN_KEY;
        c.admin = admin;
        c.governanceSafe = governanceSafe;
        c.pauserSafe = pauserSafe;
        c.diamond = address(diamond);
        c.timelock = address(timelock);
        c.botHolders = new address[](3);
        c.botHolders[2] = billerBot;
        HandoverProbe probe = new HandoverProbe();
        vm.expectRevert(
            bytes(
                "NOTIF_BILLER_ADDRESS must stay unset or zero: the plan leaves this role unheld (HandoverPlan.leftUnheld)"
            )
        );
        probe.exec(c);
    }

    function test_AdminKeyEndsWithNoDiamondRole() public {
        _build(_none());
        bytes32[] memory bots = HandoverPlan.botRoles();
        for (uint256 i; i < bots.length; ++i) {
            assertFalse(AccessControlFacet(address(diamond)).hasRole(bots[i], admin), "admin kept a bot role");
            if (HandoverPlan.leftUnheld(bots[i])) continue;
            assertTrue(
                AccessControlFacet(address(diamond)).hasRole(bots[i], [keeperBot, watcherBot][i]),
                "bot role not on its bot key"
            );
        }
        assertFalse(
            AccessControlFacet(address(diamond)).hasRole(HandoverPlan.DEFAULT_ADMIN_ROLE, admin), "admin kept root"
        );
    }

    function test_BotRoleLeftUnheldOnPurpose_Passes() public {
        Twist memory t = _none();
        t.noWatcher = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertNoFailures(failures);
        assertFalse(AccessControlFacet(address(diamond)).hasRole(LibAccessControl.WATCHER_ROLE, admin));
    }

    function test_ExtraTimelockProposer_Fails() public {
        Twist memory t = _none();
        t.extraProposer = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertMentions(failures, "PROPOSER_ROLE is held by", stranger);
    }

    /// @notice #3880 — the Pauser Safe is the independent canceller and may
    ///         hold no proposer role: a canceller that also proposes could
    ///         cancel the single-call removal of itself.
    function test_PauserSafeThatIsTheProposer_Fails() public {
        HandoverGate.Inputs memory inp = _build(_none());
        inp.pauserSafe = inp.governanceSafe;
        (string[] memory failures,) = _evaluate(inp);
        bool named;
        for (uint256 i; i < failures.length; ++i) {
            if (_has(failures[i], "PAUSER_ADDRESS is the governance Safe")) named = true;
        }
        assertTrue(named, "the collapsed canceller is not named");
    }

    function test_UnacceptedOwnership_Fails() public {
        Twist memory t = _none();
        t.skipMessengerAccept = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertContains(failures, "ccipMessenger: owner() is");
        _assertContains(failures, "ccipMessenger: a transfer to");
    }

    /// @notice #2743: a swap adapter left on the deployer key survives the
    ///         handover (the admin cannot move it) and the gate names it.
    ///         With it on the admin key, the handover moves it and the
    ///         correct-handover case above passes.
    function test_SwapAdapterOnDeployerKey_Fails() public {
        Twist memory t = _none();
        t.adapterOnDeployer = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertMentions(failures, "getSwapAdapters()[0]: owner() is", deployer);
    }

    function test_SwapAdapterMovesWithTheHandover() public {
        (string[] memory failures,) = _evaluate(_build(_none()));
        _assertNoFailures(failures);
        assertEq(swapAdapter.owner(), address(timelock));
    }

    /// @notice On a production chain the handover refuses, before the admin
    ///         gives anything up, an owned contract the admin cannot move.
    function test_Handover_RefusesAnUnmovableTargetOnProduction() public {
        vm.chainId(8453);
        swapAdapter = new PlainOwnable2StepHarness(deployer);
        Handover.Config memory c;
        c.adminKey = ADMIN_KEY;
        c.admin = admin;
        c.governanceSafe = governanceSafe;
        c.pauserSafe = pauserSafe;
        c.diamond = makeAddr("diamond");
        c.timelock = makeAddr("timelock");
        c.botHolders = new address[](3);
        c.targets = new HandoverPlan.Target[](1);
        c.targets[0] = HandoverPlan.Target(
            "getSwapAdapters()[0]", address(swapAdapter), HandoverPlan.OwnableKind.OpenZeppelin, false, false
        );
        HandoverProbe probe = new HandoverProbe();
        vm.expectRevert(
            bytes(
                string.concat(
                    "getSwapAdapters()[0] is owned by ",
                    vm.toString(deployer),
                    ", not ADMIN_ADDRESS or the Timelock - move it to ADMIN_ADDRESS before the handover"
                )
            )
        );
        probe.exec(c);
    }

    /// @notice What the admin proposed and nobody applied would become void
    ///         when the Timelock accepts, so the handover refuses to start and
    ///         names each contract; after a cancel it goes on.
    function test_Handover_RefusesWhileAChangeWaits() public {
        _build(_none());
        PriceGuardState.Change[] memory none;
        address guard2 = PriceGuardDeployment.build(
            admin,
            admin,
            PriceGuardState.Identity(address(840), bytes32("usd"), address(0), 0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE),
            uint64(0),
            none
        );
        bytes32[] memory keys = new bytes32[](1);
        address[] memory values = new address[](1);
        (keys[0], values[0]) = (RegistryKeys.PRICE_GUARD, address(priceGuard));
        ProtocolRegistry registry = new ProtocolRegistry(admin, admin, 3 days, keys, values);
        VaipakamFeedRegistry feeds = new VaipakamFeedRegistry(admin, admin);
        HandoverPlan.Target[] memory t = new HandoverPlan.Target[](2);
        t[0] = HandoverPlan.Target(
            "protocolRegistry", address(registry), HandoverPlan.OwnableKind.OpenZeppelin, true, true
        );
        t[1] = HandoverPlan.Target("feedRegistry", address(feeds), HandoverPlan.OwnableKind.OpenZeppelin, true, true);
        assertEq(HandoverPlan.waitingChanges(t, address(timelock)), "");

        vm.startPrank(admin);
        registry.proposePointer(RegistryKeys.PRICE_GUARD, guard2);
        registry.proposeDelay(10 days);
        registry.proposeDelay(5 days);
        vm.stopPrank();
        assertEq(HandoverPlan.waitingChanges(t, address(timelock)), "protocolRegistry has 2 waiting; ");
        // What waits under the Timelock is the Timelock's own.
        assertEq(HandoverPlan.waitingChanges(t, admin), "");

        Handover.Config memory c;
        c.adminKey = ADMIN_KEY;
        c.admin = admin;
        c.governanceSafe = governanceSafe;
        c.pauserSafe = pauserSafe;
        c.diamond = address(diamond);
        c.timelock = address(timelock);
        c.botHolders = new address[](3);
        c.targets = t;
        HandoverProbe probe = new HandoverProbe();
        vm.expectRevert(
            "apply or cancel every waiting change before the handover voids it: protocolRegistry has 2 waiting; "
        );
        probe.exec(c);

        vm.startPrank(admin);
        registry.cancelPointer(RegistryKeys.PRICE_GUARD);
        registry.cancelDelay();
        vm.stopPrank();
        assertEq(HandoverPlan.waitingChanges(t, address(timelock)), "");
    }

    /// @notice CHAINLINK's two-step shape hides its pending owner; the gate
    ///         must still see the outstanding request, from the events.
    function test_UnacceptedChainlinkPool_Fails() public {
        Twist memory t = _none();
        t.skipPoolAccept = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertContains(failures, "vpfiTokenPool: its last OwnershipTransferRequested is still outstanding");
    }

    function test_UnacceptedCctAdministrator_Fails() public {
        Twist memory t = _none();
        t.skipCctAccept = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertContains(failures, "VPFI CCT administrator is");
        _assertContains(failures, "VPFI CCT administrator transfer to");
    }

    function test_WrongGuardian_Fails() public {
        Twist memory t = _none();
        t.wrongGuardian = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertContains(failures, "ccipMessenger: guardian() is");
    }

    /// @notice #937 — the canonical token is GuardianPausable, so a handover
    ///         that leaves its guardian unset fails the gate: after the
    ///         handover only the Timelock could pause it.
    function test_CanonicalTokenWithoutGuardian_Fails() public {
        Twist memory t = _none();
        t.noTokenGuardian = true;
        (string[] memory failures,) = _evaluate(_build(t));
        _assertContains(failures, "vpfiToken: guardian() is");
    }

    /// @notice A log range that starts after the deploy (a wrong
    ///         `deployBlock`, an RPC that truncated the range) must FAIL, not
    ///         read as "no other holders".
    function test_TruncatedHistory_Fails() public {
        HandoverGate.Inputs memory inp = _build(_none());
        Vm.Log[] memory raw = vm.getRecordedLogs();
        // Cut the range just after the deploy's first root grant.
        uint256 cut;
        while (raw[cut].emitter != address(diamond) || raw[cut].topics[0] != keccak256("RoleGranted(bytes32,address,address)")) {
            ++cut;
        }
        (string[] memory failures,) = gate.evaluate(inp, _toEntries(raw, cut + 1));
        _assertContains(failures, "Diamond history in range does not reach its construction");
    }

    /// @notice A `deployBlock` set just before the handover: the first
    ///         Diamond event left is the handover's OWN root grant to the
    ///         Timelock, which looks like an anchor and is not. A root holder
    ///         granted earlier would be invisible, so the gate must refuse.
    function test_LateDeployBlock_Fails() public {
        Twist memory t = _none();
        t.extraRootHolder = true;
        HandoverGate.Inputs memory inp = _build(t);
        Vm.Log[] memory raw = vm.getRecordedLogs();
        bytes32 granted = keccak256("RoleGranted(bytes32,address,address)");
        bytes32 toTimelock = bytes32(uint256(uint160(address(timelock))));
        uint256 cut;
        while (
            raw[cut].emitter != address(diamond) || raw[cut].topics[0] != granted || raw[cut].topics[1] != bytes32(0)
                || raw[cut].topics[2] != toTimelock
        ) {
            ++cut;
        }
        (string[] memory failures,) = gate.evaluate(inp, _toEntries(raw, cut));
        // Nothing in this range names the stranger, and hasRole is asked
        // only of named accounts: the construction anchor is the one thing
        // between this range and a pass.
        _assertContains(failures, "Diamond history in range does not reach its construction");
    }

    /// @notice The replay ends on a revoke but the chain says the account
    ///         still holds the role: a live holder the replay alone would
    ///         drop. Every observed pair is compared in both directions.
    function test_RevokedInEventsButStillHeld_Fails() public {
        HandoverGate.Inputs memory inp = _build(_none());
        HandoverGate.LogEntry[] memory got = _logs();
        HandoverGate.LogEntry[] memory logs = new HandoverGate.LogEntry[](got.length + 1);
        for (uint256 i; i < got.length; ++i) {
            logs[i] = got[i];
        }
        bytes32[] memory topics = new bytes32[](4);
        topics[0] = keccak256("RoleRevoked(bytes32,address,address)");
        topics[1] = LibAccessControl.KEEPER_ROLE;
        topics[2] = bytes32(uint256(uint160(keeperBot)));
        topics[3] = bytes32(uint256(uint160(address(timelock))));
        logs[got.length] =
            HandoverGate.LogEntry({emitter: address(diamond), topics: topics, data: "", order: type(uint256).max});
        (string[] memory failures,) = gate.evaluate(inp, logs);
        _assertMentions(failures, "does not hold KEEPER_ROLE but hasRole says yes", keeperBot);
    }

    /// @notice A GuardianPausable target whose `guardian()` cannot be read
    ///         (the wrong contract, or an implementation without the fast
    ///         pause) fails rather than being skipped.
    function test_UnreadableGuardian_Fails() public {
        HandoverGate.Inputs memory inp = _build(_none());
        inp.targets[1].guardian = true; // the CCIP pool has no guardian()
        (string[] memory failures,) = gate.evaluate(inp, _logs());
        _assertContains(failures, "vpfiTokenPool: guardian() unreadable");
    }

    /// @notice A contract the chain must carry, missing from the artifact:
    ///         not checked on a testnet, a failure on production. Never read
    ///         as nothing to hand over.
    function test_MissingRequiredTarget_UncheckedThenFailsOnProduction() public {
        HandoverGate.Inputs memory inp = _build(_none());
        HandoverGate.LogEntry[] memory logs = _logs();
        HandoverPlan.Target[] memory t = new HandoverPlan.Target[](inp.targets.length + 1);
        for (uint256 i; i < inp.targets.length; ++i) {
            t[i] = inp.targets[i];
        }
        t[inp.targets.length] =
            HandoverPlan.Target("vpfiReturnSender", address(0), HandoverPlan.OwnableKind.OpenZeppelin, true, true);
        inp.targets = t;

        (string[] memory failures, string[] memory notChecked) = gate.evaluate(inp, logs);
        _assertNoFailures(failures);
        _assertContains(notChecked, "vpfiReturnSender is missing from addresses.json");

        inp.production = true;
        (failures,) = gate.evaluate(inp, logs);
        _assertContains(failures, "vpfiReturnSender is missing from addresses.json");
    }

    function test_MissingVpfiToken_UncheckedThenFailsOnProduction() public {
        HandoverGate.Inputs memory inp = _build(_none());
        HandoverGate.LogEntry[] memory logs = _logs();
        inp.vpfiToken = address(0);
        (string[] memory failures, string[] memory notChecked) = gate.evaluate(inp, logs);
        _assertNoFailures(failures);
        _assertContains(notChecked, "records no VPFI token");

        inp.production = true;
        (failures,) = gate.evaluate(inp, logs);
        _assertContains(failures, "records no VPFI token");
    }

    /// @notice The plan lists every contract a chain role must carry, even
    ///         when the artifact lacks it, so an incomplete artifact cannot
    ///         shrink the handover or the gate.
    function test_PlanListsRequiredSlotsOnAnEmptyArtifact() public {
        vm.chainId(421614); // a mirror
        HandoverPlan.Target[] memory m = HandoverPlan.read("{}");
        assertEq(m.length, 15, "mirror: 4 shared + mirror token, reward receiver, return sender + feed registry + vault beacon + position NFT + protocol registry + price guard + rate reference + listing executor + withdrawal limit settings");
        for (uint256 i; i < m.length; ++i) {
            assertTrue(m[i].required && m[i].addr == address(0), "every listed slot is a required gap");
        }
        vm.chainId(84532); // canonical
        HandoverPlan.Target[] memory c = HandoverPlan.read("{}");
        assertEq(c.length, 15, "canonical: 4 shared + buyback receiver, return receiver, feed registry, vault beacon, position NFT, protocol registry, price guard, rate reference, listing executor, withdrawal limit settings, token");
    }

    /// @notice #3824 — a chain that declares the platform token and the rate
    ///         reference not installed needs none of their slots: only the
    ///         seven governed contracts every chain carries are required
    ///         (deploy step 4 added the collateral listing executor, #3206
    ///         the withdrawal limit settings).
    function test_PlanOmitsDeclaredNotInstalledSlots() public {
        string memory declared = '{"notInstalled":["platform-token-and-transport","rate-reference"]}';
        vm.chainId(421614); // a mirror
        assertEq(HandoverPlan.read(declared).length, 7, "mirror: feed registry, vault beacon, position NFT, protocol registry, price guard, listing executor, withdrawal limit settings");
        vm.chainId(84532); // canonical
        assertEq(HandoverPlan.read(declared).length, 7, "canonical: the same seven");
    }

    /// @notice #2880 — the handover rotates the feed registry's veto from the
    ///         admin to the Pauser Safe before ownership leaves the admin,
    ///         and the gate then passes it.
    function test_FeedRegistry_VetoRotatedToThePauserSafe() public {
        HandoverGate.Inputs memory inp = _build(_none());
        assertEq(feedRegistry.guardian(), pauserSafe, "rotated by the handover");
        assertEq(feedRegistry.owner(), address(timelock), "owned by the Timelock");
        (string[] memory failures,) = gate.evaluate(inp, _logs());
        _assertNoFailures(failures);
    }

    /// @notice A feed registry whose veto is held by anyone but the Pauser
    ///         Safe fails the gate.
    function test_FeedRegistry_WrongGuardianFails() public {
        HandoverGate.Inputs memory inp = _build(_none());
        vm.prank(address(timelock));
        feedRegistry.setGuardian(stranger);
        (string[] memory failures,) = gate.evaluate(inp, _logs());
        _assertContains(failures, "feedRegistry: guardian() is");
    }

    /// @notice #3204 — the handover moves the VaultBeacon's guardian from the
    ///         admin to the Pauser Safe and its ownership to the Timelock,
    ///         and the gate passes it.
    function test_VaultBeacon_GuardianRotatedToThePauserSafe() public {
        HandoverGate.Inputs memory inp = _build(_none());
        assertEq(vaultBeacon.guardian(), pauserSafe, "rotated by the handover");
        assertEq(vaultBeacon.owner(), address(timelock), "owned by the Timelock");
        (string[] memory failures,) = gate.evaluate(inp, _logs());
        _assertNoFailures(failures);
    }

    /// @notice A VaultBeacon whose guardian is anyone but the Pauser Safe
    ///         fails the gate.
    function test_VaultBeacon_WrongGuardianFails() public {
        HandoverGate.Inputs memory inp = _build(_none());
        vm.prank(address(timelock));
        vaultBeacon.setGuardian(stranger);
        (string[] memory failures,) = gate.evaluate(inp, _logs());
        _assertContains(failures, "vaultBeacon: guardian() is");
    }

    /// @notice #3272 — the handover moves the ProtocolRegistry's guardian to
    ///         the Pauser Safe and its ownership to the Timelock, and a wrong
    ///         guardian fails the gate.
    function test_ProtocolRegistry_GuardianRotated_WrongGuardianFails() public {
        HandoverGate.Inputs memory inp = _build(_none());
        assertEq(protocolRegistry.guardian(), pauserSafe, "rotated by the handover");
        assertEq(protocolRegistry.owner(), address(timelock), "owned by the Timelock");
        (string[] memory failures,) = gate.evaluate(inp, _logs());
        _assertNoFailures(failures);
        vm.prank(address(timelock));
        protocolRegistry.setGuardian(stranger);
        (failures,) = gate.evaluate(inp, _logs());
        _assertContains(failures, "protocolRegistry: guardian() is");
    }

    /// @notice #3272 — the handover moves the PriceGuard's guardian to the
    ///         Pauser Safe and its ownership to the Timelock, and a wrong
    ///         guardian fails the gate.
    function test_PriceGuard_GuardianRotated_WrongGuardianFails() public {
        HandoverGate.Inputs memory inp = _build(_none());
        assertEq(priceGuard.guardian(), pauserSafe, "rotated by the handover");
        assertEq(priceGuard.owner(), address(timelock), "owned by the Timelock");
        (string[] memory failures,) = gate.evaluate(inp, _logs());
        _assertNoFailures(failures);
        vm.prank(address(timelock));
        priceGuard.setGuardian(stranger);
        (failures,) = gate.evaluate(inp, _logs());
        _assertContains(failures, "priceGuard: guardian() is");
    }

    /// @notice #3204 — the plan derives the guardian flag for a found
    ///         contract from `guardian()`, so a guardian-bearing contract the
    ///         list does not name is still rotated and checked.
    function test_Plan_DerivesTheGuardianFlag() public {
        _build(_none());
        assertTrue(HandoverPlan.answersGuardian(address(vaultBeacon)), "the beacon answers guardian()");
        assertTrue(HandoverPlan.answersGuardian(address(feedRegistry)), "the feed registry answers guardian()");
        assertTrue(HandoverPlan.answersGuardian(address(rateGovernor)), "the rate governor answers guardian()");
        assertFalse(HandoverPlan.answersGuardian(address(tokenPool)), "the CCIP pool does not");
    }

    /// @notice Unset CCIP registry: the CCT administrator is reported as not
    ///         checked off a production chain — never silently passed.
    function test_UnsetCctRegistry_ReportedUnchecked() public {
        HandoverGate.Inputs memory inp = _build(_none());
        inp.cctRegistry = address(0);
        (string[] memory failures, string[] memory notChecked) = gate.evaluate(inp, _logs());
        _assertNoFailures(failures);
        assertEq(notChecked.length, 1, "the CCT administrator must be named as notChecked");
    }

    function test_UnsetCctRegistry_FailsOnProduction() public {
        HandoverGate.Inputs memory inp = _build(_none());
        inp.cctRegistry = address(0);
        inp.production = true;
        (string[] memory failures,) = gate.evaluate(inp, _logs());
        _assertContains(failures, "VPFI CCT administrator NOT CHECKED");
        // Production also demands the 48h delay this test's Timelock lacks.
        _assertContains(failures, "Timelock restart delay");
    }

    /// @notice The registry routes VPFI through a pool other than the
    ///         artifact's (Codex #2686 r7): the artifact's pool was proven
    ///         Timelock-owned, the routed one was not, so the gate fails.
    function test_RegistryRoutingAnotherPool_Fails() public {
        HandoverGate.Inputs memory inp = _build(_none());
        cctRegistry.setPool(address(vpfiToken), address(0xBAD));
        (string[] memory failures,) = gate.evaluate(inp, _logs());
        _assertContains(failures, "the CCIP registry routes VPFI through");
    }

    /// @notice The routed pool's rate limits are settable by someone other
    ///         than the bounded governor: the gate fails.
    function test_PoolRateAdminNotTheGovernor_Fails() public {
        HandoverGate.Inputs memory inp = _build(_none());
        tokenPool.setRateLimitAdmin(stranger);
        (string[] memory failures,) = gate.evaluate(inp, _logs());
        _assertContains(failures, "VPFI pool rate-limit admin is");
    }

    // ─── Fixture ────────────────────────────────────────────────────────────

    function _none() internal pure returns (Twist memory t) {}

    /// @dev Builds a chain the way a real deploy does and runs the real
    ///      handover on it, applying `t`. Records every event from the first
    ///      deploy transaction on.
    function _build(Twist memory t) internal returns (HandoverGate.Inputs memory inp) {
        vm.recordLogs();

        // DeployDiamond: the deployer bootstraps every role, then hands every
        // role and the ownership to the admin key (step 6).
        vm.startPrank(deployer);
        diamond = _deployMinDiamond();
        AccessControlFacet ac = AccessControlFacet(address(diamond));
        ac.initializeAccessControl();
        bytes32[] memory roles = LibAccessControl.grantableRoles();
        for (uint256 i; i < roles.length; ++i) {
            ac.grantRole(roles[i], admin);
        }
        IERC173(address(diamond)).transferOwnership(admin);
        for (uint256 i = roles.length; i > 0; --i) {
            ac.renounceRole(roles[i - 1], deployer);
        }
        vm.stopPrank();

        // DeployTimelock + the cross-chain stack, admin-owned.
        address[] memory proposers = new address[](t.extraProposer ? 2 : 1);
        proposers[0] = governanceSafe;
        if (t.extraProposer) proposers[1] = stranger;
        address[] memory executors = new address[](1); // open executor
        address[] memory cancellers = new address[](1);
        cancellers[0] = pauserSafe;
        bool built = t.noUrgentApprover || t.gateExpectsApprover; // the Timelock has no urgent approver
        timelock = new VaipakamTimelock(
            DELAY, DELAY, address(diamond), proposers, executors, cancellers, built ? new address[](0) : cancellers
        );

        messenger = CrossChainGuardianHarness(
            address(
                ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(new CrossChainGuardianHarness()), abi.encodeCall(CrossChainGuardianHarness.initialize, (admin))))))
            )
        );
        rateGovernor = new GuardianOnlyHarness(admin);
        tokenPool = new ChainlinkStyleOwnable2StepHarness(admin);
        vpfiToken = VPFIToken(
            address(
                ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(new VPFIToken()), abi.encodeCall(VPFIToken.initialize, (admin, admin, admin))))))
            )
        );
        swapAdapter = new PlainOwnable2StepHarness(t.adapterOnDeployer ? deployer : admin);
        feedRegistry = new VaipakamFeedRegistry(admin, admin);
        priceGuard = PriceGuard(
            PriceGuardDeployment.build(
                admin,
                admin,
                PriceGuardState.Identity(address(840), bytes32("usd"), address(0), 0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE),
                uint64(0),
                new PriceGuardState.Change[](0)
            )
        );
        {
            bytes32[] memory keys = new bytes32[](1);
            address[] memory values = new address[](1);
            (keys[0], values[0]) = (RegistryKeys.PRICE_GUARD, address(priceGuard));
            protocolRegistry = new ProtocolRegistry(admin, admin, 3 days, keys, values);
        }
        VaultOutflowTypes.VaultEndpoints memory e = LibTestVaultEndpoints.treasuryOnly();
        e.seaport = makeAddr("seaport");
        e.conduit = makeAddr("conduit");
        vaultBeacon = new VaultBeacon(admin, address(diamond), admin, address(new VaipakamVaultImplementation(address(0), e, LibTestVaultEndpoints.codeSet())));
        vm.mockCall(address(diamond), abi.encodeWithSignature("getVaultBeacon()"), abi.encode(address(vaultBeacon)));
        if (!t.noListingExecutor) {
            listingExecutor = CollateralListingExecutor(
                address(
                    ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(ArtifactDeploy.deploy(type(CollateralListingExecutor).name), abi.encodeCall(
                            CollateralListingExecutor.initialize,
                            (
                                t.executorOtherSeaport ? makeAddr("otherSeaport") : makeAddr("seaport"),
                                address(diamond),
                                admin,
                                makeAddr("conduit")
                            )
                        )))))
                )
            );
            // The minimal Diamond carries no PrepayListingFacet; answer its
            // getter as the deploy leaves it.
            vm.mockCall(
                address(diamond),
                abi.encodeWithSignature("getCollateralListingExecutor()"),
                abi.encode(t.executorElsewhere ? stranger : address(listingExecutor))
            );
        }
        if (t.withSanctionsList) {
            sanctionsList = new SanctionsList(admin, address(0));
            vm.startPrank(admin);
            sanctionsList.setAdder(admin, true);
            sanctionsList.setRemover(admin, true);
            if (!t.noAutomatedAdder) sanctionsList.setAdder(sanctionsAdder, true);
            if (!t.delisterNotRemover) sanctionsList.setRemover(delistingTimelock, true);
            vm.stopPrank();
        }
        cctRegistry = new TokenAdminRegistryStub();
        cctRegistry.seed(address(vpfiToken), admin);
        cctRegistry.setPool(address(vpfiToken), address(tokenPool));
        tokenPool.setRateLimitAdmin(address(rateGovernor));

        vm.startPrank(admin);
        messenger.setGuardian(t.wrongGuardian ? stranger : pauserSafe);
        rateGovernor.setGuardian(pauserSafe);
        if (!t.noTokenGuardian) vpfiToken.setGuardian(pauserSafe);
        if (t.extraRootHolder) ac.grantRole(HandoverPlan.DEFAULT_ADMIN_ROLE, stranger);
        if (t.extraBiller) ac.grantRole(LibAccessControl.NOTIF_BILLER_ROLE, billerBot);
        if (t.extraKeeper) ac.grantRole(LibAccessControl.KEEPER_ROLE, stranger);
        vm.stopPrank();

        // The REAL handover body.
        Handover.Config memory c;
        c.adminKey = ADMIN_KEY;
        c.admin = admin;
        c.governanceSafe = governanceSafe;
        c.pauserSafe = pauserSafe;
        c.diamond = address(diamond);
        c.timelock = address(timelock);
        c.botHolders = new address[](3);
        c.botHolders[0] = keeperBot;
        c.botHolders[1] = t.noWatcher ? address(0) : watcherBot;
        // NOTIF_BILLER_ROLE: nobody, while nothing bills a notification.
        c.targets = _targets();
        c.vpfiToken = address(vpfiToken);
        c.cctRegistry = address(cctRegistry);
        if (t.withSanctionsList && !t.adminKeepsAdder) c.sanctionsList = address(sanctionsList);
        c.noUrgentApprover = built;
        new HandoverProbe().exec(c);

        // The Safe-scheduled acceptances.
        if (!t.skipMessengerAccept) _accept(address(messenger), abi.encodeWithSignature("acceptOwnership()"));
        _accept(address(rateGovernor), abi.encodeWithSignature("acceptOwnership()"));
        if (!t.skipPoolAccept) _accept(address(tokenPool), abi.encodeWithSignature("acceptOwnership()"));
        _accept(address(vpfiToken), abi.encodeWithSignature("acceptOwnership()"));
        _accept(address(feedRegistry), abi.encodeWithSignature("acceptOwnership()"));
        _accept(address(vaultBeacon), abi.encodeWithSignature("acceptOwnership()"));
        _accept(address(protocolRegistry), abi.encodeWithSignature("acceptOwnership()"));
        _accept(address(priceGuard), abi.encodeWithSignature("acceptOwnership()"));
        if (!t.noListingExecutor) _accept(address(listingExecutor), abi.encodeWithSignature("acceptOwnership()"));
        if (t.strayConduit) {
            vm.prank(address(timelock));
            listingExecutor.addApprovedConduit(stranger);
            if (t.strayConduitRevoked) {
                vm.prank(address(timelock));
                listingExecutor.removeApprovedConduit(stranger);
            }
        }
        if (t.withSanctionsList) _accept(address(sanctionsList), abi.encodeWithSignature("acceptOwnership()"));
        if (!t.adapterOnDeployer) _accept(address(swapAdapter), abi.encodeWithSignature("acceptOwnership()"));
        if (!t.skipCctAccept) {
            _accept(address(cctRegistry), abi.encodeWithSignature("acceptAdminRole(address)", address(vpfiToken)));
        }

        inp.diamond = address(diamond);
        inp.timelock = address(timelock);
        inp.admin = admin;
        inp.governanceSafe = governanceSafe;
        inp.pauserSafe = pauserSafe;
        inp.executor = address(0);
        inp.botHolders = c.botHolders;
        inp.targets = c.targets;
        inp.vpfiToken = address(vpfiToken);
        inp.vpfiPool = address(tokenPool);
        inp.rateGovernor = address(rateGovernor);
        inp.cctRegistry = address(cctRegistry);
        inp.production = false;
        inp.listingExecutor = t.noListingExecutor ? address(0) : address(listingExecutor);
        inp.sanctionsList = t.withSanctionsList ? address(sanctionsList) : address(0);
        inp.sanctionsAdder = t.withSanctionsList ? sanctionsAdder : address(0);
        inp.sanctionsDelistingTimelock = t.withSanctionsList ? delistingTimelock : address(0);
        inp.noUrgentApprover = t.noUrgentApprover || t.gateExpectsNoApprover;
    }

    function _targets() internal view returns (HandoverPlan.Target[] memory t) {
        uint256 n = 9 + (address(listingExecutor) != address(0) ? 1 : 0) + (address(sanctionsList) != address(0) ? 1 : 0);
        t = new HandoverPlan.Target[](n);
        uint256 k = 9;
        if (address(listingExecutor) != address(0)) {
            t[k++] = HandoverPlan.Target(
                "collateralListingExecutor", address(listingExecutor), HandoverPlan.OwnableKind.OpenZeppelin, true, false
            );
        }
        if (address(sanctionsList) != address(0)) {
            // As `HandoverPlan.targets` finds it in the artifact.
            t[k++] = HandoverPlan.Target(
                ".sanctionsList", address(sanctionsList), HandoverPlan.OwnableKind.OpenZeppelin, false, false
            );
        }
        t[0] = HandoverPlan.Target("ccipMessenger", address(messenger), HandoverPlan.OwnableKind.OpenZeppelin, true, true);
        t[1] = HandoverPlan.Target("vpfiTokenPool", address(tokenPool), HandoverPlan.OwnableKind.Chainlink, true, false);
        t[2] = HandoverPlan.Target(
            "vpfiPoolRateGovernor", address(rateGovernor), HandoverPlan.OwnableKind.OpenZeppelin, true, true
        );
        t[3] = HandoverPlan.Target("vpfiToken", address(vpfiToken), HandoverPlan.OwnableKind.OpenZeppelin, true, true);
        // As `HandoverPlan.targets` finds it through `getSwapAdapters()`.
        t[4] = HandoverPlan.Target(
            "getSwapAdapters()[0]", address(swapAdapter), HandoverPlan.OwnableKind.OpenZeppelin, false, false
        );
        t[5] =
            HandoverPlan.Target("feedRegistry", address(feedRegistry), HandoverPlan.OwnableKind.OpenZeppelin, true, true);
        t[6] = HandoverPlan.Target("vaultBeacon", address(vaultBeacon), HandoverPlan.OwnableKind.OpenZeppelin, true, true);
        t[7] = HandoverPlan.Target(
            "protocolRegistry", address(protocolRegistry), HandoverPlan.OwnableKind.OpenZeppelin, true, true
        );
        t[8] = HandoverPlan.Target("priceGuard", address(priceGuard), HandoverPlan.OwnableKind.OpenZeppelin, true, true);
    }

    function _accept(address target, bytes memory data) internal {
        bytes32 salt = keccak256(abi.encode(target, data));
        vm.prank(governanceSafe);
        timelock.schedule(target, 0, data, bytes32(0), salt, DELAY);
        vm.warp(block.timestamp + DELAY + 1);
        timelock.execute(target, 0, data, bytes32(0), salt);
    }

    /// @dev Every recorded event, in emission order.
    function _logs() internal returns (HandoverGate.LogEntry[] memory) {
        return _toEntries(vm.getRecordedLogs(), 0);
    }

    /// @dev `raw` from index `drop` on, as the gate's log entries.
    function _toEntries(Vm.Log[] memory raw, uint256 drop)
        internal
        pure
        returns (HandoverGate.LogEntry[] memory out)
    {
        out = new HandoverGate.LogEntry[](raw.length - drop);
        for (uint256 i = drop; i < raw.length; ++i) {
            out[i - drop] =
                HandoverGate.LogEntry({emitter: raw[i].emitter, topics: raw[i].topics, data: raw[i].data, order: i});
        }
    }

    function _evaluate(HandoverGate.Inputs memory inp) internal returns (string[] memory, string[] memory) {
        return gate.evaluate(inp, _logs());
    }

    function _deployMinDiamond() internal returns (VaipakamDiamond d) {
        DiamondCutFacet cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        d = new VaipakamDiamond(deployer, address(cutFacet));
        HelperTest h = new HelperTest();
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](4);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OwnershipFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: h.getOwnershipFacetSelectors()
        });
        cuts[1] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(AccessControlFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: h.getAccessControlFacetSelectors()
        });
        // The loupe, and the restart calls the timelock's 48-hour route may
        // reach: the handover refuses a timelock whose restart list names a
        // call the Diamond does not route (#3828).
        cuts[2] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(DiamondLoupeFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: h.getDiamondLoupeFacetSelectors()
        });
        bytes4[] memory restart = new bytes4[](7);
        restart[0] = AdminFacet.unpauseAssetIfPauseCount.selector;
        restart[1] = AdminFacet.unpauseIfPauseEpoch.selector;
        restart[2] = AdminFacet.pause.selector;
        restart[3] = AdminFacet.pauseState.selector;
        restart[4] = AdminFacet.assetPauseState.selector;
        restart[5] = AdminFacet.restartFeature.selector;
        restart[6] = AdminFacet.featureStopState.selector;
        cuts[3] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(AdminFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: restart
        });
        IDiamondCut(address(d)).diamondCut(cuts, address(0), "");
    }

    // ─── Assertions ─────────────────────────────────────────────────────────

    function _assertNoFailures(string[] memory failures) internal pure {
        if (failures.length == 0) return;
        string memory all;
        for (uint256 i; i < failures.length; ++i) {
            all = string.concat(all, "\n  ", failures[i]);
        }
        revert(string.concat("gate failed a correct handover:", all));
    }

    function _assertContains(string[] memory failures, string memory needle) internal pure {
        for (uint256 i; i < failures.length; ++i) {
            if (_has(failures[i], needle)) return;
        }
        revert(string.concat("no failure mentions: ", needle));
    }

    function _assertMentions(string[] memory failures, string memory needle, address who) internal pure {
        string memory w = vm.toString(who);
        for (uint256 i; i < failures.length; ++i) {
            if (_has(failures[i], needle) && _has(failures[i], w)) return;
        }
        revert(string.concat("no failure mentions: ", needle, " ", w));
    }

    function _has(string memory hay, string memory needle) internal pure returns (bool) {
        bytes memory h = bytes(hay);
        bytes memory n = bytes(needle);
        if (n.length > h.length) return false;
        for (uint256 i; i + n.length <= h.length; ++i) {
            bool ok = true;
            for (uint256 j; j < n.length; ++j) {
                if (h[i + j] != n[j]) {
                    ok = false;
                    break;
                }
            }
            if (ok) return true;
        }
        return false;
    }
}
