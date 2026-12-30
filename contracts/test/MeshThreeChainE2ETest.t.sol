// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestSplit3902Cut} from "./helpers/LibTestSplit3902Cut.sol";
import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";

import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {InteractionRewardsFacet} from "../src/facets/InteractionRewardsFacet.sol";
import {
    InteractionRewardsLensFacet
} from "../src/facets/InteractionRewardsLensFacet.sol";
import {RewardClaimFacet} from "../src/facets/RewardClaimFacet.sol";
import {RewardHorizonSweepFacet} from "../src/facets/RewardHorizonSweepFacet.sol";
import {RewardReporterFacet} from "../src/facets/RewardReporterFacet.sol";
import {RewardCommitmentFacet} from "../src/facets/RewardCommitmentFacet.sol";
import {RewardAggregatorFacet} from "../src/facets/RewardAggregatorFacet.sol";
import {RewardBroadcastFacet} from "../src/facets/RewardBroadcastFacet.sol";
import {RewardClaimWalkFacet} from "../src/facets/RewardClaimWalkFacet.sol";
import {RewardSweepWalkFacet} from "../src/facets/RewardSweepWalkFacet.sol";
import {RewardForfeitWalkFacet} from "../src/facets/RewardForfeitWalkFacet.sol";
import {RewardStagingFacet} from "../src/facets/RewardStagingFacet.sol";
import {RewardStagingSettleFacet} from "../src/facets/RewardStagingSettleFacet.sol";
import {RewardStagingDomainFacet} from "../src/facets/RewardStagingDomainFacet.sol";
import {RewardClosureFacet} from "../src/facets/RewardClosureFacet.sol";
import {RewardCompensationDispatchFacet} from "../src/facets/RewardCompensationDispatchFacet.sol";
import {RewardCustodyFacet} from "../src/facets/RewardCustodyFacet.sol";
import {RewardEpochFacet} from "../src/facets/RewardEpochFacet.sol";
import {RewardEpochViewFacet} from "../src/facets/RewardEpochViewFacet.sol";
import {RewardIngressFacet} from "../src/facets/RewardIngressFacet.sol";
import {RewardReconciliationFacet} from "../src/facets/RewardReconciliationFacet.sol";
import {RewardRemittanceFacet} from "../src/facets/RewardRemittanceFacet.sol";
import {RewardRemittanceLensFacet} from "../src/facets/RewardRemittanceLensFacet.sol";
import {RewardRemitDestinationFacet} from "../src/facets/RewardRemitDestinationFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {VPFIToken} from "../src/token/VPFIToken.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";

import {HelperTest} from "./HelperTest.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {MeshBusMessenger} from "./mocks/MeshBusMessenger.sol";
import {RewardBroadcastV2} from "../src/interfaces/IRewardMessenger.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {CcipGas} from "../script/lib/CcipGas.sol";

/**
 * @title  MeshThreeChainE2ETest
 * @notice #1222 M3 B4-b — the three-chain mesh END-TO-END suite: one
 *         canonical (Base) diamond and two mirror diamonds, wired to each
 *         other through a queueing messenger, driven around the full recycled
 *         funding cycle with no synthesised state on either side.
 *
 * @dev    **What this suite exists to reach that no other mesh test can.**
 *         Every pre-B4 mesh test runs against ONE diamond playing Base while
 *         `MockRewardMessenger.deliverChainReport*` synthesises the mirror's
 *         side from test-supplied arguments. Base's books are therefore
 *         checked against numbers the test invented, never against a mirror's
 *         real bucket, reservation ledger or retirement counters. Here every
 *         figure Base ingests was produced by a real mirror diamond executing
 *         real facet code, and every figure a mirror applies came out of
 *         Base's real finalization — so the two models can be compared, which
 *         is the whole point of B3's identity and the governor §7 clauses.
 *
 *         The cycle each test drives (design records
 *         `Vpfi1222B3SourceScopedNettingDesign.md` §2 and
 *         `Vpfi1222B2dDeliveredBackingDesign.md` §2e):
 *
 *           mirror `closeDay` → real 8-word send → bus queue → Base ingress
 *           → `finalizeDay` (armed mesh funding resolution instructs
 *           mirror-local funding) → `broadcastGlobal` → per-destination
 *           delivery → mirror reserves its instructed commit → mirror retires
 *           it → next `closeDay` carries the retirement cumulatives → Base
 *           closes the reservation and restores availability.
 *
 *         **Scope boundary.** The bus is a transparent transport: it composes
 *         and queues, it does not encode. Payload framing, generation
 *         fallbacks and fee accounting are `CrossChainRewardPlumbingTest`'s
 *         subject; the accounting across real diamonds is this one's.
 */
