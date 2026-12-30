// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Vm} from "forge-std/Vm.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibFeeShares} from "../src/libraries/LibFeeShares.sol";
import {IntegratorFacet} from "../src/facets/IntegratorFacet.sol";
import {ReferralFacet} from "../src/facets/ReferralFacet.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {FeeEntitlementFacet} from "../src/facets/FeeEntitlementFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {OfferAcceptFeeFacet} from "../src/facets/OfferAcceptFeeFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {TreasuryFeeFacet} from "../src/facets/TreasuryFeeFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestFees} from "./helpers/LibTestFees.sol";

/// @title FeeSlicesTest — #4226
/// @notice The opening fee's fixed slices, end to end through a third-party
///         match of a borrower's offer that names an integrator. With `C` the
///         fee the borrower is charged: the matcher takes 20% of `C`, the
///         integrator 20%, the inviter 10% during the referral period, and the
///         remainder (never under half of `C`) goes half to the treasury and
///         half to the reserve. Two examples run at the default fee ($10,000
///         for 30 days: 9.86, the yearly limit by the day), not invited and
///         invited; the rest at a pinned fee of exactly 10.
contract FeeSlicesTest is SetupTest {
    uint256 internal constant PRINCIPAL = 10_000 ether;

    address internal treasury;
    address internal integ;
    address internal payout;
    address internal inviter;

    function setUp() public {
        setupHelper();
        treasury = makeAddr("slicesTreasury");
        LibTestVaultBeacon.setTreasury(address(diamond), treasury);
        integ = makeAddr("integrator");
        payout = makeAddr("integratorPayout");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(payout); // a registration needs it
        inviter = makeAddr("inviter");
        IntegratorFacet(address(diamond)).setIntegrator(integ, payout, 0, "Acme", new address[](0));
        ConfigFacet(address(diamond)).setPartialFillEnabled(true); // the match entry's switch
    }

    /// @dev A fee of exactly 10 for these loans (0.1% for 30 days), so each
    ///      slice is a whole figure. The two example tests keep the default,
    ///      which the yearly limit brings to a fraction.
    function _wholeFee() internal {
        vm.prank(owner);
        LibTestFees.setLoanInitiationFee(address(diamond), 10, 30, 80, 180);
    }

    // ── Helpers ──────────────────────────────────────────────────────────

    function _params(LibVaipakam.OfferType kind, address integrator)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: integrator,
            lifecycleFlex: 0,
            offerType: kind,
            lendingAsset: mockERC20,
            amount: PRINCIPAL,
            interestRateBps: 500,
            collateralAsset: mockCollateralERC20,
            collateralAmount: PRINCIPAL * 2,
            durationDays: 30,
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

    /// @dev A lender's offer and a borrower's offer naming the integrator,
    ///      both past their terms age, ready for a third party to match.
    function _offers() internal returns (uint256 lo, uint256 bo) {
        ERC20Mock(mockERC20).mint(lender, PRINCIPAL);
        vm.prank(lender);
        lo = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Lender, address(0)), type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), lo);
        vm.prank(borrower);
        bo = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Borrower, integ), type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), bo);
    }

    function _bal(address who) internal view returns (uint256) {
        return IERC20(mockERC20).balanceOf(who);
    }

    function _vaultBal(address owner_) internal view returns (uint256) {
        address v = VaultFactoryFacet(address(diamond)).getUserVaultAddress(owner_);
        return v == address(0) ? 0 : IERC20(mockERC20).balanceOf(v);
    }

    function _reserveHeld() internal view returns (uint256) {
        return TreasuryFeeFacet(address(diamond)).getReservePartHeldByTreasury(mockERC20);
    }

    struct Paid {
        uint256 charged;
        uint256 matcher;
        uint256 integrator;
        uint256 inviter;
        uint256 treasury;
        uint256 reserve;
        uint256 loanId;
    }

    /// @dev Match the two offers as this contract (a third party) and read
    ///      where every unit of the fee went.
    function _matchAndRead(uint256 lo, uint256 bo) internal returns (Paid memory p) {
        uint256 m0 = _bal(address(this));
        uint256 t0 = _bal(treasury);
        uint256 r0 = _reserveHeld();
        uint256 i0 = _bal(inviter);
        p.loanId = OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        p.charged = PRINCIPAL - _vaultBal(borrower);
        p.matcher = _bal(address(this)) - m0;
        p.integrator = _vaultBal(payout);
        p.inviter = _bal(inviter) - i0;
        p.reserve = _reserveHeld() - r0;
        p.treasury = (_bal(treasury) - t0) - p.reserve; // the treasury holds the reserve's part too
    }

    // ── The card's examples ──────────────────────────────────────────────

    /// @dev The default fee on 10,000 for 30 days: 0.2% is above what the
    ///      yearly limit of 1.2% gives for 30 days, so the limit is charged.
    function _defaultFee() internal pure returns (uint256) {
        return (PRINCIPAL * 120 * 30) / (365 * 10_000);
    }

    /// Not invited: charged 9.863; matcher and integrator a fifth each, the
    /// rest half to the treasury and half to the reserve.
    function test_example_notInvited() public {
        (uint256 lo, uint256 bo) = _offers();
        Paid memory p = _matchAndRead(lo, bo);
        uint256 fee = _defaultFee();
        assertEq(fee, 9863013698630136986, "the default fee, worked out by hand");
        assertEq(p.charged, fee, "charged");
        assertEq(p.matcher, fee / 5, "matcher");
        assertEq(p.integrator, fee / 5, "integrator");
        assertEq(p.inviter, 0, "no inviter");
        uint256 kept = fee - 2 * (fee / 5);
        assertEq(p.reserve, kept / 2, "reserve");
        assertEq(p.treasury, kept - kept / 2, "treasury");
        assertEq(
            p.matcher + p.integrator + p.inviter + p.treasury + p.reserve, p.charged, "every unit of the fee is placed"
        );
        assertEq(
            FeeEntitlementFacet(address(diamond)).getFeeEntitlement(p.loanId).keptFeeOpen,
            kept,
            "the kept fee is the remainder"
        );
    }

    /// Invited: a tenth is not charged; the inviter takes a tenth of what is.
    function test_example_invited() public {
        vm.prank(borrower);
        ReferralFacet(address(diamond)).bindInviter(inviter);
        (uint256 lo, uint256 bo) = _offers();
        Paid memory p = _matchAndRead(lo, bo);
        uint256 charged = _defaultFee() - _defaultFee() / 10;
        assertEq(p.charged, charged, "charged");
        assertEq(p.matcher, charged / 5, "matcher");
        assertEq(p.integrator, charged / 5, "integrator");
        assertEq(p.inviter, charged / 10, "inviter");
        uint256 kept = charged - 2 * (charged / 5) - charged / 10;
        assertEq(p.reserve, kept / 2, "reserve");
        assertEq(p.treasury, kept - kept / 2, "treasury");
    }

    /// The charge agrees with the preview to the unit.
    function test_chargeAgreesWithThePreview() public {
        (uint256 quoted,,) = FeeLevelsFacet(address(diamond)).quoteLoanInitiationFee(PRINCIPAL, 30);
        (uint256 lo, uint256 bo) = _offers();
        Paid memory p = _matchAndRead(lo, bo);
        assertEq(p.charged, quoted);
    }

    // ── The remainder ────────────────────────────────────────────────────

    /// With every slice at the edge of the 50% sum, the remainder is still
    /// at least half of the fee charged.
    function test_remainderAtLeastHalf_withEveryPayeePresent() public {
        _wholeFee();
        IntegratorFacet(address(diamond)).setIntegratorDefaultRate(1000);
        FeeLevelsFacet(address(diamond)).setLifMatcherFeeBps(3000); // 30 + 10 + 10 = 50
        vm.prank(borrower);
        ReferralFacet(address(diamond)).bindInviter(inviter);
        (uint256 lo, uint256 bo) = _offers();
        Paid memory p = _matchAndRead(lo, bo);
        assertEq(p.charged, 9 ether);
        assertEq(p.matcher, 2.7 ether, "30% of 9");
        assertEq(p.integrator, 0.9 ether, "10% of 9");
        assertEq(p.inviter, 0.9 ether, "10% of 9");
        assertGe(p.treasury + p.reserve, p.charged / 2, "the remainder is at least half");
        assertEq(p.treasury + p.reserve, 4.5 ether);
    }

    /// A refused matcher slice stays in the remainder and the loan opens.
    function test_refusedMatcherSlice_staysInTheRemainder_loanOpens() public {
        _wholeFee();
        (uint256 lo, uint256 bo) = _offers();
        vm.mockCallRevert(
            address(diamond), abi.encodeWithSelector(OfferAcceptFeeFacet.deliverMatcherSlice.selector), "no"
        );
        Paid memory p = _matchAndRead(lo, bo);
        assertGt(p.loanId, 0, "the loan opens");
        assertEq(p.matcher, 0);
        assertEq(p.integrator, 2 ether);
        assertEq(p.treasury + p.reserve, 8 ether, "the matcher's 2 stays in the remainder");
        assertEq(p.reserve, 4 ether);
    }

    /// The matcher's slice is stated once, with the loan, the matcher, the
    /// asset, the accepted offer (the borrower's, in a match), the amount and
    /// whether it arrived.
    function test_matcherSliceSettled_statesTheDeliveredSlice() public {
        _wholeFee();
        (uint256 lo, uint256 bo) = _offers();
        vm.recordLogs();
        Paid memory p = _matchAndRead(lo, bo);
        _assertOneMatcherSlice(p.loanId, bo, 2 ether, true);
    }

    /// A refused slice is stated too, as not delivered.
    function test_matcherSliceSettled_statesARefusedSlice() public {
        _wholeFee();
        (uint256 lo, uint256 bo) = _offers();
        vm.mockCallRevert(
            address(diamond), abi.encodeWithSelector(OfferAcceptFeeFacet.deliverMatcherSlice.selector), "no"
        );
        vm.recordLogs();
        Paid memory p = _matchAndRead(lo, bo);
        _assertOneMatcherSlice(p.loanId, bo, 2 ether, false);
    }

    /// With the matcher slice at zero there is no slice, so nothing is stated.
    function test_matcherSliceSettled_notStatedWhenThereIsNoSlice() public {
        FeeLevelsFacet(address(diamond)).setLifMatcherFeeBps(0);
        (uint256 lo, uint256 bo) = _offers();
        vm.recordLogs();
        _matchAndRead(lo, bo);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(
                logs[i].topics.length == 0 || logs[i].topics[0] != OfferAcceptFeeFacet.MatcherSliceSettled.selector,
                "no matcher slice event"
            );
        }
    }

    function _assertOneMatcherSlice(uint256 loanId, uint256 offerId, uint256 amount, bool delivered) internal view {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 found;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length == 0 || logs[i].topics[0] != OfferAcceptFeeFacet.MatcherSliceSettled.selector) {
                continue;
            }
            ++found;
            assertEq(logs[i].emitter, address(diamond), "emitted by the Diamond");
            assertEq(uint256(logs[i].topics[1]), loanId, "loan");
            assertEq(address(uint160(uint256(logs[i].topics[2]))), address(this), "matcher");
            assertEq(address(uint160(uint256(logs[i].topics[3]))), address(mockERC20), "asset");
            (uint256 gotOffer, uint256 gotAmount, bool gotDelivered) = abi.decode(logs[i].data, (uint256, uint256, bool));
            assertEq(gotOffer, offerId, "offer");
            assertEq(gotAmount, amount, "amount");
            assertEq(gotDelivered, delivered, "delivered");
        }
        assertEq(found, 1, "stated once");
    }

    /// With no payee at all the remainder is the whole fee.
    function test_noPayee_remainderIsTheWholeFee() public {
        _wholeFee();
        IntegratorFacet(address(diamond)).setIntegratorDefaultRate(0);
        FeeLevelsFacet(address(diamond)).setLifMatcherFeeBps(0);
        (uint256 lo, uint256 bo) = _offers();
        Paid memory p = _matchAndRead(lo, bo);
        assertEq(p.matcher + p.integrator + p.inviter, 0);
        assertEq(p.treasury + p.reserve, p.charged);
        assertEq(p.reserve, 5 ether);
    }

    /// A flagged wallet cannot make a fill, so no matcher slice reaches it.
    function test_flaggedMatcher_cannotMatch() public {
        (uint256 lo, uint256 bo) = _offers();
        MockSanctionsList oracle = new MockSanctionsList();
        oracle.setFlagged(address(this), true);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(oracle));
        vm.expectRevert();
        OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
    }

    /// A setting changed after a loan opened does not change what it paid.
    function test_laterSettingDoesNotRepriceAnOpenLoan() public {
        (uint256 lo, uint256 bo) = _offers();
        Paid memory p = _matchAndRead(lo, bo);
        uint256 kept = FeeEntitlementFacet(address(diamond)).getFeeEntitlement(p.loanId).keptFeeOpen;
        FeeLevelsFacet(address(diamond)).setLifMatcherFeeBps(0);
        FeeLevelsFacet(address(diamond)).setTreasuryFeeSplit(7500, 0);
        LibTestFees.setLoanInitiationFee(address(diamond), 30, 7, 120, 180);
        assertEq(FeeEntitlementFacet(address(diamond)).getFeeEntitlement(p.loanId).keptFeeOpen, kept);
        assertEq(_vaultBal(borrower), PRINCIPAL - p.charged);
    }

    // ── Parties by who holds each side now (Codex #4449 r1) ──────────────

    /// @dev Hand offer `offerId`'s position token to `to`, as a holder does.
    function _move(uint256 offerId, address to) internal {
        uint256 tokenId = OfferCancelFacet(address(diamond)).getOffer(offerId).positionTokenId;
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(to); // a payment never makes it
        LibTestPositionNFT.move(address(diamond), tokenId, to);
    }

    /// @dev `who` matches; it is paid no matcher slice, no slice is stated,
    ///      and the slice stays in the remainder (treasury 4, reserve 4).
    function _matchAsPartyExpectingNoSlice(address who, uint256 lo, uint256 bo) internal {
        _wholeFee();
        uint256 w0 = _bal(who);
        uint256 r0 = _reserveHeld();
        vm.recordLogs();
        vm.prank(who);
        OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(
                logs[i].topics.length == 0 || logs[i].topics[0] != OfferAcceptFeeFacet.MatcherSliceSettled.selector,
                "no matcher slice stated"
            );
        }
        assertEq(_bal(who), w0, "no matcher slice to a party");
        assertEq(_reserveHeld() - r0, 4 ether, "the slice stays in the remainder");
    }

    /// The lender offer's token moved before the fill: its holder owns the
    /// lender side, so it is a party and takes no matcher slice.
    function test_matcherSlice_notPaidToTheLenderOffersHolder() public {
        (uint256 lo, uint256 bo) = _offers();
        address holder = makeAddr("lenderSideHolder");
        _move(lo, holder);
        _matchAsPartyExpectingNoSlice(holder, lo, bo);
    }

    /// The creator whose vault still funds a moved lender offer stays a party.
    function test_matcherSlice_notPaidToTheLenderOffersCreatorAfterItMoved() public {
        (uint256 lo, uint256 bo) = _offers();
        _move(lo, makeAddr("lenderSideHolder"));
        _matchAsPartyExpectingNoSlice(lender, lo, bo);
    }

    /// The borrower offer's token moved before the fill: its holder owns the
    /// borrower side and takes no matcher slice.
    function test_matcherSlice_notPaidToTheBorrowerOffersHolder() public {
        (uint256 lo, uint256 bo) = _offers();
        address holder = makeAddr("borrowerSideHolder");
        _move(bo, holder);
        _matchAsPartyExpectingNoSlice(holder, lo, bo);
    }

    /// The creator whose vault posts a moved borrower offer's collateral
    /// stays a party too.
    function test_matcherSlice_notPaidToTheBorrowerOffersCreatorAfterItMoved() public {
        (uint256 lo, uint256 bo) = _offers();
        _move(bo, makeAddr("borrowerSideHolder"));
        _matchAsPartyExpectingNoSlice(borrower, lo, bo);
    }

    /// The integrator came to hold the lender side: it is a party, so the
    /// integrator slice is not paid (the matcher's still is).
    function test_integratorSlice_notPaidWhenTheIntegratorHoldsTheLenderSide() public {
        _wholeFee();
        (uint256 lo, uint256 bo) = _offers();
        _move(lo, integ);
        Paid memory p = _matchAndRead(lo, bo);
        assertEq(p.integrator, 0, "no integrator slice to a party");
        assertEq(p.matcher, 2 ether, "the third-party matcher is still paid");
        assertEq(p.reserve, 4 ether);
    }

    /// #4409 r7 — the same party rule on the borrower side: the integrator
    /// came to hold the borrower offer it was named on, so its slice is not
    /// paid (the matcher's still is).
    function test_integratorSlice_notPaidWhenTheIntegratorHoldsTheBorrowerSide() public {
        _wholeFee();
        (uint256 lo, uint256 bo) = _offers();
        _move(bo, integ);
        Paid memory p = _matchAndRead(lo, bo);
        assertEq(p.integrator, 0, "no integrator slice to a party");
        assertEq(p.matcher, 2 ether, "the third-party matcher is still paid");
        assertEq(p.reserve, 4 ether);
    }

    // ── Settings ─────────────────────────────────────────────────────────

    event LifMatcherFeeBpsSet(address indexed by, uint16 oldBps, uint16 newBps);

    function test_matcherSetter_boundsZeroAndEvent() public {
        FeeLevelsFacet levels = FeeLevelsFacet(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(LibFeeShares.SliceAboveLimit.selector, uint256(3001), uint256(3000)));
        levels.setLifMatcherFeeBps(3001);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LifMatcherFeeBpsSet(address(this), 2000, 0);
        levels.setLifMatcherFeeBps(0);
        assertEq(ConfigFacet(address(diamond)).getLifMatcherFeeBps(), 0, "zero is a value");
        vm.prank(makeAddr("stranger"));
        vm.expectRevert();
        levels.setLifMatcherFeeBps(1000);
    }

    /// The sum of the three slices is at most 50%, checked by each setter.
    function test_sumLimit_checkedByEverySetter() public {
        // Defaults: matcher 20, integrator 20, inviter 10 = 50, at the limit.
        vm.expectRevert(
            abi.encodeWithSelector(LibFeeShares.SlicesAboveLimit.selector, uint256(2100), uint256(2000), uint256(1000), uint256(5000))
        );
        FeeLevelsFacet(address(diamond)).setLifMatcherFeeBps(2100);
        vm.expectRevert(
            abi.encodeWithSelector(LibFeeShares.SlicesAboveLimit.selector, uint256(2000), uint256(2100), uint256(1000), uint256(5000))
        );
        IntegratorFacet(address(diamond)).setIntegratorDefaultRate(2100);
        vm.expectRevert(
            abi.encodeWithSelector(LibFeeShares.SlicesAboveLimit.selector, uint256(2000), uint256(2000), uint256(1100), uint256(5000))
        );
        ReferralFacet(address(diamond)).setInviterShareBps(1100);
        // Lowering one slice makes room for another.
        IntegratorFacet(address(diamond)).setIntegratorDefaultRate(1000);
        FeeLevelsFacet(address(diamond)).setLifMatcherFeeBps(3000);
    }

    function test_getFeeSettings_defaultsAndLimits() public view {
        FeeLevelsFacet.FeeSettings memory f = FeeLevelsFacet(address(diamond)).getFeeSettings();
        assertEq(f.firstPeriodBps, 20);
        assertEq(f.firstPeriodDays, 30);
        assertEq(f.yearlyBps, 80);
        assertEq(f.matcherBps, 2000);
        assertEq(f.integratorBps, 2000);
        assertEq(f.inviterBps, 1000);
        assertEq(f.invitedReductionBps, 1000);
        assertEq(f.referralPeriodDays, 180);
        assertEq(f.remainderTreasuryBps, 5000);
        assertEq(f.maxSliceBps, 3000);
        assertEq(f.maxSlicesSumBps, 5000);
        assertEq(f.maxInvitedReductionBps, 3000);
        assertEq(f.minReferralPeriodDays, 30);
        assertEq(f.maxReferralPeriodDays, 365);
        assertEq(f.minRemainderTreasuryBps, 2500);
        assertEq(f.maxRemainderTreasuryBps, 7500);
    }
}
