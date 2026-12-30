// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestAccessLevel} from "./helpers/LibTestAccessLevel.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {LibTestStorageSlots} from "./helpers/LibTestStorageSlots.sol";
import {LibLoanFigures} from "../src/libraries/LibLoanFigures.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {LibTestRefuse} from "./helpers/RefusingReceiver.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {Vm} from "forge-std/Vm.sol";
import {LibTestSlotFill} from "./helpers/LibTestSlotFill.sol";
import {InstantMarketBase} from "./InstantMarketTest.t.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {MarketLedgerFacet} from "../src/facets/MarketLedgerFacet.sol";
import {InstantMarketFacet} from "../src/facets/InstantMarketFacet.sol";
import {InstantFillFacet} from "../src/facets/InstantFillFacet.sol";
import {InstantTakeoverFacet} from "../src/facets/InstantTakeoverFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {OfferPriceGuardFacet} from "../src/facets/OfferPriceGuardFacet.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {RateLinkFacet} from "../src/facets/RateLinkFacet.sol";
import {OracleAdminFacet} from "../src/facets/OracleAdminFacet.sol";
import {RegistryKeys} from "../src/governance/RegistryKeys.sol";
import {MockProtocolRegistry} from "./mocks/MockProtocolRegistry.sol";
import {MockRateReferenceLink} from "./mocks/MockRateReferenceLink.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LenderCashOutFacet} from "../src/facets/LenderCashOutFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibSaleInstruction} from "../src/libraries/LibSaleInstruction.sol";
import {AggregatorAdapterFactoryFacet} from "../src/facets/AggregatorAdapterFactoryFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {AggregatorAdapterImplementation} from "../src/AggregatorAdapterImplementation.sol";

/**
 * @title  InstantTakeoverTest
 * @notice Instant market (#3656, design §7) — a lender hands an instant-market
 *         loan to another lender's slot at face value.
 */