contract MeshThreeChainE2ETest is Test {
    // ─── Mesh topology ─────────────────────────────────────────────────────

    uint256 internal constant BASE = 8453;
    uint256 internal constant ARB = 42161;
    uint256 internal constant OP = 10;

    MeshBusMessenger internal bus;

    mapping(uint256 => address) internal diamondOf;
    address internal baseD;
    address internal arbD;
    address internal opD;

    /// @notice Mirror-side VPFI, one token per mirror — a mirror pays claims
    ///         from its own delivered balance.
    mapping(uint256 => VPFIToken) internal vpfiOf;

    /// @dev Seed sizes. The bucket is what a mirror can self-fund from; the
    ///      per-day absorption feed is what sizes the armed day's coupled
    ///      target (`Ā`) — B4-a's hard-won lesson is that seeding the bucket
    ///      WITHOUT the absorption feed leaves `Ā = 0`, nothing is ever
    ///      instructed, and every ledger assertion passes vacuously.
    uint256 internal constant BUCKET_SEED = 500_000 ether;
    /// @dev Per-chain daily absorption, deliberately DIFFERENT per mirror.
    ///      Identical feeds left the per-`(day, chain)` attribution ledger
    ///      unverifiable: swapping ARB's and OP's `recycledForDay18` preserved
    ///      every asserted value and the aggregate `Ā` (Codex #1439 r4). That
    ///      ledger is the headroom baseline later reports are clamped against,
    ///      so it needs its own discriminating assertion.
    uint256 internal constant ABSORB_ARB = 700 ether;
    uint256 internal constant ABSORB_OP = 900 ether;

    address internal alice;

    // ─── Setup ─────────────────────────────────────────────────────────────

    function setUp() public {
        alice = makeAddr("alice");
        bus = new MeshBusMessenger();

        // Facets are stateless code — one deployment serves all three
        // diamonds, exactly as one facet address serves every caller on a
        // live chain.
        HelperTest helper = new HelperTest();
        IDiamondCut.FacetCut[] memory cuts = _buildCuts(helper);

        baseD = _deployChain(BASE, cuts);
        arbD = _deployChain(ARB, cuts);
        opD = _deployChain(OP, cuts);

        _wireBase();
        _wireMirror(ARB);
        _wireMirror(OP);

        bus.enroll(BASE, baseD, true);
        bus.enroll(ARB, arbD, false);
        bus.enroll(OP, opD, false);
        uint256[] memory dests = new uint256[](2);
        dests[0] = ARB;
        dests[1] = OP;
        bus.setBroadcastDestinations(dests);
    }

    function _buildCuts(HelperTest helper)
        private
        returns (IDiamondCut.FacetCut[] memory cuts)
    {
        cuts = new IDiamondCut.FacetCut[](29);
        cuts[0] = _cut(
            ArtifactDeploy.deploy(type(AccessControlFacet).name),
            helper.getAccessControlFacetSelectors()
        );
        cuts[1] =
            _cut(ArtifactDeploy.deploy(type(AdminFacet).name), helper.getAdminFacetSelectors());
        cuts[2] = _cut(
            ArtifactDeploy.deploy(type(VPFITokenFacet).name), helper.getVPFITokenFacetSelectors()
        );
        cuts[3] = _cut(
            ArtifactDeploy.deploy(type(InteractionRewardsFacet).name),
            helper.getInteractionRewardsFacetSelectors()
        );
        cuts[4] = _cut(
            ArtifactDeploy.deploy(type(InteractionRewardsLensFacet).name),
            helper.getInteractionRewardsLensFacetSelectors()
        );
        cuts[5] = _cut(
            ArtifactDeploy.deploy(type(RewardClaimFacet).name),
            helper.getRewardClaimFacetSelectors()
        );
        // #1434 — claim-horizon sweep on its own facet (EIP-170).
        cuts[10] = _cut(
            ArtifactDeploy.deploy(type(RewardHorizonSweepFacet).name),
            helper.getRewardHorizonSweepFacetSelectors()
        );
        cuts[6] = _cut(
            ArtifactDeploy.deploy(type(RewardReporterFacet).name),
            helper.getRewardReporterFacetSelectors()
        );
        cuts[7] = _cut(
            ArtifactDeploy.deploy(type(RewardAggregatorFacet).name),
            helper.getRewardAggregatorFacetSelectors()
        );
        // #1569 — the broadcast cluster is its own facet now; this harness
        // builds its own cut list, so it has to carry it too.
        cuts[11] = _cut(
            ArtifactDeploy.deploy(type(RewardBroadcastFacet).name),
            helper.getRewardBroadcastFacetSelectors()
        );
        cuts[8] = _cut(
            address(new TestMutatorFacet()),
            helper.getTestMutatorFacetSelectors()
        );
        // #1442 (Codex #1454 r1) — cut in for `getChainDayCommitments`. The
        // force-finalize test claimed the day-4 remit-ineligibility SURVIVES
        // the day-5 heal, but asserted only the numerator and the finalized
        // bit — neither of which moves if a regression silently re-admits the
        // chain. Pinning the post-heal flag needs to read it.
        cuts[9] = _cut(
            ArtifactDeploy.deploy(type(RewardCommitmentFacet).name),
            helper.getRewardCommitmentFacetSelectors()
        );
        // The REST OF THE REWARD FAMILY, carried whole rather than facet by
        // facet. The reward facets reach each other by self-call — #2308
        // hosted the claim, sweep and forfeit walks and the staging settle on
        // facets of their own (EIP-170), and the claim walk reads the epoch
        // view — so a Diamond holding a caller without its host reverts
        // `FunctionDoesNotExist` mid-claim. That is how this suite was found
        // failing, one missing host at a time. Carrying every reward-family
        // facet `HelperTest` exposes (the set the shared `SetupTest` Diamond
        // already routes together) ends the class rather than the instance;
        // routing a selector changes no behaviour, which still follows storage.
        cuts[12] = _cut(
            ArtifactDeploy.deploy(type(RewardClaimWalkFacet).name),
            helper.getRewardClaimWalkFacetSelectors()
        );
        cuts[13] = _cut(
            ArtifactDeploy.deploy(type(RewardSweepWalkFacet).name),
            helper.getRewardSweepWalkFacetSelectors()
        );
        cuts[14] = _cut(
            ArtifactDeploy.deploy(type(RewardForfeitWalkFacet).name),
            helper.getRewardForfeitWalkFacetSelectors()
        );
        cuts[15] = _cut(
            ArtifactDeploy.deploy(type(RewardStagingFacet).name),
            helper.getRewardStagingFacetSelectors()
        );
        cuts[16] = _cut(
            ArtifactDeploy.deploy(type(RewardStagingSettleFacet).name),
            helper.getRewardStagingSettleFacetSelectors()
        );
        cuts[17] = _cut(
            ArtifactDeploy.deploy(type(RewardCompensationDispatchFacet).name),
            helper.getRewardCompensationDispatchFacetSelectors()
        );
        cuts[18] = _cut(
            ArtifactDeploy.deploy(type(RewardCustodyFacet).name),
            helper.getRewardCustodyFacetSelectors()
        );
        cuts[19] = _cut(
            ArtifactDeploy.deploy(type(RewardEpochFacet).name),
            helper.getRewardEpochFacetSelectors()
        );
        cuts[20] = _cut(
            ArtifactDeploy.deploy(type(RewardEpochViewFacet).name),
            helper.getRewardEpochViewFacetSelectors()
        );
        cuts[21] = _cut(
            ArtifactDeploy.deploy(type(RewardIngressFacet).name),
            helper.getRewardIngressFacetSelectors()
        );
        cuts[22] = _cut(
            ArtifactDeploy.deploy(type(RewardReconciliationFacet).name),
            helper.getRewardReconciliationFacetSelectors()
        );
        cuts[23] = _cut(
            ArtifactDeploy.deploy(type(RewardRemittanceFacet).name),
            helper.getRewardRemittanceFacetSelectors()
        );
        cuts[24] = _cut(
            ArtifactDeploy.deploy(type(RewardRemittanceLensFacet).name),
            helper.getRewardRemittanceLensFacetSelectors()
        );
        // 3b-ii-A2-ii / 3b-ii-B — the claim walk reaches the legacy slice's hosted
        // gate on the domain facet by self-call, and the closure proof reads the
        // same Diamond: carried here for the same reason as the hosts above.
        cuts[25] = _cut(
            ArtifactDeploy.deploy(type(RewardStagingDomainFacet).name),
            helper.getRewardStagingDomainFacetSelectors()
        );
        cuts[26] = _cut(
            ArtifactDeploy.deploy(type(RewardClosureFacet).name),
            helper.getRewardClosureFacetSelectors()
        );
        // #2963 — `setExpectedSourceChainIds` self-calls this facet's hook.
        cuts[27] = _cut(
            ArtifactDeploy.deploy(type(RewardRemitDestinationFacet).name),
            helper.getRewardRemitDestinationFacetSelectors()
        );
        // #3379 B2 — the claim reads the payee's protected mode through this
        // facet's host (`isProtectionOn`), self-called by every delivery.
        cuts[28] = _cut(
            ArtifactDeploy.deploy(type(ProtectedAccountFacet).name),
            helper.getProtectedAccountFacetSelectors()
        );
    }

    function _cut(address facet, bytes4[] memory selectors)
        private
        pure
        returns (IDiamondCut.FacetCut memory)
    {
        return IDiamondCut.FacetCut({
            facetAddress: facet,
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: selectors
        });
    }

    /// @dev Stand up one chain's diamond and its local VPFI. `vm.chainId` is
    ///      pinned for the whole deployment because several initializers read
    ///      `block.chainid` into storage.
    function _deployChain(uint256 chainId, IDiamondCut.FacetCut[] memory cuts)
        private
        returns (address d)
    {
        vm.chainId(chainId);
        d = address(new VaipakamDiamond(address(this), ArtifactDeploy.deploy(type(DiamondCutFacet).name)));
        cuts = LibTestSplit3902Cut.withRewardStagingView(cuts); // #3902 split
        IDiamondCut(d).diamondCut(cuts, address(0), "");

        AccessControlFacet(d).initializeAccessControl();
        // Opened as a test network opens, without the launch gate, which these
        // hand-built Diamonds don't have and this suite is not about.
        vm.chainId(84_532);
        AdminFacet(d).unpause();
        vm.chainId(chainId);

        VPFIToken impl = new VPFIToken();
        VPFIToken token = VPFIToken(
            address(
                ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(impl), abi.encodeCall(
                        VPFIToken.initialize,
                        (address(this), address(this), address(this))
                    )))))
            )
        );
        vpfiOf[chainId] = token;
        VPFITokenFacet(d).setCanonicalVPFIChain(chainId == BASE);
        VPFITokenFacet(d).setVPFIToken(address(token));

        // Same launch instant on every chain, so day `d` means the same
        // interval mesh-wide — the assumption the whole day-close protocol
        // rests on.
        InteractionRewardsFacet(d).setInteractionLaunchTimestamp(block.timestamp);

        diamondOf[chainId] = d;
    }

    function _wireBase() private {
        vm.chainId(BASE);
        RewardReporterFacet(baseD).setBaseChainId(uint32(BASE));
        RewardReporterFacet(baseD).setIsCanonicalRewardChain(true);
        RewardReporterFacet(baseD).setRewardMessenger(address(bus));

        uint32[] memory expected = new uint32[](3);
        expected[0] = uint32(BASE);
        expected[1] = uint32(ARB);
        expected[2] = uint32(OP);
        RewardAggregatorFacet(baseD).setExpectedSourceChainIds(expected);
    }

    function _wireMirror(uint256 chainId) private {
        address d = diamondOf[chainId];
        vm.chainId(chainId);
        RewardReporterFacet(d).setBaseChainId(uint32(BASE));
        RewardReporterFacet(d).setRewardMessenger(address(bus));
        // #1632 r1 — the era ground truth (the bus stamps `baseDeployment`
        // from the base diamond, mirroring the production messenger).
        RewardReporterFacet(d).setBaseRewardDeployment(baseD);
    }

    // ─── Cycle drivers ─────────────────────────────────────────────────────

    function _commit(uint256 chainId)
        private
        view
        returns (RewardCommitmentFacet)
    {
        return RewardCommitmentFacet(diamondOf[chainId]);
    }

    function _agg() private view returns (RewardAggregatorFacet) {
        return RewardAggregatorFacet(baseD);
    }

    /// #1569 — broadcast moved to its own facet for EIP-170 headroom.
    /// Same Diamond, same selectors; only the cast type changed.
    function _bcast() private view returns (RewardBroadcastFacet) {
        return RewardBroadcastFacet(baseD);
    }

    function _mut(uint256 chainId) private view returns (TestMutatorFacet) {
        return TestMutatorFacet(diamondOf[chainId]);
    }

    /// @dev Advance the clock so `day` is strictly past and therefore
    ///      closable everywhere (all three chains share a launch instant).
    function _warpPast(uint256 day) private {
        vm.warp(vm.getBlockTimestamp() + day * 1 days + 1);
    }

    /// @dev Give `chainId` a real recycle bucket and a real per-day
    ///      absorption feed for the trailing `Ā` window. Written through the
    ///      mutator because the upstream absorption channels (M1 tariff, fee
    ///      routing) are not this suite's subject — but the values then live
    ///      in that diamond's OWN storage and are read back by its OWN
    ///      `closeDay`, so what Base ingests is still that chain's real book.
    function _seedRecycled(uint256 chainId, uint256 throughDay) private {
        uint256 perDay = _absorbFor(chainId);
        _mut(chainId).setRecycleBucketAbsorbedRaw(BUCKET_SEED);
        for (uint256 d = 1; d <= throughDay; ++d) {
            _mut(chainId).setRecycledCreditedByDayRaw(d, perDay);
        }
    }

    /// @dev #1442 — as `_seedRecycled`, but with an explicit bucket so a
    ///      mirror can be given real absorption it cannot fully self-fund.
    ///      The two are COUPLED and that is the whole difficulty of this
    ///      fixture: a chain's reported cumulative is the absorption the
    ///      bucket was seeded with (its lifetime credited counter), and Base clamps its day attribution to
    ///      `min(forDay, reported - attributed)` — so lowering the bucket to
    ///      create a shortfall also shrinks that chain's contribution to `Ā`,
    ///      which shrinks the very target the shortfall is measured against.
    ///      Seeding the per-day feed high while the bucket stays low is what
    ///      keeps a genuine gap between target and availability.
    function _seedRecycledWithBucket(
        uint256 chainId,
        uint256 throughDay,
        uint256 bucket
    ) private {
        uint256 perDay = _absorbFor(chainId);
        _mut(chainId).setRecycleBucketAbsorbedRaw(bucket);
        for (uint256 d = 1; d <= throughDay; ++d) {
            _mut(chainId).setRecycledCreditedByDayRaw(d, perDay);
        }
    }

    function _absorbFor(uint256 chainId) private pure returns (uint256) {
        return chainId == ARB ? ABSORB_ARB : ABSORB_OP;
    }

    /// @dev Every mirror learns `D*` only in-band, from the first broadcast
    ///      applied after Base arms. If that field were dropped anywhere in
    ///      the chain — V2 assembly, bus composition, mirror ingress — Base
    ///      would still finalize as armed and each mirror would still reserve
    ///      the nonzero `recycleConsume`, so every reservation and decay
    ///      assertion would pass while the mirror was never actually armed
    ///      (Codex #1439 r4). Any conclusion about ARMED-day behaviour has to
    ///      pin this first.
    function _assertMirrorsArmedFrom(uint256 day) private view {
        (uint256 arbArmed,,,) =
            RewardAggregatorFacet(arbD).getGovernorCommitState();
        (uint256 opArmed,,,) =
            RewardAggregatorFacet(opD).getGovernorCommitState();
        assertEq(arbArmed, day, "ARB learned the arming day from the broadcast");
        assertEq(opArmed, day, "OP learned the arming day from the broadcast");
    }

    /// @dev Every chain closes `dayId` for real. Base writes locally; the two
    ///      mirrors send through the bus, which queues.
    function _allChainsCloseDay(uint256 dayId) private {
        vm.chainId(ARB);
        RewardReporterFacet(arbD).closeDay(dayId);
        vm.chainId(OP);
        RewardReporterFacet(opD).closeDay(dayId);
        vm.chainId(BASE);
        RewardReporterFacet(baseD).closeDay(dayId);
    }

    /// @dev Queued reports the test has deliberately DROPPED. Membership is
    ///      permanent: a dropped message models one the lane lost, so no
    ///      later delivery sweep may quietly pick it up — without this the
    ///      self-heal test would deliver the "lost" report on its next sweep
    ///      and prove nothing (the end state is identical either way, because
    ///      the later report's cumulative subsumes it).
    mapping(uint256 => bool) internal droppedReport;

    /// @dev Deliver every queued report that is neither delivered nor
    ///      deliberately dropped.
    function _deliverPendingReports() private {
        vm.chainId(BASE);
        uint256 n = bus.reportCount();
        for (uint256 i; i < n; ++i) {
            if (bus.reportDeliveries(i) == 0 && !droppedReport[i]) {
                bus.deliverReport(i);
            }
        }
    }

    function _finalize(uint256 dayId) private {
        vm.chainId(BASE);
        _agg().finalizeDay(dayId);
    }

    function _broadcast(uint256 dayId) private {
        vm.chainId(BASE);
        _bcast().broadcastGlobal(dayId);
    }

    /// @dev Deliver one queued broadcast to its own destination, with the
    ///      chain id the destination will observe. This is the step a
    ///      contract cannot take for itself — only the test owns `vm.chainId`
    ///      — and it is why the bus queues instead of relaying.
    function _deliverBroadcastAt(uint256 i) private {
        vm.chainId(bus.broadcastAt(i).destChainId);
        bus.deliverBroadcast(i);
    }

    function _deliverBroadcastFor(uint256 dayId, uint256 destChainId) private {
        _deliverBroadcastAt(bus.findBroadcast(dayId, destChainId));
    }

    /// @dev Arm the mesh from `dayId` on Base — the D* cutover switch.
    function _arm(uint256 dayId) private {
        _mut(BASE).setGovernorCommitArmedFromDayRaw(dayId);
    }

    /// @dev Seed a day's LOCAL interest on `chainId` so its report carries a
    ///      real denominator contribution.
    ///
    ///      `setDailyLenderInterest` is a SINGLE-CHAIN helper: it also
    ///      pre-stamps `knownGlobal*`, which on a mirror is exactly the value
    ///      Base's broadcast is supposed to deliver. Leaving it stamped would
    ///      hide the broadcast's job — and the real ingress rejects the packet
    ///      outright (`KnownGlobalAlreadySet`) rather than overwrite a
    ///      consensus figure it did not agree with. So a mirror's copy is
    ///      cleared here and only Base keeps its own locally-computed pair.
    function _seedInterest(
        uint256 chainId,
        uint256 dayId,
        address who,
        uint256 lenderTotal,
        uint256 borrowerTotal
    ) private {
        _mut(chainId).setDailyLenderInterest(dayId, who, lenderTotal, lenderTotal);
        _mut(chainId).setDailyBorrowerInterest(
            dayId, who, borrowerTotal, borrowerTotal
        );
        // Clear AFTER both sides: each single-chain seeder stamps
        // `knownGlobalSet`, and on a mirror that pair must arrive from
        // Base's broadcast (see the note on the caller).
        if (chainId != BASE) {
            _mut(chainId).setKnownGlobalDailyInterest(dayId, 0, 0, false);
        }
    }

    /// @dev Seed `dayId` on all three chains with DELIBERATELY UNEQUAL
    ///      interest. The asymmetry is load-bearing, not decoration: a mirror's
    ///      instructed slice is sized from its share of the day's global
    ///      denominator, so equal seeds would give ARB and OP identical
    ///      figures — and a fan-out that cross-wired the two destinations
    ///      would then satisfy every per-chain assertion in this suite. With
    ///      ARB at twice OP, a mis-routed packet is detectable.
    /// @dev #1442 — seed the two MIRRORS only, leaving Base with zero
    ///      interest for the day. Base then earns no slice of its own, so
    ///      its global `outstandingCommitRecycled` is composed ENTIRELY of
    ///      top-ups it funded for other chains — which is what makes the
    ///      canonical-funded remainder separately assertable. Base still
    ///      needs a BUCKET (availability to fund from); that is independent
    ///      of having demand.
    function _seedMirrorInterestOnly(uint256 dayId) private {
        _seedInterest(ARB, dayId, alice, 2e18, 3e18);
        _seedInterest(OP, dayId, alice, 1e18, 5e18);
        _seedInterest(BASE, dayId, alice, 0, 0);
    }

    function _seedAllInterest(uint256 dayId) private {
        // FOUR pairwise-distinct totals across two chains and two sides. The
        // asymmetry is load-bearing twice over: unequal per-chain figures make
        // a cross-wired fan-out detectable, and unequal per-SIDE figures make
        // a dropped or cross-wired BORROWER leg detectable. Seeding the lender
        // side alone left every borrower report and every borrower funding
        // field at zero, so half the two-sided path was untested and any
        // regression in it passed the whole suite (Codex #1439 r3).
        _seedInterest(ARB, dayId, alice, 2e18, 3e18);
        _seedInterest(OP, dayId, alice, 1e18, 5e18);
        _seedInterest(BASE, dayId, alice, 1e18, 7e18);
    }

    /// @dev One complete mesh cycle for `dayId`: every chain closes the day
    ///      → reports reach Base → Base finalizes → Base broadcasts → each
    ///      mirror applies its own packet.
    ///
    ///      The SAME sequence regardless of arming — armedness is a property
    ///      of whether `_arm` has been called for a day at or below `dayId`,
    ///      not of the cycle. On an armed day the finalize step additionally
    ///      runs the mesh funding resolution and the packets carry a nonzero
    ///      `recycleConsume`; on an unarmed day they carry zero and nothing
    ///      is reserved.
    function _runDayCycle(uint256 dayId) private {
        _allChainsCloseDay(dayId);
        _deliverPendingReports();
        _finalize(dayId);
        _broadcast(dayId);
        _deliverBroadcastFor(dayId, ARB);
        _deliverBroadcastFor(dayId, OP);
    }

    // ─── Receive gas (CcipGas budget) ──────────────────────────────────────

    /// @dev Make `data`'s call to `target` from `caller` with exactly `gas`,
    ///      as CCIP gives a receiver exactly its message's limit. Run from a
    ///      test marked `isolate`, so the call is its own transaction and
    ///      pays cold storage as a live delivery does.
    function _capped(address caller, address target, bytes memory data, uint256 gas)
        private
        returns (bool ok)
    {
        vm.prank(caller);
        (ok,) = target.call{gas: gas}(data);
    }

    /**
     * @notice The two receives every reward day makes, on real Diamonds, fit
     *         the Diamond's share of the deployed CCIP limit with room to
     *         spare: each mirror's report on Base, and Base's armed-day
     *         broadcast on each mirror (the heaviest receive, the one that
     *         ran out of gas on the testnet mirrors under 400,000). The bus
     *         composes the packet inside the measured call, so the figure
     *         errs high. The first delivery under a quarter of the budget
     *         must fail, which shows the cap really binds here.
     */
    /// forge-config: default.isolate = true
    function test_ReceiveGas_ReportAndBroadcastFitTheBudget() public {
        uint256 gas = CcipGas.diamondTestGas();
        _seedRecycled(ARB, 8);
        _seedRecycled(OP, 8);
        _seedAllInterest(5);
        _arm(5);
        _warpPast(6);
        _allChainsCloseDay(5);

        vm.chainId(BASE);
        uint256 n = bus.reportCount();
        assertEq(n, 2, "fixture: one report per mirror");
        assertFalse(
            _capped(address(this), address(bus), abi.encodeCall(MeshBusMessenger.deliverReport, (0)), gas / 4),
            "fixture: a quarter of the budget is too little"
        );
        for (uint256 i; i < n; ++i) {
            assertTrue(
                _capped(address(this), address(bus), abi.encodeCall(MeshBusMessenger.deliverReport, (i)), gas),
                "a mirror's report fits Base's receive budget"
            );
        }

        _finalize(5);
        _broadcast(5);
        for (uint256 k; k < 2; ++k) {
            uint256 i = bus.findBroadcast(5, k == 0 ? ARB : OP);
            vm.chainId(bus.broadcastAt(i).destChainId);
            assertTrue(
                _capped(address(this), address(bus), abi.encodeCall(MeshBusMessenger.deliverBroadcast, (i)), gas),
                "Base's broadcast fits the mirror's receive budget"
            );
        }
        // The deliveries landed, not just returned.
        _assertMirrorsArmedFrom(5);
    }

    // ─── Tests ─────────────────────────────────────────────────────────────

    /**
     * @notice The full cycle across three real diamonds: each mirror's own
     *         report drives Base's finalization, and Base's per-destination
     *         instruction lands back on that same mirror as a real
     *         reservation in its own books.
     *
     *         The load-bearing assertion is the LAST one: Base's
     *         `chainConsumedRecycled[c]` (what it instructed) equals the
     *         mirror's own `outstandingCommitRecycled` (what the mirror
     *         reserved). Those are two independent diamonds' storage slots
     *         reached by two different code paths; a single-diamond mesh test
     *         can only ever assert one of them.
     */
    function test_E2E_InstructionMatchesMirrorReservationOnBothMirrors() public {
        _seedRecycled(ARB, 8);
        _seedRecycled(OP, 8);
        _seedAllInterest(5);
        _arm(5);
        _warpPast(6);

        _runDayCycle(5);

        // Base instructed BOTH mirrors — a fan-out that reached only one
        // destination would leave the other's ledger at zero.
        (, uint256 arbInstructed,,) = _agg().getChainRecycledLedger(uint32(ARB));
        (, uint256 opInstructed,,) = _agg().getChainRecycledLedger(uint32(OP));
        assertGt(arbInstructed, 0, "ARB instructed to self-fund");
        assertGt(opInstructed, 0, "OP instructed to self-fund");
        // The two instructions must actually DIFFER, or every per-chain
        // assertion below would survive a fan-out that swapped the two
        // destinations. ARB was seeded at twice OP's interest precisely so
        // this discriminates.
        assertTrue(
            arbInstructed != opInstructed,
            "the two destinations carry distinguishable figures"
        );

        // Bind each instruction to ITS OWN source report. Distinguishable
        // instructions alone do not prove correct attribution: a delivery
        // that swapped the two chains' interest totals while keeping their
        // source ids would still produce two unequal instructions, and each
        // mirror would still reserve exactly what Base computed under the
        // corrupted key (Codex #1439 r2). Asserting the ingested numerators
        // is what detects cross-attributed demand.
        (uint256 arbLender, uint256 arbBorrower) =
            _agg().getChainReport(5, uint32(ARB));
        (uint256 opLender, uint256 opBorrower) =
            _agg().getChainReport(5, uint32(OP));
        assertEq(arbLender, 2e18, "Base ingested ARB's own lender total");
        assertEq(opLender, 1e18, "Base ingested OP's own lender total");
        assertEq(arbBorrower, 3e18, "Base ingested ARB's own borrower total");
        assertEq(opBorrower, 5e18, "Base ingested OP's own borrower total");

        // The BORROWER half of the funding actually reaches each mirror. A
        // regression dropping or cross-wiring the borrower leg leaves these
        // at zero (or swapped) while every lender-side figure stays correct.
        RewardBroadcastV2 memory arbPacket =
            bus.broadcastAt(bus.findBroadcast(5, ARB));
        RewardBroadcastV2 memory opPacket =
            bus.broadcastAt(bus.findBroadcast(5, OP));
        assertGt(arbPacket.freshBorrowerHalf, 0, "ARB funded on the borrower side");
        assertGt(opPacket.freshBorrowerHalf, 0, "OP funded on the borrower side");
        assertGt(
            arbPacket.recycledBorrowerHalfEquiv,
            0,
            "ARB's borrower leg carries recycled funding"
        );
        assertGt(
            opPacket.recycledBorrowerHalfEquiv,
            0,
            "OP's borrower leg carries recycled funding"
        );

        // Each mirror STORED exactly the packet it was sent, field for field.
        // Positivity alone would not notice a lender-derived value copied
        // into a borrower slot at ingest (Codex #1439 r4) — and here the
        // fresh halves are equal by construction, so only an
        // packet-vs-stamp comparison can catch that class.
        _assertStampMatchesPacket(ARB, 5, arbPacket);
        _assertStampMatchesPacket(OP, 5, opPacket);

        // The finalized consensus pair: Base's own contribution is IN the
        // denominator (2+1+1 lender, 3+5+7 borrower), and both mirrors hold
        // that identical pair after delivery. Without this, Base omitting its
        // own contribution or the broadcast swapping the two sides leaves
        // funding nonzero and every reservation equality intact.
        (bool finalized, uint256 gL, uint256 gB) = _agg().getDailyGlobalInterest(5);
        assertTrue(finalized, "day 5 finalized");
        assertEq(gL, 4e18, "global lender denominator = 2 + 1 + 1");
        assertEq(gB, 15e18, "global borrower denominator = 3 + 5 + 7");
        _assertMirrorKnowsGlobals(ARB, 5, gL, gB);
        _assertMirrorKnowsGlobals(OP, 5, gL, gB);

        // The cap family produced by REAL finalization — mode and both
        // per-side ceilings — reaches each mirror intact. Existing ingress
        // coverage starts from a test-constructed packet, so a regression in
        // Base's V2 assembly that zeroed or swapped the real ceilings would
        // not be caught there.
        (uint256 baseCapL, uint256 baseCapB) = _agg().getDayUserSideCaps(5);
        assertEq(arbPacket.capMode, 1, "armed day broadcasts ShareOfPool");
        assertEq(arbPacket.capPayloadLender, baseCapL, "ARB packet lender cap");
        assertEq(arbPacket.capPayloadBorrower, baseCapB, "ARB packet borrower cap");
        _assertMirrorCaps(ARB, 5, baseCapL, baseCapB);
        _assertMirrorCaps(OP, 5, baseCapL, baseCapB);

        // Per-`(day, chain)` recycle attribution — the headroom baseline
        // later reports are clamped against. Distinct per-chain feeds make a
        // swap detectable.
        (uint256 arbCredit, bool arbAccepted) =
            _agg().getChainDailyRecycledCredit(5, uint32(ARB));
        (uint256 opCredit, bool opAccepted) =
            _agg().getChainDailyRecycledCredit(5, uint32(OP));
        assertTrue(arbAccepted && opAccepted, "both day-5 credits accepted");
        assertEq(arbCredit, ABSORB_ARB, "ARB's own daily credit attributed");
        assertEq(opCredit, ABSORB_OP, "OP's own daily credit attributed");
        // ...and the INSTRUCTIONS themselves follow each chain's own
        // numerators. Storing the reports under the right source ids does not
        // bind the funding CALCULATION: if `resolveAndStampDayFunding` read
        // OP's demand while building ARB's work item, every attribution
        // assertion above still passes, the two instructions stay unequal,
        // and each mirror faithfully reserves the wrong figure recorded for
        // it (Codex #1439 r5). Pinning both magnitudes is what closes that.
        //
        // ARB carries the larger lender share (2/4 vs 1/4) and the smaller
        // borrower share (3/15 vs 5/15); netted against the day's halves that
        // resolves to ~76 vs ~63.33. A cross-read swaps them, so both
        // assertions fail. Re-derive these two figures if the emission
        // schedule or the seeded demand changes.
        assertApproxEqAbs(
            arbInstructed, 76 ether, 1e12, "ARB's instruction follows ARB's demand"
        );
        assertApproxEqAbs(
            opInstructed, 63.3333e18, 1e15, "OP's instruction follows OP's demand"
        );
        assertGt(
            arbInstructed,
            opInstructed,
            "and their ORDERING follows demand, so a swap inverts it"
        );
        // NOTE on what these halves can and cannot discriminate — worth
        // recording, because the obvious assertion is the wrong one. The
        // fresh halves are a GLOBAL schedule floor (identical for every
        // destination AND both sides), and the recycled halves are
        // GLOBAL-EQUIVALENT figures, so neither varies per chain: here all
        // four fresh halves are 10082.19 and all four recycled halves are
        // ~95, differing only by rounding dust. Per-chain differentiation
        // lives in `recycleConsume` — the local funding instruction —
        // asserted above as `arbInstructed != opInstructed`. A cross-wired
        // BORROWER leg is therefore caught by the demand-attribution
        // assertions, not by comparing these halves.

        // Base's reservation ledger for each chain opens at the full
        // instruction (nothing retired yet).
        assertEq(
            _agg().getChainOutstandingRecycledCommit(uint32(ARB)),
            arbInstructed,
            "Base reserves ARB's whole instruction"
        );
        assertEq(
            _agg().getChainOutstandingRecycledCommit(uint32(OP)),
            opInstructed,
            "Base reserves OP's whole instruction"
        );

        // ...and each MIRROR's own books hold exactly what Base instructed
        // for it — the two-diamond agreement no single-diamond test reaches.
        assertEq(
            _localOutstanding(ARB),
            arbInstructed,
            "ARB reserved exactly what Base instructed IT"
        );
        assertEq(
            _localOutstanding(OP),
            opInstructed,
            "OP reserved exactly what Base instructed IT"
        );
    }

    /**
     * @notice Governor §7 #6, MIRROR side — a DUPLICATE broadcast delivery is
     *         a no-op.
     *
     * @dev    B4-a established the Base-side half and, in doing so, corrected
     *         the premise this test was originally written against: on Base a
     *         duplicate REPORT reverts (`ChainDayAlreadyReported`), so the
     *         "duplicate is a no-op" clause can only be about the mirror end
     *         of the wire. CCIP can legitimately re-execute a message, so the
     *         hazard is real: a second application of the same packet must not
     *         reserve the commitment twice, or the mirror would encumber
     *         double what Base instructed and under-report availability
     *         forever.
     */
    /**
     * @notice #1442 — the CANONICAL TOP-UP pass, which no test reached.
     *
     *         Every existing case seeds both mirrors far above their targets,
     *         so `availBase` is zero, `topUpPool` is zero, and the two-pass
     *         funding's SECOND pass sits at zero in the whole suite. A
     *         regression disabling Base-funded top-ups, or booking their
     *         reservation against the wrong ledger, would pass a suite that
     *         calls itself a three-chain mesh e2e — while underfunding any
     *         live mirror whose own bucket is short.
     *
     *         Pins the two passes SEPARATELY, which asserting only the total
     *         cannot do: `LibMeshFunding._stampOne` splits each chain's capped
     *         commit by FUNDING SOURCE — the locally-funded share books into
     *         `chainConsumedRecycled[c]` and rides the wire as
     *         `recycleConsume`, while Base's top-up books into the GLOBAL
     *         `outstandingCommitRecycled`. Never both.
     */
    function test_E2E_CanonicalTopUpFundsAMirrorShortfall() public {
        // ARB gets real absorption it CANNOT self-fund; OP is comfortable.
        // Base is seeded with a BUCKET but NO interest, so it earns no slice
        // of its own — its global reservation is then composed entirely of
        // top-ups, which is what makes the canonical-funded remainder
        // separately assertable. No existing test seeds Base's bucket at all,
        // which is exactly why the second pass never ran.
        _seedRecycledWithBucket(ARB, 8, 100 ether);
        _seedRecycled(OP, 8);
        _seedRecycled(BASE, 8);
        _seedMirrorInterestOnly(5);
        _arm(5);
        _warpPast(6);

        _runDayCycle(5);

        LibVaipakam.ChainDayFunding memory arb =
            _agg().getChainDayRecycledFunding(5, uint32(ARB));
        LibVaipakam.ChainDayFunding memory op =
            _agg().getChainDayRecycledFunding(5, uint32(OP));
        LibVaipakam.ChainDayFunding memory base =
            _agg().getChainDayRecycledFunding(5, uint32(BASE));
        (, , uint256 baseOutstanding, ) = _agg().getGovernorCommitState();
        (, uint256 arbInstructed, uint256 arbAvail, ) =
            _agg().getChainRecycledLedger(uint32(ARB));

        // ── PASS 1: the mirror funded what it could, and no more ─────────
        // Its availability is EXHAUSTED (bar rounding dust), which is what
        // makes the remainder a genuine shortfall rather than a slice Base
        // took for no reason.
        assertGt(arb.recycleConsume, 0, "ARB self-funded a real amount");
        assertApproxEqAbs(
            arbInstructed, 100 ether, 1e3, "instructed up to its bucket"
        );
        assertLt(arbAvail, 1e3, "ARB's availability is spent");

        // ── PASS 2: Base funded the remainder, against its GLOBAL ledger ──
        // Base is never a local funder in the split, so it books no
        // per-chain instruction against itself — and with zero interest it
        // has no slice of its own either. Everything here is top-up.
        assertEq(base.recycleConsume, 0, "Base books no local instruction");
        assertEq(
            base.fundedLender + base.fundedBorrower,
            0,
            "and earns no slice of its own this day"
        );
        assertGt(
            baseOutstanding,
            0,
            "#1442: the canonical top-up pass reserved against the global ledger"
        );

        // ── The two passes are DISTINCT, and tied to each other EXACTLY ──
        //
        // `recycleConsume` is the LOCALLY-funded share in the same units as
        // `fundedLender + fundedBorrower` — measured, not assumed: OP, which
        // self-funds entirely, has the two exactly equal. So a chain's top-up
        // is precisely `funded - recycleConsume`, and Base's global
        // reservation is the sum of those across chains.
        //
        // Do NOT use `lenderHalfEquiv`/`borrowerHalfEquiv` here (Codex #1454
        // r2): those are the GLOBAL-equivalent halves and are IDENTICAL for
        // every chain, so comparing them against `recycleConsume` holds
        // whether or not a top-up happened — a vacuous assertion an earlier
        // revision of this test made.
        uint256 opFunded = op.fundedLender + op.fundedBorrower;
        uint256 opTopUp =
            opFunded > op.recycleConsume ? opFunded - op.recycleConsume : 0;
        // Wei-scale bound, not bit-exact: the per-side pro-rata split floors,
        // so a fully self-funded chain lands a few wei off. Against ARB's
        // ~288 ether top-up the distinction is unambiguous.
        assertLt(opTopUp, 1e4, "OP self-funded - it received NO top-up");
        assertGt(opFunded, 0, "and its slice is real, not zero");

        uint256 arbFunded = arb.fundedLender + arb.fundedBorrower;
        assertGt(
            arbFunded, arb.recycleConsume, "ARB was funded beyond its bucket"
        );
        uint256 arbTopUp = arbFunded - arb.recycleConsume;

        // The exact tie. `baseOutstanding > 0` alone would pass on a second
        // pass that under-booked the ledger by 1 wei, or that mis-allocated
        // Base's funding to OP while leaving ARB locally-funded only. Pinning
        // it to ARB's shortfall rules out both.
        assertApproxEqAbs(
            baseOutstanding,
            arbTopUp,
            1e4,
            "#1442: Base reserved EXACTLY ARB's shortfall, and nothing else"
        );

        // ── ...and the top-up was SUFFICIENT, not merely present ─────────
        //
        // The identity above holds by construction however LITTLE is topped
        // up — both sides shrink together — so on its own it cannot catch a
        // second pass that under-funds. Found by mutating the lender-side
        // allocation to zero: the identity survived it.
        //
        // This is the one legitimate use of the global-equivalent halves:
        // they are the same figure for every chain that is FULLY funded, so
        // comparing ARB's against comfortable OP's proves Base's top-up
        // brought ARB all the way to its target rather than part-way.
        assertApproxEqAbs(
            arb.lenderHalfEquiv,
            op.lenderHalfEquiv,
            1e4,
            "the top-up made ARB WHOLE on the lender side, not merely larger"
        );
        assertApproxEqAbs(
            arb.borrowerHalfEquiv,
            op.borrowerHalfEquiv,
            1e4,
            "and on the borrower side"
        );
    }

    function test_E2E_DuplicateBroadcastToMirrorDoesNotDoubleTheReservation()
        public
    {
        _seedRecycled(ARB, 8);
        _seedRecycled(OP, 8);
        _seedAllInterest(5);
        _arm(5);
        _warpPast(6);

        _runDayCycle(5);

        uint256 reservedOnce = _localOutstanding(ARB);
        assertGt(reservedOnce, 0, "ARB reserved something to duplicate");

        // Re-deliver the IDENTICAL queued packet — byte-for-byte the message
        // the mirror already applied.
        uint256 idx = bus.findBroadcast(5, ARB);
        _deliverBroadcastAt(idx);
        assertEq(bus.broadcastDeliveries(idx), 2, "packet delivered twice");

        assertEq(
            _localOutstanding(ARB),
            reservedOnce,
            "duplicate broadcast did not re-reserve"
        );
        // The other mirror is untouched by ARB's replay.
        assertEq(
            _localOutstanding(OP),
            _instructedFor(OP),
            "OP's reservation unaffected by ARB's duplicate"
        );
    }

    /**
     * @notice A broadcast delivered to the WRONG mirror is rejected outright
     *         — the replay-stable binding, proved across two real diamonds
     *         rather than against a synthesised packet.
     */
    function test_E2E_BroadcastDeliveredToWrongMirrorReverts() public {
        _seedRecycled(ARB, 8);
        _seedRecycled(OP, 8);
        _seedAllInterest(5);
        _arm(5);
        _warpPast(6);

        _allChainsCloseDay(5);
        _deliverPendingReports();
        _finalize(5);
        _broadcast(5);

        // ARB's packet, handed to OP's diamond while OP's chain id is live.
        uint256 arbIdx = bus.findBroadcast(5, ARB);
        vm.chainId(OP);
        vm.expectRevert(
            abi.encodeWithSignature("BroadcastDestinationMismatch(uint256)", ARB)
        );
        bus.deliverBroadcastTo(arbIdx, opD);
    }

    /**
     * @notice Governor §7 #6 — a MISSED mirror report self-heals: the next
     *         report's monotonic cumulative carries the whole backlog, so
     *         Base's availability model catches up without any replay of the
     *         dropped message.
     */
    /// #1442 — the events the force-finalize fallback emits. Re-declared
    /// locally so `vm.expectEmit` can match them; both are indexed on
    /// `(dayId, chainId)`.
    event ChainContributionZeroed(
        uint256 indexed dayId,
        uint32 indexed sourceChainId,
        bool forced
    );
    event CommitmentRemitIneligible(
        uint256 indexed dayId,
        uint32 indexed chainId
    );

    /**
     * @notice #1442 — the missed day closed through the REAL fallback, then
     *         healed by a later report.
     *
     *         `test_E2E_DroppedMirrorReportSelfHealsOnTheNextOne` drops ARB's
     *         day-4 report and immediately accepts day 5, so day 4 is left
     *         permanently unfinalized. The operational path is different and
     *         was untested: an operator force-closes the incomplete day, ARB
     *         is zeroed out of that day's denominator and marked
     *         remit-ineligible pending reconciliation, and only THEN does a
     *         later cumulative heal availability.
     *
     *         What this pins that the existing test cannot: the day-4
     *         ineligibility SURVIVES the day-5 heal. Availability recovering
     *         must not silently re-open a day that was closed without that
     *         chain's numbers — those are separate facts about separate days,
     *         and conflating them would re-admit a chain to a denominator it
     *         was never part of.
     */
    function test_E2E_ForceFinalizedMissedDayStaysIneligibleAfterHealing()
        public
    {
        _seedRecycled(ARB, 8);
        _seedRecycled(OP, 8);
        // ARMED from day 4. Load-bearing: remit-ineligibility only exists on
        // an armed day, because that is when there are commitments to be
        // remitted at all — `markIneligible` is gated on
        // `governorCommitArmedFromDay`. An unarmed fixture zeroes the chain
        // out of the denominator and stops there, which is the weaker half of
        // what this test is about.
        _arm(4);
        _warpPast(6);

        // Day 4: every chain closes; ARB's queued report is DROPPED.
        _seedAllInterest(4);
        _allChainsCloseDay(4);
        _dropReportAndDeliverRest(_findReport(4, ARB));

        (uint256 reportedAfterDrop, , , ) =
            _agg().getChainRecycledLedger(uint32(ARB));
        assertEq(reportedAfterDrop, 0, "precondition: ARB's report never landed");

        // The REAL fallback: ops force-closes the incomplete day. ARB is
        // zeroed out of the denominator AND marked remit-ineligible — the
        // second is the part no test exercised.
        vm.expectEmit(true, true, false, true, baseD);
        emit ChainContributionZeroed(4, uint32(ARB), true);
        vm.expectEmit(true, true, false, true, baseD);
        emit CommitmentRemitIneligible(4, uint32(ARB));
        vm.chainId(BASE);
        _agg().forceFinalizeDay(4);

        // OP, which DID report, stays in the day-4 denominator — so the
        // zeroing is targeted, not a blanket wipe of the day.
        (uint256 opLender4, ) = _agg().getChainReport(4, uint32(OP));
        assertGt(opLender4, 0, "OP's day-4 contribution survives the force-close");

        // ARB now absorbs more and reports day 5 normally. Its cumulative
        // carries the whole lifetime figure, so Base's availability heals
        // past the gap without day 4 ever being re-run.
        _seedAllInterest(5);
        _runDayCycle(5);

        (uint256 reportedAfterHeal, uint256 instructedAfterHeal,
            uint256 availAfterHeal, ) =
            _agg().getChainRecycledLedger(uint32(ARB));
        // EXACT, not merely non-zero (Codex #1454 r2). A report advancing the
        // ledger by only a small current-day amount would satisfy `> 0` while
        // the dropped backlog stayed lost, so this pins the whole lifetime
        // cumulative the fixture seeded. ARB consumes nothing here, so its
        // `creditedCumulative` is exactly the seeded bucket.
        assertEq(
            reportedAfterHeal,
            BUCKET_SEED,
            "the later report carried the WHOLE lifetime cumulative"
        );
        // Availability is derived from it, so it cannot drift into a
        // tautology of its own.
        assertEq(
            availAfterHeal,
            BUCKET_SEED - instructedAfterHeal,
            "availability is the healed cumulative less the instructions"
        );
        assertGt(availAfterHeal, 0, "and real capacity remains");

        // THE POINT, read directly (Codex #1454 r1). The numerator and the
        // finalized bit below do NOT move if a regression re-admits the chain
        // during the heal, so asserting only those proves nothing about
        // survival — the event expectation earlier proves the flag was SET,
        // not that it is still set. This reads the post-heal state itself.
        assertTrue(
            _commit(BASE).getChainDayCommitments(4, uint32(ARB)).remitIneligible,
            "day 4 is STILL remit-ineligible for ARB after the day-5 heal"
        );
        // OP, which reported on time, was never marked — so the flag is not
        // simply set for everyone.
        assertFalse(
            _commit(BASE).getChainDayCommitments(4, uint32(OP)).remitIneligible,
            "OP reported on time and stays eligible"
        );

        // Healing availability is not a licence to re-admit a chain to a
        // denominator it missed.
        (uint256 arbLender4, uint256 arbBorrower4) =
            _agg().getChainReport(4, uint32(ARB));
        assertEq(arbLender4, 0, "ARB still absent from day 4's numerator");
        assertEq(arbBorrower4, 0, "on both sides");
        (bool day4Finalized, , ) = _agg().getDailyGlobalInterest(4);
        assertTrue(day4Finalized, "day 4 stays closed, not re-opened");
    }

    function test_E2E_DroppedMirrorReportSelfHealsOnTheNextOne() public {
        _seedRecycled(ARB, 8);
        _seedRecycled(OP, 8);
        _warpPast(6);

        // Day 4: every chain closes, but ARB's queued report is DROPPED.
        _seedAllInterest(4);
        _allChainsCloseDay(4);
        uint256 arbDay4 = _findReport(4, ARB);
        _dropReportAndDeliverRest(arbDay4);

        (uint256 reportedAfterDrop,,,) =
            _agg().getChainRecycledLedger(uint32(ARB));
        assertEq(reportedAfterDrop, 0, "ARB's day-4 report never landed");

        // SPEND part of the bucket, then absorb more. This separation is the
        // whole point: a `closeDay` that regressed from reporting the lifetime
        // `creditedCumulative` to reporting the LIVE `recycleBucket` would be
        // indistinguishable while nothing had ever been consumed, because the
        // two figures coincide (Codex #1439 r3). After a spend they diverge —
        // the lifetime credited counter stays put while the bucket falls by
        // what `paidOutRecycled` rises — so only a
        // report carrying the true lifetime figure can heal Base to the value
        // asserted below.
        _mut(ARB).consumeRecycleRaw(40_000 ether);
        assertEq(
            _mut(ARB).getRecycleBucketRaw(),
            BUCKET_SEED - 40_000 ether,
            "the spend really left the bucket"
        );
        // Absorb 25k on top of the POST-SPEND balance.
        _mut(ARB).setRecycleBucketAbsorbedRaw(BUCKET_SEED - 40_000 ether + 25_000 ether);
        _seedAllInterest(5);
        _allChainsCloseDay(5);
        _deliverPendingReports();

        // The dropped message stayed dropped for the whole test — otherwise
        // the assertion below would be satisfied by a late delivery rather
        // than by the self-heal, and the two are indistinguishable from the
        // end state alone (the later cumulative subsumes the earlier one).
        assertEq(
            bus.reportDeliveries(arbDay4), 0, "day-4 report was never delivered"
        );

        (uint256 reportedAfterHeal,,,) =
            _agg().getChainRecycledLedger(uint32(ARB));
        // The LIVE bucket is now 485k while the LIFETIME cumulative is 525k.
        // Base must heal to the cumulative, not to the balance.
        assertEq(
            _mut(ARB).getRecycleBucketRaw(),
            BUCKET_SEED - 40_000 ether + 25_000 ether,
            "live bucket sits BELOW the lifetime cumulative"
        );
        assertEq(
            reportedAfterHeal,
            BUCKET_SEED + 25_000 ether,
            "one later report restored the FULL lifetime cumulative, backlog and spend included"
        );
    }

    /**
     * @notice B3's headline behaviour, end to end: a mirror that RELEASES a
     *         commitment un-spent reports it on its next day-close, and Base
     *         both closes the reservation and gives the availability back.
     *
     * @dev    This is the loop B3 built and no single-diamond test can run:
     *         the retirement figures Base ingests here were produced by the
     *         REAL `LibVpfiRecycle.releaseCommitment` primitive running on the
     *         mirror's own reservation, and are read back out of the mirror's
     *         own `closeDay`.
     */
    function test_E2E_MirrorReleaseFlowsBackAndRestoresBaseAvailability()
        public
    {
        _seedRecycled(ARB, 10);
        _seedRecycled(OP, 10);
        _seedAllInterest(5);
        _arm(5);
        _warpPast(7);

        _runDayCycle(5);

        uint256 instructed = _instructedFor(ARB);
        // Not just "> 0": the release below is `instructed / 2`, so a
        // regression shrinking the instruction to a wei would floor the
        // release to ZERO and every assertion in this test would pass
        // without exercising a release at all (Codex #1439 r2). Pin a
        // magnitude, then pin the derived release itself.
        assertGt(
            instructed, 1 ether, "ARB's instruction is of a meaningful size"
        );
        (,, uint256 availBefore,) = _agg().getChainRecycledLedger(uint32(ARB));

        // ARB releases HALF of what it reserved. Half, not all: a release is
        // clamped to the outstanding reservation, so releasing MORE than the
        // instruction would restore only the instruction and the test could
        // not tell a correct partial credit from a saturated one.
        uint256 release = instructed / 2;
        assertGt(release, 0, "the partial release is non-zero");
        vm.chainId(ARB);
        _mut(ARB).releaseRecycleCommitmentRaw(release);

        // The mirror's own counters moved — and by the ACTUAL decrement.
        (uint256 localRetired, uint256 localReleased) =
            RewardAggregatorFacet(arbD).getLocalRecycledCommitRetirement();
        assertEq(localRetired, release, "mirror retired the released amount");
        assertEq(localReleased, release, "a release counts on both counters");
        // ...and the mirror's OWN reservation actually fell. Counters alone
        // would not notice a `releaseCommitment` that advanced both
        // cumulatives without decrementing `outstandingCommitRecycled`: the
        // mirror would stay encumbered while Base restored its availability,
        // and the two ledgers would drift until Base instructed more than the
        // mirror can fund (Codex #1439 r5).
        assertEq(
            _localOutstanding(ARB),
            instructed - release,
            "the mirror's own reservation fell by the release"
        );

        // Day 6 closes on ARB and carries those counters to Base for real.
        _seedAllInterest(6);
        _allChainsCloseDay(6);
        _deliverPendingReports();

        (uint256 baseRetired, uint256 baseReleased) =
            _agg().getChainRecycledCommitRetirement(uint32(ARB));
        assertEq(baseRetired, release, "Base accepted the retirement");
        assertEq(baseReleased, release, "Base accepted the release");

        // B3's identity: outstanding == instructed − retired, at every
        // instant, in-flight broadcasts included.
        assertEq(
            _agg().getChainOutstandingRecycledCommit(uint32(ARB)),
            instructed - release,
            "Base closed the reservation by exactly the retirement"
        );

        // ...and the availability the release freed is back on the books.
        (,, uint256 availAfter,) = _agg().getChainRecycledLedger(uint32(ARB));
        assertEq(
            availAfter,
            availBefore + release,
            "released commitment restored availability one-for-one"
        );
    }

    /**
     * @notice The #1434 coupling, which only a three-chain e2e could show:
     *         with arming ON while mirror settlement was still blocked,
     *         Base's per-chain reservation for a mirror GREW with every armed
     *         day and its modelled availability FELL — while that mirror's own
     *         bucket stayed untouched and its settlement totals stayed at
     *         zero. P1-b lifted that block; the test pins the coupling this
     *         fixture still reproduces by holding funding back.
     *
     * @dev    **The operational consequence, which is the point.** Arming
     *         (`setGovernorCommitArmedFromDay`, the one-shot irreversible D*
     *         cutover) is the single switch that starts creating mirror
     *         reservations. While mirror armed-day pricing STOOD halted
     *         (before #1434 P1-b lifted it — see below), those reservations
     *         accumulated with nothing retiring them, so Base progressively
     *         under-used mirror-local funding and over-funded from its own
     *         bucket — the exact waste B3 removed
     *         from Base's own books, re-entering through the mirror end. It
     *         was recoverable (the totals are cumulative, so settlements
     *         after the halt lifted close the backlog) but D* cannot be
     *         walked back, so **#1434 had to land before D* was chosen** —
     *         it did, and the card is closed, so this gate is DISCHARGED.
     *
     *         **What this test does and does NOT establish (Codex #1439 r1,
     *         P1 — a correct finding, recorded rather than papered over).**
     *         It establishes the decay directly: two armed days, strictly
     *         growing outstanding, strictly falling availability, zero
     *         retirement on both sides. It does NOT itself establish the
     *         stronger counterfactual "the halt is the sole cause". An
     *         earlier version asserted that negative from a claim which paid
     *         only for the UNARMED day — and would have passed whether or not
     *         the halt had anything to do with it. The claim below is kept as
     *         a live-path WITNESS (it pays, and consumes zero recycled), not
     *         as proof of causation.
     *
     *         **#1434 P1-b UPDATE — the counterfactual IS constructible now,
     *         and is established elsewhere.** This note used to say it was
     *         not, because the armed-day mirror claim path had never been
     *         reachable and #1434's own prerequisites were exactly what would
     *         make it pay. Both have since landed — zeroed-day repricing in
     *         P2-w3, the delivered-fresh bound and its deferral semantics in
     *         P1-b — so causation is now demonstrable by holding the fixture
     *         fixed and varying ONLY the delivered funding.
     *         `ShareOfPoolClaimWalkTest.test_P1b_MirrorArmedDayDefersUntilDelivered`
     *         does exactly that across three phases — unfunded pays zero with
     *         the cursor unmoved, short-funded still pays zero, fully funded
     *         pays the canonical control's amount — which is the causal claim
     *         this test could not make on its own.
     *
     *         The blanket halt is GONE as of P1-b, so the pin it used to
     *         carry (`test_D4_MirrorArmedDayPricingStaysHalted`) is retired
     *         rather than renamed: its fixture delivered no funding, so it
     *         would still have passed after a correct lift and could not tell
     *         a halt from a deferral.
     */
    function test_E2E_ArmingWithoutMirrorSettlementDecaysBaseAvailability()
        public
    {
        _seedRecycled(ARB, 12);
        _seedRecycled(OP, 12);
        _warpPast(8);

        // Alice claims from day 4 on — without this the walk starts at day 1
        // and stops on the first day whose global never reached this mirror.
        _mut(ARB).setInteractionLastClaimedDay(alice, 3);

        // A real reward ENTRY, because on an armed day `claimForUserWindow`
        // deletes the legacy per-day counters and pays through the entry path
        // only. Seeding legacy counters alone would leave the armed days with
        // nothing to price at all.
        uint256 entryId = _mut(ARB).pushRewardEntry(
            alice,
            /* loanId */ 1,
            LibVaipakam.RewardSide.Lender,
            /* perDayNumeraire18 */ 1e18,
            /* startDay */ 4
        );
        _mut(ARB).closeRewardEntryRaw(entryId, /* endDay */ 8);

        // Day 4, UNARMED — a genuinely payable day, and the day whose payout
        // proves the claim path is live on this mirror at all.
        _seedAllInterest(4);
        _runDayCycle(4);

        // ARB's live bucket before any armed day touches it.
        uint256 bucketBefore = _mut(ARB).getRecycleBucketRaw();
        assertEq(bucketBefore, BUCKET_SEED, "bucket starts at the seed");

        // Day 5, the first ARMED day.
        _seedAllInterest(5);
        _arm(5);
        _runDayCycle(5);

        // Before ANY conclusion about armed-day behaviour: both mirrors must
        // actually have learned D*.
        _assertMirrorsArmedFrom(5);

        uint256 outstandingAfterD5 =
            _agg().getChainOutstandingRecycledCommit(uint32(ARB));
        (,, uint256 availAfterD5,) = _agg().getChainRecycledLedger(uint32(ARB));
        assertGt(outstandingAfterD5, 0, "day 5 reserved something on Base");
        // The MIRROR's own reservation after the first armed day.
        uint256 localAfterD5 = _localOutstanding(ARB);

        // Day 6, a second ARMED day. Nothing retired the day-5 reservation in
        // between — because nothing on the mirror can.
        _seedAllInterest(6);
        _runDayCycle(6);

        uint256 outstandingAfterD6 =
            _agg().getChainOutstandingRecycledCommit(uint32(ARB));
        (,, uint256 availAfterD6,) = _agg().getChainRecycledLedger(uint32(ARB));
        uint256 localAfterD6 = _localOutstanding(ARB);

        // ACCUMULATION ON THE MIRROR ITSELF. Both figures above come from
        // Base's ledger, which Base writes at finalization — before the
        // broadcast is even delivered. So they would still grow if the mirror
        // ingress reserved only the cutover day and silently ignored day 6
        // (Codex #1439 r2). The documented multi-day mirror accumulation is
        // only established by reading the mirror's OWN books across both
        // days, and by requiring the two models to agree.
        assertGt(
            localAfterD6,
            localAfterD5,
            "the mirror reserved a SECOND armed day, not just the cutover"
        );
        assertEq(
            localAfterD6,
            outstandingAfterD6,
            "mirror's own reservation matches Base's model of it"
        );
        // ...and that agreement is only evidence if day 6 was computed from
        // ARB's OWN demand. Cross-attributing just the day-6 figures would
        // make Base size ARB's extra instruction from OP's demand and then
        // broadcast that same wrong amount back to ARB — so both models drift
        // TOGETHER and the equality above still holds (Codex #1439 r3). The
        // day-5 report assertions elsewhere do not cover day 6.
        (uint256 arbL6, uint256 arbB6) = _agg().getChainReport(6, uint32(ARB));
        (uint256 opL6, uint256 opB6) = _agg().getChainReport(6, uint32(OP));
        assertEq(arbL6, 2e18, "day 6 lender demand attributed to ARB");
        assertEq(arbB6, 3e18, "day 6 borrower demand attributed to ARB");
        assertEq(opL6, 1e18, "day 6 lender demand attributed to OP");
        assertEq(opB6, 5e18, "day 6 borrower demand attributed to OP");

        // THE DECAY. Base's reservation for ARB only grows, and what Base
        // believes ARB can self-fund only shrinks.
        assertGt(
            outstandingAfterD6,
            outstandingAfterD5,
            "a second armed day grew Base's reservation for ARB"
        );
        // NOTE — this strict decrease holds HERE because the fixture holds
        // ARB's absorption constant across the two armed days. It is not the
        // general property: a mirror that keeps absorbing ratchets `reported`
        // upward and can offset or exceed the instruction, so the absolute
        // figure need not fall (Codex #1439 r5). The invariant that always
        // holds is the one asserted just below — unretired instructions
        // accumulating while settlement stays at zero. Monitoring must key on
        // THAT, not on "availability fell".
        assertLt(
            availAfterD6,
            availAfterD5,
            "with absorption held constant, availability shrank"
        );

        // Nothing was retired on EITHER side of the wire across both days.
        (uint256 baseRetired,) =
            _agg().getChainRecycledCommitRetirement(uint32(ARB));
        assertEq(baseRetired, 0, "Base saw no retirement from ARB");
        (uint256 localRetired, uint256 localReleased) =
            RewardAggregatorFacet(arbD).getLocalRecycledCommitRetirement();
        assertEq(localRetired, 0, "ARB retired nothing locally");
        assertEq(localReleased, 0, "ARB released nothing locally");

        // ...and ARB's LIVE BUCKET is untouched: Base is withdrawing
        // availability for tokens that never moved. This is the
        // operator-visible symptom, and it must be read off the BUCKET.
        // Base's `chainReportedRecycled[c]` cannot stand in for it: that is a
        // monotonic lifetime-credit ratchet derived from
        // `recycleBucket + paidOutRecycled`, so it stays flat even if the
        // bucket were drained (Codex #1439 r2).
        assertEq(
            _mut(ARB).getRecycleBucketRaw(),
            bucketBefore,
            "ARB's live bucket never moved across either armed day"
        );
        (uint256 arbReported,,,) = _agg().getChainRecycledLedger(uint32(ARB));
        assertEq(
            arbReported, BUCKET_SEED, "and its reported absorption is flat too"
        );

        // WITNESS, not proof of causation: a real claim on this mirror runs
        // and pays — so the surface is live — and consumes zero recycled.
        // The mint must exceed the RAW bucket counter seeded above: since
        // #1460 the claim gate prices scheduled backing as
        // `balance − recycleBucket` (saturating), so the pre-#1460 mint of
        // 100k against the 500k counter read as ZERO backing and the
        // witness claim was refused with InteractionRewardBackingShort.
        // (Failing on `main` since #1460 — cifast never compiles this
        // suite, the same blind spot as #1580/#1619; surfaced by this
        // PR's verification re-running it.)
        vpfiOf[ARB].mint(arbD, BUCKET_SEED + 100_000 ether);
        vm.chainId(ARB);
        // #1566 closure 2 — a mirror pays fresh reward value only out of
        // DELIVERED funding, legacy days included; with an empty delivered
        // ledger this witness claim is refused at the chokepoint. Seed the
        // ledger so the witness can run, and assert the charge it leaves.
        _mut(ARB).setArmedFreshLedgerRaw(1_000_000 ether, 0);
        // #1944 — the day delivery gate binds on every mirror by role, so a
        // day owing fresh funding waits until a delivery proven to list it
        // lands. This scene sends no remittance; the proof marks stand in
        // for the deliveries, exactly as the seeded ledger above stands in
        // for their value.
        for (uint256 d = 4; d <= 8; ++d) {
            _mut(ARB).setDayDeliveryLandedRaw(d, keccak256(abi.encode("witness-delivery", d)));
        }
        // A claim delivers into the claimant's VAULT (the payout rule), through
        // the vault factory's credit. This mesh Diamond carries the reward
        // facets only, no vault factory or vault code, and the scene is about
        // the reward ledgers, not the delivery: stand in for the credit.
        vm.mockCall(
            arbD, abi.encodeWithSignature("vaultCreditFromDiamondERC20(address,address,uint256)"), ""
        );
        // The claim first makes the claimant's vault when there is none; stood in
        // for as well, for the same reason.
        vm.mockCall(
            arbD, abi.encodeWithSignature("getOrCreateUserVault(address)", alice), abi.encode(makeAddr("aliceVault"))
        );
        vm.prank(alice);
        (uint256 paid,,) = RewardClaimFacet(arbD).claimInteractionRewards();
        vm.clearMockedCalls();
        assertGt(paid, 0, "the claim surface is live on this mirror");
        assertEq(
            _mut(ARB).getArmedFreshPaidRaw(),
            paid,
            "the delivered ledger was charged by exactly the fresh paid (no recycled drawn)"
        );
        (,,, uint256 paidOutRecycled) =
            RewardAggregatorFacet(arbD).getGovernorCommitState();
        assertEq(paidOutRecycled, 0, "and it drew nothing from the bucket");

        // The mechanism is sound — the reservation retires normally through
        // the release primitive, so the zeros above are about reachability,
        // not a broken counter.
        vm.chainId(ARB);
        _mut(ARB).releaseRecycleCommitmentRaw(_localOutstanding(ARB));
        (uint256 retiredAfter,) =
            RewardAggregatorFacet(arbD).getLocalRecycledCommitRetirement();
        assertGt(retiredAfter, 0, "the release primitive retires it fine");
    }

    /**
     * @notice Per-chain isolation across real diamonds: OP's activity moves
     *         OP's ledger on Base and leaves ARB's alone. A mesh that
     *         cross-attributed absorption would over-fund one chain from
     *         another's bucket.
     */
    function test_E2E_ChainLedgersAreIsolated() public {
        _seedRecycled(ARB, 8);
        _seedRecycled(OP, 8);
        _seedAllInterest(4);
        _warpPast(6);

        _allChainsCloseDay(4);
        _deliverPendingReports();

        (uint256 arbReported,,,) = _agg().getChainRecycledLedger(uint32(ARB));
        (uint256 opReported,,,) = _agg().getChainRecycledLedger(uint32(OP));
        assertEq(arbReported, BUCKET_SEED, "ARB reported its own bucket");
        assertEq(opReported, BUCKET_SEED, "OP reported its own bucket");

        // OP absorbs more; ARB does not.
        _mut(OP).setRecycleBucketAbsorbedRaw(BUCKET_SEED + 40_000 ether);
        _seedAllInterest(5);
        _allChainsCloseDay(5);
        _deliverPendingReports();

        (uint256 arbAfter,,,) = _agg().getChainRecycledLedger(uint32(ARB));
        (uint256 opAfter,,,) = _agg().getChainRecycledLedger(uint32(OP));
        assertEq(arbAfter, BUCKET_SEED, "ARB's ledger did not move");
        assertEq(
            opAfter, BUCKET_SEED + 40_000 ether, "OP's ledger moved alone"
        );
    }

    /**
     * @notice The mirrors really do send the CURRENT eight-word report shape
     *         — the generation the retirement signal rides on.
     * @dev    Guards the suite against a silent downgrade: if a mirror fell
     *         back to the six-word B1 shape, every retirement assertion above
     *         would read zeros and pass for the wrong reason.
     */
    function test_E2E_MirrorsSendTheCurrentReportGeneration() public {
        _seedRecycled(ARB, 8);
        _seedRecycled(OP, 8);
        _warpPast(6);
        _allChainsCloseDay(4);

        assertEq(bus.reportCount(), 2, "both mirrors queued a report");
        assertEq(bus.reportAt(0).destChainId, BASE, "ARB named its Base (#2621)");
        assertEq(bus.reportAt(1).destChainId, BASE, "OP named its Base");
        assertEq(
            bus.reportAt(0).rewardLaunchTimestamp,
            bus.reportAt(1).rewardLaunchTimestamp,
            "both mirrors report one reward clock (#2620)"
        );
        assertEq(bus.reportAt(0).custodyEra, 0, "carrying its live custody era");
        assertEq(bus.reportAt(0).srcChainId, ARB, "source identified by sender");
        assertEq(bus.reportAt(1).srcChainId, OP, "source identified by sender");
    }

    /**
     * @notice B3's two settlement kinds are NOT the same thing, end to end: a
     *         commitment retired by PAYING (`consume` — the tokens left the
     *         bucket) retires the reservation but restores NO availability,
     *         whereas a release does both.
     *
     * @dev    Until now the only nonzero retirement carried across the wire
     *         had `retired == released`, so a regression reporting every
     *         consumed claim as ALSO released would have passed the whole
     *         suite — and Base would hand already-spent tokens back to
     *         availability and be free to commit them a second time (Codex
     *         #1439 r4). That is the single most consequential way B3's
     *         signal can be wrong, and it now has a test.
     *
     *         Day 6 is REPORTED but deliberately NOT finalized: an armed
     *         finalize would immediately re-instruct against the same chain
     *         and move `consumed`, so the availability assertion below could
     *         not attribute what it was measuring.
     */
    function test_E2E_ConsumedCommitmentRetiresWithoutRestoringAvailability()
        public
    {
        _seedRecycled(ARB, 10);
        _seedRecycled(OP, 10);
        _seedAllInterest(5);
        _arm(5);
        _warpPast(7);
        _runDayCycle(5);
        _assertMirrorsArmedFrom(5);

        uint256 instructed = _instructedFor(ARB);
        assertGt(instructed, 1 ether, "ARB carries a real instruction");
        (,, uint256 availBefore,) = _agg().getChainRecycledLedger(uint32(ARB));

        // ARB PAYS out of the reservation — tokens physically leave its
        // bucket. This is `consume`, not `releaseCommitment`.
        uint256 spend = instructed / 2;
        assertGt(spend, 0, "the spend is non-zero");
        uint256 bucketBefore = _mut(ARB).getRecycleBucketRaw();
        vm.chainId(ARB);
        _mut(ARB).consumeRecycleRaw(spend);
        assertEq(
            _mut(ARB).getRecycleBucketRaw(),
            bucketBefore - spend,
            "the tokens really left ARB's bucket"
        );

        // The mirror's own counters: retired moved, released did NOT.
        (uint256 localRetired, uint256 localReleased) =
            RewardAggregatorFacet(arbD).getLocalRecycledCommitRetirement();
        assertEq(localRetired, spend, "mirror retired the consumed amount");
        assertEq(localReleased, 0, "a CONSUME is not a release");
        // Same reasoning as the release path: a `consume` that debited the
        // bucket and advanced the retired cumulative but left
        // `outstandingCommitRecycled` stale would subtract the spend TWICE
        // from the mirror's fundable balance while Base counted it once.
        assertEq(
            _localOutstanding(ARB),
            instructed - spend,
            "the mirror's own reservation fell by the spend"
        );

        // Report day 6 without finalizing it (see the note above).
        _seedAllInterest(6);
        _allChainsCloseDay(6);
        _deliverPendingReports();

        (uint256 baseRetired, uint256 baseReleased) =
            _agg().getChainRecycledCommitRetirement(uint32(ARB));
        assertEq(baseRetired, spend, "Base accepted the retirement");
        assertEq(baseReleased, 0, "Base did NOT record a release");

        // The reservation closed by exactly the spend...
        assertEq(
            _agg().getChainOutstandingRecycledCommit(uint32(ARB)),
            instructed - spend,
            "reservation closed by the consumed amount"
        );
        // ...and availability did NOT grow, because those tokens are gone.
        (,, uint256 availAfter,) = _agg().getChainRecycledLedger(uint32(ARB));
        assertEq(
            availAfter,
            availBefore,
            "a CONSUMED commitment restores no availability"
        );
    }

    /**
     * @notice Ordering hazard: a STALE report delivered after a newer one
     *         must not walk the availability ratchet backwards.
     *
     * @dev    The queue exists to let this suite reorder, duplicate and drop
     *         messages, but every sweep until now iterated in insertion order
     *         and the drop test suppressed the older report entirely — so a
     *         lower cumulative arriving late was never actually delivered
     *         (Codex #1439 r4). CCIP gives no cross-message ordering
     *         guarantee, so this is an ordinary lane behaviour, not an edge
     *         case.
     */
    function test_E2E_StaleReportDeliveredAfterANewerOneCannotRegress() public {
        _seedRecycled(ARB, 10);
        _seedRecycled(OP, 10);
        _warpPast(7);

        _seedAllInterest(4);
        _allChainsCloseDay(4);

        // ARB absorbs more, then closes a LATER day.
        _mut(ARB).setRecycleBucketAbsorbedRaw(BUCKET_SEED + 30_000 ether);
        _seedAllInterest(5);
        _allChainsCloseDay(5);

        // Deliver day 5 FIRST, then the stale day-4 packet.
        uint256 idx5 = _findReport(5, ARB);
        uint256 idx4 = _findReport(4, ARB);
        vm.chainId(BASE);
        bus.deliverReport(idx5);
        (uint256 afterNewer,,,) = _agg().getChainRecycledLedger(uint32(ARB));
        assertEq(
            afterNewer, BUCKET_SEED + 30_000 ether, "newer cumulative accepted"
        );

        bus.deliverReport(idx4);
        (uint256 afterStale,,,) = _agg().getChainRecycledLedger(uint32(ARB));
        assertEq(
            afterStale,
            BUCKET_SEED + 30_000 ether,
            "the stale lower cumulative did NOT walk the ratchet back"
        );

        // Both days still attribute their own credit — accepting them out of
        // order must not lose the older day's per-day figure. Attribution is
        // made when each day finalizes, counting the chain (#2645).
        _agg().forceFinalizeDay(4);
        _agg().forceFinalizeDay(5);
        (uint256 c4, bool a4) = _agg().getChainDailyRecycledCredit(4, uint32(ARB));
        (uint256 c5, bool a5) = _agg().getChainDailyRecycledCredit(5, uint32(ARB));
        assertTrue(a4 && a5, "both days accepted");
        assertEq(c4, ABSORB_ARB, "day 4 credit attributed");
        assertEq(c5, ABSORB_ARB, "day 5 credit attributed");
    }

    // ─── #1944 consequence 1 -- the delivery-gate LOCKSTEP (cell 13) ──────

    /**
     * @notice #1944 consequence 1, cell 13 -- the EXACTNESS pin. A gate-armed
     *         mirror waits on a day exactly when Base's remit plan would list
     *         that day in the budget packet it sends the mirror: for every
     *         (day, destination) here, Base's quoted slice is non-zero IFF the
     *         mirror's `dayAwaitsFreshDelivery` is true for some side, before
     *         any delivery landed. The two are separate code on separate
     *         diamonds -- the mirror restates Base's `LibRemitDayLedger.planDay` / `_sideLegs`
     *         from stored Base-authored figures -- so only a real mesh can pin
     *         that they agree.
     *
     *         The scene, every figure produced by real facet code: day 3
     *         UNARMED with ARB earning (both funded and waiting) and OP earning
     *         nothing (neither); day 4 ARMED and force-finalized without ARB's
     *         report (ARB excluded: zero-halved, remit-ineligible -- neither),
     *         with OP included, which waits while its commitment report is
     *         unsent (Base waits on the same report: a shared wait, not a
     *         divergence) and is funded and waiting once the report lands.
     *         No recycled value is seeded, so every quoted slice is fresh.
     * @dev    Mutations: drop the predicate's zero-fresh-half step (7) and
     *         ARB's excluded day 4 waits on a delivery Base never sends; drop
     *         the zero-local-total step (8) and OP's day 3 does. The other
     *         steps are pinned on a single mirror in `RewardDayDeliveryGateTest`,
     *         each by a cell that turns red when that step alone is removed:
     *         never reported (5) by cell 7f, zero threshold (6) by cell 7g,
     *         zero liability with the report sent (9) by cell 8, and the
     *         unsent-report wait by cell 9; the recycled-only side is cell 7c.
     *         The zero-liability side is not reproduced HERE because real
     *         finalization cannot hand it a zero ceiling beside a non-zero
     *         fresh half: Base's ceiling is `(freshHalf + funded) x share / BPS`
     *         with the share floored at 50 bps
     *         (`LibInteractionRewards.snapshotDayUserSideShareCaps`,
     *         `LibVaipakam.USER_SIDE_SHARE_CAP_MIN_BPS`), so it is zero only
     *         when the fresh half is -- step 7's case -- short of dust entries
     *         whose floored share rounds to zero, which this scene does not seed.
     */
    /// forge-config: default.isolate = true
    function test_E2E_1944_TheMirrorsDeliveryWait_IsBasesFundedDayList() public {
        // No arming step: the gate binds on every mirror by role (#1944).
        _arm(4);
        _warpPast(6);

        // Day 3 -- UNARMED. ARB and Base earn; OP closes the day with nothing.
        _seedInterest(ARB, 3, alice, 2e18, 3e18);
        _seedInterest(OP, 3, alice, 0, 0);
        _seedInterest(BASE, 3, alice, 1e18, 7e18);
        _runDayCycle(3);
        _assertDeliveryLockstep(3, ARB, true);
        _assertDeliveryLockstep(3, OP, false);

        // Day 4 -- ARMED. ARB's report is lost; Base force-finalizes without it.
        _seedInterest(ARB, 4, alice, 2e18, 3e18);
        _seedInterest(OP, 4, alice, 1e18, 5e18);
        _seedInterest(BASE, 4, alice, 1e18, 7e18);
        uint256 opLender =
            _mut(OP).pushRewardEntry(alice, 404, LibVaipakam.RewardSide.Lender, 1e18, 4);
        _mut(OP).setRewardEntryEndDayRaw(opLender, 5);
        uint256 opBorrower =
            _mut(OP).pushRewardEntry(alice, 405, LibVaipakam.RewardSide.Borrower, 5e18, 4);
        _mut(OP).setRewardEntryEndDayRaw(opBorrower, 5);
        _allChainsCloseDay(4);
        _dropReportAndDeliverRest(_findReport(4, ARB));
        vm.chainId(BASE);
        _agg().forceFinalizeDay(4);
        _broadcast(4);
        _deliverBroadcastFor(4, ARB);
        _deliverBroadcastFor(4, OP);
        _assertMirrorsArmedFrom(4);

        _assertDeliveryLockstep(4, ARB, false);

        // OP before its commitment report: BOTH sides of the mesh wait on it.
        vm.chainId(BASE);
        (, uint256[] memory early) =
            RewardRemittanceFacet(baseD).quoteRewardBudget(uint32(OP), _one1944(4));
        assertEq(early[0], 0, "Base plans nothing for an armed day until the report lands");
        vm.chainId(OP);
        assertTrue(
            RewardRemittanceLensFacet(opD).dayAwaitsFreshDelivery(2, 4),
            "and the mirror waits: unreported, the liability is unknown"
        );

        // OP's report, from OP's own accumulation, carried to Base as the lane would.
        RewardCommitmentFacet(opD).submitCommitmentBatch(4, 0, _one1944(opLender));
        RewardCommitmentFacet(opD).submitCommitmentBatch(4, 1, _one1944(opBorrower));
        RewardCommitmentFacet(opD).sendCommitmentReport(4);
        (, uint256 liabL, ) = RewardCommitmentFacet(opD).getCommitmentAccumulation(4, 0);
        (, uint256 liabB, ) = RewardCommitmentFacet(opD).getCommitmentAccumulation(4, 1);
        assertGt(liabL, 0, "fixture: OP reports a lender liability");
        assertGt(liabB, 0, "fixture: and a borrower liability");
        vm.chainId(BASE);
        // Delivered under the Diamond's share of the deployed CCIP limit (this
        // test runs isolated, so the receive pays cold storage).
        assertTrue(
            _capped(
                address(bus),
                baseD,
                abi.encodeCall(RewardAggregatorFacet.onCommitmentReportReceived, (uint32(OP), 4, liabL, liabB)),
                CcipGas.diamondTestGas()
            ),
            "a mirror's commitment report fits Base's receive budget"
        );

        _assertDeliveryLockstep(4, OP, true);
    }

    function _one1944(uint256 v) private pure returns (uint256[] memory a) {
        a = new uint256[](1);
        a[0] = v;
    }

    /// @dev Base's quoted slice for `(dayId, dest)` against the mirror's own
    ///      wait, each read on its own chain id: the mirror's predicate reads
    ///      its funding record under `block.chainid`.
    function _assertDeliveryLockstep(uint256 dayId, uint256 dest, bool funded) private {
        vm.chainId(BASE);
        (, uint256[] memory perDay) =
            RewardRemittanceFacet(baseD).quoteRewardBudget(uint32(dest), _one1944(dayId));
        vm.chainId(dest);
        RewardRemittanceLensFacet lens = RewardRemittanceLensFacet(diamondOf[dest]);
        bool awaitsLender = lens.dayAwaitsFreshDelivery(0, dayId);
        bool awaitsBorrower = lens.dayAwaitsFreshDelivery(1, dayId);
        assertEq(perDay[0] != 0, funded, "Base's remit plan for the destination-day");
        assertEq(
            awaitsLender || awaitsBorrower,
            funded,
            "the mirror waits exactly on the days Base funds"
        );
        assertEq(
            lens.dayAwaitsFreshDelivery(2, dayId),
            awaitsLender || awaitsBorrower,
            "the either-side form agrees"
        );
        (, , , bool landed, , , , , , ) = lens.getDayDeliveryState(dayId);
        assertFalse(landed, "before landing: no delivery reached the mirror");
    }

    // ─── Assertion helpers ─────────────────────────────────────────────────

    /// @dev The mirror's OWN stored funding stamp equals the packet Base sent.
    function _assertStampMatchesPacket(
        uint256 chainId,
        uint256 dayId,
        RewardBroadcastV2 memory b
    ) private view {
        LibVaipakam.ChainDayFunding memory f = RewardAggregatorFacet(
            diamondOf[chainId]
        ).getChainDayRecycledFunding(dayId, uint32(chainId));
        assertTrue(f.stamped, "mirror stamped the day");
        assertEq(f.freshLenderHalf, b.freshLenderHalf, "stamp freshLenderHalf");
        assertEq(
            f.freshBorrowerHalf, b.freshBorrowerHalf, "stamp freshBorrowerHalf"
        );
        assertEq(
            f.lenderHalfEquiv, b.recycledLenderHalfEquiv, "stamp lenderHalfEquiv"
        );
        assertEq(
            f.borrowerHalfEquiv,
            b.recycledBorrowerHalfEquiv,
            "stamp borrowerHalfEquiv"
        );
        assertEq(f.recycleConsume, b.recycleConsume, "stamp recycleConsume");
    }

    function _assertMirrorKnowsGlobals(
        uint256 chainId,
        uint256 dayId,
        uint256 gL,
        uint256 gB
    ) private view {
        (uint256 l, uint256 b,) = RewardReporterFacet(diamondOf[chainId])
            .getKnownGlobalInterestNumeraire18(dayId);
        assertEq(l, gL, "mirror holds the finalized lender denominator");
        assertEq(b, gB, "mirror holds the finalized borrower denominator");
    }

    function _assertMirrorCaps(
        uint256 chainId,
        uint256 dayId,
        uint256 capL,
        uint256 capB
    ) private view {
        (uint256 l, uint256 b) = RewardAggregatorFacet(diamondOf[chainId])
            .getDayUserSideCaps(dayId);
        assertEq(l, capL, "mirror stored the lender ceiling");
        assertEq(b, capB, "mirror stored the borrower ceiling");
    }

    // ─── Read helpers ──────────────────────────────────────────────────────

    /// @dev A mirror's OWN outstanding recycled commitment — read from that
    ///      diamond's storage, not from Base's model of it.
    function _localOutstanding(uint256 chainId) private view returns (uint256) {
        (,, uint256 outstandingRecycled,) =
            RewardAggregatorFacet(diamondOf[chainId]).getGovernorCommitState();
        return outstandingRecycled;
    }

    function _instructedFor(uint256 chainId) private view returns (uint256) {
        (, uint256 instructed,,) =
            _agg().getChainRecycledLedger(uint32(chainId));
        return instructed;
    }

    function _findReport(uint256 dayId, uint256 srcChainId)
        private
        view
        returns (uint256)
    {
        uint256 n = bus.reportCount();
        for (uint256 i; i < n; ++i) {
            MeshBusMessenger.QueuedReport memory r = bus.reportAt(i);
            if (r.dayId == dayId && r.srcChainId == srcChainId) return i;
        }
        revert("no such queued report");
    }

    /// @dev Drop queued report `skip` PERMANENTLY, then deliver the rest.
    function _dropReportAndDeliverRest(uint256 skip) private {
        droppedReport[skip] = true;
        _deliverPendingReports();
    }
}
