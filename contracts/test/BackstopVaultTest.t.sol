// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {OfferPriceGuardFacet} from "../src/facets/OfferPriceGuardFacet.sol";
import {BackstopVaultImplementation} from "../src/BackstopVaultImplementation.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {TreasuryFacet} from "../src/facets/TreasuryFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {BackstopFacet} from "../src/facets/BackstopFacet.sol";
import {MarketLedgerFacet} from "../src/facets/MarketLedgerFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {OfferMutateFacet} from "../src/facets/OfferMutateFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {ServiceCapacityFacet} from "../src/facets/ServiceCapacityFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {LibBackstopOracleGate} from "../src/libraries/LibBackstopOracleGate.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {IntentPreviewFacet} from "../src/facets/IntentPreviewFacet.sol";
import {LibOfferMatch} from "../src/libraries/LibOfferMatch.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {Vm} from "forge-std/Vm.sol";

/**
 * @title  BackstopVaultTest
 * @notice #399 / #401 v2.5 — treasury-seeded backstop, Role A (auto-counterparty).
 *         Provision the vault, seed it from treasury, a borrower opts an offer
 *         into backstop eligibility, and after the on-chain deadline the
 *         permissionless `backstopFill` originates a loan with `lender == vault`.
 *         Plus the kill-switch / trigger / guard reverts.
 *
 * @dev    Same $1/18-dec oracle + partial-fill + lenderIntentEnabled posture as
 *         `AggregatorAdapterTest`. `owner` holds ADMIN + VAULT_ADMIN roles.
 *         Treasury == Diamond (SetupTest), so seeding debits `treasuryBalances`
 *         (funded here via `TestMutatorFacet.setTreasuryBalanceRaw` + a real
 *         token mint to the Diamond so the physical transfer succeeds).
 */
