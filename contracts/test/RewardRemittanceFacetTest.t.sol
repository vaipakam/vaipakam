// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";

import {RewardRemittanceFacet} from "../src/facets/RewardRemittanceFacet.sol";
import {RewardIngressFacet} from "../src/facets/RewardIngressFacet.sol";
import {RewardRemittanceLensFacet} from "../src/facets/RewardRemittanceLensFacet.sol";
import {InteractionRewardsLensFacet} from "../src/facets/InteractionRewardsLensFacet.sol";
import {RewardReporterFacet} from "../src/facets/RewardReporterFacet.sol";
import {RewardCustodyFacet} from "../src/facets/RewardCustodyFacet.sol";
import {RewardAggregatorFacet} from "../src/facets/RewardAggregatorFacet.sol";
import {TreasuryFacet} from "../src/facets/TreasuryFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {VPFIToken} from "../src/token/VPFIToken.sol";
import {LibInteractionRewards} from "../src/libraries/LibInteractionRewards.sol";
import {ICrossChainMessenger} from "../src/crosschain/ICrossChainMessenger.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibRewardCustody} from "../src/libraries/LibRewardCustody.sol";
import {MockRewardMessenger} from "./mocks/MockRewardMessenger.sol";
import {MockCrossChainMessenger} from "./mocks/MockCrossChainMessenger.sol";
import {RemitWire} from "../src/crosschain/RemitWire.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibD8Delivery} from "./helpers/LibD8Delivery.sol";

/**
 * @title RewardRemittanceFacetTest — #776 PR1 (Base sender) unit coverage.
 * @notice Exercises the on-demand reward-budget remittance: the finalized
 *         per-chain slice math, idempotency, cap + auth + finalization gates,
 *         and the CCIP token-path send (delivered-vs-declared amount).
 */