contract InstantTakeoverTest is InstantMarketBase {
    uint256 internal constant PRINCIPAL = 1000 ether;

    /// @dev `lender`'s slot lends PRINCIPAL to `taker` at 5%; `lender2` has a
    ///      slot with the takeover consent unless `consent` is false.
    function _openAndOffer(uint256 incomingRate, uint32 incomingDays, bool consent)
        internal
        returns (uint256 loanId)
    {
        _slot(lender, 500, PRINCIPAL, true);
        _slotWith(lender2, incomingRate, PRINCIPAL, incomingDays, consent);
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        (, InstantMarketFacet.InstantFill[] memory fills) = _borrow(_req(PRINCIPAL, 2000 ether, 700, PRINCIPAL), srcs);
        loanId = fills[0].loanId;
        // SetupTest pins the loan-to-value read at 66.66%; this loan's real
        // figure is 50% (1:1 prices, 2:1 collateral), the slot's limit.
        _mockLtv(MAX_INIT_LTV_BPS);
    }

    function _mockLtv(uint256 ltv) internal {
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector), abi.encode(ltv));
    }

    function _slotWith(address who, uint256 rateBps, uint256 maxExposure, uint32 maxDays, bool consent) internal {
        _slotWithTerms(who, rateBps, maxExposure, maxDays, consent, LibVaipakam.IntentRateTerms(0, 0, false));
    }

    function _slotWithTerms(
        address who,
        uint256 rateBps,
        uint256 maxExposure,
        uint32 maxDays,
        bool consent,
        LibVaipakam.IntentRateTerms memory terms
    ) internal {
        vm.prank(who);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, maxExposure, rateBps, MAX_INIT_LTV_BPS,
            maxDays, MIN_FILL, false, 0, true, true, terms, type(uint64).max
        );
        ERC20Mock(mockERC20).mint(who, maxExposure);
        vm.prank(who);
        ERC20(mockERC20).approve(address(diamond), maxExposure);
        vm.prank(who);
        LibTestOfferPost.addLendingBalance(address(diamond), mockERC20, maxExposure);
        if (consent) {
            vm.prank(who);
            InstantMarketFacet(address(diamond)).setInstantSlot(
                mockERC20, mockCollateralERC20, 0, false, false, true, true, type(uint64).max
            );
        }
    }

    function _takeover(address caller, uint256 loanId, address incoming) internal {
        vm.prank(caller);
        InstantTakeoverFacet(address(diamond)).takeoverInstant(
            loanId, incoming, 0, uint64(vm.getBlockTimestamp() + 1 hours)
        );
    }

    /// @dev The incoming slot pays exactly the principal into the outgoing
    ///      holder's vault; the position moves on the same loan record with
    ///      every term unchanged; the outgoing holder's earned interest is
    ///      reported as their seller claim; the ledger keeps the loan
    ///      instant and slot-lent.
    function test_takeoverMovesTheLoanAtFaceValue() public {
        uint256 loanId = _openAndOffer(500, TERM, true);
        LibVaipakam.Loan memory before = _loan(loanId);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);

        uint256 holderVaultBefore = _vaultBal(lender, mockERC20);
        uint256 incomingVaultBefore = _vaultBal(lender2, mockERC20);
        vm.recordLogs();
        _takeover(lender, loanId, lender2);

        assertEq(_vaultBal(lender, mockERC20) - holderVaultBefore, PRINCIPAL, "holder paid face value");
        assertEq(incomingVaultBefore - _vaultBal(lender2, mockERC20), PRINCIPAL, "slot capital paid it");

        LibVaipakam.Loan memory afterLoan = _loan(loanId);
        assertEq(afterLoan.lender, lender2, "position moved");
        assertEq(afterLoan.borrower, taker, "borrower unchanged");
        assertEq(afterLoan.principal, before.principal, "principal unchanged");
        assertEq(afterLoan.interestRateBps, before.interestRateBps, "rate unchanged");
        assertEq(afterLoan.durationDays, before.durationDays, "term unchanged");
        assertEq(afterLoan.collateralAmount, before.collateralAmount, "collateral unchanged");

        bool seen;
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(LibTestSlotFill.statedFor(logs, loanId), 1, "one fill, one waiting time");
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] != InstantTakeoverFacet.InstantTakenOver.selector) continue;
            (uint8 slot, uint256 paid, uint256 earned) = abi.decode(logs[i].data, (uint8, uint256, uint256));
            assertEq(slot, 0);
            assertEq(paid, PRINCIPAL, "paid reported");
            assertGt(earned, 0, "earned interest left as a seller claim");
            seen = true;
        }
        assertTrue(seen, "event emitted");

        (uint256 lent, uint256 fromSlots, uint256 instant) =
            MarketLedgerFacet(address(diamond)).getPairLedger(mockERC20, mockCollateralERC20);
        assertEq(lent, PRINCIPAL, "lent unchanged");
        assertEq(fromSlots, PRINCIPAL, "still slot-lent, now from the incoming slot");
        assertEq(instant, PRINCIPAL, "still instant");

        // #3714 / #3811 — live principal moves with the loan: out of the
        // outgoing slot, into the incoming one at the principal outstanding;
        // the incoming owner's lending balance paid it.
        (, uint256 outCouldFill, uint256 outLive) =
            MarketLedgerFacet(address(diamond)).getSlotLedger(lender, mockERC20, mockCollateralERC20, 0);
        (, uint256 inCouldFill, uint256 inLive) =
            MarketLedgerFacet(address(diamond)).getSlotLedger(lender2, mockERC20, mockCollateralERC20, 0);
        assertEq(outLive, 0, "outgoing slot holds nothing");
        assertEq(inLive, afterLoan.principal, "incoming slot holds the principal outstanding");
        assertEq(inLive + outLive, fromSlots, "lent from slots is the sum of live");
        assertEq(
            LendingBalanceFacet(address(diamond)).getLendingBalance(lender2, mockERC20),
            0,
            "the incoming owner's lending balance paid it"
        );
        assertEq(inCouldFill, 0, "so its slot has nothing it could fill");
        (, uint256 available, , , ) = MarketLedgerFacet(address(diamond)).getMarketLedger(mockERC20);
        assertEq(available, outCouldFill + inCouldFill, "available is the sum of the owners' shares");
    }

    /// @dev The incoming owner's position is minted without asking it.
    function test_takeoverMintsToASlotOwnerThatRefusesNfts() public {
        uint256 loanId = _openAndOffer(500, TERM, true);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        LibTestRefuse.refuse(lender2);
        _takeover(lender, loanId, lender2);
        assertEq(IERC721(VaipakamNFTFacet(address(diamond)).positionNFT()).ownerOf(_loan(loanId).lenderTokenId), lender2);
    }

    /// @dev A takeover is a fill of the incoming slot, so it runs the same
    ///      calm-price check as any other fill of that slot: with no recent
    ///      hourly checkpoints for the pair it is refused.
    function test_refusedWithoutRecentPriceCheckpoints() public {
        uint256 loanId = _openAndOffer(500, TERM, true);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        vm.expectRevert(
            abi.encodeWithSelector(
                OfferPriceGuardFacet.IntentPairNoCheckpoint.selector, mockERC20, mockCollateralERC20
            )
        );
        _takeover(lender, loanId, lender2);
    }

    /// @dev The takeover runs the one new-loan check the accept runs, read
    ///      live and branch-aware, not a fixed 1.5 default: in the
    ///      depth-tiered regime a new loan is admitted at health factor 1.0
    ///      (the tier cap is the binding buffer), so a tiered loan at 1.2 is
    ///      taken on as new.
    function test_tieredLoanIsTakenOnAtTheTieredFloor() public {
        address[] memory paa = new address[](2);
        paa[0] = mockERC20;
        paa[1] = mockCollateralERC20;
        ConfigFacet(address(diamond)).setPaaAssets(paa);
        LibTestAccessLevel.mockFirst(address(diamond), mockERC20, mockCollateralERC20);
        ConfigFacet(address(diamond)).setDepthTieredLtvEnabled(true);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(CollateralConcentrationFacet.newLoanFigures.selector),
            abi.encode(
                LibLoanFigures.Figures({
                    capBps: 6500,
                    lineBps: 8500,
                    healthFloor: 1e18,
                    tier: 3,
                    figureTier: 3,
                    lendingTier: 3,
                    level: 0,
                    loweredCapBinds: false
                })
            )
        );
        _mockLtv(MAX_INIT_LTV_BPS);
        uint256 loanId = _openAndOffer(500, TERM, true);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector), abi.encode(1.2e18)
        );
        _takeover(lender, loanId, lender2);
        assertEq(_loan(loanId).lender, lender2, "taken on as new");
    }

    function test_refusedWithoutTakeoverConsent() public {
        uint256 loanId = _openAndOffer(500, TERM, false);
        vm.expectRevert(InstantTakeoverFacet.InstantTakeoverNotOffered.selector);
        _takeover(lender, loanId, lender2);
    }

    function test_refusedWhenLoanRateBelowSlotMinimum() public {
        uint256 loanId = _openAndOffer(600, TERM, true);
        vm.expectRevert(
            abi.encodeWithSelector(InstantTakeoverFacet.InstantTakeoverRateBelowSlot.selector, 500, 600)
        );
        _takeover(lender, loanId, lender2);
    }

    /// #3635 A — a linked incoming slot admits the loan at its EFFECTIVE
    /// floor for the term the loan has left, and refuses by name while its
    /// link cannot be used (#3782 review).
    function test_linkedSlotFloorBindsTheTakeover() public {
        MockRateReferenceLink ref = new MockRateReferenceLink();
        MockProtocolRegistry(OracleAdminFacet(address(diamond)).getProtocolRegistry()).setPointer(
            RegistryKeys.RATE_REFERENCE, address(ref)
        );
        ref.setTermAverage(5e16);
        ref.setLinked(7e16, 0); // 7% + 1 point margin -> effective floor 8%
        _slot(lender, 500, PRINCIPAL, true);
        _slotWithTerms(lender2, 300, PRINCIPAL, TERM, true, LibVaipakam.IntentRateTerms(1, 100, false));
        _age();
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
        (, InstantMarketFacet.InstantFill[] memory fills) = _borrow(_req(PRINCIPAL, 2000 ether, 700, PRINCIPAL), srcs);
        uint256 loanId = fills[0].loanId;
        _mockLtv(MAX_INIT_LTV_BPS);

        vm.expectRevert(
            abi.encodeWithSelector(InstantTakeoverFacet.InstantTakeoverRateBelowSlot.selector, 500, 800)
        );
        _takeover(lender, loanId, lender2);

        ref.setLinked(0, 1); // the reference is unavailable: fail closed
        vm.expectRevert(abi.encodeWithSelector(RateLinkFacet.RateLinkUnavailable.selector, uint8(1)));
        _takeover(lender, loanId, lender2);
    }

    function test_refusedWhenDueDatePastSlotTerm() public {
        uint256 loanId = _openAndOffer(500, 10, true);
        vm.expectPartialRevert(InstantTakeoverFacet.InstantTakeoverTermPastSlot.selector);
        _takeover(lender, loanId, lender2);
    }

    // ─── The last day of a loan taken on ─────────────────────────────────

    /// @dev The loan as one of `durationDays`, due in `daysLeft`.
    function _reterm(uint256 loanId, uint256 durationDays, uint256 daysLeft) internal {
        LibVaipakam.Loan memory l = _loan(loanId);
        l.durationDays = durationDays;
        l.startTime = uint64(vm.getBlockTimestamp() + daysLeft * 1 days - durationDays * 1 days);
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
    }

    /// @dev Opens the loan a year on, so a one-year loan can lie in the past.
    function _openLate(uint32 incomingDays) internal returns (uint256 loanId) {
        loanId = _openAndOffer(500, incomingDays, true);
        vm.warp(vm.getBlockTimestamp() + 400 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
    }

    function _latest(uint256 termDays) internal view returns (uint256) {
        return vm.getBlockTimestamp() + termDays * 1 days;
    }

    /// @dev A seven-day slot and a one-year loan in its last week: the due
    ///      date fits, the last day of grace does not.
    function test_lastDay_yearLoanInItsLastWeek_refusedForAWeekSlot() public {
        uint256 loanId = _openLate(7);
        _reterm(loanId, 365, 6);
        bytes memory expected = abi.encodeWithSelector(
            LoanClockFacet.LoanEndsPastBuyerTerms.selector,
            loanId,
            vm.getBlockTimestamp() + 36 days,
            vm.getBlockTimestamp() + 8 days
        );
        (bool accepted, bytes memory refusal,, uint256 dueAt, uint256 graceEndsAt) =
            LenderCashOutFacet(address(diamond)).previewTakeover(loanId, lender, lender2, 0);
        assertFalse(accepted);
        assertEq(refusal, expected, "the preview names both days");
        assertEq(dueAt, vm.getBlockTimestamp() + 6 days, "due date");
        assertEq(graceEndsAt, vm.getBlockTimestamp() + 36 days, "last day of grace");
        vm.expectRevert(expected);
        _takeover(lender, loanId, lender2);
    }

    /// @dev A ninety-day slot takes a one-year loan with 67 days left (its
    ///      last day is the slot's own) and not one with 68.
    function test_lastDay_ninetyDaySlot_boundary() public {
        uint256 loanId = _openLate(90);
        LenderCashOutFacet door = LenderCashOutFacet(address(diamond));
        _reterm(loanId, 365, 68);
        (, bytes memory refusal,,,) = door.previewTakeover(loanId, lender, lender2, 0);
        assertEq(bytes4(refusal), LoanClockFacet.LoanEndsPastBuyerTerms.selector, "68 days left");
        _reterm(loanId, 365, 67);
        (, refusal,,,) = door.previewTakeover(loanId, lender, lender2, 0);
        assertTrue(bytes4(refusal) != LoanClockFacet.LoanEndsPastBuyerTerms.selector, "67 days left");
    }

    /// @dev A lend-until nearer than the longest term sets the latest due
    ///      date, and the grace is that shorter loan's.
    function test_lastDay_lendUntilNearerThanTheTerm() public {
        uint256 loanId = _openLate(90);
        uint64 until = uint64(vm.getBlockTimestamp() + 20 days);
        vm.prank(lender2);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, PRINCIPAL, 500, MAX_INIT_LTV_BPS,
            90, MIN_FILL, false, until, true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        vm.prank(lender2);
        InstantMarketFacet(address(diamond)).setInstantSlot(
            mockERC20, mockCollateralERC20, 0, false, false, true, true, type(uint64).max
        );
        _age();
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        _reterm(loanId, 365, 10);
        (, bytes memory refusal,,,) =
            LenderCashOutFacet(address(diamond)).previewTakeover(loanId, lender, lender2, 0);
        assertEq(
            refusal,
            abi.encodeWithSelector(
                LoanClockFacet.LoanEndsPastBuyerTerms.selector,
                loanId,
                vm.getBlockTimestamp() + 40 days,
                uint256(until) + 1 days
            )
        );
    }

    /// @dev Paused time moves the loan's last day, so it counts here too.
    function test_lastDay_countsPausedTime() public {
        uint256 loanId = _openLate(90);
        _reterm(loanId, 365, 67);
        LoanClockFacet clock = LoanClockFacet(address(diamond));
        clock.requireStandingBuyerEnd(loanId, _latest(90));
        vm.prank(owner);
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(owner);
        AdminFacet(address(diamond)).unpause();
        (uint256 dueAt, uint256 endsAt, uint256 latestEnd) = clock.standingBuyerEnd(loanId, _latest(90));
        assertEq(dueAt, _latest(67), "the day of pause is added");
        assertEq(endsAt, latestEnd, "still the slot's own last day");
        // The same pause against a latest due date fixed before it.
        vm.expectPartialRevert(LoanClockFacet.LoanEndsPastBuyerTerms.selector);
        clock.requireStandingBuyerEnd(loanId, _latest(89));
    }

    /// @dev A part day at the end of the latest due date names no longer
    ///      grace: the length counts whole days.
    function test_lastDay_wholeDaysRoundedDown() public {
        uint256 loanId = _openLate(90);
        (,, uint256 latestEnd) =
            LoanClockFacet(address(diamond)).standingBuyerEnd(loanId, _latest(30) - 1);
        assertEq(latestEnd, _latest(30) - 1 + 1 days, "29 whole days: one day of grace");
    }

    function test_refusedWhenLtvAboveSlotLimit() public {
        uint256 loanId = _openAndOffer(500, TERM, true);
        _mockLtv(MAX_INIT_LTV_BPS + 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                InstantTakeoverFacet.InstantTakeoverLtvAboveSlot.selector, MAX_INIT_LTV_BPS + 1, MAX_INIT_LTV_BPS
            )
        );
        _takeover(lender, loanId, lender2);
    }

    function test_refusedIntoTheBorrower() public {
        uint256 loanId = _openAndOffer(500, TERM, true);
        vm.expectRevert(abi.encodeWithSelector(InstantTakeoverFacet.InstantTakeoverSameParty.selector, taker));
        _takeover(lender, loanId, taker);
    }

    function test_refusedForANonInstantLoan() public {
        vm.expectRevert(abi.encodeWithSelector(InstantTakeoverFacet.InstantLoanNotEligible.selector, 999));
        _takeover(lender, 999, lender2);
    }

    /// @dev The standing-intent fill switch stops a takeover drawing the
    ///      incoming slot's capital, as it stops a match.
    function test_refusedWhenIntentFillsOff() public {
        uint256 loanId = _openAndOffer(500, TERM, true);
        vm.prank(owner);
        LenderIntentFacet(address(diamond)).setLenderIntentEnabled(false);
        vm.expectRevert(abi.encodeWithSignature("FunctionDisabled(uint8)", uint8(4)));
        _takeover(lender, loanId, lender2);
    }

    /// @dev A locked incoming account opens no new commitment, so its slot
    ///      cannot take a loan over.
    function test_refusedWhenTheIncomingAccountIsLocked() public {
        uint256 loanId = _openAndOffer(500, TERM, true);
        LibTestProtection.enable(address(diamond), lender2, 2 days);
        LibTestProtection.lock(address(diamond), lender2, lender2);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, lender2));
        _takeover(lender, loanId, lender2);
    }

    function test_refusedWhenMarketOff() public {
        uint256 loanId = _openAndOffer(500, TERM, true);
        vm.prank(owner);
        InstantMarketFacet(address(diamond)).setInstantMarketEnabled(false);
        vm.expectRevert(InstantMarketFacet.InstantMarketDisabled.selector);
        _takeover(lender, loanId, lender2);
    }

    /// @dev #3790 K2 — anyone may carry out the holder's FaceValue
    ///      instruction; the holder is paid face value whoever runs it, and
    ///      the instruction is spent. A keeper holding the old approval and
    ///      no instruction is refused like any stranger.
    function test_anyoneRunsTheHoldersFaceValueInstruction() public {
        uint256 loanId = _openAndOffer(500, TERM, true);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        address keeper = makeAddr("takeover-keeper");
        vm.prank(lender);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
        vm.prank(lender);
        ProfileFacet(address(diamond)).approveKeeper(keeper, LibVaipakam.KEEPER_ACTION_ALL);
        vm.prank(lender);
        ProfileFacet(address(diamond)).setLoanKeeperEnabled(loanId, keeper, true);
        vm.expectRevert(abi.encodeWithSelector(LibSaleInstruction.SaleInstructionNotLive.selector, loanId));
        _takeover(keeper, loanId, lender2);

        // An AtPrice instruction does not let anyone run a takeover.
        vm.prank(lender);
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.AtPrice, 9_000, 0, uint64(vm.getBlockTimestamp() + 1 days)
        );
        vm.expectRevert(abi.encodeWithSelector(LibSaleInstruction.SaleInstructionNotLive.selector, loanId));
        _takeover(keeper, loanId, lender2);

        vm.prank(lender);
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.FaceValue, 0, 0, uint64(vm.getBlockTimestamp() + 1 days)
        );
        uint256 holderVaultBefore = _vaultBal(lender, mockERC20);
        _takeover(makeAddr("anyone"), loanId, lender2);
        assertEq(_vaultBal(lender, mockERC20) - holderVaultBefore, PRINCIPAL, "holder paid face value");
        assertEq(_loan(loanId).lender, lender2, "position moved");
        (LibVaipakam.SaleInstruction memory ins, , ) = LenderCashOutFacet(address(diamond)).getSaleInstruction(loanId);
        assertEq(uint8(ins.kind), 0, "spent");
    }

    /// @dev W4 review — the face value an instruction promises is measured
    ///      where it lands: a payout leg that delivers less than the
    ///      principal (a fee on the transfer, here a transfer that moves
    ///      nothing) refuses the takeover, and the position stays put.
    function test_faceValueInstructionRefusesAShortArrival() public {
        uint256 loanId = _openAndOffer(500, TERM, true);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        vm.prank(lender);
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.FaceValue, 0, 0, uint64(vm.getBlockTimestamp() + 1 days)
        );
        address holderVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        vm.mockCall(
            mockERC20, abi.encodeWithSelector(ERC20.transfer.selector, holderVault, PRINCIPAL), abi.encode(true)
        );
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.TokenDeliveryShort.selector, mockERC20, PRINCIPAL, 0));
        _takeover(makeAddr("anyone"), loanId, lender2);
        vm.clearMockedCalls();
        assertEq(_loan(loanId).lender, lender, "position stays with the holder");
    }

    /// @dev The holder's own takeover is at face value too: a payout leg that
    ///      delivers less than the principal refuses it.
    function test_holdersOwnTakeoverRefusesAShortArrival() public {
        uint256 loanId = _openAndOffer(500, TERM, true);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        address holderVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        vm.mockCall(
            mockERC20, abi.encodeWithSelector(ERC20.transfer.selector, holderVault, PRINCIPAL), abi.encode(true)
        );
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.TokenDeliveryShort.selector, mockERC20, PRINCIPAL, 0));
        _takeover(lender, loanId, lender2);
        vm.clearMockedCalls();
        assertEq(_loan(loanId).lender, lender, "position stays with the holder");
    }

    /// @dev A payment still waiting in a payer's vault is the holder's: the
    ///      takeover and its preview refuse until it is released.
    function test_refusedWhileAPaymentWaits() public {
        uint256 loanId = _openAndOffer(500, TERM, true);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        bytes32 waiting = LibTestStorageSlots.parkedHeldCount(loanId);
        vm.store(address(diamond), waiting, bytes32(uint256(2)));
        bytes memory want =
            abi.encodeWithSelector(IVaipakamErrors.HeldLenderLegsParked.selector, loanId, uint256(2));
        vm.expectRevert(want);
        InstantTakeoverFacet(address(diamond)).requireTakeoverAdmissible(loanId, lender, lender2, 0);
        vm.expectRevert(want);
        _takeover(lender, loanId, lender2);

        vm.store(address(diamond), waiting, bytes32(0));
        _takeover(lender, loanId, lender2);
        assertEq(_loan(loanId).lender, lender2, "open once it is released");
    }

    /// @dev #3790 K2 — the FaceValue instruction obeys its earliest time and
    ///      the holder lock.
    function test_faceValueInstructionWaitsAndStopsUnderTheLock() public {
        _faceValueInstructionWaitsAndStopsUnderTheLock(false);
    }

    /// @dev The same with the vault locked and the platform side not applied.
    function test_faceValueInstructionWaitsAndStopsUnderTheLock_vaultLocked() public {
        _faceValueInstructionWaitsAndStopsUnderTheLock(true);
    }

    function _faceValueInstructionWaitsAndStopsUnderTheLock(bool vaultLock) internal {
        uint256 loanId = _openAndOffer(500, TERM, true);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        uint64 start = uint64(vm.getBlockTimestamp() + 1 hours);
        vm.prank(lender);
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.FaceValue, 0, start, uint64(vm.getBlockTimestamp() + 1 days)
        );
        vm.expectRevert(abi.encodeWithSelector(LibSaleInstruction.SaleInstructionNotYet.selector, loanId, start));
        _takeover(makeAddr("anyone"), loanId, lender2);
        vm.warp(start);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        LibTestProtection.hold(address(diamond), lender, vaultLock);
        vm.expectRevert(abi.encodeWithSelector(LibSaleInstruction.SaleInstructionEndedByLock.selector, loanId));
        _takeover(makeAddr("anyone"), loanId, lender2);
    }

    /// @dev #3761 — the preview accepts what the takeover accepts and states
    ///      the principal the incoming slot pays; the takeover then pays it.
    function test_previewAcceptsAndStatesThePrincipal() public {
        uint256 loanId = _openAndOffer(500, TERM, true);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        (bool accepted, bytes memory refusal, uint256 principalPaid,,) =
            LenderCashOutFacet(address(diamond)).previewTakeover(loanId, lender, lender2, 0);
        assertTrue(accepted, "accepted");
        assertEq(refusal.length, 0, "no refusal");
        assertEq(principalPaid, PRINCIPAL, "face value");
        uint256 holderVaultBefore = _vaultBal(lender, mockERC20);
        _takeover(lender, loanId, lender2);
        assertEq(_vaultBal(lender, mockERC20) - holderVaultBefore, principalPaid, "the takeover paid the preview");
    }

    /// @dev #3761 — a refusal comes back as the error the takeover raises.
    function test_previewReturnsTheTakeoversRefusal() public {
        uint256 loanId = _openAndOffer(600, TERM, true);
        (bool accepted, bytes memory refusal, uint256 principalPaid,,) =
            LenderCashOutFacet(address(diamond)).previewTakeover(loanId, lender, lender2, 0);
        assertFalse(accepted, "refused");
        assertEq(principalPaid, 0, "nothing paid");
        assertEq(
            refusal,
            abi.encodeWithSelector(InstantTakeoverFacet.InstantTakeoverRateBelowSlot.selector, 500, 600),
            "the takeover's own error"
        );
        (accepted, refusal,,,) = LenderCashOutFacet(address(diamond)).previewTakeover(999, lender, lender2, 0);
        assertEq(refusal, abi.encodeWithSelector(InstantTakeoverFacet.InstantLoanNotEligible.selector, 999));
    }

    /// @dev #3761 — the preview reads the caller it is given: a stranger is
    ///      refused, and accepted once the holder leaves a FaceValue
    ///      instruction (#3790 K2).
    function test_previewReadsTheCaller() public {
        uint256 loanId = _openAndOffer(500, TERM, true);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        (bool accepted,,,,) = LenderCashOutFacet(address(diamond)).previewTakeover(loanId, lender2, lender2, 0);
        assertFalse(accepted, "a stranger is refused");
        vm.prank(lender);
        LenderCashOutFacet(address(diamond)).setSaleInstruction(
            loanId, LibVaipakam.SaleInstructionKind.FaceValue, 0, 0, uint64(vm.getBlockTimestamp() + 1 days)
        );
        (accepted,,,,) = LenderCashOutFacet(address(diamond)).previewTakeover(loanId, makeAddr("anyone"), lender2, 0);
        assertTrue(accepted, "anyone, under the instruction");
    }

    /// @dev #3761 — an incoming slot whose owner's lending balance is
    ///      below the principal is refused by the takeover and by its preview with the
    ///      same error.
    function test_refusedWhenTheIncomingSlotIsUnderfunded() public {
        uint256 loanId = _openAndOffer(500, TERM, true);
        vm.prank(lender2);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender2, mockERC20, PRINCIPAL / 2, lender2, PRINCIPAL / 2);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        bytes memory expected = abi.encodeWithSelector(
            LibEncumbrance.LendingBalanceInsufficient.selector, lender2, mockERC20, PRINCIPAL, PRINCIPAL / 2
        );
        (bool accepted, bytes memory refusal, uint256 principalPaid,,) =
            LenderCashOutFacet(address(diamond)).previewTakeover(loanId, lender, lender2, 0);
        assertFalse(accepted, "refused");
        assertEq(principalPaid, 0, "nothing paid");
        assertEq(refusal, expected, "the takeover's own error");
        vm.expectRevert(expected);
        _takeover(lender, loanId, lender2);
    }

    /// @dev Only the position's holder starts it, unless it left an
    ///      instruction.
    function test_refusedForAStranger() public {
        uint256 loanId = _openAndOffer(500, TERM, true);
        vm.expectRevert(abi.encodeWithSelector(LibSaleInstruction.SaleInstructionNotLive.selector, loanId));
        _takeover(lender2, loanId, lender2);
    }

    /// @dev No takeover hands a loan to an aggregator adapter: it holds only
    ///      the positions its own slot opens, which its share price relies on.
    ///      Refused by name, and the preview says so.
    function test_refusedIntoAnAggregatorAdapter() public {
        vm.startPrank(owner);
        AggregatorAdapterFactoryFacet(address(diamond)).initializeAdapterImplementation(
            ArtifactDeploy.deploy(type(AggregatorAdapterImplementation).name)
        );
        address adapter = AggregatorAdapterFactoryFacet(address(diamond)).createAggregatorAdapter(
            makeAddr("aggregator"), mockERC20, mockCollateralERC20, 200, makeAddr("adapterKeeper"),
            "A", "A", PRINCIPAL, 500, MAX_INIT_LTV_BPS, TERM, MIN_FILL
        );
        vm.stopPrank();
        uint256 loanId = _openAndOffer(500, TERM, true);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);

        bytes memory refusal = abi.encodeWithSelector(IVaipakamErrors.PositionToAggregatorAdapter.selector, adapter);
        vm.expectRevert(refusal);
        _takeover(lender, loanId, adapter);
        vm.expectRevert(refusal);
        InstantTakeoverFacet(address(diamond)).requireTakeoverAdmissible(loanId, lender, adapter, 0);
    }

}
