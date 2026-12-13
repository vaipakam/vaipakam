// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {VPFIToken} from "../src/token/VPFIToken.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {RewardEpochFacet} from "../src/facets/RewardEpochFacet.sol";
import {RewardEpochViewFacet} from "../src/facets/RewardEpochViewFacet.sol";
import {RewardIngressFacet} from "../src/facets/RewardIngressFacet.sol";
import {RewardClaimFacet} from "../src/facets/RewardClaimFacet.sol";
import {RewardReporterFacet} from "../src/facets/RewardReporterFacet.sol";
import {RewardRemittanceFacet} from "../src/facets/RewardRemittanceFacet.sol";
import {RewardStagingDomainFacet} from "../src/facets/RewardStagingDomainFacet.sol";
import {RewardStagingViewFacet} from "../src/facets/RewardStagingViewFacet.sol";
import {InteractionRewardsFacet} from "../src/facets/InteractionRewardsFacet.sol";
import {InteractionRewardsLensFacet} from "../src/facets/InteractionRewardsLensFacet.sol";
import {LibRewardEntryProgress} from "../src/libraries/LibRewardEntryProgress.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibRewardCustody} from "../src/libraries/LibRewardCustody.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibD8Delivery} from "./helpers/LibD8Delivery.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";

/// @title RewardLegacySliceDomainTest
/// @notice 3b-ii-A2-ii (c) — an entry's pre-arming LEGACY SLICE, priced whole-
///         window, consumes the epochs that list its days BEFORE the schedule
///         funds it: prepared and consumed as a domain, settled exactly once.
contract RewardLegacySliceDomainTest is SetupTest, IVaipakamErrors {
    VPFIToken internal vpfi;
    address internal alice;
    uint32 internal constant CHAIN_BASE = 8453;
    uint32 internal constant CHAIN_ARB = 42161;
    address internal constant REMITTER = address(0xBA5E);
    uint256 internal constant SEED = 1_000_000 ether;
    uint64 internal constant LOAN = 77;
    uint256 internal constant EPOCH = 0.1e18;

    function setUp() public {
        setupHelper();
        VPFIToken impl = new VPFIToken();
        ERC1967Proxy proxy = ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(impl), abi.encodeCall(VPFIToken.initialize, (address(this), address(this), address(this)))))));
        vpfi = VPFIToken(address(proxy));
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true);
        VPFITokenFacet(address(diamond)).setVPFIToken(address(vpfi));
        LibTestVaultBeacon.setTreasury(address(diamond), makeAddr("treasury"));
        InteractionRewardsFacet(address(diamond)).setInteractionLaunchTimestamp(block.timestamp);
        vm.warp(block.timestamp + 60 days);
        uint256 have = vpfi.balanceOf(address(this));
        if (SEED > have) vpfi.mint(address(this), SEED - have);
        vpfi.transfer(address(diamond), SEED);
        vm.chainId(CHAIN_ARB);
        RewardReporterFacet(address(diamond)).setIsCanonicalRewardChain(false);
        RewardReporterFacet(address(diamond)).setBaseChainId(CHAIN_BASE);
        RewardRemittanceFacet(address(diamond)).setRewardRemittanceReceiver(address(this));
        RewardReporterFacet(address(diamond)).setRewardMessenger(address(this));
        activateRewardCustodyForTest(address(vpfi), 0);
        alice = makeAddr("legacy-alice");
    }

    function _epoch() internal view returns (RewardEpochFacet) { return RewardEpochFacet(address(diamond)); }
    function _domain() internal view returns (RewardStagingDomainFacet) { return RewardStagingDomainFacet(address(diamond)); }
    function _ingress() internal view returns (RewardIngressFacet) { return RewardIngressFacet(address(diamond)); }
    function _mut() internal view returns (TestMutatorFacet) { return TestMutatorFacet(address(diamond)); }
    function _view() internal view returns (RewardEpochViewFacet) { return RewardEpochViewFacet(address(diamond)); }
    function _cfg() internal view returns (ConfigFacet) { return ConfigFacet(address(diamond)); }

    function _day(uint256 d) internal {
        _mut().setDayPoolStampRaw(d, uint128(2e18), 0);
        _mut().setKnownGlobalDailyInterest(d, 1e18, 0, true);
        _mut().setDayCapThreshold18(d, type(uint256).max);
    }

    function _loanSideOpen(uint32 openDays) internal {
        _mut().setFeeEntitlementRaw(
            LOAN,
            LibVaipakam.FeeEntitlement({
                borrowerMode: LibVaipakam.FeeEntitlementMode.None,
                lenderMode: LibVaipakam.FeeEntitlementMode.None,
                openDays: openDays,
                rewardHaircutBpsAtOpen: 0,
                borrowerTariffPaid: 0,
                lenderTariffPaid: 0,
                cStarOpen: 0,
                loanSideRewardCapOpen: type(uint128).max,
                keptFeeOpen: 0, // raw fixture: the reward path reads the cached cap
                keptFeeNumeraire18: 0
            })
        );
    }

    /// @dev An attested, fully fresh epoch listing day `d` (a pre-arming day).
    function _epochOn(uint256 d, uint256 amount, uint256 remitId) internal returns (bytes32 h) {
        bytes32 id = keccak256(abi.encode("legacy-epoch", d, remitId));
        LibD8Delivery.deliverUnattested(address(diamond), address(vpfi), amount, d, CHAIN_BASE, remitId, REMITTER, id);
        h = keccak256(abi.encode(uint256(CHAIN_BASE), id));
        LibD8Delivery.attest(address(diamond), REMITTER, remitId, amount, 0);
    }

    function _liveFresh(uint256 amount) internal {
        LibD8Delivery.liveFresh(address(diamond), address(vpfi), amount, 1, CHAIN_BASE, 1000 + amount / 1e17, REMITTER, keccak256(abi.encode("live", amount)));
        _mut().setArmedFreshLedgerRaw(amount, 0);
    }

    /// @dev Days 1..2 accrue; the arming is day 5, so the entry [1, 3) is wholly
    ///      pre-arming — one legacy slice, priced whole-window.
    function _legacyScene() internal returns (uint256 id) {
        _day(1); _day(2);
        _mut().setGovernorCommitArmedFromDayRaw(5);
        _loanSideOpen(2);
        id = _mut().pushRewardEntry(alice, LOAN, LibVaipakam.RewardSide.Lender, 1e18, 1);
        _mut().closeRewardEntryRaw(id, 3);
        _mut().setArmedFreshLedgerRaw(0, 0);
        _mut().userClaimFundingNeedRaw(alice);
    }

    function _claim() internal returns (uint256 paid) {
        vm.prank(alice);
        (paid, , ) = RewardClaimFacet(address(diamond)).claimInteractionRewards();
    }

    /// @dev The slice's whole-window fresh, as the armed-need view prices it.
    function _legacyTotal() internal view returns (uint256 total) {
        (, , , total, , , , ) = _view().getUserArmedFreshNeedWithLegs(alice);
    }

    function _legs(bytes32 h) internal view returns (uint256 f, uint256 r) {
        (f, r) = _epoch().getTransportBatchLegs(h);
    }

    /// @dev #3012 — entry `id`'s settlement progress, through the lens.
    function _progress(uint256 id) internal view returns (LibRewardEntryProgress.EntryProgress memory) {
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        return InteractionRewardsLensFacet(address(diamond)).getRewardEntrySettlementProgress(ids)[0];
    }

    function _dom(uint256 id) internal view returns (uint8 phase, uint64 preparedThrough, uint32 live, uint256 epochFresh) {
        (, phase, , , preparedThrough, , live, epochFresh) = RewardStagingViewFacet(address(diamond)).getLegacySliceDomain(id);
    }

    /// @dev No epoch lists any of the slice's days: it pays as before, at once,
    ///      and no domain is opened.
    function test_ASliceNoEpochLists_PaysAsBefore() public {
        uint256 id = _legacyScene();
        uint256 total = _legacyTotal();
        assertGt(total, 0, "fixture: a legacy slice");
        _liveFresh(total + 1e18); // the slice prices by the SCHEDULE (~1e22 a day): the live sources must bear the whole
        assertEq(_claim(), total, "paid whole from the live sources");
        (uint8 phase, , , ) = _dom(id);
        assertEq(phase, 0, "no domain");
    }

    /// @dev An epoch lists a pre-arming day of the slice: the first claim
    ///      PREPARES (the slice's domain opens, the listed day's record is
    ///      staged) and defers; the next claim consumes and settles — the
    ///      claimant receives the whole slice, the epoch's fresh leg records
    ///      what it paid, the live sources paid only the rest, the domain is
    ///      gone and the slice is settled exactly once.
    function test_AListedPreArmingDay_IsConsumedBeforeTheScheduleFunds() public {
        uint256 id = _legacyScene();
        uint256 total = _legacyTotal();
        bytes32 h = _epochOn(1, EPOCH, 7);
        _liveFresh(total + 1e18); // the slice prices by the SCHEDULE (~1e22 a day): the live sources must bear the whole
        uint256 before = _vaultFree(alice, address(vpfi));
        uint256 ledgerBefore = _mut().getArmedFreshPaidRaw();
        assertEq(_claim(), 0, "the first claim prepares the slice and defers");
        assertEq(_vaultFree(alice, address(vpfi)), before, "and nothing moved");
        (uint8 phase, uint64 prepared, uint32 live, uint256 ef) = _dom(id);
        assertEq(phase, uint8(LibVaipakam.DomainPhase.Staging), "preparing");
        assertEq(prepared, 2, "the window prepared");
        assertEq(live, 1, "the listed day's record");
        assertEq(ef, 0);
        assertEq(_claim(), total, "the second claim consumes and pays the whole slice");
        assertEq(_vaultFree(alice, address(vpfi)) - before, total, "delivered whole: the epoch's part and the live part in one payout");
        (uint256 lf, ) = _legs(h);
        assertEq(lf, EPOCH, "the epoch paid its fresh leg");
        assertEq(_mut().getArmedFreshPaidRaw() - ledgerBefore, total - EPOCH, "the live ledger charged for the rest only");
        (phase, , live, ) = _dom(id);
        assertEq(phase, 0, "the domain is gone"); assertEq(live, 0);
        vm.prank(alice);
        (bool ok, ) = address(diamond).call(abi.encodeWithSelector(RewardClaimFacet.claimInteractionRewards.selector));
        assertFalse(ok, "settled once: nothing left to claim");
    }

    /// @dev #1566 PR 1 review (P2-2) — two slices of ONE claimant and side over the same listed
    ///      day each keep their own day record: the second opens its own rather than preparing,
    ///      and later consuming, the first slice's coverage. (Under the shared (user, side, day)
    ///      key the second slice opened none and consumed the first's.)
    function test_TwoSlicesOfOneClaimant_EachKeepTheirOwnRecord() public {
        uint256 a = _legacyScene();
        _mut().setFeeEntitlementRaw(
            LOAN + 1,
            LibVaipakam.FeeEntitlement({
                borrowerMode: LibVaipakam.FeeEntitlementMode.None,
                lenderMode: LibVaipakam.FeeEntitlementMode.None,
                openDays: 2,
                rewardHaircutBpsAtOpen: 0,
                borrowerTariffPaid: 0,
                lenderTariffPaid: 0,
                cStarOpen: 0,
                loanSideRewardCapOpen: type(uint128).max,
                keptFeeOpen: 0, // raw fixture: the reward path reads the cached cap
                keptFeeNumeraire18: 0
            })
        );
        uint256 b = _mut().pushRewardEntry(alice, LOAN + 1, LibVaipakam.RewardSide.Lender, 1e18, 1);
        _mut().closeRewardEntryRaw(b, 3);
        _mut().userClaimFundingNeedRaw(alice);
        _epochOn(1, EPOCH, 7);
        _liveFresh(_legacyTotal() + 1e18);
        assertEq(_claim(), 0, "the first claim prepares the slices and defers");
        (, , uint32 liveA, ) = _dom(a);
        (, , uint32 liveB, ) = _dom(b);
        assertEq(liveA, 1, "the first slice's own record");
        assertEq(liveB, 1, "the second slice's own record, never the first's");
    }

    /// @dev #1566 PR 1 review (P2-3) — the slice of a loan still OPEN opens no domain: a claim does
    ///      not stage its epochs, so no earmark sits in the staged total for the life of the loan
    ///      (blocking custody activation). Before the fix the claim opened and prepared it.
    function test_AnOpenLoansSlice_OpensNoDomain() public {
        uint256 closed = _legacyScene(); // a CLOSED entry over the listed day: its slice prepares, so the claim succeeds
        _mut().setFeeEntitlementRaw(
            LOAN + 1,
            LibVaipakam.FeeEntitlement({
                borrowerMode: LibVaipakam.FeeEntitlementMode.None,
                lenderMode: LibVaipakam.FeeEntitlementMode.None,
                openDays: 2,
                rewardHaircutBpsAtOpen: 0,
                borrowerTariffPaid: 0,
                lenderTariffPaid: 0,
                cStarOpen: 0,
                loanSideRewardCapOpen: type(uint128).max,
                keptFeeOpen: 0, // raw fixture: the reward path reads the cached cap
                keptFeeNumeraire18: 0
            })
        );
        // Two never-closed entries of the still-Active loan, each with the forward
        // window production stamps at creation (`pushRewardEntry` alone leaves
        // `endDay` zero, i.e. no window, and no domain could open either way):
        // one wholly before the armed day 5 (the whole-window path) and one
        // reaching past it (the split path). Both list day 1, which an epoch
        // lists, so without the claimability guard each WOULD open a domain.
        uint256 open = _mut().pushRewardEntry(alice, LOAN + 1, LibVaipakam.RewardSide.Lender, 1e18, 1);
        _mut().setRewardEntryEndDayRaw(open, 3);
        uint256 openSplit = _mut().pushRewardEntry(alice, LOAN + 1, LibVaipakam.RewardSide.Lender, 1e18, 1);
        _mut().setRewardEntryEndDayRaw(openSplit, 7);
        _mut().userClaimFundingNeedRaw(alice);
        _epochOn(1, EPOCH, 7);
        _liveFresh(_legacyTotal() + 1e18);
        assertEq(_claim(), 0, "the claim succeeds: the closed slice prepares and defers");
        (uint8 phaseClosed, , , ) = _dom(closed);
        assertEq(phaseClosed, uint8(LibVaipakam.DomainPhase.Staging), "fixture-live: the claim persisted its preparation");
        (uint8 phaseOpen, , , ) = _dom(open);
        assertEq(phaseOpen, 0, "no domain for the open loan's whole-window slice");
        (uint8 phaseOpenSplit, , , ) = _dom(openSplit);
        assertEq(phaseOpenSplit, 0, "no domain for the open loan's split slice");
    }

    /// @dev #1566 PR 1 review (P2-4) — a slice record that passes more pending epochs than it
    ///      tracks stops staging and CONSUMES what it already holds: the claim still settles the
    ///      slice (the epoch it staged pays its fresh leg, the live sources the rest). Before, the
    ///      next preparation reverted `StagingPendingOverflow` inside every claim of the owner, for
    ///      good — a legacy record is never unwound.
    function test_AnOverflowingSliceRecord_ConsumesWhatItHolds_TheClaimStillSettles() public {
        uint256 id = _legacyScene();
        uint256 total = _legacyTotal();
        bytes32 h = _epochOn(1, EPOCH, 7); // typed: the record stages it on its first page
        for (uint256 i; i < 140; ++i) { // untyped: pending, more than one tracked page of them
            vm.warp(vm.getBlockTimestamp() + 10);
            bytes32 pid = keccak256(abi.encode("legacy-pending", i));
            LibD8Delivery.deliverUnattested(address(diamond), address(vpfi), 1e12, 1, CHAIN_BASE, 500 + i, REMITTER, pid);
        }
        _liveFresh(total + 1e18);
        bytes32 key = LibRewardCustody.legacyRecordKey(LibRewardCustody.legacyDomainKey(id), 1);
        uint256 before = _vaultFree(alice, address(vpfi));
        bool overflowSeen;
        uint256 paid;
        for (uint256 k; k < 8 && paid == 0; ++k) {
            paid = _claim(); // never reverts: each claim moves the slice one step
            if (RewardStagingViewFacet(address(diamond)).getStagingRecord(key).pendingOverflow) overflowSeen = true;
        }
        assertTrue(overflowSeen, "fixture-live: the slice's record passed more pending epochs than it tracks");
        assertEq(paid, total, "the claim still settles the whole slice");
        assertEq(_vaultFree(alice, address(vpfi)) - before, total, "delivered whole");
        (uint256 lf, ) = _legs(h);
        assertEq(lf, EPOCH, "the epoch the record held paid its fresh leg");
        (uint8 phase, , , ) = _dom(id);
        assertEq(phase, 0, "the domain is gone");
    }

    /// @dev Anyone may drive the slice home ahead of the settlement; the claim
    ///      then pays at once.
    function test_StepLegacySlice_DrivesTheSliceHome() public {
        uint256 id = _legacyScene();
        uint256 total = _legacyTotal();
        _epochOn(1, EPOCH, 7);
        _liveFresh(total + 1e18); // the slice prices by the SCHEDULE (~1e22 a day): the live sources must bear the whole
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.LegacySliceNotPending.selector, id));
        _domain().stepLegacySlice(id); // no domain yet: the slice has not met a settlement
        assertEq(_claim(), 0, "the claim opens the domain and prepares");
        address anyone = makeAddr("anyone");
        vm.prank(anyone);
        assertTrue(_domain().stepLegacySlice(id), "consumed by a stranger");
        (uint8 phase, , , uint256 ef) = _dom(id);
        assertEq(phase, uint8(LibVaipakam.DomainPhase.Resolving)); assertEq(ef, EPOCH);
        assertEq(_claim(), total, "and the claim pays at once");
    }

    /// @dev #3012 (Codex #3136 r1) — a funding wait reads as NO progress on every
    ///      retry, even with the slice's domain staging: the whole-window branch
    ///      defers on the delivered allowance before it would step the domain, so
    ///      no step runs and none is counted. Once the allowance is back the
    ///      sweep steps and settles.
    function test_TheForfeitSweep_ADeferredRetry_ReportsNoProgress_WithTheDomainStaging() public {
        uint256 id = _legacyScene();
        uint256 total = _legacyTotal();
        _mut().setRewardEntryForfeitedRaw(id);
        _mut().setLoanActiveLenderEntryId(LOAN, id);
        _epochOn(1, EPOCH, 7);
        _liveFresh(total + 1e18);
        (, bool progressed) = InteractionRewardsFacet(address(diamond)).sweepForfeitedInteractionRewards(LOAN);
        assertTrue(progressed, "the first sweep opens and prepares the domain");
        assertEq(_progress(id).legacyPhase, uint8(LibVaipakam.DomainPhase.Staging), "fixture: the domain is staging");
        _mut().setArmedFreshLedgerRaw(0, 0); // the delivered allowance is gone: the next chunk defers
        for (uint256 i; i < 2; ++i) {
            uint256 swept;
            (swept, progressed) = InteractionRewardsFacet(address(diamond)).sweepForfeitedInteractionRewards(LOAN);
            assertEq(swept, 0, "deferred");
            assertFalse(progressed, "a funding wait is no progress, retry after retry");
        }
        _mut().setArmedFreshLedgerRaw(total + 1e18, 0);
        (uint256 paid, bool moved) = InteractionRewardsFacet(address(diamond)).sweepForfeitedInteractionRewards(LOAN);
        assertTrue(moved, "funded again, the sweep steps");
        if (paid == 0) {
            (paid, moved) = InteractionRewardsFacet(address(diamond)).sweepForfeitedInteractionRewards(LOAN);
        }
        assertEq(paid, total, "and settles the slice");
    }

    /// @dev #3012 (Codex #3136 r2) — a consumption page that RUNS and changes
    ///      nothing (a record whose restoration window still blocks it, with a
    ///      preparation that leaves the blocked restoration unread) reports no
    ///      progress: the step measures the record around its page instead of
    ///      counting the call. The page is stood in for by an inert answer of
    ///      exactly that shape, so the sweep reaches it and nothing moves.
    function test_TheForfeitSweep_AnInertConsumptionPage_ReportsNoProgress() public {
        uint256 id = _legacyScene();
        uint256 total = _legacyTotal();
        _mut().setRewardEntryForfeitedRaw(id);
        _mut().setLoanActiveLenderEntryId(LOAN, id);
        _epochOn(1, EPOCH, 7);
        _liveFresh(total + 1e18);
        (, bool progressed) = InteractionRewardsFacet(address(diamond)).sweepForfeitedInteractionRewards(LOAN);
        assertTrue(progressed, "fixture: the first sweep opens and prepares the domain");
        vm.mockCall(
            address(diamond),
            abi.encodeWithSignature("consumeRecordInLegacyInternal(bytes32)"),
            abi.encode(uint256(0), false, true)
        );
        vm.mockCall(address(diamond), abi.encodeWithSignature("prepareRecordInDomainInternal(bytes32)"), "");
        uint256 swept;
        (swept, progressed) = InteractionRewardsFacet(address(diamond)).sweepForfeitedInteractionRewards(LOAN);
        assertEq(swept, 0, "nothing consumed");
        assertFalse(progressed, "a page that changed nothing is no progress");
        vm.clearMockedCalls();
        (swept, progressed) = InteractionRewardsFacet(address(diamond)).sweepForfeitedInteractionRewards(LOAN);
        assertTrue(progressed, "the real page moves the record");
        assertEq(swept, total, "and settles the slice");
    }

    /// @dev The forfeit sweep's whole-window branch consumes the slice's epochs
    ///      too: the treasury's epoch part is absorbed in place, the live part
    ///      from the live sources, the bucket credited the whole.
    function test_TheForfeitSweep_ConsumesTheSlicesEpochs() public {
        uint256 id = _legacyScene();
        uint256 total = _legacyTotal();
        _mut().setRewardEntryForfeitedRaw(id);
        _mut().setLoanActiveLenderEntryId(LOAN, id);
        bytes32 h = _epochOn(1, EPOCH, 7);
        _liveFresh(total + 1e18); // the slice prices by the SCHEDULE (~1e22 a day): the live sources must bear the whole
        uint256 bucketBefore = _cfg().getRecycleBucket();
        {
            (uint256 swept_, bool progressed_) =
                InteractionRewardsFacet(address(diamond)).sweepForfeitedInteractionRewards(LOAN);
            assertEq(swept_, 0, "the first sweep prepares");
            // #3012 — it moved nothing and still progressed (it opened and
            // prepared the slice's domain), and says so.
            assertTrue(progressed_, "a zero-value preparing sweep reports progress");
            LibRewardEntryProgress.EntryProgress memory p_ = _progress(id);
            assertEq(p_.legacyPhase, uint8(LibVaipakam.DomainPhase.Staging), "the view: a step is pending");
            assertTrue(p_.forfeited, "the view: forfeited");
            assertFalse(p_.processed, "the view: not settled yet");
        }
        {
            (uint256 swept_, bool progressed_) =
                InteractionRewardsFacet(address(diamond)).sweepForfeitedInteractionRewards(LOAN);
            assertEq(swept_, total, "the second consumes and settles");
            assertTrue(progressed_);
        }
        {
            // Settled: a further sweep does nothing, and says so.
            (uint256 swept_, bool progressed_) =
                InteractionRewardsFacet(address(diamond)).sweepForfeitedInteractionRewards(LOAN);
            assertEq(swept_, 0);
            assertFalse(progressed_, "a settled loan's sweep is a no-op");
            assertTrue(_progress(id).processed, "the view: settled");
        }
        assertEq(_cfg().getRecycleBucket() - bucketBefore, total, "the whole slice recycled");
        (uint256 lf, ) = _legs(h);
        assertEq(lf, EPOCH, "the epoch's leg recorded");
        (uint8 phase, , , ) = _dom(id);
        assertEq(phase, 0, "the domain is gone");
    }
}