contract RewardRemittanceFacetTest is SetupTest {
    RewardRemittanceFacet internal remit;
    RewardIngressFacet internal ingress;
    RewardRemittanceLensFacet rlens;
    MockRewardMessenger internal rewardMessenger; // data path (report/finalize)
    MockCrossChainMessenger internal ccip; // value path (token remittance)
    VPFIToken internal vpfiTok;

    uint32 internal constant CHAIN_BASE = 8453;
    uint32 internal constant CHAIN_ARB = 42161;
    uint32 internal constant CHAIN_OP = 10;

    uint256 internal constant CAP = 69_000_000 ether;

    address internal keeper = address(0xBEEF);
    address internal stranger = address(0xCAFE);

    function setUp() public {
        setupHelper();

        // VPFI token + fund the Base Diamond's pool.
        VPFIToken impl = new VPFIToken();
        ERC1967Proxy proxy = ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(impl), abi.encodeCall(
                VPFIToken.initialize,
                (address(this), address(this), address(this))
            )))));
        vpfiTok = VPFIToken(address(proxy));
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true);
        VPFITokenFacet(address(diamond)).setVPFIToken(address(vpfiTok));
        vpfiTok.mint(address(this), 100_000_000 ether);
        vpfiTok.transfer(address(diamond), 100_000_000 ether);

        // Reward mesh: canonical Base + data messenger + expected sources.
        rewardMessenger = new MockRewardMessenger(address(diamond));
        ccip = new MockCrossChainMessenger();
        remit = RewardRemittanceFacet(address(diamond));
        ingress = RewardIngressFacet(address(diamond));
        rlens = RewardRemittanceLensFacet(address(diamond));

        vm.chainId(CHAIN_BASE);
        _ensureRewardClockLaunched();

        RewardReporterFacet rep = RewardReporterFacet(address(diamond));
        rep.setBaseChainId(CHAIN_BASE);
        rep.setIsCanonicalRewardChain(true);
        rep.setRewardMessenger(address(rewardMessenger));
        // #776 — reward-budget rides the shared value-carrying
        // `crossChainMessenger` on its own dedicated reward-budget channel.
        TreasuryFacet(address(diamond)).setCrossChainMessenger(address(ccip));

        uint32[] memory chainIds = new uint32[](3);
        chainIds[0] = CHAIN_BASE;
        chainIds[1] = CHAIN_ARB;
        chainIds[2] = CHAIN_OP;
        RewardAggregatorFacet(address(diamond)).setExpectedSourceChainIds(chainIds);
        // #1566 slice 4 PR B — a canonical chain remits out of the custody
        // holder, bounded by what was funded: activate and fund the pool.
        activateRewardCustodyForTest(address(vpfiTok), 10_000_000 ether);

        vm.deal(address(this), 10 ether);
        vm.deal(keeper, 10 ether);
        vm.deal(stranger, 10 ether);
    }

    // ─── helpers ──────────────────────────────────────────────────────────

    /// @dev Finalize day `d` with BASE/ARB/OP lender+borrower numerators.
    event ChainReportArrivedAfterFinalization(uint32 indexed sourceChainId, uint256 indexed dayId, uint64 custodyEra);
    event ChainRecycledReported(
        uint32 indexed sourceChainId, uint256 indexed dayId, uint256 cumulative, uint256 forDayReported, uint256 dayCreditAccepted
    );

    function _finalizeDay1() internal {
        rewardMessenger.deliverChainReport(CHAIN_BASE, 1, 10e18, 5e18);
        rewardMessenger.deliverChainReport(CHAIN_ARB, 1, 20e18, 10e18);
        rewardMessenger.deliverChainReport(CHAIN_OP, 1, 30e18, 15e18);
        RewardAggregatorFacet(address(diamond)).finalizeDay(1);
    }

    function _days(uint256 d) internal pure returns (uint256[] memory a) {
        a = new uint256[](1);
        a[0] = d;
    }

    /// @dev #1566 transport epochs PR 3b (Codex #2232 r2) — finalize a RANGE.
    ///      The fan-out bound now applies to the FILTERED day list, so a test
    ///      of that bound needs every day it names to survive the filters;
    ///      otherwise an unfinalized day is refused first and the test asserts
    ///      the wrong refusal, which is exactly what it did before this round.
    function _finalizeDays(uint256 n) internal {
        for (uint256 d = 1; d <= n; ++d) {
            rewardMessenger.deliverChainReport(CHAIN_BASE, d, 10e18, 5e18);
            rewardMessenger.deliverChainReport(CHAIN_ARB, d, 20e18, 10e18);
            rewardMessenger.deliverChainReport(CHAIN_OP, d, 30e18, 15e18);
            RewardAggregatorFacet(address(diamond)).finalizeDay(d);
        }
    }

    // ─── slice math ─────────────────────────────────────────────────────────

    function test_Quote_ComputesRoleAwareSlice() public {
        _finalizeDay1();
        uint256 half = LibInteractionRewards.halfPoolForDay(1);
        // #1008 (S13) — the cap is disabled here (no ETH feed ⇒ threshold=max),
        // so `min(Δ_d,T)=Δ_d`. The per-chain budget CEILs each side using the
        // SAME floored `Δ_d = half·1e18/global` the claim's cumMin uses (Codex
        // #1147 r5 I1 / r8 L7). global lender = 60e18, borrower = 30e18; ARB =
        // 20/60 + 10/30.
        uint256 dL = (half * 1e18) / 60e18;
        uint256 dB = (half * 1e18) / 30e18;
        uint256 expectedArb = _ceilDiv(dL * 20e18, 1e18) + _ceilDiv(dB * 10e18, 1e18);
        (uint256 total, uint256[] memory perDay) = remit.quoteRewardBudget(
            CHAIN_ARB,
            _days(1)
        );
        assertEq(total, expectedArb, "arb slice");
        assertEq(perDay[0], expectedArb, "perDay");
        assertGt(expectedArb, 0, "non-zero");
    }

    /// #1008 — ceiling division, mirrors `LibInteractionRewards._ceilDiv`.
    function _ceilDiv(uint256 a, uint256 b) internal pure returns (uint256) {
        return a == 0 ? 0 : (a - 1) / b + 1;
    }

    function test_Quote_DeduplicatesRepeatedDays() public {
        _finalizeDay1();
        (uint256 single, ) = remit.quoteRewardBudget(CHAIN_ARB, _days(1));
        // Same day twice must NOT double-count — the send path marks the first
        // occurrence, so the quote counts day 1 exactly once.
        uint256[] memory dup = new uint256[](2);
        dup[0] = 1;
        dup[1] = 1;
        (uint256 total, uint256[] memory perDay) = remit.quoteRewardBudget(
            CHAIN_ARB,
            dup
        );
        assertEq(total, single, "duplicate day counted once");
        assertEq(perDay[0], single, "first occurrence carries the slice");
        assertEq(perDay[1], 0, "repeat contributes zero");
    }

    function test_QuoteRemittanceFee_ReturnsFeeAndTotal() public {
        _finalizeDay1();
        (uint256 expectedTotal, ) = remit.quoteRewardBudget(CHAIN_ARB, _days(1));
        (uint256 fee, uint256 total) = remit.quoteRemittanceFee(CHAIN_ARB, _days(1), CAP);
        assertEq(total, expectedTotal, "total matches quoteRewardBudget");
        assertEq(fee, ccip.fee(), "fee routed through the messenger");
        assertGt(total, 0, "non-zero remittable total");
    }

    /// @dev #2459 r1 — a B4 report that reaches the canonical chain after its day
    ///      FINALIZED still carries the reporting chain's live era: the era is
    ///      recorded, the day's figures are not applied, and nothing reverts (a
    ///      revert would roll the observation back and leave a message no retry
    ///      could deliver). Straddle: an off-list chain's late report lands its era too (#2618).
    function test_ALateB4Report_RecordsItsEra_NotItsFigures() public {
        rewardMessenger.deliverChainReport(CHAIN_BASE, 1, 10e18, 5e18);
        rewardMessenger.deliverChainReport(CHAIN_OP, 1, 30e18, 15e18);
        RewardAggregatorFacet agg = RewardAggregatorFacet(address(diamond));
        agg.forceFinalizeDay(1);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit ChainReportArrivedAfterFinalization(CHAIN_ARB, 1, 4);
        rewardMessenger.deliverChainReportB4(CHAIN_ARB, 1, 20e18, 10e18, 4);
        assertEq(agg.getChainCustodyEraReported(CHAIN_ARB), 4, "the era is observed");
        assertFalse(agg.isChainReported(1, CHAIN_ARB), "the late figures are not applied");
        (uint256 lender, ) = agg.getChainReport(1, CHAIN_ARB);
        assertEq(lender, 0, "nothing stored for the closed day");
        // #2618 — a chain off the expected list speaks for its own era too:
        // the list decides whose day figures count, not who may report.
        vm.expectEmit(true, true, false, true, address(diamond));
        emit ChainReportArrivedAfterFinalization(77777, 1, 9);
        rewardMessenger.deliverChainReportB4(77777, 1, 1, 1, 9);
        assertEq(agg.getChainCustodyEraReported(77777), 9, "an off-list chain's era is observed");
    }

    /// @dev #2459 r6 — a late B4 report still applies what it says about the
    ///      CHAIN — its recycled availability and its commitment retirement and
    ///      release cumulatives, one-way ratchets clamped against Base's own
    ///      instructions — and drops only the closed day's figures, so a chain
    ///      whose last report lands late (or that then detaches) never leaves
    ///      retired commitments outstanding.
    function test_ALateB4Report_AppliesTheChainsCumulatives_NotTheDays() public {
        TestMutatorFacet(address(diamond)).setChainConsumedRecycledRaw(CHAIN_ARB, 6e18, 6e18);
        RewardAggregatorFacet agg = RewardAggregatorFacet(address(diamond));
        agg.forceFinalizeDay(1);
        // #2459 r7 — the availability advance is named by its one event (the
        // indexer's source for the cumulative), with no day credit accepted.
        vm.expectEmit(true, true, false, true, address(diamond));
        emit ChainRecycledReported(CHAIN_ARB, 1, 9e18, 2e18, 0);
        rewardMessenger.deliverChainReportB4Full(CHAIN_ARB, 1, 20e18, 10e18, 9e18, 2e18, 4e18, 1e18, 4);
        (uint256 retired, uint256 released) = agg.getChainRecycledCommitRetirement(CHAIN_ARB);
        assertEq(retired, 4e18, "the retirement ratchet applies");
        assertEq(released, 1e18, "and the release ratchet");
        assertEq(agg.getChainOutstandingRecycledCommit(CHAIN_ARB), 2e18, "retired commitments leave the ledger");
        (uint256 reported, , , uint256 attributed) = agg.getChainRecycledLedger(CHAIN_ARB);
        assertEq(reported, 9e18, "the availability ratchet applies");
        assertEq(attributed, 0, "the closed day's attribution is dropped");
        assertFalse(agg.isChainReported(1, CHAIN_ARB), "and its figures are not applied");
    }

    /// @dev #1566 PR C revision — a rooted remittance carries the custody era the
    ///      DESTINATION last reported (its B4 day report), never the canonical
    ///      chain's own or a constant; an older report never lowers it.
    function test_ARemittance_CarriesTheDestinationsReportedEra() public {
        rewardMessenger.deliverChainReport(CHAIN_BASE, 1, 10e18, 5e18);
        rewardMessenger.deliverChainReportB4(CHAIN_ARB, 1, 20e18, 10e18, 3);
        rewardMessenger.deliverChainReport(CHAIN_OP, 1, 30e18, 15e18);
        RewardAggregatorFacet(address(diamond)).finalizeDay(1);
        RewardAggregatorFacet agg = RewardAggregatorFacet(address(diamond));
        assertEq(agg.getChainCustodyEraReported(CHAIN_ARB), 3, "the destination's reported era is recorded");
        assertEq(agg.getChainCustodyEraReported(CHAIN_OP), 0, "a pre-B4 report records none");
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), CAP);
        bytes memory wire = ccip.sentPayload(ccip.sentCount() - 1);
        (, RemitWire.D8 memory w) = abi.decode(wire, (uint256, RemitWire.D8));
        assertEq(w.intendedEra, 3, "stamped with the destination's era");
        rewardMessenger.deliverChainReport(CHAIN_BASE, 2, 10e18, 5e18);
        rewardMessenger.deliverChainReportB4(CHAIN_ARB, 2, 20e18, 10e18, 2); // an older era, delivered late
        assertEq(agg.getChainCustodyEraReported(CHAIN_ARB), 3, "an older report never lowers it");
    }

    function test_QuoteRemittanceFee_ZeroWhenNothingRemittable() public {
        _finalizeDay1();
        // Remit day 1, then re-quote it — nothing left to send → (0, 0).
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), CAP);
        (uint256 fee, uint256 total) = remit.quoteRemittanceFee(CHAIN_ARB, _days(1), CAP);
        assertEq(total, 0, "already-remitted day contributes 0");
        assertEq(fee, 0, "no fee when nothing to remit");
    }

    function test_QuoteRemittanceFee_RevertsOnUnfinalizedDay() public {
        _finalizeDay1();
        // Batch mixes finalized day 1 + unfinalized day 2 — must revert exactly
        // like remitRewardBudget, not silently drop day 2 and quote a fee.
        uint256[] memory d = new uint256[](2);
        d[0] = 1;
        d[1] = 2;
        vm.expectRevert(
            abi.encodeWithSelector(
                RewardRemittanceFacet.RewardDayNotFinalized.selector,
                uint256(2)
            )
        );
        remit.quoteRemittanceFee(CHAIN_ARB, d, CAP);
    }

    function test_QuoteRemittanceFee_RevertsWhenPoolNearlyExhausted() public {
        _finalizeDay1();
        (uint256 total, ) = remit.quoteRewardBudget(CHAIN_ARB, _days(1));
        // Leave only (total - 1) of the pool → the quote's cap guard must fire,
        // matching remitRewardBudget's RewardPoolCapExceeded.
        TestMutatorFacet(address(diamond)).setInteractionPoolPaidOut(CAP - total + 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                RewardRemittanceFacet.RewardPoolCapExceeded.selector,
                total,
                total - 1
            )
        );
        remit.quoteRemittanceFee(CHAIN_ARB, _days(1), CAP);
    }

    /// @notice #1944 c1 — an UNARMED day finalized near the 69M cap remits the
    ///         finalize-stamped FLOOR half (what the broadcast ships the mirror
    ///         and the mirror prices), not the raw schedule. Straddle: below the
    ///         cap the same day quotes the schedule slice, the two being equal.
    /// @dev    Mutation: read `halfPoolForDay` in the unarmed branch and the
    ///         quote is the schedule slice (four times the floor here); the send
    ///         then refuses at the cap, because that slice exceeds what is left.
    function test_AnExhaustedUnarmedDay_RemitsTheStampedFloor_NotTheSchedule() public {
        uint256 half = LibInteractionRewards.halfPoolForDay(1);
        uint256 snap = vm.snapshotState();
        _finalizeDay1();
        (uint256 scheduleSlice, ) = remit.quoteRewardBudget(CHAIN_ARB, _days(1));
        vm.revertToState(snap);

        // A quarter of the day's schedule (2·half) left: the floor is `half/2`,
        // its half `half/4`.
        uint256 left = half / 2;
        TestMutatorFacet(address(diamond)).setInteractionPoolPaidOut(CAP - left);
        _finalizeDay1();
        uint256 fh = left / 2;
        uint256 dL = (fh * 1e18) / 60e18;
        uint256 dB = (fh * 1e18) / 30e18;
        uint256 expected = _ceilDiv(dL * 20e18, 1e18) + _ceilDiv(dB * 10e18, 1e18);
        (uint256 total, ) = remit.quoteRewardBudget(CHAIN_ARB, _days(1));
        assertEq(total, expected, "the floor slice");
        // Relative, not absolute: each side's per-unit figure is floored before it is
        // scaled by the chain's numerator, so the two slices differ by rounding dust.
        assertApproxEqRel(total * 4, scheduleSlice, 1e9, "a quarter of the schedule slice, as the floor is of the schedule");
        assertGt(scheduleSlice, left, "fixture: the schedule slice would not fit what is left");

        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), CAP);
        assertEq(ccip.sentTokens(0)[0].amount, expected, "sent the floor slice the mirror prices");
    }

    function test_Slices_SumToFullDayEmission() public {
        _finalizeDay1();
        uint256 half = LibInteractionRewards.halfPoolForDay(1);
        (uint256 base, ) = remit.quoteRewardBudget(CHAIN_BASE, _days(1));
        (uint256 arb, ) = remit.quoteRewardBudget(CHAIN_ARB, _days(1));
        (uint256 op, ) = remit.quoteRewardBudget(CHAIN_OP, _days(1));
        uint256 sum = base + arb + op;
        // #1008 (S13) — Σ across chains ≈ both halves = the full day's emission,
        // within a bounded, ASYMMETRIC dust:
        //   - DOWN: the per-chain remittance uses the same floored `Δ_d =
        //     half·1e18/global` the claim uses; that floor loses up to
        //     `chainInterest/1e18` wei per side per chain, i.e. at most
        //     `Σ_chain chainInterest / 1e18 = globalInterest/1e18` per side.
        //   - UP: the per-side CEIL (I1 — never underfund a mirror) adds up to
        //     `#chains` wei per side.
        // globals: lender 60e18, borrower 30e18; 3 chains, 2 sides.
        uint256 downDust = (60e18 + 30e18) / 1e18; // 90
        uint256 upDust = 2 * 3; // per-side ceil × chains
        assertLe(sum, 2 * half + upDust, "never exceeds emission beyond ceil dust");
        assertApproxEqAbs(
            sum, 2 * half, downDust + upDust, "slices partition the pool (+/- dust)"
        );
    }

    // ─── happy path ─────────────────────────────────────────────────────────

    function test_Remit_SendsSliceOverCcipAndRecordsAccounting() public {
        _finalizeDay1();
        (uint256 expected, ) = remit.quoteRewardBudget(CHAIN_ARB, _days(1));

        uint256 diamondBefore = vpfiTok.balanceOf(address(diamond));
        address holder = RewardCustodyFacet(address(diamond)).rewardCustodyHolder();
        uint256 holderBefore = vpfiTok.balanceOf(holder);
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), CAP);

        // CCIP captured a single token-bearing send with the exact slice.
        assertEq(ccip.sentCount(), 1, "one send");
        ICrossChainMessenger.TokenAmount[] memory toks = ccip.sentTokens(0);
        assertEq(toks.length, 1, "one token");
        assertEq(toks[0].token, address(vpfiTok), "vpfi");
        assertEq(toks[0].amount, expected, "delivered == slice");

        // #1566 slice 4 PR B — VPFI leaves the custody HOLDER (through the
        // Diamond to the messenger in one transaction); the Diamond's own
        // balance is untouched. Accounting recorded.
        assertEq(vpfiTok.balanceOf(holder), holderBefore - expected, "holder debited");
        assertEq(vpfiTok.balanceOf(address(diamond)), diamondBefore, "diamond untouched");
        (, uint256 paidAfter) = RewardCustodyFacet(address(diamond)).armedFreshLedger();
        assertEq(paidAfter, expected, "the fresh share charged the delivered ledger");
        assertEq(rlens.getRewardBudgetRemitted(CHAIN_ARB, 1), expected, "marked");
        assertEq(rlens.getRewardBudgetRemittedTotal(CHAIN_ARB), expected, "total");
        assertEq(rlens.getRewardBudgetRemittedGlobal(), expected, "global");
    }

    function test_Remit_RefundsFeeOverpayment() public {
        _finalizeDay1();
        uint256 balBefore = address(this).balance;
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), CAP);
        // Mock fee is 0.001 ether; the rest refunds to the caller.
        assertEq(address(this).balance, balBefore - ccip.fee(), "surplus refunded");
    }

    // ─── idempotency ──────────────────────────────────────────────────────────

    function test_Remit_IsIdempotentPerChainDay() public {
        _finalizeDay1();
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), CAP);
        // A second remit of the same (chain, day) has nothing un-remitted left.
        vm.expectRevert(RewardRemittanceFacet.NothingToRemit.selector);
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), CAP);
        // The global accounting did not double-count.
        uint256 expected = rlens.getRewardBudgetRemitted(CHAIN_ARB, 1);
        assertEq(rlens.getRewardBudgetRemittedGlobal(), expected, "no double count");
    }

    // ─── gates ────────────────────────────────────────────────────────────────

    function test_Remit_RevertsOnUnfinalizedDay() public {
        _finalizeDay1(); // day 1 finalized, day 2 is not
        vm.expectRevert(
            abi.encodeWithSelector(
                RewardRemittanceFacet.RewardDayNotFinalized.selector,
                uint256(2)
            )
        );
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(2), CAP);
    }

    /// @dev #918 — a cap below the day's slice no longer refuses the send: it
    ///      sizes a PART. The day stays open (unmarked) owing the rest, and
    ///      the next send completes it.
    function test_Remit_ACapBelowTheSlice_SendsAPart() public {
        _finalizeDay1();
        (uint256 expected, ) = remit.quoteRewardBudget(CHAIN_ARB, _days(1));
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), expected - 1);
        assertEq(rlens.getRewardBudgetRemitted(CHAIN_ARB, 1), 0, "a part does not mark the day");
        (uint256 owed, ) = remit.quoteRewardBudget(CHAIN_ARB, _days(1));
        assertEq(owed, 1, "it owes the rest");
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), expected - 1);
        assertEq(rlens.getRewardBudgetRemitted(CHAIN_ARB, 1), expected, "the last part marks the whole");
        assertEq(rlens.getRewardBudgetRemittedGlobal(), expected, "counted once");
    }

    /// @dev #918 — the pool-cap gate is tested on the day's REMAINING OWED,
    ///      not on the part: an unarmed day whose whole exceeds what is left
    ///      of the pool is refused at its first part, exactly as a
    ///      whole-in-one send is, instead of sending early parts and stalling
    ///      half sent. Mutation: gate on the part (`st.fresh`) and the first
    ///      half-size part is admitted here.
    function test_Remit_APartIsGatedOnTheDaysRemainingOwed() public {
        _finalizeDay1();
        (uint256 total, ) = remit.quoteRewardBudget(CHAIN_ARB, _days(1));
        TestMutatorFacet(address(diamond)).setInteractionPoolPaidOut(CAP - total + 1);
        vm.expectRevert(
            abi.encodeWithSelector(RewardRemittanceFacet.RewardPoolCapExceeded.selector, total, total - 1)
        );
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), total / 2);
        vm.expectRevert(
            abi.encodeWithSelector(RewardRemittanceFacet.RewardPoolCapExceeded.selector, total, total - 1)
        );
        remit.quoteRemittanceFee(CHAIN_ARB, _days(1), total / 2);

        // With the whole day's room, a part goes, and the next part is tested
        // on what the day still owes against what is then left.
        TestMutatorFacet(address(diamond)).setInteractionPoolPaidOut(CAP - total);
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), total / 2);
        assertEq(rlens.getRewardBudgetRemitted(CHAIN_ARB, 1), 0, "a part does not mark the day");
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), total);
        assertEq(rlens.getRewardBudgetRemitted(CHAIN_ARB, 1), total, "the rest completes the day");
    }

    /// #918 (Codex #2959 r1) — a day sent in parts HOLDS the rest of its fresh
    /// in the pool between parts. Pool room fits Arbitrum's whole day and
    /// Optimism's whole day less one wei. Arbitrum's first part goes; without
    /// the hold Optimism's whole send would then fit the margin Arbitrum's
    /// second part needs, and Arbitrum's day could never be completed. With
    /// it, Optimism is refused instead and Arbitrum finishes.
    function test_Remit_APartlySentDayHoldsTheRestOfItsFreshInThePool() public {
        _finalizeDay1();
        (uint256 arb, ) = remit.quoteRewardBudget(CHAIN_ARB, _days(1));
        (uint256 op, ) = remit.quoteRewardBudget(CHAIN_OP, _days(1));
        TestMutatorFacet(address(diamond)).setInteractionPoolPaidOut(CAP - arb - op + 1);
        InteractionRewardsLensFacet ilens = InteractionRewardsLensFacet(address(diamond));
        uint256 before = ilens.getInteractionPoolRemaining();
        assertEq(before, arb + op - 1, "room before");

        uint256 half = arb / 2;
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), half);
        assertEq(rlens.getRemitDayFreshReserved(), arb - half, "the rest of the day is held");
        assertEq(rlens.getRewardBudgetRemittedGlobal(), half, "only the part is charged as sent");
        assertEq(ilens.getInteractionPoolRemaining(), before - arb, "the pool reads the whole day as used");

        vm.expectRevert(
            abi.encodeWithSelector(RewardRemittanceFacet.RewardPoolCapExceeded.selector, op, op - 1)
        );
        remit.remitRewardBudget{value: 1 ether}(CHAIN_OP, _days(1), CAP);

        // The held part needs no new room, so it goes however tight the pool is.
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), CAP);
        assertEq(rlens.getRewardBudgetRemitted(CHAIN_ARB, 1), arb, "the day completes");
        assertEq(rlens.getRemitDayFreshReserved(), 0, "a whole day holds nothing");
        assertEq(rlens.getRewardBudgetRemittedGlobal(), arb, "the whole is charged once");
        assertEq(ilens.getInteractionPoolRemaining(), before - arb, "the pool use is unchanged by completing");
    }

    function test_Remit_RevertsOnZeroCap() public {
        _finalizeDay1();
        vm.expectRevert(RewardRemittanceFacet.InvalidRemittanceCap.selector);
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), 0);
    }

    function test_Remit_RevertsOnEmptyDayList() public {
        _finalizeDay1();
        vm.expectRevert(RewardRemittanceFacet.EmptyDayList.selector);
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, new uint256[](0), CAP);
    }

    /// #1566 transport epochs PR 3b — the fan-out cap is a DESTINATION cost
    /// enforced at the SOURCE, because a transport payload is immutable: a
    /// mirror that refused an over-cap packet would refuse the same message on
    /// every re-execution. Straddled at the boundary, so the test pins the cap
    /// rather than merely the existence of a check.
    function test_Remit_RefusesADayListOverTheTransportFanoutCap() public {
        uint256 cap = LibRewardCustody.TRANSPORT_DAY_FANOUT_CAP;
        // Every named day must SURVIVE the filters, because the bound is on
        // what the destination receives, not on what was asked for.
        _finalizeDays(cap + 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.TransportDayFanoutExceeded.selector,
                cap + 1,
                cap
            )
        );
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _dayList(cap + 1), CAP);

        // Exactly AT the cap the same call gets past this check. Asserted as
        // "not refused by the cap" rather than "succeeds": what the call does
        // next depends on which of those days are finalized, and pinning that
        // here would be pinning the remittance rather than the bound.
        (bool ok, bytes memory err) = address(remit).call{value: 1 ether}(
            abi.encodeCall(RewardRemittanceFacet.remitRewardBudget, (CHAIN_ARB, _dayList(cap), CAP))
        );
        if (!ok && err.length >= 4) {
            assertTrue(
                bytes4(err) != IVaipakamErrors.TransportDayFanoutExceeded.selector,
                "a list exactly at the cap is admitted by the cap"
            );
        }
    }

    /// #1566 transport epochs PR 3b (Codex #2232 r1) — the QUOTE refuses what
    /// the send refuses. It is documented as a faithful dry run, and a bound
    /// living only on the send let it return a real fee for a batch the send
    /// was guaranteed to reject, which a keeper would then act on. Both halves
    /// now call one rule, so this is the second caller of the same function
    /// rather than a second copy of the check.
    function test_Quote_RefusesTheDayListTheSendRefuses() public {
        uint256 cap = LibRewardCustody.TRANSPORT_DAY_FANOUT_CAP;
        _finalizeDays(cap + 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.TransportDayFanoutExceeded.selector,
                cap + 1,
                cap
            )
        );
        remit.quoteRemittanceFee(CHAIN_ARB, _dayList(cap + 1), CAP);

        // The discovery view does NOT refuse - it is what a caller chunks
        // FROM - and it exposes exactly the chunking figure: as many non-zero
        // per-day entries as the list would fund (#2232 r16, one plan).
        (, uint256[] memory perDay) = remit.quoteRewardBudget(CHAIN_ARB, _dayList(cap + 1));
        uint256 funded;
        for (uint256 i; i < perDay.length; ++i) {
            if (perDay[i] != 0) ++funded;
        }
        assertEq(funded, cap + 1, "the budget quote shows how many days the list would fund");

        // At the cap the quote gets past the bound, exactly as the send does.
        (bool ok, bytes memory err) = address(remit).staticcall(
            abi.encodeCall(RewardRemittanceFacet.quoteRemittanceFee, (CHAIN_ARB, _dayList(cap), CAP))
        );
        if (!ok && err.length >= 4) {
            assertTrue(
                bytes4(err) != IVaipakamErrors.TransportDayFanoutExceeded.selector,
                "a list exactly at the cap is admitted by the bound"
            );
        }
    }

    // ─── #2232 r16 root arrest: ONE plan for the send and every quote ────────

    /// One list, four readers, one answer. The send, the fee quote and the two
    /// discovery views walk the SAME plan (`_planBatch`), so their figures
    /// agree by construction: a repeated day reads once, the two discovery
    /// views agree per day, the fee quote's total is the budget quote's, and
    /// the send then funds per day exactly what was quoted. Before this, four
    /// hand-copied walks each enforced a different subset of the rules - which
    /// is how a quote priced what the send refused three times running.
    function test_OnePlan_TheSendAndEveryQuoteAgree() public {
        _finalizeDays(3);
        uint256[] memory list = new uint256[](4);
        list[0] = 1;
        list[1] = 2;
        list[2] = 2; // a duplicate in the middle
        list[3] = 3;
        (uint256 total, uint256[] memory perDay) = remit.quoteRewardBudget(CHAIN_ARB, list);
        (uint256[] memory amounts, bool[] memory closeable) = remit.quoteRemitDayPlans(CHAIN_ARB, list, CAP);
        assertEq(perDay[2], 0, "a repeated day reads once");
        assertFalse(closeable[2], "and is not closeable twice");
        uint256 sum;
        for (uint256 i; i < list.length; ++i) {
            assertEq(amounts[i], perDay[i], "the two discovery views agree per day");
            sum += perDay[i];
        }
        assertGt(total, 0, "the fixture funds something");
        assertEq(total, sum, "the budget quote's total is its per-day sum");
        // The list funds three days, so the fee quote and the send refuse it
        // alike (#2821), and the caller sends one funded day at a time.
        bytes memory refusal = abi.encodeWithSelector(IVaipakamErrors.TransportDayFanoutExceeded.selector, 3, 1);
        vm.expectRevert(refusal);
        remit.quoteRemittanceFee(CHAIN_ARB, list, CAP);
        vm.expectRevert(refusal);
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, list, CAP);

        uint256[3] memory at = [uint256(0), 1, 3]; // each day's slot in `list`
        for (uint256 d = 1; d <= 3; ++d) {
            (, uint256 feeTotal) = remit.quoteRemittanceFee(CHAIN_ARB, _days(d), CAP);
            assertEq(feeTotal, perDay[at[d - 1]], "the fee quote's total is the same plan, day by day");
            remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(d), CAP);
            assertEq(rlens.getRewardBudgetRemitted(CHAIN_ARB, d), perDay[at[d - 1]], "each day funded exactly what was quoted");
        }
        assertEq(rlens.getRewardBudgetRemittedTotal(CHAIN_ARB), total, "and the sends moved exactly the quoted total");
    }

    /// An unfinalized day: the send and the fee quote refuse it by name, with
    /// the same day; the discovery views read it as zero - the tolerance the
    /// keeper's window scan relies on, now a stated rule of one walk rather
    /// than an accident of a separate one.
    function test_OnePlan_AnUnfinalizedDayRefusesTheSendAndTheFeeQuote_ReadsZeroInDiscovery() public {
        _finalizeDay1();
        uint256[] memory list = new uint256[](2);
        list[0] = 1;
        list[1] = 2; // not finalized
        vm.expectRevert(abi.encodeWithSelector(RewardRemittanceFacet.RewardDayNotFinalized.selector, 2));
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, list, CAP);
        vm.expectRevert(abi.encodeWithSelector(RewardRemittanceFacet.RewardDayNotFinalized.selector, 2));
        remit.quoteRemittanceFee(CHAIN_ARB, list, CAP);
        (uint256 total, uint256[] memory perDay) = remit.quoteRewardBudget(CHAIN_ARB, list);
        assertEq(perDay[1], 0, "discovery reads the unfinalized day as zero");
        assertEq(total, perDay[0], "and its total counts only what is fundable");
        (, bool[] memory closeable) = remit.quoteRemitDayPlans(CHAIN_ARB, list, CAP);
        assertFalse(closeable[1], "and does not call it closeable");
    }

    /// @dev A day list of `n` consecutive days from 1. The single-day `_days`
    ///      above names ONE day by id; this names a LENGTH, which is what the
    ///      fan-out bound is about.
    function _dayList(uint256 n) internal pure returns (uint256[] memory a) {
        a = new uint256[](n);
        for (uint256 i; i < n; ++i) a[i] = i + 1;
    }

    // ─── auth ─────────────────────────────────────────────────────────────────

    function test_Remit_RevertsForStranger() public {
        _finalizeDay1();
        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(
                RewardRemittanceFacet.NotRewardRemitter.selector,
                stranger
            )
        );
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), CAP);
    }

    function test_Remit_AllowsConfiguredKeeper() public {
        _finalizeDay1();
        remit.setRewardRemittanceKeeper(keeper);
        assertEq(rlens.getRewardRemittanceKeeper(), keeper, "keeper set");
        vm.prank(keeper);
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), CAP);
        assertGt(rlens.getRewardBudgetRemittedGlobal(), 0, "keeper remitted");
    }

    /// @dev #1638 — the global keeper pause stops the remittance keeper EOA,
    ///      leaves ADMIN able to remit, and the keeper's refused batch goes
    ///      through once the pause lifts.
    function test_Remit_KeeperRefusedWhileKeepersPaused_AdminStillRemits() public {
        _finalizeDay1();
        remit.setRewardRemittanceKeeper(keeper);
        AdminFacet(address(diamond)).setKeepersPaused(true);

        vm.prank(keeper);
        vm.expectRevert(IVaipakamErrors.KeepersPaused.selector);
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), CAP);
        assertEq(rlens.getRewardBudgetRemittedGlobal(), 0, "keeper refused, nothing moved");

        AdminFacet(address(diamond)).setKeepersPaused(false);
        vm.prank(keeper);
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), CAP);
        assertGt(rlens.getRewardBudgetRemittedGlobal(), 0, "keeper remits after unpause");
    }

    function test_Remit_AdminRemitsWhileKeepersPaused() public {
        _finalizeDay1();
        AdminFacet(address(diamond)).setKeepersPaused(true);
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), CAP);
        assertGt(rlens.getRewardBudgetRemittedGlobal(), 0, "admin unaffected by the keeper pause");
    }

    function test_SetKeeper_RequiresAdmin() public {
        vm.prank(stranger);
        vm.expectRevert();
        remit.setRewardRemittanceKeeper(keeper);
    }

    function test_Remit_RevertsOnMirror() public {
        _finalizeDay1();
        // Flip to a mirror deploy — remittance is Base-only. (#1566 slice 4
        // PR B: the setUp's activation froze the role; lifted raw here, since
        // the flip itself is not what this test pins.)
        TestMutatorFacet(address(diamond)).setRewardRoleChangesFrozenRaw(false);
        RewardReporterFacet(address(diamond)).setIsCanonicalRewardChain(false);
        vm.expectRevert(IVaipakamErrors.NotCanonicalRewardChain.selector);
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, _days(1), CAP);
    }

    function test_Remit_PayloadCarriesOnlyFundedDays() public {
        _finalizeDay1();
        // Day 1 passed twice — the second occurrence is skipped, so the payload
        // (the mirror's reconciliation record) must name day 1 exactly once, not
        // echo the caller's raw [1, 1].
        uint256[] memory dup = new uint256[](2);
        dup[0] = 1;
        dup[1] = 1;
        remit.remitRewardBudget{value: 1 ether}(CHAIN_ARB, dup, CAP);
        // #2828 — the payload is the d8 shape: the one funded day rides
        // inline. A payload echoing the caller's [1, 1] would have no way to
        // name day 1 twice; what this pins is that the day is 1.
        (uint256 tag, RemitWire.D8 memory w) = abi.decode(ccip.sentPayload(0), (uint256, RemitWire.D8));
        assertEq(tag, RemitWire.REMIT_WIRE_TAG_D8, "the inline-day wire");
        // #918 — a whole-in-one send: the day's whole is the part it carries.
        assertEq(w.dayWholeFresh + w.dayWholeRecycled, w.total, "the day's whole rides the wire");
        assertEq(w.dayId, 1, "the wire names only the funded day");
        assertEq(w.remitter, address(diamond), "the deployment's identity rides the wire");
        assertEq(w.intendedEra, 0, "the pre-registry era");
        assertGt(w.total, 0, "non-zero total");
        // The reservation's funded-day record names the same day the wire did.
        LibVaipakam.RemitReservation memory r = rlens.getRemitReservation(w.remitId);
        uint256 funded;
        uint256 at;
        for (uint256 i; i < r.dayIds.length; ++i) {
            if ((r.fundedDayBits[i >> 8] >> (i & 255)) & 1 == 1) {
                ++funded;
                at = i;
            }
        }
        assertEq(funded, 1, "the reservation funded one day");
        assertEq(r.dayIds[at], w.dayId, "the day it funded is the day the wire carried");
    }

    // ─── mirror-side ingress: the budget ingress (#776 PR2, #2828) ─────────

    // A code-bearing stand-in for the registered receiver — `setRewardRemittance
    // Receiver` rejects EOAs, so the gate test needs a contract address.
    function _rcv() internal view returns (address) {
        return address(ccip);
    }

    /// @dev A budget delivery on the d8 wire, the only budget shape
    ///      the remittance receiver accepts, filed in the live era. Returns
    ///      the packet stamp.
    function _d8(
        address token,
        uint256 amount,
        uint256 dayId,
        uint256 sourceChainId,
        uint256 remitId,
        address remitter,
        uint256 recycled,
        uint256 fresh,
        bytes32 messageId
    ) internal returns (bytes32 h) {
        h = LibD8Delivery.deliver(
            address(diamond),
            LibD8Delivery.Delivery({
                token: token,
                amount: amount,
                dayId: dayId,
                sourceChainId: sourceChainId,
                remitId: remitId,
                remitter: remitter,
                recycled: recycled,
                fresh: fresh,
                messageId: messageId,
                era: 0
            })
        );
    }

    function test_SetReceiver_RequiresAdmin() public {
        vm.prank(stranger);
        vm.expectRevert();
        remit.setRewardRemittanceReceiver(_rcv());
    }

    function test_SetReceiver_RejectsEOA() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                RewardRemittanceFacet.RewardReceiverNotContract.selector,
                address(0xEEEE)
            )
        );
        remit.setRewardRemittanceReceiver(address(0xEEEE));
    }

    function test_Ingress_RecordsReceivedFromRegisteredReceiver() public {
        address rcv = _rcv();
        remit.setRewardRemittanceReceiver(rcv);
        assertEq(rlens.getRewardRemittanceReceiver(), rcv, "receiver set");
        vm.prank(rcv);
        _d8(address(vpfiTok), 123e18, 1, CHAIN_BASE, 0, address(0xBA5E), 0, 123e18, bytes32(0));
        assertEq(rlens.getRewardBudgetReceivedTotal(), 123e18, "recorded total");
    }

    function test_Ingress_RevertsForNonReceiver() public {
        remit.setRewardRemittanceReceiver(_rcv());
        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(
                RewardIngressFacet.NotRewardRemittanceReceiver.selector,
                stranger
            )
        );
        _d8(address(vpfiTok), 1e18, 1, CHAIN_BASE, 0, address(0xBA5E), 0, 1e18, bytes32(0));
    }

    function test_Ingress_RevertsOnTokenMismatch() public {
        address rcv = _rcv();
        remit.setRewardRemittanceReceiver(rcv);
        vm.prank(rcv);
        vm.expectRevert(
            abi.encodeWithSelector(
                RewardIngressFacet.RewardBudgetTokenMismatch.selector,
                address(vpfiTok),
                address(0xDEAD)
            )
        );
        _d8(address(0xDEAD), 1e18, 1, CHAIN_BASE, 0, address(0xBA5E), 0, 1e18, bytes32(0));
    }

    receive() external payable {}
}