contract BackstopVaultTest is SetupTest {
    address internal vault;

    uint256 internal constant SEED = 10_000 ether;
    uint256 internal constant PRINCIPAL = 500 ether;
    uint16 internal constant BPS = 10_000;
    uint256 internal constant MAX_EXPOSURE = 100_000 ether;
    uint256 internal constant MIN_RATE = 500;
    uint16 internal constant MAX_LTV = 5000; // 50% ⇒ reqColl = 2x
    uint32 internal constant MAX_DUR = 30;
    uint256 internal constant MIN_FILL = 100 ether; // the default admission floor at $1 (#2760)

    uint64 internal base; // a sane base timestamp for the deadline math
    event CapacityFreeTierSpent(uint8 indexed role, address indexed initiator, uint256 cost, uint256 balanceAfter);

    /// @dev #1219 (S-4) — the backstop route charges the OUTER initiator's FREE tier,
    ///      never the shared vault (actor rule 3): the refusal names the poker, and the
    ///      spend names the poker once the free action has accrued.
    function test_backstopFill_ChargesTheInitiatorNotTheVault() public {
        (uint256 offerId1, address borrower) = _postBorrowerOffer(base + 7 days);
        uint256 offerId2 = _postOfferAs(borrower, base + 7 days); // the same registered borrower
        vm.prank(borrower);
        BackstopFacet(address(diamond)).setOfferBackstopEligible(offerId1, base + 2 days);
        vm.prank(borrower);
        BackstopFacet(address(diamond)).setOfferBackstopEligible(offerId2, base + 2 days);
        vm.warp(base + 3 days);
        LibTestCalmPair.checkpoint(address(diamond), mockCollateralERC20, mockERC20);
        uint8 role = uint8(LibVaipakam.ServiceCapacityRole.Solver);
        vm.prank(owner);
        ServiceCapacityFacet(address(diamond)).setCapacityCurve(role, 1e18, 1e16, 100e18, 1e18);
        address poker = makeAddr("poker-cap");
        vm.expectEmit(true, true, false, true, address(diamond));
        emit CapacityFreeTierSpent(role, poker, 1e18, 0); // the POKER's one free action, from the free-tier bucket
        vm.prank(poker);
        uint256 loanId = BackstopFacet(address(diamond)).backstopFill(offerId1);
        assertGt(loanId, 0, "filled by the backstop on the poker's free action");
        vm.prank(poker);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.ServiceCapacityExhausted.selector, role, poker, 1e18, 0));
        BackstopFacet(address(diamond)).backstopFill(offerId2);
        assertFalse(ServiceCapacityFacet(address(diamond)).getCapacityBucket(role, vault).seen, "the vault is never charged");
        assertFalse(
            ServiceCapacityFacet(address(diamond)).getCapacityBucket(role, poker).seen,
            "#1219 review: the free-tier route never touches the poker's bonded bucket"
        );
    }

    /// @dev #2459 r4 — a backstop fill's preview names the initiator the fill charges:
    ///      the vault's fill is charged to the caller of `backstopFill`, which a view's
    ///      own transaction need not be (and a sender-less `eth_call` never is). An
    ///      exhausted poker previews `CapacityExhausted` and the fill then reverts for
    ///      capacity; the SAME preview naming a fresh initiator reads clean (straddle) —
    ///      the named initiator decides, not the view's originator.
    function test_backstopPreview_NamesTheInitiatorTheFillCharges() public {
        (uint256 offerId1, address borrower) = _postBorrowerOffer(base + 7 days);
        uint256 offerId2 = _postOfferAs(borrower, base + 7 days);
        vm.prank(borrower);
        BackstopFacet(address(diamond)).setOfferBackstopEligible(offerId1, base + 2 days);
        vm.prank(borrower);
        BackstopFacet(address(diamond)).setOfferBackstopEligible(offerId2, base + 2 days);
        vm.warp(base + 3 days);
        LibTestCalmPair.checkpoint(address(diamond), mockCollateralERC20, mockERC20);
        uint8 role = uint8(LibVaipakam.ServiceCapacityRole.Solver);
        vm.prank(owner);
        ServiceCapacityFacet(address(diamond)).setCapacityCurve(role, 1e18, 1e16, 100e18, 1e18);
        address poker = makeAddr("poker-preview");
        vm.prank(poker);
        BackstopFacet(address(diamond)).backstopFill(offerId1); // the poker's one free action
        LibOfferMatch.IntentPreviewResult memory r = IntentPreviewFacet(address(diamond)).previewIntent(
            vault, poker, vault, mockERC20, mockCollateralERC20, 0, offerId2, PRINCIPAL
        );
        assertEq(uint8(r.intentError), uint8(LibOfferMatch.IntentError.CapacityExhausted), "the exhausted poker is named");
        r = IntentPreviewFacet(address(diamond)).previewIntent(
            vault, makeAddr("fresh-initiator"), vault, mockERC20, mockCollateralERC20, 0, offerId2, PRINCIPAL
        );
        assertTrue(r.ok, "a fresh initiator's free action covers the same fill");
        vm.prank(poker);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.ServiceCapacityExhausted.selector, role, poker, 1e18, 0));
        BackstopFacet(address(diamond)).backstopFill(offerId2); // the preview's verdict, executed
    }

    function setUp() public {
        setupHelper();
        base = uint64(1_000_000);
        vm.warp(base);

        vm.startPrank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        LenderIntentFacet(address(diamond)).setLenderIntentEnabled(true);

        // Provision the single backstop vault + register the (lend, coll) intent.
        BackstopFacet(address(diamond)).initializeBackstopVaultImplementation();
        vault = BackstopFacet(address(diamond)).provisionBackstopVault();
        // #3431 — the vault code fixes the backstop (test convenience).
        LibTestVaultBeacon.sync(address(diamond));
        BackstopFacet(address(diamond)).setBackstopIntent(
            mockERC20,
            mockCollateralERC20,
            MAX_EXPOSURE,
            MIN_RATE,
            MAX_LTV,
            MAX_DUR,
            MIN_FILL
        );
        BackstopFacet(address(diamond)).setBackstopEnabled(true);
        BackstopFacet(address(diamond)).setBackstopFillEnabled(true);
        vm.stopPrank();

        _seed(SEED);
    }

    // ─── helpers ────────────────────────────────────────────────────────────

    /// @dev Fund the Diamond's treasury (accounting + physical tokens) then seed.
    function _seed(uint256 amount) internal {
        ERC20Mock(mockERC20).mint(address(diamond), amount);
        vm.startPrank(owner);
        TestMutatorFacet(address(diamond)).setTreasuryBalanceRaw(mockERC20, amount);
        BackstopFacet(address(diamond)).seedBackstopOrigination(mockERC20, amount);
        vm.stopPrank();
    }

    function _newBorrower(string memory name) internal returns (address b) {
        b = makeAddr(name);
        ERC20Mock(mockERC20).mint(b, 1_000_000 ether);
        ERC20Mock(mockCollateralERC20).mint(b, 1_000_000 ether);
        vm.prank(b);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(b);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(b);
        ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(b, LibVaipakam.KYCTier.Tier2);
    }

    /// @dev A borrower posts a fillable offer with `expiresAt` set (required for
    ///      backstop eligibility). Returns (offerId, borrower).
    function _postBorrowerOffer(uint64 expiresAt)
        internal
        returns (uint256 offerId, address borrower)
    {
        borrower = _newBorrower("backstopBorrower");
        offerId = _postOfferAs(borrower, expiresAt);
    }

    /// @dev The same offer, posted by an ALREADY-REGISTERED borrower — a second offer in one cell.
    function _postOfferAs(address borrower, uint64 expiresAt) internal returns (uint256 offerId) {
        vm.prank(borrower);
        offerId = OfferCreateFacet(address(diamond)).createOffer(
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: MIN_RATE,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 2 * PRINCIPAL,
                durationDays: MAX_DUR,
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
                interestRateBpsMax: MIN_RATE + 100,
                collateralAmountMax: 2 * PRINCIPAL,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: expiresAt,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: true,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000
            }),
            type(uint64).max
        );
    }

    /// @dev Full Role-A setup: post an eligible offer, opt in, warp past deadline.
    function _eligibleOffer()
        internal
        returns (uint256 offerId, address borrower)
    {
        (offerId, borrower) = _postBorrowerOffer(base + 7 days);
        vm.prank(borrower);
        BackstopFacet(address(diamond)).setOfferBackstopEligible(
            offerId,
            base + 2 days
        );
        vm.warp(base + 3 days); // past eligibleAfter, before expiresAt
        // The backstop slot's fills run the calm-price check: two hourly
        // checkpoints, then the hour after.
        LibTestCalmPair.checkpoint(address(diamond), mockCollateralERC20, mockERC20);
    }

    // ─── 1. Provisioning ──────────────────────────────────────────────────────

    /// @dev #3714 / #3811 — seeding the backstop vault's lending balance
    ///      moves Set aside by the seed and Available by the vault's share,
    ///      in the same step.
    function test_seedBackstopOrigination_movesAvailable() public {
        (uint256 setAsideBefore, uint256 before, , , ) = MarketLedgerFacet(address(diamond)).getMarketLedger(mockERC20);
        (, uint256 couldFill, ) = MarketLedgerFacet(address(diamond)).getSlotLedger(
            vault, mockERC20, mockCollateralERC20, LibVaipakam.PROTOCOL_INTENT_SLOT
        );
        assertEq(before, couldFill, "the backstop slot is the only slot");
        uint256 balance = LendingBalanceFacet(address(diamond)).getLendingBalance(vault, mockERC20);
        _seed(1 ether);
        (uint256 setAsideAfter, uint256 afterSeed, , , ) = MarketLedgerFacet(address(diamond)).getMarketLedger(mockERC20);
        assertEq(setAsideAfter, setAsideBefore + 1 ether, "set aside follows the seed");
        uint256 expected = balance + 1 ether;
        if (expected > MAX_EXPOSURE) expected = MAX_EXPOSURE;
        assertEq(afterSeed, expected, "available follows the seeded balance");
    }

    function test_provision_setsVault() public view {
        assertEq(BackstopFacet(address(diamond)).getBackstopVault(), vault, "vault set");
        assertTrue(vault != address(0), "non-zero");
    }

    /// @dev Provisioning stamps the vault as a top-tier compliant entity so a
    ///      backstop fill (which routes `acceptOfferInternal`'s acceptor-KYC check)
    ///      doesn't revert on a KYC-enforced deployment. (No-op on retail.)
    function test_provision_stampsVaultKYCTier() public view {
        assertEq(
            uint8(ProfileFacet(address(diamond)).getKYCTier(vault)),
            uint8(LibVaipakam.KYCTier.Tier2),
            "vault provisioned at Tier2"
        );
    }

    function test_provision_alreadyProvisioned_reverts() public {
        vm.prank(owner);
        vm.expectRevert(BackstopFacet.BackstopAlreadyProvisioned.selector);
        BackstopFacet(address(diamond)).provisionBackstopVault();
    }

    // ─── 2. Role A — auto-fill happy path ──────────────────────────────────────

    function test_backstopFill_originatesLoanFromBackstop() public {
        (uint256 offerId, ) = _eligibleOffer();
        // permissionless caller
        address poker = makeAddr("poker");
        vm.prank(poker);
        uint256 loanId = BackstopFacet(address(diamond)).backstopFill(offerId);

        LibVaipakam.Loan memory loan =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.lender, vault, "loan.lender == backstop vault");
        assertEq(loan.principal, PRINCIPAL, "principal");
        assertEq(loan.principalAsset, mockERC20, "principal asset");
    }

    /// The backstop fill runs the slot's calm-price check like any intent
    /// fill: the collateral reads 50% above both checkpoints, refused by name.
    function test_backstopFill_movingPair_isRefused() public {
        (uint256 offerId, ) = _eligibleOffer();
        mockOraclePrice(mockCollateralERC20, 1.5e8, 8);
        vm.expectRevert(
            abi.encodeWithSelector(OfferPriceGuardFacet.IntentPairNotCalm.selector, mockERC20, mockCollateralERC20)
        );
        BackstopFacet(address(diamond)).backstopFill(offerId);
    }

    /// The backstop vault's slot cannot switch the check off.
    function test_backstopVault_cannotSwitchTheCalmCheckOff() public {
        vm.prank(vault);
        vm.expectRevert(abi.encodeWithSelector(OfferPriceGuardFacet.IntentCalmCheckRequired.selector, vault));
        OfferPriceGuardFacet(address(diamond)).setIntentCalmCheck(mockERC20, mockCollateralERC20, 0, false);
    }

    // ─── #954 (§1.5) — re-screen the offer creator at FILL ──────────────────

    /// @dev A borrower flagged AFTER `setOfferBackstopEligible` opt-in but before
    ///      `backstopFill` must not have a treasury-funded loan originated to
    ///      them. The fill re-screens `o.creator` (Tier-1), not only the opt-in.
    function test_backstopFill_RevertWhen_CreatorSanctionedAfterOptIn() public {
        (uint256 offerId, address borrower) = _eligibleOffer();

        MockSanctionsList sanctions = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(sanctions));
        sanctions.setFlagged(borrower, true);

        address poker = makeAddr("poker");
        vm.prank(poker);
        vm.expectRevert(
            abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, borrower)
        );
        BackstopFacet(address(diamond)).backstopFill(offerId);
    }

    // ─── #638 — backstop-only oracle-coverage gate (Role A) ─────────────────

    /// @dev Knob default 0 ⇒ no coverage requirement ⇒ fill proceeds even with
    ///      zero live secondaries (the general permissionless behaviour).
    function test_backstopFill_coverageKnobOff_fillsRegardless() public {
        assertEq(
            BackstopFacet(address(diamond))
                .getBackstopMinSecondaryOracleCoverage(),
            0,
            "knob defaults to 0"
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.countLiveSecondaryOracleFeeds.selector,
                mockCollateralERC20
            ),
            abi.encode(uint8(0), uint8(0))
        );
        (uint256 offerId, ) = _eligibleOffer();
        vm.prank(makeAddr("poker"));
        uint256 loanId = BackstopFacet(address(diamond)).backstopFill(offerId);
        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(loanId).lender,
            vault,
            "fill proceeds with knob off"
        );
    }

    /// @dev Knob = 2 but only 1 live secondary ⇒ Role A refuses the collateral.
    function test_backstopFill_coverageInsufficient_reverts() public {
        vm.prank(owner);
        BackstopFacet(address(diamond))
            .setBackstopMinSecondaryOracleCoverage(2);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.countLiveSecondaryOracleFeeds.selector,
                mockCollateralERC20
            ),
            abi.encode(uint8(1), uint8(0))
        );
        (uint256 offerId, ) = _eligibleOffer();
        vm.prank(makeAddr("poker"));
        vm.expectRevert(
            abi.encodeWithSelector(
                LibBackstopOracleGate.BackstopOracleCoverageInsufficient.selector,
                mockCollateralERC20,
                uint8(1),
                uint8(2)
            )
        );
        BackstopFacet(address(diamond)).backstopFill(offerId);
    }

    /// @dev Knob = 2 and 2 live secondaries ⇒ coverage met ⇒ fill proceeds.
    function test_backstopFill_coverageMet_fills() public {
        vm.prank(owner);
        BackstopFacet(address(diamond))
            .setBackstopMinSecondaryOracleCoverage(2);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.countLiveSecondaryOracleFeeds.selector,
                mockCollateralERC20
            ),
            abi.encode(uint8(2), uint8(0))
        );
        (uint256 offerId, ) = _eligibleOffer();
        vm.prank(makeAddr("poker"));
        uint256 loanId = BackstopFacet(address(diamond)).backstopFill(offerId);
        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(loanId).lender,
            vault,
            "fill proceeds when coverage met"
        );
    }

    /// @dev #2737 — one agreeing and one disagreeing secondary with the knob
    ///      at 2 used to pass (the dissent counted as coverage). Any dissent
    ///      now refuses outright, ahead of the coverage count.
    function test_backstopFill_anyDisagreement_reverts() public {
        vm.prank(owner);
        BackstopFacet(address(diamond))
            .setBackstopMinSecondaryOracleCoverage(2);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.countLiveSecondaryOracleFeeds.selector,
                mockCollateralERC20
            ),
            abi.encode(uint8(1), uint8(1))
        );
        (uint256 offerId, ) = _eligibleOffer();
        vm.prank(makeAddr("poker"));
        vm.expectRevert(
            abi.encodeWithSelector(
                LibBackstopOracleGate.BackstopOracleDisagreement.selector,
                mockCollateralERC20,
                uint8(1)
            )
        );
        BackstopFacet(address(diamond)).backstopFill(offerId);
    }

    /// @dev #2737 — dissent refuses even when the agreeing feeds alone meet
    ///      the minimum.
    function test_backstopFill_disagreementWithCoverageMet_reverts() public {
        vm.prank(owner);
        BackstopFacet(address(diamond))
            .setBackstopMinSecondaryOracleCoverage(2);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.countLiveSecondaryOracleFeeds.selector,
                mockCollateralERC20
            ),
            abi.encode(uint8(2), uint8(1))
        );
        (uint256 offerId, ) = _eligibleOffer();
        vm.prank(makeAddr("poker"));
        vm.expectRevert(
            abi.encodeWithSelector(
                LibBackstopOracleGate.BackstopOracleDisagreement.selector,
                mockCollateralERC20,
                uint8(1)
            )
        );
        BackstopFacet(address(diamond)).backstopFill(offerId);
    }

    // ─── #638 — setter / getter / range bound ───────────────────────────────

    function test_setBackstopMinSecondaryOracleCoverage_setsAndEmits() public {
        vm.expectEmit(false, false, false, true);
        emit BackstopFacet.BackstopMinSecondaryOracleCoverageSet(2);
        vm.prank(owner);
        BackstopFacet(address(diamond))
            .setBackstopMinSecondaryOracleCoverage(2);
        assertEq(
            BackstopFacet(address(diamond))
                .getBackstopMinSecondaryOracleCoverage(),
            2,
            "getter reflects set value"
        );
    }

    function test_setBackstopMinSecondaryOracleCoverage_outOfRange_reverts()
        public
    {
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                BackstopFacet.BackstopOracleCoverageOutOfRange.selector,
                uint8(4)
            )
        );
        BackstopFacet(address(diamond))
            .setBackstopMinSecondaryOracleCoverage(4);
    }

    function test_setBackstopMinSecondaryOracleCoverage_notAdmin_reverts()
        public
    {
        vm.prank(makeAddr("randoCaller"));
        vm.expectRevert();
        BackstopFacet(address(diamond))
            .setBackstopMinSecondaryOracleCoverage(1);
    }

    /// @dev Backstop-scoping guard: the coverage knob must NOT leak into the
    ///      general pricing path. With the knob maxed, `getAssetPrice` /
    ///      `checkLiquidity` on a 0-secondary asset still succeed (the
    ///      Soft-2-of-N single-feed soft fallback governs the general path).
    function test_coverageKnob_doesNotAffectGeneralPricingPath() public {
        vm.prank(owner);
        BackstopFacet(address(diamond))
            .setBackstopMinSecondaryOracleCoverage(3);
        // No revert from the general pricing / liquidity-classification reads.
        OracleFacet(address(diamond)).getAssetPrice(mockCollateralERC20);
        OracleFacet(address(diamond)).checkLiquidity(mockCollateralERC20);
    }

    function test_backstopClaim_recoversToTreasury() public {
        (uint256 offerId, ) = _eligibleOffer();
        vm.prank(makeAddr("poker"));
        uint256 loanId = BackstopFacet(address(diamond)).backstopFill(offerId);

        // Borrower repays in full.
        address borrower =
            LoanFacet(address(diamond)).getLoanDetails(loanId).borrower;
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        uint256 before =
            TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20);
        vm.prank(owner);
        BackstopFacet(address(diamond)).backstopClaim(
            loanId,
            new LibSwap.AdapterCall[](0)
        );
        uint256 afterBal =
            TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20);
        assertGe(afterBal, before + PRINCIPAL, "treasury recovered >= principal");
    }

    // ─── 3. Kill-switch gates ──────────────────────────────────────────────────

    function test_backstopFill_masterDisabled_reverts() public {
        (uint256 offerId, ) = _eligibleOffer();
        vm.prank(owner);
        BackstopFacet(address(diamond)).setBackstopEnabled(false);
        vm.expectRevert(BackstopFacet.BackstopDisabled.selector);
        BackstopFacet(address(diamond)).backstopFill(offerId);
    }

    function test_backstopFill_roleADisabled_reverts() public {
        (uint256 offerId, ) = _eligibleOffer();
        vm.prank(owner);
        BackstopFacet(address(diamond)).setBackstopFillEnabled(false);
        vm.expectRevert(BackstopFacet.BackstopDisabled.selector);
        BackstopFacet(address(diamond)).backstopFill(offerId);
    }

    // ─── 4. On-chain trigger reverts ───────────────────────────────────────────

    function test_backstopFill_notOptedIn_reverts() public {
        (uint256 offerId, ) = _postBorrowerOffer(base + 7 days); // no opt-in
        vm.warp(base + 3 days);
        LibTestCalmPair.checkpoint(address(diamond), mockCollateralERC20, mockERC20);
        vm.expectRevert(BackstopFacet.OfferNotBackstopFillable.selector);
        BackstopFacet(address(diamond)).backstopFill(offerId);
    }

    function test_backstopFill_beforeDeadline_reverts() public {
        (uint256 offerId, address borrower) = _postBorrowerOffer(base + 7 days);
        vm.prank(borrower);
        BackstopFacet(address(diamond)).setOfferBackstopEligible(
            offerId,
            base + 2 days
        );
        // still at `base` — before the deadline
        vm.expectRevert(BackstopFacet.OfferNotBackstopFillable.selector);
        BackstopFacet(address(diamond)).backstopFill(offerId);
    }

    function test_backstopFill_expiredOffer_reverts() public {
        (uint256 offerId, ) = _eligibleOffer();
        vm.warp(base + 8 days); // past expiresAt (base + 7 days)
        vm.expectRevert(BackstopFacet.OfferNotBackstopFillable.selector);
        BackstopFacet(address(diamond)).backstopFill(offerId);
    }

    // ─── 5. Opt-in validation ──────────────────────────────────────────────────

    function test_setOfferBackstopEligible_notCreator_reverts() public {
        (uint256 offerId, ) = _postBorrowerOffer(base + 7 days);
        vm.prank(makeAddr("notCreator"));
        vm.expectRevert(IVaipakamErrors.NotOfferHolder.selector);
        BackstopFacet(address(diamond)).setOfferBackstopEligible(
            offerId,
            base + 2 days
        );
    }

    function test_setOfferBackstopEligible_deadlineBelowFloor_reverts() public {
        (uint256 offerId, address borrower) = _postBorrowerOffer(base + 7 days);
        // < block.timestamp + minBackstopDelay (1 day) → reverts
        vm.prank(borrower);
        vm.expectRevert(BackstopFacet.InvalidBackstopDeadline.selector);
        BackstopFacet(address(diamond)).setOfferBackstopEligible(
            offerId,
            base + 1 hours
        );
    }

    function test_setOfferBackstopEligible_atOrAfterExpiry_reverts() public {
        (uint256 offerId, address borrower) = _postBorrowerOffer(base + 7 days);
        vm.prank(borrower);
        vm.expectRevert(BackstopFacet.InvalidBackstopDeadline.selector);
        BackstopFacet(address(diamond)).setOfferBackstopEligible(
            offerId,
            base + 7 days // == expiresAt (not strictly before)
        );
    }

    /// @dev A genuinely RANGED borrower offer (amountMax > amount) can't be
    ///      backstop-filled (the backstop fills the whole offer in one shot), so
    ///      opt-in must reject it up-front rather than let it wait out the deadline.
    function test_setOfferBackstopEligible_rangedAmount_reverts() public {
        address borrower = _newBorrower("rangedBorrower");
        vm.prank(borrower);
        uint256 offerId = OfferCreateFacet(address(diamond)).createOffer(
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: MIN_RATE,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 2 * PRINCIPAL,
                durationDays: MAX_DUR,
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
                amountMax: 2 * PRINCIPAL, // genuine range ⇒ rejected
                interestRateBpsMax: MIN_RATE + 100,
                collateralAmountMax: 4 * PRINCIPAL,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: base + 7 days,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: true,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000
            }),
            type(uint64).max
        );
        vm.prank(borrower);
        vm.expectRevert(BackstopFacet.OfferNotBackstopEligible.selector);
        BackstopFacet(address(diamond)).setOfferBackstopEligible(
            offerId,
            base + 2 days
        );
    }

    // ─── 6. backstopClaim own-loan guard ───────────────────────────────────────

    function test_backstopClaim_foreignLoan_reverts() public {
        // A loanId the backstop did NOT originate (here, a non-existent one →
        // loan.lender == address(0) != vault) must trip the own-loan guard so a
        // foreign lender position can't be claimed + swept to treasury.
        vm.prank(owner);
        vm.expectRevert(BackstopFacet.NotBackstopLoan.selector);
        BackstopFacet(address(diamond)).backstopClaim(
            999_999,
            new LibSwap.AdapterCall[](0)
        );
    }

    /// @dev Opt-in must reject when the backstop has no live intent for the
    ///      offer's exact (lend, coll) pair — otherwise the borrower waits out a
    ///      last-resort deadline for an offer the backstop can never fill. Here the
    ///      role-swapped pair (mockCollateralERC20 lent vs mockERC20 collateral) has
    ///      no registered backstop intent.
    function test_setOfferBackstopEligible_noIntent_reverts() public {
        address borrower = _newBorrower("noIntentBorrower");
        vm.prank(borrower);
        uint256 offerId = OfferCreateFacet(address(diamond)).createOffer(
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockCollateralERC20,
                amount: PRINCIPAL,
                interestRateBps: MIN_RATE,
                collateralAsset: mockERC20,
                collateralAmount: 2 * PRINCIPAL,
                durationDays: MAX_DUR,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockCollateralERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: PRINCIPAL,
                interestRateBpsMax: MIN_RATE + 100,
                collateralAmountMax: 2 * PRINCIPAL,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: base + 7 days,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: true,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000
            }),
            type(uint64).max
        );
        vm.prank(borrower);
        vm.expectRevert(BackstopFacet.BackstopIntentInactive.selector);
        BackstopFacet(address(diamond)).setOfferBackstopEligible(
            offerId,
            base + 2 days
        );
    }

    /// @dev The direct treasury seed refuses VPFI as backstop capital: lending
    ///      the protocol's own VPFI through the backstop is a separate treasury
    ///      decision (#2860 opened VPFI to user lender intents only).
    function test_seedBackstopOrigination_vpfiLending_reverts() public {
        vm.startPrank(owner);
        VPFITokenFacet(address(diamond)).setVPFIToken(mockERC20); // rotate onto lend
        ERC20Mock(mockERC20).mint(address(diamond), SEED);
        TestMutatorFacet(address(diamond)).setTreasuryBalanceRaw(mockERC20, SEED);
        vm.expectRevert(BackstopFacet.VpfiLendingUnsupported.selector);
        BackstopFacet(address(diamond)).seedBackstopOrigination(mockERC20, SEED);
        vm.stopPrank();
    }

    // ─── 7. Residue sweep ──────────────────────────────────────────────────────

    /// @dev Raw ERC20 residue that lands on the vault (e.g. a VPFI matcher cut or
    ///      airdrop) is recoverable to treasury via the facet wrapper — the vault's
    ///      `sweepToken` is owner-only with the Diamond as owner, so it's only
    ///      reachable through this selector.
    function test_sweepBackstopToken_recoversResidueToTreasury() public {
        uint256 residue = 42 ether;
        ERC20Mock(mockERC20).mint(vault, residue);

        uint256 before =
            TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20);
        vm.prank(owner);
        uint256 swept = BackstopFacet(address(diamond)).sweepBackstopToken(mockERC20);
        uint256 afterBal =
            TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20);

        assertEq(swept, residue, "swept == residue");
        assertEq(afterBal, before + residue, "treasury credited the residue");
        assertEq(ERC20(mockERC20).balanceOf(vault), 0, "vault drained");
    }

    // ─── 8. Measured forwards to the treasury (#2440) ─────────────────────────

    /// @dev Switch on a 1% charge on transfers OUT of `sender` only, keeping the
    ///      token's balances (the mock appends its fields after ERC20Mock's).
    function _chargeTransfersFrom(address token, address sender) internal {
        vm.etch(token, address(new FeeOnTransferERC20Mock("FoT", "FOT", 18)).code);
        FeeOnTransferERC20Mock(token).setFeeBps(100);
        FeeOnTransferERC20Mock(token).setChargedSender(sender);
    }

    /// @dev What the logs say `from` delivered to `to` of `token` (the mock
    ///      emits the delivered figure, and the charge as a burn).
    function _delivered(Vm.Log[] memory logs, address token, address from, address to)
        internal
        pure
        returns (uint256 total)
    {
        bytes32 sig = keccak256("Transfer(address,address,uint256)");
        for (uint256 i; i < logs.length; i++) {
            Vm.Log memory l = logs[i];
            if (
                l.emitter == token && l.topics.length == 3 && l.topics[0] == sig
                    && address(uint160(uint256(l.topics[1]))) == from
                    && address(uint160(uint256(l.topics[2]))) == to
            ) total += abi.decode(l.data, (uint256));
        }
    }

    /// @dev Idle capital returned to the treasury is credited with what reached
    ///      the Diamond: a token that charges the vault's forward leaves the
    ///      charge with the backstop, never on the treasury's books.
    function test_withdrawBackstopToTreasury_creditsWhatReachedTheDiamond() public {
        uint256 amount = 1_000 ether;
        _chargeTransfersFrom(mockERC20, vault);
        uint256 before = TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20);
        uint256 diamondBefore = ERC20(mockERC20).balanceOf(address(diamond));

        vm.prank(owner);
        BackstopFacet(address(diamond)).withdrawBackstopToTreasury(mockERC20, amount);

        uint256 arrived = ERC20(mockERC20).balanceOf(address(diamond)) - diamondBefore;
        assertEq(arrived, amount - amount / 100, "fixture: the forward was charged 1%");
        assertEq(
            TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20),
            before + arrived,
            "treasury credited what arrived"
        );
    }

    /// @dev A residue sweep credits what reached the Diamond.
    function test_sweepBackstopToken_creditsWhatReachedTheDiamond() public {
        FeeOnTransferERC20Mock fot = new FeeOnTransferERC20Mock("FoT", "FOT", 18);
        fot.mint(vault, 100 ether);
        fot.setFeeBps(100);

        vm.prank(owner);
        uint256 swept = BackstopFacet(address(diamond)).sweepBackstopToken(address(fot));

        assertEq(swept, 99 ether, "returns what arrived");
        assertEq(fot.balanceOf(address(diamond)), 99 ether, "fixture: the Diamond holds 99");
        assertEq(
            TreasuryFacet(address(diamond)).getTreasuryBalance(address(fot)),
            99 ether,
            "treasury credited what arrived"
        );
        assertEq(fot.balanceOf(vault), 0, "vault drained");
    }

    /// @dev A resolved loan's proceeds are credited with what reached the
    ///      Diamond, and the claim event names that same figure.
    function test_backstopClaim_creditsWhatReachedTheDiamond() public {
        (uint256 offerId, ) = _eligibleOffer();
        vm.prank(makeAddr("poker"));
        uint256 loanId = BackstopFacet(address(diamond)).backstopFill(offerId);
        address borrower = LoanFacet(address(diamond)).getLoanDetails(loanId).borrower;
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        _chargeTransfersFrom(mockERC20, vault);
        uint256 before = TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20);
        vm.recordLogs();
        vm.prank(owner);
        BackstopFacet(address(diamond)).backstopClaim(loanId, new LibSwap.AdapterCall[](0));
        Vm.Log[] memory logs = vm.getRecordedLogs();

        uint256 arrived = _delivered(logs, mockERC20, vault, address(diamond));
        uint256 charged = _delivered(logs, mockERC20, vault, address(0));
        assertGe(arrived + charged, PRINCIPAL, "fixture: the vault forwarded at least the principal");
        assertGt(charged, 0, "fixture: the forward was charged");
        assertEq(
            TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20),
            before + arrived,
            "treasury credited what arrived, not what the vault sent"
        );
    }
    // ─── #2737 — an edit clears the backstop opt-in ─────────────────────────

    event OfferBackstopEligibilitySet(uint256 indexed offerId, uint64 eligibleAfter);

    /// @dev The bypass the issue names: opt in, wait out the delay, then edit
    ///      the offer and fill in the same block. The edit must clear the
    ///      opt-in (with the event an indexer reads), so the fill refuses.
    function test_mutateAfterOptIn_clearsEligibility_andFillRefuses() public {
        (uint256 offerId, address borrower) = _eligibleOffer();
        vm.expectEmit(true, false, false, true, address(diamond));
        emit OfferBackstopEligibilitySet(offerId, 0);
        vm.prank(borrower);
        OfferMutateFacet(address(diamond)).setOfferRate(offerId, MIN_RATE, MIN_RATE + 50, 0, 0, false, type(uint64).max);

        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(offerId);
        assertEq(o.backstopEligibleAfter, 0, "edit cleared the opt-in");

        vm.prank(makeAddr("poker"));
        vm.expectRevert(BackstopFacet.OfferNotBackstopFillable.selector);
        BackstopFacet(address(diamond)).backstopFill(offerId);
    }

    /// @dev Every economic setter clears it, not only the rate one.
    function test_everyMutator_clearsEligibility() public {
        for (uint256 i; i < 3; ++i) {
            address borrower = _newBorrower(string.concat("mutatorBorrower", vm.toString(i)));
            uint256 offerId = _postOfferAs(borrower, base + 7 days);
            vm.prank(borrower);
            BackstopFacet(address(diamond)).setOfferBackstopEligible(offerId, base + 2 days);
            vm.startPrank(borrower);
            if (i == 0) {
                OfferMutateFacet(address(diamond)).setOfferAmount(
                    offerId, PRINCIPAL - 1 ether, PRINCIPAL - 1 ether,
                    type(uint64).max
                );
            } else if (i == 1) {
                OfferMutateFacet(address(diamond)).setOfferCollateral(
                    offerId, 2 * PRINCIPAL, 3 * PRINCIPAL,
                    type(uint64).max
                );
            } else {
                OfferMutateFacet(address(diamond)).modifyOffer(
                    offerId,
                    LibVaipakam.OfferModifyParams({
                        amount: PRINCIPAL,
                        amountMax: PRINCIPAL,
                        interestRateBps: MIN_RATE + 10,
                        interestRateBpsMax: MIN_RATE + 100,
                        collateralAmount: 2 * PRINCIPAL,
                        collateralAmountMax: 2 * PRINCIPAL,
                        linkKind: 0,
                        linkMarginBps: 0,
                        rateFarFromAverageAcknowledged: false
                    }),
                    type(uint64).max
                );
            }
            vm.stopPrank();
            LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(offerId);
            assertEq(o.backstopEligibleAfter, 0, "mutator cleared the opt-in");
        }
    }

    /// @dev Opting in again after the edit restarts the mandatory delay on the
    ///      new terms, and the fill works once it has passed.
    function test_reOptInAfterEdit_waitsTheDelayAgain() public {
        (uint256 offerId, address borrower) = _eligibleOffer();
        vm.prank(borrower);
        OfferMutateFacet(address(diamond)).setOfferRate(offerId, MIN_RATE, MIN_RATE + 50, 0, 0, false, type(uint64).max);
        uint64 now_ = uint64(block.timestamp);
        vm.prank(borrower);
        BackstopFacet(address(diamond)).setOfferBackstopEligible(offerId, now_ + 2 days);

        vm.prank(makeAddr("poker"));
        vm.expectRevert(BackstopFacet.OfferNotBackstopFillable.selector);
        BackstopFacet(address(diamond)).backstopFill(offerId);

        vm.warp(now_ + 2 days + 1);
        LibTestCalmPair.checkpoint(address(diamond), mockCollateralERC20, mockERC20);
        vm.prank(makeAddr("poker"));
        uint256 loanId = BackstopFacet(address(diamond)).backstopFill(offerId);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).lender, vault, "filled after the new delay");
    }

    /// @dev #3205 — the PositionNFT core mints, so the vault must accept the
    ///      core's mint (not only the Diamond's), and must refuse to sweep a
    ///      position NFT out by the core's address.
    function test_positionNftMintedByTheCore_isAccepted_andNeverSwept() public {
        uint256 tokenId = 990_001;
        vm.prank(address(diamond));
        VaipakamNFTFacet(address(diamond)).mintNFT(
            vault, tokenId, 1, 0, true, LibVaipakam.LoanPositionStatus.OfferCreated
        );
        address core = address(LibTestPositionNFT.core(address(diamond)));
        assertEq(LibTestPositionNFT.core(address(diamond)).ownerOf(tokenId), vault, "the vault holds the position");

        vm.prank(address(diamond));
        vm.expectRevert(BackstopVaultImplementation.UnexpectedNFT.selector);
        BackstopVaultImplementation(vault).sweepNFT(core, tokenId, makeAddr("sweepTo"));
    }
}
