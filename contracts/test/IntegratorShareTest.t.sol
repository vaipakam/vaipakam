// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibSwap} from "../src/libraries/LibSwap.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {defaultQuote} from "./helpers/ForcedSaleQuote.sol";
import {LibGraceSchedule} from "../src/libraries/LibGraceSchedule.sol";
import {IRateReference} from "../src/interfaces/IRateReference.sol";
import {LibTestFees} from "./helpers/LibTestFees.sol";
import {LibTestListCase} from "./helpers/LibTestListCase.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibIntegrator} from "../src/libraries/LibIntegrator.sol";
import {LibFeeShares} from "../src/libraries/LibFeeShares.sol";
import {IntegratorFacet} from "../src/facets/IntegratorFacet.sol";
import {FeeEntitlementFacet} from "../src/facets/FeeEntitlementFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RateLinkFacet} from "../src/facets/RateLinkFacet.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/// @title IntegratorShareTest — #3682 / #3719 / #3720
/// @notice The integrator registry and the integrator's slice of the loan
///         opening fee (#4226). On a 10,000 loan for 30 days the fee charged
///         is 9.863 (1.20% a year for the days of the loan). The integrator
///         takes its rate of it (the 20% slice by default, 1.973). On a direct
///         accept the accepting party made the fill, so no matcher slice is
///         paid and the treasury leg is 7.890 when the slice is paid, 9.863
///         when it is not (an unpaid slice stays in the remainder). A
///         third-party match also pays the matcher 20%, so the leg is 5.918.
///         The borrower's net principal is 9,990.137 either way.
contract IntegratorShareTest is SetupTest {
    event IntegratorShareSettled(
        uint256 indexed loanId,
        address indexed integrator,
        address indexed asset,
        uint256 offerId,
        uint256 amount,
        bool delivered,
        LibIntegrator.Refusal refusal
    );

    uint256 internal constant PRINCIPAL = 10_000 ether;
    /// @dev 1.20% a year over 30 days, rounded down: 9.863013698630136986.
    uint256 internal constant FEE = (PRINCIPAL * 120 * 30) / (365 * 10_000);
    /// @dev The matcher's 20% slice of the fee, paid only on a third-party match.
    uint256 internal constant MATCHER = FEE / 5;
    /// @dev The integrator's 20% slice of the fee (the default rate).
    uint256 internal constant SLICE = FEE / 5;

    address internal treasury;
    address internal integ;
    address internal payout;
    IntegratorFacet internal reg;

    function setUp() public {
        setupHelper();
        treasury = makeAddr("integTreasury");
        LibTestVaultBeacon.setTreasury(address(diamond), treasury);
        integ = makeAddr("integrator");
        payout = makeAddr("integratorPayout");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(payout); // a registration needs it
        reg = IntegratorFacet(address(diamond));
    }

    /// VLT-034 — the share is paid inside somebody else's loan, which makes no
    /// vault, so a registration needs a payout account that has one.
    function test_vlt034_payoutAccountNeedsAVault() public {
        address bare = makeAddr("payoutWithoutAVault");
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.PayeeHasNoVault.selector, bare));
        _register(integ, bare, 0, "Acme");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(bare);
        _register(integ, bare, 0, "Acme");
    }

    // ── Helpers ──────────────────────────────────────────────────────────

    function _register(address id, address pay, uint16 rate, string memory name) internal {
        reg.setIntegrator(id, pay, rate, name, new address[](0));
    }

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

    function _lenderOffer() internal returns (uint256 offerId) {
        ERC20Mock(mockERC20).mint(lender, PRINCIPAL);
        vm.prank(lender);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Lender, address(0)), type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), offerId);
    }

    /// @dev The borrower accepts a lender's offer naming `integrator` in its
    ///      signed accept terms.
    function _acceptVia(uint256 offerId, address integrator) internal returns (uint256) {
        return LibAcceptTestSigner.signAndAcceptVia(address(diamond), borrower, borrowerPk, offerId, integrator);
    }

    /// @dev The id the next loan takes (loan ids count up from 1).
    function _nextLoanId() internal view returns (uint256) {
        (uint256 created,) = MetricsFacet(address(diamond)).getGlobalCounts(); // highest id so far
        return created + 1;
    }

    function _vaultBal(address owner_) internal view returns (uint256) {
        address v = VaultFactoryFacet(address(diamond)).getUserVaultAddress(owner_);
        return v == address(0) ? 0 : IERC20(mockERC20).balanceOf(v);
    }

    function _treasuryBal() internal view returns (uint256) {
        return IERC20(mockERC20).balanceOf(treasury);
    }

    /// A loan repaid and settled within 7 days of opening is NOT an early
    /// default: the integrator's public record counts only a default or a
    /// liquidation. (Repaid -> Settled used to read as a bad end because
    /// Settled is in the aggregate defaulted-or-settled set.)
    function test_repaidAndSettledEarly_isNotAnEarlyDefault() public {
        _register(integ, payout, 0, "Acme");
        uint256 loanId = _acceptVia(_lenderOffer(), integ);
        vm.warp(block.timestamp + 1 days);
        ERC20Mock(mockERC20).mint(borrower, PRINCIPAL);
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Settled),
            "settled"
        );
        assertEq(reg.getIntegrator(integ).loansEarlyDefaulted, 0, "a repaid loan is no early default");
        assertEq(reg.getIntegrator(integ).loansBrought, 1);
    }

    /// A loan belongs to the registration it opened under: once that one is
    /// removed, its bad end is not put on a later registration of the same
    /// address.
    function test_badEndOfAnEarlierRegistration_isNotOnTheNewRecord() public {
        _register(integ, payout, 0, "Acme");
        uint256 first = _oneDayIlliquidLoan();
        uint256 second = _oneDayIlliquidLoan();
        vm.warp(block.timestamp + 1 days + LibGraceSchedule.period(1, 0) + 1);
        _endBadly(first);
        assertEq(reg.getIntegrator(integ).loansEarlyDefaulted, 1, "on its own registration it counts");

        reg.removeIntegrator(integ);
        _register(integ, payout, 0, "Acme");
        assertEq(reg.getIntegrator(integ).loansEarlyDefaulted, 0, "a new registration starts empty");
        _endBadly(second);
        assertEq(reg.getIntegrator(integ).loansEarlyDefaulted, 0, "the earlier registration's loan is not on it");
    }

    /// @dev A one-day loan against collateral nothing prices, brought by
    ///      `integ`: its default needs no sale and falls inside the week an
    ///      early default is counted in.
    function _oneDayIlliquidLoan() internal returns (uint256) {
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Illiquid);
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Lender, address(0));
        p.durationDays = 1;
        ERC20Mock(mockERC20).mint(lender, PRINCIPAL);
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), offerId);
        return _acceptVia(offerId, integ);
    }

    function _endBadly(uint256 loanId) internal {
        uint256 quote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, quote, new LibSwap.AdapterCall[](0));
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "defaulted"
        );
    }

    /// A loan that opens with no fee still names the integrator that
    /// brought it.
    function test_noOpeningFee_keepsTheIntegrator() public {
        _register(integ, payout, 0, "Acme");
        LibTestFees.setLoanInitiationFee(address(diamond), 0, 30, 0, 0);
        _acceptVia(_lenderOffer(), integ);
        assertEq(reg.getIntegrator(integ).loansBrought, 1);
    }

    // ── Registry ─────────────────────────────────────────────────────────

    function test_register_listsTheEntry() public {
        _register(integ, payout, 0, "Acme Wallet");
        IntegratorFacet.IntegratorView[] memory list = reg.getIntegrators();
        assertEq(list.length, 1);
        assertEq(list[0].integrator, integ);
        assertEq(list[0].payout, payout);
        assertEq(list[0].name, "Acme Wallet");
        assertEq(uint8(list[0].status), uint8(LibVaipakam.IntegratorStatus.Active));
        assertEq(list[0].rateBps, 2000, "no rate = the 20% slice");
        assertEq(reg.integratorOf(payout), integ, "the payout account belongs to it");
        (uint256 slice, uint256 maxSlice) = reg.getIntegratorShareSettings();
        assertEq(slice, 2000);
        assertEq(maxSlice, 3000);
    }

    function test_names_uniqueRegardlessOfCase() public {
        _register(integ, payout, 0, "Acme Wallet");
        address other = makeAddr("other");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(makeAddr("otherPayout"));
        vm.expectRevert(abi.encodeWithSelector(IntegratorFacet.IntegratorNameTaken.selector, integ));
        _register(other, makeAddr("otherPayout"), 0, "ACME wallet");
    }

    function test_names_refuseEmptyLongAndControlCharacters() public {
        vm.expectRevert(IntegratorFacet.IntegratorNameInvalid.selector);
        _register(integ, payout, 0, "");
        vm.expectRevert(IntegratorFacet.IntegratorNameInvalid.selector);
        _register(integ, payout, 0, "a-name-that-is-longer-than-32-chars");
        vm.expectRevert(IntegratorFacet.IntegratorNameInvalid.selector);
        _register(integ, payout, 0, "bad\nname");
    }

    function test_addresses_belongToOneIntegrator() public {
        _register(integ, payout, 0, "Acme");
        address other = makeAddr("other");
        vm.expectRevert(abi.encodeWithSelector(IntegratorFacet.IntegratorAddressTaken.selector, payout, integ));
        _register(other, payout, 0, "Other");
    }

    /// An entry's own rate stays inside the slice, and the slice inside its
    /// coded limit of 30%.
    function test_rate_atMostTheSlice() public {
        vm.expectRevert(abi.encodeWithSelector(IntegratorFacet.IntegratorRateInvalid.selector, uint256(2001)));
        _register(integ, payout, 2001, "Acme");
        vm.expectRevert(abi.encodeWithSelector(LibFeeShares.SliceAboveLimit.selector, uint256(3001), uint256(3000)));
        reg.setIntegratorDefaultRate(3001);
    }

    function test_roles_adminAndPauser() public {
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        vm.expectRevert();
        reg.setIntegrator(integ, payout, 0, "Acme", new address[](0));

        _register(integ, payout, 0, "Acme");
        vm.prank(stranger);
        vm.expectRevert();
        reg.suspendIntegrator(integ);
        vm.prank(stranger);
        vm.expectRevert();
        reg.removeIntegrator(integ);
    }

    function test_suspendRestoreRemove() public {
        _register(integ, payout, 0, "Acme");
        reg.suspendIntegrator(integ);
        (uint256 rate, LibIntegrator.Refusal why) = reg.integratorRateFor(integ, borrower);
        assertEq(rate, 0);
        assertEq(uint8(why), uint8(LibIntegrator.Refusal.Suspended));
        // A change keeps a suspended entry suspended.
        _register(integ, payout, 1500, "Acme");
        assertEq(uint8(reg.getIntegrator(integ).status), uint8(LibVaipakam.IntegratorStatus.Suspended));
        reg.restoreIntegrator(integ);
        (rate, why) = reg.integratorRateFor(integ, borrower);
        assertEq(rate, 1500);
        assertEq(uint8(why), uint8(LibIntegrator.Refusal.None));
        vm.expectRevert(abi.encodeWithSelector(IntegratorFacet.IntegratorNotSuspended.selector, integ));
        reg.restoreIntegrator(integ);

        reg.removeIntegrator(integ);
        assertEq(reg.getIntegrators().length, 0);
        assertEq(reg.integratorOf(payout), address(0), "addresses freed");
        // The name is free again.
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(makeAddr("nextPayout"));
        _register(makeAddr("next"), makeAddr("nextPayout"), 0, "acme");
    }

    function test_platformContracts_namesTheDiamond() public view {
        (address d, address beacon,,) = reg.getPlatformContracts();
        assertEq(d, address(diamond));
        assertTrue(beacon != address(0), "the vault beacon is named");
    }

    function _setIntent() internal {
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, 100_000 ether, 300, 6600, 90, 100 ether, false, 0, false, true,
            LibVaipakam.IntentRateTerms(0, 0, false),
            type(uint64).max
        );
    }

    function test_intentAttribution_needsAnActiveIntent() public {
        vm.prank(lender);
        vm.expectRevert(IntegratorFacet.LenderIntentNotActive.selector);
        reg.nameLenderIntentIntegrator(lender, mockERC20, mockCollateralERC20, 0, integ);
    }

    event LenderIntentIntegratorNamed(
        address indexed owner,
        address indexed lendingAsset,
        address indexed collateralAsset,
        uint8 slot,
        address integrator
    );

    /// The owner names a registered integrator, or zero; nothing else may.
    function test_intentAttribution_ownerOnlyAndRegisteredOnly() public {
        _register(integ, payout, 0, "Acme");
        _setIntent();

        vm.expectEmit(true, true, true, true, address(diamond));
        emit LenderIntentIntegratorNamed(lender, mockERC20, mockCollateralERC20, 0, integ);
        vm.prank(lender);
        reg.nameLenderIntentIntegrator(lender, mockERC20, mockCollateralERC20, 0, integ);

        vm.prank(lender);
        reg.nameLenderIntentIntegrator(lender, mockERC20, mockCollateralERC20, 0, address(0));

        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.NotAccountManager.selector, lender, stranger));
        reg.nameLenderIntentIntegrator(lender, mockERC20, mockCollateralERC20, 0, integ);

        address unknown = makeAddr("unknown");
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(IntegratorFacet.IntegratorNotRegistered.selector, unknown));
        reg.nameLenderIntentIntegrator(lender, mockERC20, mockCollateralERC20, 0, unknown);
    }

    /// #3719 / #3713 — a loan that opens with a non-empty warnings mask (its
    /// rate far from the term average) counts on its integrator's public
    /// record; an unwarned one does not. The mask comes from the rate-link
    /// host, mocked here so the counter is tested apart from the reference.
    function test_warnedLoan_countsOnTheIntegrator() public {
        _register(integ, payout, 0, "Acme");
        _acceptVia(_lenderOffer(), integ);
        assertEq(reg.getIntegrator(integ).loansWarned, 0, "an unwarned loan is not counted as warned");

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RateLinkFacet.rateWarnings.selector),
            abi.encode(uint8(1 << 1), IRateReference.Band(true, 1e16, true, true, 0))
        );
        _acceptVia(_lenderOffer(), integ);
        vm.clearMockedCalls();
        assertEq(reg.getIntegrator(integ).loansBrought, 2);
        assertEq(reg.getIntegrator(integ).loansWarned, 1, "the warned loan is counted");
    }

    function test_deliver_isDiamondOnly() public {
        vm.expectRevert();
        reg.deliverIntegratorShare(lender, mockERC20, 1, integ, 1);
    }

    // ── The share at acceptance ──────────────────────────────────────────

    /// @custom:spec PLT-003 functional
    function test_paid_intoThePayoutVault() public {
        _register(integ, payout, 0, "Acme");
        uint256 offerId = _lenderOffer();
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IntegratorShareSettled(_nextLoanId(), integ, mockERC20, offerId, SLICE, true, LibIntegrator.Refusal.None);
        uint256 loanId = _acceptVia(offerId, integ);
        assertEq(loanId, _nextLoanId() - 1, "the settlement named the loan it opened");

        assertEq(_vaultBal(payout), SLICE, "the share lands in the payout account's vault");
        assertEq(_treasuryBal() - t0, FEE - SLICE, "treasury leg is the rest");
        assertEq(_vaultBal(borrower), PRINCIPAL - FEE, "the borrower's net principal is unchanged");
        assertEq(reg.getIntegrator(integ).loansBrought, 1, "the loan is counted");
    }

    function test_noIntegratorNamed_noEventAndAllToTreasuryLeg() public {
        uint256 offerId = _lenderOffer();
        uint256 t0 = _treasuryBal();
        _acceptVia(offerId, address(0));
        assertEq(_treasuryBal() - t0, FEE);
        assertEq(_vaultBal(borrower), PRINCIPAL - FEE);
    }

    function test_unregistered_shareToTheReserve() public {
        uint256 offerId = _lenderOffer();
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IntegratorShareSettled(_nextLoanId(), integ, mockERC20, offerId, 0, false, LibIntegrator.Refusal.NotRegistered);
        _acceptVia(offerId, integ);
        assertEq(_treasuryBal() - t0, FEE, "the unpaid share stays in the treasury leg");
        assertEq(_vaultBal(borrower), PRINCIPAL - FEE);
    }

    function test_suspended_shareToTheReserve() public {
        _register(integ, payout, 0, "Acme");
        reg.suspendIntegrator(integ);
        uint256 offerId = _lenderOffer();
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IntegratorShareSettled(_nextLoanId(), integ, mockERC20, offerId, 0, false, LibIntegrator.Refusal.Suspended);
        _acceptVia(offerId, integ);
        assertEq(_vaultBal(payout), 0);
        assertEq(_treasuryBal() - t0, FEE);
        assertEq(reg.getIntegrator(integ).loansBrought, 1, "a suspended entry's loans still count");
    }

    /// @dev A screen that flags exactly `who`.
    function _flagOnly(address who) internal {
        MockSanctionsList oracle = new MockSanctionsList();
        oracle.setFlagged(who, true);
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(oracle));
    }

    /// A flagged integrator refuses no loan and is paid nothing: its share
    /// stays with the platform's part of the fee, the fee the borrower pays is
    /// the same, and the event names the refusal (design ruling 2026-12-08:
    /// the code is right, PLT-060's "flagged integrator" changes).
    /// @custom:spec PLT-003 functional
    /// @custom:spec PLT-003 extra
    function test_flaggedIntegrator_loanOpens_shareKeptByThePlatform_feeUnchanged() public {
        _register(integ, payout, 0, "Acme");
        _flagOnly(integ);
        uint256 offerId = _lenderOffer();
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IntegratorShareSettled(_nextLoanId(), integ, mockERC20, offerId, 0, false, LibIntegrator.Refusal.Flagged);
        uint256 loanId = _acceptVia(offerId, integ);
        assertGt(loanId, 0, "the loan opens");
        assertEq(_vaultBal(payout), 0, "the flagged integrator is paid nothing");
        assertEq(_vaultBal(integ), 0, "nor its own wallet's vault");
        assertEq(_treasuryBal() - t0, FEE, "a direct accept pays no matcher, and the refused share stays in the treasury leg: the whole fee");
        assertEq(_vaultBal(borrower), PRINCIPAL - FEE, "the fee charged is the same");
    }

    /// The same when only the integrator's payout account is flagged.
    /// @custom:spec PLT-003 functional
    /// @custom:spec PLT-003 extra
    function test_flaggedIntegratorPayout_loanOpens_shareKeptByThePlatform_feeUnchanged() public {
        _register(integ, payout, 0, "Acme");
        _flagOnly(payout);
        uint256 offerId = _lenderOffer();
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IntegratorShareSettled(_nextLoanId(), integ, mockERC20, offerId, 0, false, LibIntegrator.Refusal.Flagged);
        uint256 loanId = _acceptVia(offerId, integ);
        assertGt(loanId, 0, "the loan opens");
        assertEq(_vaultBal(payout), 0, "the flagged payout account is paid nothing");
        assertEq(_treasuryBal() - t0, FEE, "a direct accept pays no matcher, and the refused share stays in the treasury leg: the whole fee");
        assertEq(_vaultBal(borrower), PRINCIPAL - FEE, "the fee charged is the same");
    }

    function test_borrowerIsDeclaredContract_paysNothing() public {
        address[] memory declared = new address[](1);
        declared[0] = borrower;
        reg.setIntegrator(integ, payout, 0, "Acme", declared);
        uint256 offerId = _lenderOffer();
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IntegratorShareSettled(_nextLoanId(), integ, mockERC20, offerId, 0, false, LibIntegrator.Refusal.BorrowerIsIntegrator);
        _acceptVia(offerId, integ);
        assertEq(_vaultBal(payout), 0);
        assertEq(_treasuryBal() - t0, FEE);
    }

    function test_failedDelivery_shareToTheReserve_loanStillOpens() public {
        _register(integ, payout, 0, "Acme");
        uint256 offerId = _lenderOffer();
        vm.mockCallRevert(
            address(diamond), abi.encodeWithSelector(IntegratorFacet.deliverIntegratorShare.selector), "no"
        );
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IntegratorShareSettled(_nextLoanId(), integ, mockERC20, offerId, SLICE, false, LibIntegrator.Refusal.None);
        uint256 loanId = _acceptVia(offerId, integ);
        assertGt(loanId, 0);
        assertEq(_vaultBal(payout), 0);
        assertEq(_treasuryBal() - t0, FEE, "the undelivered share went to the reserve");
        assertEq(_vaultBal(borrower), PRINCIPAL - FEE);
    }

    /// An entry's own rate below the slice is what it is paid: 10% of the fee.
    function test_entryRateBelowTheSlice_isPaid() public {
        _register(integ, payout, 1000, "Acme");
        uint256 offerId = _lenderOffer();
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IntegratorShareSettled(_nextLoanId(), integ, mockERC20, offerId, FEE / 10, true, LibIntegrator.Refusal.None);
        _acceptVia(offerId, integ);
        assertEq(_vaultBal(payout), FEE / 10);
        assertEq(_treasuryBal() - t0, FEE - FEE / 10);
    }

    /// Lowering the slice below an entry's own rate holds the entry to the
    /// slice, so the settings alone keep the remainder at least half.
    function test_sliceLowered_bindsTheEntryRate() public {
        _register(integ, payout, 2000, "Acme");
        reg.setIntegratorDefaultRate(1000);
        uint256 offerId = _lenderOffer();
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IntegratorShareSettled(_nextLoanId(), integ, mockERC20, offerId, FEE / 10, true, LibIntegrator.Refusal.None);
        _acceptVia(offerId, integ);
        assertEq(_vaultBal(payout), FEE / 10);
        assertEq(_treasuryBal() - t0, FEE - FEE / 10);
    }

    event IntegratorDefaultRateSet(address indexed by, uint256 oldRateBps, uint256 newRateBps);

    /// The slice setter takes zero (no integrator slice), states who changed
    /// it and the old and new values, and is admin only.
    function test_sliceSetter_zeroEventAndAdminOnly() public {
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IntegratorDefaultRateSet(address(this), 2000, 0);
        reg.setIntegratorDefaultRate(0);
        (uint256 slice,) = reg.getIntegratorShareSettings();
        assertEq(slice, 0, "zero is a value, not 'use the default'");
        vm.prank(makeAddr("stranger"));
        vm.expectRevert();
        reg.setIntegratorDefaultRate(1000);
    }

    /// No slice reaches a party to the loan: an integrator whose declared
    /// addresses include the lender is refused, and its slice stays in the
    /// remainder.
    function test_lenderIsTheIntegrator_sliceStaysInTheRemainder() public {
        address[] memory declared = new address[](1);
        declared[0] = lender;
        reg.setIntegrator(integ, payout, 0, "Acme", declared);
        uint256 offerId = _lenderOffer();
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IntegratorShareSettled(_nextLoanId(), integ, mockERC20, offerId, 0, false, LibIntegrator.Refusal.LenderIsIntegrator);
        _acceptVia(offerId, integ);
        assertEq(_vaultBal(payout), 0);
        assertEq(_treasuryBal() - t0, FEE);
    }

    function test_borrowerOffer_integratorPaidOnAccept() public {
        _register(integ, payout, 0, "Acme");
        vm.prank(borrower);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Borrower, integ), type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), offerId);
        ERC20Mock(mockERC20).mint(lender, PRINCIPAL);
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IntegratorShareSettled(_nextLoanId(), integ, mockERC20, offerId, SLICE, true, LibIntegrator.Refusal.None);
        // The lender accepts; any integrator it names is ignored.
        uint256 loanId =
            LibAcceptTestSigner.signAndAcceptVia(address(diamond), lender, lenderPk, offerId, makeAddr("lenderDoor"));
        assertEq(loanId, _nextLoanId() - 1);
        assertEq(_vaultBal(payout), SLICE);
        assertEq(_treasuryBal() - t0, FEE - SLICE, "the accepting lender is a party: no matcher slice");
    }

    /// A match fills the borrower's offer, so it reads that offer's
    /// integrator, and the settlement names the loan the match opens.
    function test_match_borrowerOffersIntegratorPaid_loanIdJoins() public {
        _register(integ, payout, 0, "Acme");
        ConfigFacet(address(diamond)).setPartialFillEnabled(true); // the match entry's switch
        uint256 lo = _lenderOffer();
        vm.prank(borrower);
        uint256 bo = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Borrower, integ), type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), bo);
        uint256 t0 = _treasuryBal();
        vm.expectEmit(true, true, true, true, address(diamond));
        emit IntegratorShareSettled(_nextLoanId(), integ, mockERC20, bo, SLICE, true, LibIntegrator.Refusal.None);
        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        assertEq(loanId, _nextLoanId() - 1);
        assertEq(_vaultBal(payout), SLICE);
        assertEq(_treasuryBal() - t0, FEE - MATCHER - SLICE);
    }

    function test_lenderOffer_lenderNamedIntegratorIgnored() public {
        _register(integ, payout, 0, "Acme");
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Lender, integ);
        ERC20Mock(mockERC20).mint(lender, PRINCIPAL);
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), offerId);
        uint256 t0 = _treasuryBal();
        _acceptVia(offerId, address(0));
        assertEq(_vaultBal(payout), 0, "a lender's offer earns no share");
        assertEq(_treasuryBal() - t0, FEE);
        assertEq(reg.getIntegrator(integ).loansBrought, 0);
    }

    // ─── #3360 — the kept fee recorded on the loan is net of every share ──

    function _keptFee(uint256 loanId) internal view returns (uint256) {
        return FeeEntitlementFacet(address(diamond)).getFeeEntitlement(loanId).keptFeeOpen;
    }

    /// @dev #3360 — a direct accept through the real fee host: the
    ///      integrator's slice leaves the fee (no matcher slice: the accepting
    ///      party made the fill), so the kept fee the loan records is the
    ///      rest, which is exactly what the treasury received.
    function test3360_keptFee_directAccept_netOfMatcherAndIntegrator() public {
        _register(integ, payout, 0, "Acme");
        uint256 offerId = _lenderOffer();
        uint256 t0 = _treasuryBal();
        uint256 loanId = _acceptVia(offerId, integ);
        uint256 kept = _keptFee(loanId);
        assertEq(kept, FEE - SLICE, "the matcher's and integrator's shares are not kept");
        assertEq(kept, _treasuryBal() - t0, "kept = what the fee host received");
    }

    /// @dev #3360 — the same through the match core (OfferMatchFacet).
    function test3360_keptFee_matchCore_netOfMatcherAndIntegrator() public {
        _register(integ, payout, 0, "Acme");
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        uint256 lo = _lenderOffer();
        vm.prank(borrower);
        uint256 bo = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Borrower, integ), type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), bo);
        uint256 t0 = _treasuryBal();
        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        uint256 kept = _keptFee(loanId);
        assertEq(kept, FEE - MATCHER - SLICE, "match core: shares are not kept");
        assertEq(kept, _treasuryBal() - t0, "kept = what the fee host received");
    }

    /// @dev #3360 — with no integrator named and no third-party matcher, the
    ///      whole fee is kept.
    function test3360_keptFee_noIntegrator_onlyMatcherShareLeaves() public {
        uint256 offerId = _lenderOffer();
        uint256 t0 = _treasuryBal();
        uint256 loanId = _acceptVia(offerId, address(0));
        assertEq(_keptFee(loanId), FEE);
        assertEq(_keptFee(loanId), _treasuryBal() - t0);
    }

    // ─── A confirmed flag is remembered ───────────────────────────────────

    /// @notice The loan opens for every integrator; one confirmed listed, by
    ///         its id or by its payout account, is paid nothing while the list
    ///         cannot be read, any other is paid.
    /// @custom:spec PLT-003 functional
    /// @custom:spec PLT-065 functional
    function test_integratorShare_confirmedFlagRemembered() public {
        _register(integ, payout, 0, "Acme");
        uint256 offerId = _lenderOffer();
        address[2] memory asked = [integ, payout];
        for (uint256 i; i < asked.length; ++i) {
            for (uint8 c; c < LibTestListCase.COUNT; ++c) {
                uint256 snap = vm.snapshotState();
                bool barred = LibTestListCase.put(address(diamond), asked[i], LibTestListCase.Case(c));
                if (barred) {
                    vm.expectEmit(true, true, true, true, address(diamond));
                    emit IntegratorShareSettled(
                        _nextLoanId(), integ, mockERC20, offerId, 0, false, LibIntegrator.Refusal.Flagged
                    );
                }
                assertGt(_acceptVia(offerId, integ), 0, "the loan opens");
                assertEq(_vaultBal(payout) + IERC20(mockERC20).balanceOf(payout) > 0, !barred, "the share");
                vm.revertToState(snap);
            }
        }
    }
}
