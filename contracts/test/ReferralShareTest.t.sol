// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestListCase} from "./helpers/LibTestListCase.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibReferral} from "../src/libraries/LibReferral.sol";
import {LibFeeShares} from "../src/libraries/LibFeeShares.sol";
import {ReferralFacet} from "../src/facets/ReferralFacet.sol";
import {IntegratorFacet} from "../src/facets/IntegratorFacet.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {FeeEntitlementFacet} from "../src/facets/FeeEntitlementFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {TreasuryFeeFacet} from "../src/facets/TreasuryFeeFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {AutoLifecycleSettingsFacet} from "../src/facets/AutoLifecycleSettingsFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {VPFIDiscountFacet} from "../src/facets/VPFIDiscountFacet.sol";
import {VPFIDiscountAccumulatorFacet} from "../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {RefinancePayoffPermitHelper} from "./helpers/RefinancePayoffPermitHelper.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestFees} from "./helpers/LibTestFees.sol";
import {LibFeeLevels} from "../src/libraries/LibFeeLevels.sol";

/// @title ReferralShareTest — #3722
/// @notice The referral of the initiation fee (`ReferralFeeShareDesign.md`,
///         #4226). The fee is pinned here at 0.1% for the first 30 days and 0.9%
///         a year after, so a 10,000 loan for 30 days pays exactly 10. A bound
///         wallet inside its period is charged 9 (the invited reduction, 10%
///         of 10, is not charged) and its inviter's wallet receives 0.9, 10% of the
///         fee charged. A direct accept names no matcher (its caller is a
///         party), so the remainder is 16.2, split half and half between the
///         treasury and the reserve.
contract ReferralShareTest is SetupTest {
    event InviterBound(address indexed newUser, address indexed inviter, uint64 endsAt);
    event ReferralShareSettled(
        uint256 indexed loanId,
        address indexed newUser,
        address indexed inviter,
        address asset,
        uint256 offerId,
        uint256 cut,
        uint256 share,
        LibReferral.Outcome outcome
    );

    uint256 internal constant PRINCIPAL = 10_000 ether;
    uint256 internal constant FEE = 10 ether;
    uint256 internal constant CUT = 1 ether;
    uint256 internal constant CHARGED = 9 ether;
    uint256 internal constant SHARE = 0.9 ether;

    address internal treasury;
    address internal inviter;
    ReferralFacet internal ref;

    function setUp() public {
        setupHelper();
        treasury = makeAddr("refTreasury");
        LibTestVaultBeacon.setTreasury(address(diamond), treasury);
        inviter = makeAddr("inviter");
        ref = ReferralFacet(address(diamond));
        // Whole figures: the default fee for 30 days is held to its yearly
        // limit and comes to a fraction (FeeLevelsTest covers the defaults).
        vm.prank(owner);
        LibTestFees.setLoanInitiationFee(address(diamond), 10, 30, 90, 180);
        // The 395-day cases (one year past the first period) need a longer
        // admitted term than the default year.
        ConfigFacet(address(diamond)).setMaxOfferDurationDays(730);
    }

    // ── Helpers ──────────────────────────────────────────────────────────

    function _params(LibVaipakam.OfferType kind, uint256 durationDays)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: kind,
            lendingAsset: mockERC20,
            amount: PRINCIPAL,
            interestRateBps: 500,
            collateralAsset: mockCollateralERC20,
            collateralAmount: PRINCIPAL * 2,
            durationDays: durationDays,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            creatorRiskAndTermsConsent: true,
            prepayAsset: mockERC20,
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: false,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: PRINCIPAL,
            interestRateBpsMax: 500,
            collateralAmountMax: PRINCIPAL * 2,
            periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
            expiresAt: 0,
            fillMode: LibVaipakam.FillMode.Partial,
            refinanceTargetLoanId: 0,
            useFullTermInterest: false,
            linkKind: 0,
            linkMarginBps: 0,
            rateFarFromAverageAcknowledged: false,
            minLiquidationLtvBps: 0,
            maxLiqDiscountBps: 10_000,
            dueBy: 0
        });
    }

    function _lenderOffer(uint256 durationDays) internal returns (uint256 offerId) {
        ERC20Mock(mockERC20).mint(lender, PRINCIPAL);
        vm.prank(lender);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Lender, durationDays), type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), offerId);
    }

    function _accept(uint256 offerId) internal returns (uint256) {
        return LibAcceptTestSigner.signAndAcceptVia(address(diamond), borrower, borrowerPk, offerId, address(0));
    }

    function _bind() internal {
        vm.prank(borrower);
        ref.bindInviter(inviter);
    }

    function _nextLoanId() internal view returns (uint256) {
        (uint256 created,) = MetricsFacet(address(diamond)).getGlobalCounts();
        return created + 1;
    }

    function _vaultBal(address owner_) internal view returns (uint256) {
        address v = VaultFactoryFacet(address(diamond)).getUserVaultAddress(owner_);
        return v == address(0) ? 0 : IERC20(mockERC20).balanceOf(v);
    }

    function _treasuryBal() internal view returns (uint256) {
        return IERC20(mockERC20).balanceOf(treasury);
    }

    function _inviterBal() internal view returns (uint256) {
        return IERC20(mockERC20).balanceOf(inviter);
    }

    /// @dev Give `who` a hold discount of `bps` on a liquid principal.
    function _holdDiscount(address who, uint16 bps) internal {
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(VPFIDiscountAccumulatorFacet.effectiveTierAndBps.selector, who),
            abi.encode(uint8(1), bps)
        );
        vm.prank(who);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
    }

    /// @dev The settlements a recorded log set carries, by loan.
    function _settlements(Vm.Log[] memory logs) internal view returns (uint256 n) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(diamond) && logs[i].topics[0] == ReferralShareSettled.selector) ++n;
        }
    }

    // ── Binding ──────────────────────────────────────────────────────────

    function test_bind_recordsEndTimeAndEmits() public {
        uint64 endsAt = uint64(block.timestamp + 180 days);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit InviterBound(borrower, inviter, endsAt);
        _bind();
        ReferralFacet.ReferralView memory v = ref.getReferral(borrower);
        assertEq(v.inviter, inviter);
        assertEq(v.endsAt, endsAt);
        assertTrue(v.active);
        assertFalse(v.hasBorrowed);
    }

    function test_bind_onceOnly() public {
        _bind();
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(ReferralFacet.ReferralAlreadyBound.selector, inviter));
        ref.bindInviter(makeAddr("other"));
    }

    function test_bind_refusedAfterFirstBorrow() public {
        _accept(_lenderOffer(30));
        assertTrue(ref.getReferral(borrower).hasBorrowed);
        vm.prank(borrower);
        vm.expectRevert(ReferralFacet.ReferralAfterFirstBorrow.selector);
        ref.bindInviter(inviter);
    }

    function test_bind_refusesSelfZeroDiamondVaultAndIntegrator() public {
        address[4] memory bad;
        bad[0] = borrower;
        bad[1] = address(0);
        bad[2] = address(diamond);
        bad[3] = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        for (uint256 i; i < bad.length; ++i) {
            vm.prank(borrower);
            vm.expectRevert(abi.encodeWithSelector(ReferralFacet.ReferralInviterInvalid.selector, bad[i]));
            ref.bindInviter(bad[i]);
        }
        address integ = makeAddr("integ");
        address payout = makeAddr("integPayout");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(payout); // a registration needs it
        IntegratorFacet(address(diamond)).setIntegrator(integ, payout, 0, "Acme", new address[](0));
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(ReferralFacet.ReferralInviterInvalid.selector, payout));
        ref.bindInviter(payout);
    }

    /// No one binds for another wallet: a call binds only its own caller.
    function test_bind_onlyTheCallersOwn() public {
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        ref.bindInviter(inviter);
        assertEq(ref.getReferral(borrower).inviter, address(0));
        assertEq(ref.getReferral(stranger).inviter, inviter);
    }

    // ── Settings ─────────────────────────────────────────────────────────

    function test_settings_boundsAndAdminOnly() public {
        (uint256 cutBps, uint256 shareBps, uint256 period, uint256 sumMax) = ref.getReferralSettings();
        assertEq(cutBps, 1000);
        assertEq(shareBps, 1000);
        assertEq(period, 180);
        assertEq(sumMax, 5000);

        FeeLevelsFacet levels = FeeLevelsFacet(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(
                FeeLevelsFacet.FeeOutOfRange.selector, LibFeeLevels.Fee.InvitedReduction, 0, 3001, 0, 3000
            )
        );
        levels.setInvitedReductionBps(3001);
        vm.expectRevert(abi.encodeWithSelector(LibFeeShares.SliceAboveLimit.selector, uint256(3001), uint256(3000)));
        ref.setInviterShareBps(3001);
        vm.expectRevert(abi.encodeWithSelector(ReferralFacet.InvalidReferralPeriod.selector, uint256(29)));
        ref.setReferralPeriodDays(29);
        vm.expectRevert(abi.encodeWithSelector(ReferralFacet.InvalidReferralPeriod.selector, uint256(366)));
        ref.setReferralPeriodDays(366);

        // The three paid slices stay within 50% together: 10% + 10% + 30%.
        FeeLevelsFacet(address(diamond)).setLifMatcherFeeBps(1000);
        IntegratorFacet(address(diamond)).setIntegratorDefaultRate(1000);
        LibTestFees.setInvitedReductionBps(address(diamond), 0);
        ref.setInviterShareBps(3000);
        ref.setReferralPeriodDays(30);
        (cutBps, shareBps, period,) = ref.getReferralSettings();
        assertEq(cutBps, 0, "zero is a rate");
        assertEq(shareBps, 3000);
        assertEq(period, 30);
        ref.setReferralPeriodDays(0);
        (,, period,) = ref.getReferralSettings();
        assertEq(period, 180, "0 restores the default");

        address stranger = makeAddr("stranger");
        vm.startPrank(stranger);
        vm.expectRevert();
        levels.setInvitedReductionBps(1);
        vm.expectRevert();
        ref.setInviterShareBps(1);
        vm.expectRevert();
        ref.setReferralPeriodDays(60);
        vm.stopPrank();
    }

    // ── The three paid slices together at most 50% (#4226) ─────────────

    function _sumErr(uint256 m, uint256 i, uint256 v) private pure returns (bytes memory) {
        return abi.encodeWithSelector(LibFeeShares.SlicesAboveLimit.selector, m, i, v, 5000);
    }

    event InviterShareSet(address indexed by, uint16 oldShareBps, uint16 newShareBps);
    event ReferralPeriodSet(address indexed by, uint16 oldPeriodDays, uint16 newPeriodDays);

    /// The defaults sum to exactly 50%: a matcher slice one point higher is
    /// refused, and a slice above 30% is refused on its own.
    function test_sum_matcherSetterAtTheEdge() public {
        FeeLevelsFacet levels = FeeLevelsFacet(address(diamond));
        vm.expectRevert(_sumErr(2001, 2000, 1000));
        levels.setLifMatcherFeeBps(2001);
        vm.expectRevert(abi.encodeWithSelector(LibFeeShares.SliceAboveLimit.selector, uint256(3001), uint256(3000)));
        levels.setLifMatcherFeeBps(3001);
        levels.setLifMatcherFeeBps(0);
        assertEq(ConfigFacet(address(diamond)).getLifMatcherFeeBps(), 0, "zero is a rate");
        levels.setLifMatcherFeeBps(2000);
    }

    /// The invited reduction is not a paid slice: only the inviter's slice
    /// counts toward the 50%.
    function test_sum_referralSetterAtTheEdge() public {
        vm.expectRevert(_sumErr(2000, 2000, 1001));
        ref.setInviterShareBps(1001);
        // The reduction rises to its most (the borrower pays less, so at
        // once) with the three slices already at their limit.
        FeeLevelsFacet(address(diamond)).setInvitedReductionBps(3000);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit InviterShareSet(address(this), 1000, 900);
        ref.setInviterShareBps(900);
        (uint256 cutBps,,,) = ref.getReferralSettings();
        assertEq(cutBps, 3000);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit ReferralPeriodSet(address(this), 180, 30);
        ref.setReferralPeriodDays(30);
    }

    /// Any order of admitted changes keeps the three slices at or under 50%.
    function testFuzz_sum_holdsAfterAnyAdmittedSettings(uint16[6] memory vals, uint8[6] memory which) public {
        ConfigFacet cfg = ConfigFacet(address(diamond));
        FeeLevelsFacet levels = FeeLevelsFacet(address(diamond));
        IntegratorFacet integ = IntegratorFacet(address(diamond));
        for (uint256 i; i < 6; ++i) {
            uint8 w = which[i] % 3;
            uint16 v = uint16(bound(vals[i], 0, 3500));
            if (w == 0) {
                try levels.setLifMatcherFeeBps(v) {} catch {}
            } else if (w == 1) {
                try ref.setInviterShareBps(v) {} catch {}
            } else {
                try integ.setIntegratorDefaultRate(v) {} catch {}
            }
            (, uint256 inviterBps,,) = ref.getReferralSettings();
            (uint256 integratorBps,) = integ.getIntegratorShareSettings();
            uint256 m = cfg.getLifMatcherFeeBps();
            assertLe(m, 3000);
            assertLe(integratorBps, 3000);
            assertLe(inviterBps, 3000);
            assertLe(m + integratorBps + inviterBps, 5000, "the slices fit");
        }
    }

    function test_pay_isDiamondOnly() public {
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        ref.payReferralShare(lender, mockERC20, 1, borrower, 1);
    }

    // ── The cut and the share at acceptance ──────────────────────────────

    /// @custom:spec PLT-003 functional
    function test_accept_defaultRates_cutAndSharePaid() public {
        _bind();
        uint256 offerId = _lenderOffer(30);
        uint256 t0 = _treasuryBal();
        uint256 d0 = IERC20(mockERC20).balanceOf(address(diamond));
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ReferralShareSettled(_nextLoanId(), borrower, inviter, mockERC20, offerId, CUT, SHARE, LibReferral.Outcome.Paid);
        uint256 loanId = _accept(offerId);
        assertEq(loanId, _nextLoanId() - 1, "the settlement named the loan it opened");

        assertEq(_inviterBal(), SHARE, "the share lands in the inviter's wallet");
        assertEq(_vaultBal(borrower), PRINCIPAL - CHARGED, "the cut is not charged");
        assertEq(_treasuryBal() - t0, CHARGED - SHARE, "the remainder is the rest");
        assertEq(IERC20(mockERC20).balanceOf(address(diamond)), d0, "nothing is held");

        LibVaipakam.ReferralTotals memory t = ref.getReferralTotals(mockERC20);
        assertEq(t.cut, CUT);
        assertEq(t.sharePaid, SHARE);
        assertEq(t.shareRedirected, 0);
        assertEq(t.loans, 1);
        assertTrue(ref.getReferral(borrower).hasBorrowed);
    }

    /// #3360 — the kept fee the loan records is the fee charged less the
    /// inviter's slice, paid through the real fee host: exactly what the
    /// treasury received.
    function test3360_keptFee_netOfCutAndInviter() public {
        _bind();
        uint256 offerId = _lenderOffer(30);
        uint256 t0 = _treasuryBal();
        uint256 loanId = _accept(offerId);
        uint256 kept = FeeEntitlementFacet(address(diamond)).getFeeEntitlement(loanId).keptFeeOpen;
        assertEq(kept, CHARGED - SHARE, "the inviter's share is not kept");
        assertEq(kept, _treasuryBal() - t0, "kept = what the fee host received");
    }

    /// A loan of one year past the first period (395 days): fee 100 (1%),
    /// cut 10, charged 90, share 9.
    function test_accept_oneYearPastTheFirstPeriod() public {
        _bind();
        uint256 offerId = _lenderOffer(395);
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ReferralShareSettled(_nextLoanId(), borrower, inviter, mockERC20, offerId, 10 ether, 9 ether, LibReferral.Outcome.Paid);
        _accept(offerId);
        assertEq(_inviterBal(), 9 ether);
        assertEq(_vaultBal(borrower), PRINCIPAL - 90 ether);
        assertEq(_treasuryBal() - t0, 81 ether);
    }

    function test_unbound_paysTheWholeFee_noEvent() public {
        uint256 offerId = _lenderOffer(30);
        uint256 t0 = _treasuryBal();
        vm.recordLogs();
        _accept(offerId);
        assertEq(_settlements(vm.getRecordedLogs()), 0);
        assertEq(_vaultBal(borrower), PRINCIPAL - FEE);
        assertEq(_treasuryBal() - t0, FEE, "a direct accept pays no matcher slice");
    }

    /// The period runs up to and including its end time; one second later
    /// the loan pays the whole fee and the inviter nothing. A change to the
    /// period after binding never moves a bound wallet's end time.
    function test_period_endInclusive_andFixedAtBinding() public {
        ref.setReferralPeriodDays(30);
        _bind();
        uint64 endsAt = ref.getReferral(borrower).endsAt;
        assertEq(endsAt, block.timestamp + 30 days);
        ref.setReferralPeriodDays(365);
        assertEq(ref.getReferral(borrower).endsAt, endsAt, "a later setting does not move it");

        uint256 offerId = _lenderOffer(30);
        vm.warp(endsAt);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ReferralShareSettled(_nextLoanId(), borrower, inviter, mockERC20, offerId, CUT, SHARE, LibReferral.Outcome.Paid);
        _accept(offerId);

        uint256 late = _lenderOffer(30);
        vm.warp(endsAt + 1);
        assertFalse(ref.getReferral(borrower).active);
        uint256 v0 = _vaultBal(borrower);
        vm.recordLogs();
        _accept(late);
        assertEq(_settlements(vm.getRecordedLogs()), 0, "ended: no referral");
        assertEq(_vaultBal(borrower) - v0, PRINCIPAL - FEE, "the whole fee");
        assertEq(_inviterBal(), SHARE, "nothing more to the inviter");
    }

    /// However many loans: each inside the period carries it.
    function test_everyLoanInsideThePeriod() public {
        _bind();
        _accept(_lenderOffer(30));
        _accept(_lenderOffer(30));
        _accept(_lenderOffer(30));
        assertEq(_inviterBal(), 3 * SHARE);
        assertEq(ref.getReferralTotals(mockERC20).loans, 3);
    }

    function test_rateZero_nothingTakenOffNothingPaid() public {
        LibTestFees.setInvitedReductionBps(address(diamond), 0);
        ref.setInviterShareBps(0);
        _bind();
        uint256 offerId = _lenderOffer(30);
        vm.recordLogs();
        _accept(offerId);
        assertEq(_settlements(vm.getRecordedLogs()), 0);
        assertEq(_vaultBal(borrower), PRINCIPAL - FEE);
        assertEq(_inviterBal(), 0);
    }

    /// Both rates at 30% (with the matcher's and integrator's slices lowered
    /// to fit): the cut is 3, the fee charged 7 and the share 2.1, 30% of
    /// the fee charged. No slice depends on another.
    function test_ratesAtMost_cutAndShare() public {
        FeeLevelsFacet(address(diamond)).setLifMatcherFeeBps(1000);
        IntegratorFacet(address(diamond)).setIntegratorDefaultRate(1000);
        LibTestFees.setInvitedReductionBps(address(diamond), 3000);
        ref.setInviterShareBps(3000);
        _bind();
        uint256 offerId = _lenderOffer(30);
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ReferralShareSettled(_nextLoanId(), borrower, inviter, mockERC20, offerId, 3 ether, 2.1 ether, LibReferral.Outcome.Paid);
        _accept(offerId);
        assertEq(_vaultBal(borrower), PRINCIPAL - 7 ether);
        assertEq(_inviterBal(), 2.1 ether);
        assertEq(_treasuryBal() - t0, 4.9 ether);
    }

    /// The remainder with a referral is split half and half: 8.1, of which
    /// the reserve's part is 4.05.
    function test_remainderSplit_withReferral() public {
        TreasuryFeeFacet tf = TreasuryFeeFacet(address(diamond));
        _bind();
        uint256 r0 = tf.getReservePartHeldByTreasury(mockERC20);
        uint256 t0 = _treasuryBal();
        _accept(_lenderOffer(30));
        assertEq(_treasuryBal() - t0, 8.1 ether);
        assertEq(tf.getReservePartHeldByTreasury(mockERC20) - r0, 4.05 ether);
    }

    /// The inviter is the loan's lender: no slice reaches a party to the
    /// loan, so it stays in the remainder; the cut still applies.
    function test_inviterIsTheLender_sliceStaysInTheRemainder() public {
        vm.prank(borrower);
        ref.bindInviter(lender);
        uint256 offerId = _lenderOffer(30);
        uint256 l0 = IERC20(mockERC20).balanceOf(lender);
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ReferralShareSettled(_nextLoanId(), borrower, lender, mockERC20, offerId, CUT, SHARE, LibReferral.Outcome.InviterIsParty);
        _accept(offerId);
        assertEq(IERC20(mockERC20).balanceOf(lender), l0, "nothing to the lender's wallet");
        assertEq(_treasuryBal() - t0, CHARGED, "the slice stays in the remainder");
        assertEq(ref.getReferralTotals(mockERC20).shareRedirected, SHARE);
    }

    /// #4409 r7 — the inviter funds the borrower side: the borrower offer's
    /// creator moves its token to a wallet it invited, and its vault still
    /// posts the collateral. It is a party to the loan, so the slice stays in
    /// the remainder; the invited holder's cut still applies.
    function test_inviterFundsTheBorrowerSide_sliceStaysInTheRemainder() public {
        address invited = makeAddr("invitedHolder");
        vm.prank(invited);
        ref.bindInviter(borrower);
        vm.prank(borrower);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Borrower, 30), type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), offerId);
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(invited); // a payment never makes it
        LibTestPositionNFT.move(
            address(diamond), OfferCancelFacet(address(diamond)).getOffer(offerId).positionTokenId, invited
        );
        ERC20Mock(mockERC20).mint(lender, PRINCIPAL);
        uint256 b0 = IERC20(mockERC20).balanceOf(borrower);
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ReferralShareSettled(
            _nextLoanId(), invited, borrower, mockERC20, offerId, CUT, SHARE, LibReferral.Outcome.InviterIsParty
        );
        LibAcceptTestSigner.signAndAcceptVia(address(diamond), lender, lenderPk, offerId, address(0));
        assertEq(IERC20(mockERC20).balanceOf(borrower), b0, "nothing to the funding creator's wallet");
        assertEq(_treasuryBal() - t0, CHARGED, "the slice stays in the remainder");
        assertEq(ref.getReferralTotals(mockERC20).shareRedirected, SHARE);
    }

    // ── The hold discount's ceiling ──────────────────────────────────────

    /// 395 days, a 45% hold discount and both rates at 30%: the fee is 100,
    /// discounted to 55; the cut would be 16.5 but the allowance under the
    /// 50% ceiling is 5, so the cut is 5 and the fee charged 50. The share
    /// is 30% of the fee charged, 15.
    function test_holdDiscountNearCeiling_cutIsTheAllowance() public {
        _holdDiscount(borrower, 4500);
        FeeLevelsFacet(address(diamond)).setLifMatcherFeeBps(1000);
        IntegratorFacet(address(diamond)).setIntegratorDefaultRate(1000);
        LibTestFees.setInvitedReductionBps(address(diamond), 3000);
        ref.setInviterShareBps(3000);
        _bind();
        uint256 offerId = _lenderOffer(395);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ReferralShareSettled(_nextLoanId(), borrower, inviter, mockERC20, offerId, 5 ether, 15 ether, LibReferral.Outcome.Paid);
        _accept(offerId);
        assertEq(_vaultBal(borrower), PRINCIPAL - 50 ether, "half the full fee, never less");
        assertEq(_inviterBal(), 15 ether);
    }

    /// At the ceiling: no cut; the inviter's share is 10% of the 50 charged.
    function test_holdDiscountAtCeiling_noCut_shareOnTheFeeCharged() public {
        _holdDiscount(borrower, 5000);
        _bind();
        uint256 offerId = _lenderOffer(395);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ReferralShareSettled(_nextLoanId(), borrower, inviter, mockERC20, offerId, 0, 5 ether, LibReferral.Outcome.Paid);
        _accept(offerId);
        assertEq(_vaultBal(borrower), PRINCIPAL - 50 ether);
        assertEq(_inviterBal(), 5 ether);
    }

    /// A zero fee (every rate set to zero) charges nothing: no cut, no
    /// share, no event.
    function test_zeroFee_nothing() public {
        LibTestFees.setLoanInitiationFee(address(diamond), 0, 30, 0, 0);
        _bind();
        uint256 offerId = _lenderOffer(30);
        vm.recordLogs();
        _accept(offerId);
        assertEq(_settlements(vm.getRecordedLogs()), 0);
        assertEq(_vaultBal(borrower), PRINCIPAL);
        assertEq(_inviterBal(), 0);
    }

    // ── A share that cannot be paid stays in the remainder ──────────────────

    /// A flagged inviter refuses no loan and is paid nothing; the share stays
    /// with the platform's part, the invited reduction still applies and the
    /// event names the outcome (design ruling 2026-12-08).
    /// @custom:spec PLT-003 functional
    /// @custom:spec PLT-003 extra
    function test_flaggedInviter_shareToTheReserve_cutUnchanged() public {
        MockSanctionsList oracle = new MockSanctionsList();
        oracle.setFlagged(inviter, true);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(oracle));
        _bind();
        uint256 offerId = _lenderOffer(30);
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ReferralShareSettled(_nextLoanId(), borrower, inviter, mockERC20, offerId, CUT, SHARE, LibReferral.Outcome.InviterFlagged);
        uint256 loanId = _accept(offerId);
        assertGt(loanId, 0, "the loan opens");
        assertEq(_inviterBal(), 0);
        assertEq(_vaultBal(borrower), PRINCIPAL - CHARGED, "the cut is unaffected");
        assertEq(_treasuryBal() - t0, CHARGED, "the share stays in the remainder");
        assertEq(ref.getReferralTotals(mockERC20).shareRedirected, SHARE);
    }

    function test_paymentFails_shareToTheReserve() public {
        _bind();
        uint256 offerId = _lenderOffer(30);
        vm.mockCallRevert(address(diamond), abi.encodeWithSelector(ReferralFacet.payReferralShare.selector), "no");
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ReferralShareSettled(_nextLoanId(), borrower, inviter, mockERC20, offerId, CUT, SHARE, LibReferral.Outcome.PaymentFailed);
        _accept(offerId);
        assertEq(_inviterBal(), 0);
        assertEq(_treasuryBal() - t0, CHARGED);
    }

    function test_shortDelivery_shareToTheReserve() public {
        _bind();
        uint256 offerId = _lenderOffer(30);
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(ReferralFacet.payReferralShare.selector),
            abi.encodeWithSelector(IVaipakamErrors.TokenDeliveryShort.selector, mockERC20, SHARE, SHARE - 1)
        );
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ReferralShareSettled(_nextLoanId(), borrower, inviter, mockERC20, offerId, CUT, SHARE, LibReferral.Outcome.DeliveredShort);
        _accept(offerId);
        assertEq(_treasuryBal() - t0, CHARGED);
    }

    // ── Previews and other routes ────────────────────────────────────────

    function test_preview_agreesWithTheCharge() public {
        _bind();
        uint256 offerId = _lenderOffer(30);
        OfferAcceptFacet.AcceptPreview memory p = OfferPreviewFacet(address(diamond)).previewAccept(offerId, borrower);
        assertEq(p.lifEstimate, CHARGED);
        assertEq(p.referralCut, CUT);
        ReferralFacet.FeeQuote memory q = ref.quoteBorrowerFee(borrower, mockERC20, PRINCIPAL, 30, false);
        assertEq(q.fee, CHARGED);
        assertEq(q.cut, CUT);
        assertEq(q.share, SHARE);
        assertEq(q.inviter, inviter);
        _accept(offerId);
        assertEq(_vaultBal(borrower), PRINCIPAL - p.lifEstimate, "the preview agrees to the unit");
    }

    /// A rate change after a loan opens does not touch it (nothing is paid
    /// later), and applies to the next loan.
    function test_rateChange_appliesToLoansOpenedAfter() public {
        _bind();
        _accept(_lenderOffer(30));
        LibTestFees.setInvitedReductionBps(address(diamond), 0);
        ref.setInviterShareBps(0);
        assertEq(_inviterBal(), SHARE, "already paid");
        uint256 v0 = _vaultBal(borrower);
        _accept(_lenderOffer(30));
        assertEq(_vaultBal(borrower) - v0, PRINCIPAL - FEE);
        assertEq(_inviterBal(), SHARE);
    }

    function test_borrowerOffer_acceptedByLender_carriesIt() public {
        _bind();
        vm.prank(borrower);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Borrower, 30), type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), offerId);
        ERC20Mock(mockERC20).mint(lender, PRINCIPAL);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ReferralShareSettled(_nextLoanId(), borrower, inviter, mockERC20, offerId, CUT, SHARE, LibReferral.Outcome.Paid);
        LibAcceptTestSigner.signAndAcceptVia(address(diamond), lender, lenderPk, offerId, address(0));
        assertEq(_inviterBal(), SHARE);
    }

    function test_match_carriesIt() public {
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        _bind();
        uint256 lo = _lenderOffer(30);
        vm.prank(borrower);
        uint256 bo = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Borrower, 30), type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), bo);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ReferralShareSettled(_nextLoanId(), borrower, inviter, mockERC20, bo, CUT, SHARE, LibReferral.Outcome.Paid);
        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        assertEq(loanId, _nextLoanId() - 1);
        assertEq(_inviterBal(), SHARE);
    }

    /// An extension's added fee carries neither the cut nor the share.
    function test_extension_carriesNeither() public {
        _bind();
        uint256 loanId = _accept(_lenderOffer(30));
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        (uint256 gross, uint256 fee,,) =
            FeeLevelsFacet(address(diamond)).quoteExtensionFee(loanId, l.startTime + 365 days);
        assertGt(gross, 0);
        assertEq(fee, gross, "no cut on an extension");
    }

    // ── An obligation handover (the takeover rulings) ────────────────────

    function _handOver(uint256 loanId, address incoming) internal returns (uint256 offerId) {
        ERC20Mock(mockCollateralERC20).mint(incoming, PRINCIPAL * 2);
        vm.prank(incoming);
        IERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(incoming);
        offerId = LibTestOfferPost.poster().createTakeoverOffer(address(diamond), 
            loanId, _params(LibVaipakam.OfferType.Borrower, 30), type(uint64).max
        );
        LibTestTiming.backdateTerms(address(diamond), offerId);
        ERC20Mock(mockERC20).mint(borrower, PRINCIPAL);
        vm.prank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(loanId, offerId, type(uint64).max);
    }

    /// 1. A new wallet binds, borrows, then hands the obligation to a main
    ///    wallet: the loan's fee, cut and share were settled once at opening,
    ///    and the handover settles nothing for the incoming wallet.
    function test_handover_fromBoundWallet_changesNothingSettled() public {
        _bind();
        uint256 loanId = _accept(_lenderOffer(30));
        LibVaipakam.ReferralTotals memory before = ref.getReferralTotals(mockERC20);
        address main = makeAddr("mainWallet");
        vm.recordLogs();
        _handOver(loanId, main);
        assertEq(_settlements(vm.getRecordedLogs()), 0, "no settlement on a handover");
        LibVaipakam.ReferralTotals memory afterT = ref.getReferralTotals(mockERC20);
        assertEq(afterT.cut, before.cut);
        assertEq(afterT.sharePaid, before.sharePaid);
        assertEq(afterT.loans, before.loans);
        assertEq(_inviterBal(), SHARE);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).borrower, main);
    }

    /// 2 and 3. A bound wallet taking over an obligation pays no cut and
    ///    earns its inviter nothing; the takeover counts as its first loan as
    ///    borrower, and its binding and end time stay as they were.
    function test_handover_intoBoundWallet_noFee_countsAsFirstBorrow() public {
        uint256 loanId = _accept(_lenderOffer(30));
        address incoming = makeAddr("incoming");
        address incomingInviter = makeAddr("incomingInviter");
        vm.prank(incoming);
        ref.bindInviter(incomingInviter);
        uint64 endsAt = ref.getReferral(incoming).endsAt;

        vm.recordLogs();
        _handOver(loanId, incoming);
        assertEq(_settlements(vm.getRecordedLogs()), 0, "a takeover charges no fee");
        assertEq(IERC20(mockERC20).balanceOf(incomingInviter), 0);

        ReferralFacet.ReferralView memory v = ref.getReferral(incoming);
        assertTrue(v.hasBorrowed, "a takeover is a first loan as borrower");
        assertEq(v.inviter, incomingInviter, "the binding stays");
        assertEq(v.endsAt, endsAt, "and its end time is not restarted");
    }

    /// 3. An unbound wallet that took over an obligation can no longer bind.
    function test_handover_incomingCannotBindAfter() public {
        uint256 loanId = _accept(_lenderOffer(30));
        address incoming = makeAddr("incoming");
        _handOver(loanId, incoming);
        vm.prank(incoming);
        vm.expectRevert(ReferralFacet.ReferralAfterFirstBorrow.selector);
        ref.bindInviter(inviter);
    }

    /// 4. A refinance by the incoming wallet follows that wallet's own
    ///    binding: its own inviter, its own period; nothing is carried over
    ///    from the wallet that opened the loan.
    function test_handover_thenRefinance_followsTheIncomingBinding() public {
        _bind(); // the original borrower's inviter
        uint256 loanId = _accept(_lenderOffer(30));
        address incoming;
        uint256 incomingPk;
        (incoming, incomingPk) = makeAddrAndKey("incomingRefi");
        address incomingInviter = makeAddr("incomingInviter");
        vm.prank(incoming);
        ref.bindInviter(incomingInviter);
        _handOver(loanId, incoming);

        // The incoming wallet asks to refinance the loan it now owes.
        vm.prank(incoming);
        AutoLifecycleSettingsFacet(address(diamond)).setAutoRefinanceCaps(
            loanId, true, 600, uint64(block.timestamp + 365 days)
        );
        ERC20Mock(mockCollateralERC20).mint(incoming, PRINCIPAL * 2);
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Borrower, 30);
        p.refinanceTargetLoanId = loanId;
        p.fillMode = LibVaipakam.FillMode.Aon;
        p.interestRateBps = 400;
        p.interestRateBpsMax = 400;
        vm.prank(incoming);
        uint256 req = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        ERC20Mock(mockERC20).mint(incoming, PRINCIPAL);
        RefinancePayoffPermitHelper.attach(address(diamond), incoming, mockERC20, req);
        LibTestTiming.waitOutTermsAge(address(diamond), req);

        (address newLender, uint256 newLenderPk) = makeAddrAndKey("refiLender");
        ERC20Mock(mockERC20).mint(newLender, PRINCIPAL);
        vm.prank(newLender);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ReferralShareSettled(_nextLoanId(), incoming, incomingInviter, mockERC20, req, CUT, SHARE, LibReferral.Outcome.Paid);
        LibAcceptTestSigner.signAndAcceptVia(address(diamond), newLender, newLenderPk, req, address(0));
        assertEq(IERC20(mockERC20).balanceOf(incomingInviter), SHARE);
        assertEq(_inviterBal(), SHARE, "the first wallet's inviter got only its own loan's share");
        incomingPk;
    }

    // ─── A confirmed flag is remembered ───────────────────────────────────

    /// @notice The loan opens whoever invited; an inviter confirmed listed is
    ///         paid nothing while the list cannot be read and the event names
    ///         it, any other is paid.
    /// @custom:spec PLT-003 functional
    /// @custom:spec PLT-065 functional
    function test_inviterShare_confirmedFlagRemembered() public {
        _bind();
        uint256 offerId = _lenderOffer(30);
        for (uint8 c; c < LibTestListCase.COUNT; ++c) {
            uint256 snap = vm.snapshotState();
            bool barred = LibTestListCase.put(address(diamond), inviter, LibTestListCase.Case(c));
            vm.expectEmit(true, true, true, true, address(diamond));
            emit ReferralShareSettled(
                _nextLoanId(),
                borrower,
                inviter,
                mockERC20,
                offerId,
                CUT,
                SHARE,
                barred ? LibReferral.Outcome.InviterFlagged : LibReferral.Outcome.Paid
            );
            assertGt(_accept(offerId), 0, "the loan opens");
            assertEq(_inviterBal(), barred ? 0 : SHARE, "the share");
            vm.revertToState(snap);
        }
    }
}
