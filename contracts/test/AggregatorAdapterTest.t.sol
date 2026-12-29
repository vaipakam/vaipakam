// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {OfferPriceGuardFacet} from "../src/facets/OfferPriceGuardFacet.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LenderIntentViewFacet} from "../src/facets/LenderIntentViewFacet.sol";
import {LegalFacet} from "../src/facets/LegalFacet.sol";
import {LibTerms} from "../src/libraries/LibTerms.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {AggregatorAdapterFactoryFacet} from "../src/facets/AggregatorAdapterFactoryFacet.sol";
import {ServiceCapacityFacet} from "../src/facets/ServiceCapacityFacet.sol";
import {AggregatorAdapterImplementation} from "../src/AggregatorAdapterImplementation.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibTiming} from "../src/libraries/LibTiming.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC4907Mock} from "./mocks/ERC4907Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibOfferMatchExecute} from "../src/libraries/LibOfferMatchExecute.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {LibTestOutflowLimit} from "./helpers/LibTestOutflowLimit.sol";
import {VaultPayoutFacet} from "../src/facets/VaultPayoutFacet.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";

/**
 * @title  AggregatorAdapterTest
 * @notice #398 / #401 v1.5 — the ERC-4626 aggregator lender-adapter. Provision
 *         an adapter for an aggregator, deposit (→ funds the standing intent), a
 *         keeper matches + auto-rolls, and the conservative-haircut NAV +
 *         idle-only withdrawals + E1 single-principal gates behave as designed.
 *
 * @dev    Same $1/18-dec oracle + partial-fill + lenderIntentEnabled posture as
 *         `LenderIntentMatchTest`. `owner` holds ADMIN + VAULT_ADMIN roles.
 */
contract AggregatorAdapterTest is SetupTest {
    AggregatorAdapterImplementation internal adapter;
    address internal aggregator; // the authorized principal
    address internal keeper; // designated fill + auto-roll keeper

    uint256 internal constant DEPOSIT = 1_000 ether;
    uint16 internal constant HAIRCUT_BPS = 200; // 2%
    uint16 internal constant BPS = 10_000;
    uint256 internal constant MAX_EXPOSURE = 100_000 ether;
    uint256 internal constant MIN_RATE = 500;
    uint16 internal constant MAX_LTV = 5000; // 50% ⇒ reqColl = 2x
    uint32 internal constant MAX_DUR = 30;
    uint256 internal constant MIN_FILL = 100 ether; // the default admission floor at $1 (#2760)
    event CapacitySpent(uint8 indexed role, address indexed actor, uint256 cost, uint256 balanceAfter);
    event CapacityFreeTierSpent(uint8 indexed role, address indexed initiator, uint256 cost, uint256 balanceAfter);

    /// @dev #1219 review (rule 4) — an UNBOUND adapter's fill falls to the outer initiator's
    ///      FREE tier (the transaction's originator), never to the adapter contract.
    function test_unboundAdapterFill_ChargesTheOriginatorsFreeTier() public {
        _deposit(400 ether);
        uint256 cp1 = _postBorrower(100 ether);
        uint8 role = uint8(LibVaipakam.ServiceCapacityRole.Solver);
        vm.startPrank(owner);
        ServiceCapacityFacet(address(diamond)).setAdapterOperator(address(adapter), address(0)); // as before the factory bound it
        ServiceCapacityFacet(address(diamond)).setCapacityCurve(role, 1e18, 1e16, 100e18, 1e18);
        vm.stopPrank();
        vm.expectEmit(true, true, false, true, address(diamond));
        emit CapacityFreeTierSpent(role, keeper, 1e18, 0);
        vm.prank(keeper, keeper); // the keeper originates the transaction
        assertGt(adapter.matchLoan(cp1, 100 ether), 0);
        assertFalse(ServiceCapacityFacet(address(diamond)).getCapacityBucket(role, address(adapter)).seen, "never the adapter contract");
    }

    /// @dev #1219 review (rule 2) — the adapter rolling its OWN intent is a keeper action charged to
    ///      its bound operator; before the fix the owner-acting adapter was never charged.
    function test_adapterRoll_ChargesTheBoundOperator() public {
        _deposit(DEPOSIT);
        uint256 loanId = _match(500 ether);
        address borrower_ = LoanFacet(address(diamond)).getLoanDetails(loanId).borrower;
        vm.prank(borrower_);
        RepayFacet(address(diamond)).repayLoan(loanId);
        uint8 role = uint8(LibVaipakam.ServiceCapacityRole.Keeper);
        vm.prank(owner);
        ServiceCapacityFacet(address(diamond)).setCapacityCurve(role, 1e18, 1e16, 100e18, 1e18);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit CapacitySpent(role, keeper, 1e18, 0);
        vm.prank(keeper);
        adapter.rollLoan(loanId);
    }

    /// @dev #1219 (S-4) — an adapter's fill is charged to the operator BOUND to it at
    ///      creation (the keeper the factory was given; actor rule 2), never to the
    ///      adapter contract: the refusal and the spend both name the keeper.
    function test_adapterFill_ChargesTheBoundOperator() public {
        assertEq(ServiceCapacityFacet(address(diamond)).getAdapterOperator(address(adapter)), keeper, "bound at creation");
        _deposit(400 ether);
        uint256 cp1 = _postBorrower(100 ether);
        uint256 cp2 = _postBorrowerAs(makeAddr("adapterBorrower"), 100 ether); // the same registered borrower
        uint8 role = uint8(LibVaipakam.ServiceCapacityRole.Solver);
        vm.prank(owner);
        ServiceCapacityFacet(address(diamond)).setCapacityCurve(role, 1e18, 1e16, 100e18, 1e18);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit CapacitySpent(role, keeper, 1e18, 0); // the bound operator's one free action, not the adapter's
        vm.prank(keeper);
        uint256 loanId = adapter.matchLoan(cp1, 100 ether);
        assertGt(loanId, 0);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.ServiceCapacityExhausted.selector, role, keeper, 1e18, 0));
        adapter.matchLoan(cp2, 100 ether);
        assertFalse(ServiceCapacityFacet(address(diamond)).getCapacityBucket(role, address(adapter)).seen, "the adapter contract is never charged");
    }

    function setUp() public {
        setupHelper();
        aggregator = makeAddr("yearnLikeAggregator");
        keeper = makeAddr("adapterKeeper");

        vm.startPrank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        LenderIntentFacet(address(diamond)).setLenderIntentEnabled(true);
        AggregatorAdapterFactoryFacet(address(diamond))
            .initializeAdapterImplementation(ArtifactDeploy.deploy(type(AggregatorAdapterImplementation).name));
        address a = AggregatorAdapterFactoryFacet(address(diamond))
            .createAggregatorAdapter(
                aggregator,
                mockERC20,
                mockCollateralERC20,
                HAIRCUT_BPS,
                keeper,
                "Vaipakam-Yearn mUSD",
                "vyMUSD",
                MAX_EXPOSURE,
                MIN_RATE,
                MAX_LTV,
                MAX_DUR,
                MIN_FILL
            );
        vm.stopPrank();
        adapter = AggregatorAdapterImplementation(a);
        // Intent fills run the calm-price check: two hourly checkpoints.
        LibTestCalmPair.checkpoint(address(diamond), mockCollateralERC20, mockERC20);
    }

    // ─── helpers ──────────────────────────────────────────────────────────────

    /// @dev Mint to the aggregator, approve the adapter, deposit.
    function _deposit(uint256 amount) internal {
        ERC20Mock(mockERC20).mint(aggregator, amount);
        vm.prank(aggregator);
        ERC20(mockERC20).approve(address(adapter), amount);
        vm.prank(aggregator);
        adapter.deposit(amount, aggregator);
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
        ProfileFacet(address(diamond)).updateKYCTier(b, LibVaipakam.KYCTier.Tier2);        // #3734 — a borrower posting an offer must be current on the Terms.
        (uint32 v, bytes32 h) = LegalFacet(address(diamond)).getCurrentTos();
        if (v != 0) {
            vm.prank(b);
            LegalFacet(address(diamond)).acceptTerms(v, h);
        }
    }

    function _postBorrower(uint256 principal) internal returns (uint256 offerId) {
        return _postBorrowerAs(_newBorrower("adapterBorrower"), principal);
    }

    /// @dev The same offer from an ALREADY-REGISTERED borrower — a second offer in one cell.
    function _postBorrowerAs(address b, uint256 principal) internal returns (uint256 offerId) {
        vm.prank(b);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: principal,
                interestRateBps: MIN_RATE,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 2 * principal,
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
                amountMax: principal,
                interestRateBpsMax: MIN_RATE + 100,
                collateralAmountMax: 2 * principal,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: true,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
        // #3443 — let the new offer's terms (and the adapter's intent) stand
        // the minimum age, so the keeper's fill lands in a later block.
        vm.warp(vm.getBlockTimestamp() + LibTiming.DEFAULT_MIN_TERMS_AGE_SEC);
    }

    /// @dev Keeper fills the adapter's intent against a fresh borrower for
    ///      `fillAmount`, through the adapter's screened `matchLoan` forwarder.
    function _match(uint256 fillAmount) internal returns (uint256 loanId) {
        uint256 cp = _postBorrower(fillAmount);
        vm.prank(keeper);
        loanId = adapter.matchLoan(cp, fillAmount);
    }

    function _idle() internal view returns (uint256) {
        return adapter.idleAssets();
    }

    // ─── #4325 keeper stop list ───────────────────────────────────────────────

    /// @notice Equal deposits in one block, each sent with the same gas, all
    ///         arrive: every commitment the adapter makes for its vault is its
    ///         own.
    function test_equalDepositsInOneBlock_allArrive() public {
        uint256 one = 10 ether;
        ERC20Mock(mockERC20).mint(aggregator, 6 * one);
        vm.startPrank(aggregator);
        IERC20(mockERC20).approve(address(adapter), 6 * one);
        // From the second deposit on every slot is warm and written, so the
        // same gas goes in and the same gas is left at the commitment.
        for (uint256 i; i < 6; ++i) {
            adapter.deposit{gas: 10_000_000}(one, aggregator);
        }
        vm.stopPrank();
        assertEq(adapter.idleAssets(), 6 * one, "all six arrived");
    }

    function test_4325_stoppedKeeperCannotDriveTheAdapter() public {
        _deposit(1_000 ether);
        uint256 cp = _postBorrower(100 ether);
        vm.prank(owner);
        AdminFacet(address(diamond)).stopKeeper(keeper);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(AggregatorAdapterImplementation.KeeperStopped.selector, keeper));
        adapter.matchLoan(cp, 100 ether);
    }

    function test_4325_principalNamesANewKeeper() public {
        vm.prank(owner);
        AdminFacet(address(diamond)).stopKeeper(keeper);
        address fresh = makeAddr("freshKeeper");
        vm.expectEmit(true, true, false, false, address(adapter));
        emit AggregatorAdapterImplementation.KeeperSet(keeper, fresh);
        vm.prank(aggregator);
        adapter.setKeeper(fresh);
        assertEq(adapter.keeper(), fresh, "new keeper");
        // The stopped address is no longer the adapter's keeper at all.
        vm.prank(keeper);
        vm.expectRevert(AggregatorAdapterImplementation.NotKeeperOrPrincipal.selector);
        adapter.matchLoan(1, 1);
    }

    function test_4325_onlyThePrincipalSetsTheKeeper() public {
        vm.prank(keeper);
        vm.expectRevert(AggregatorAdapterImplementation.NotAuthorizedPrincipal.selector);
        adapter.setKeeper(makeAddr("x"));
        vm.prank(owner);
        vm.expectRevert(AggregatorAdapterImplementation.NotAuthorizedPrincipal.selector);
        adapter.setKeeper(makeAddr("x"));
    }

    function test_4325_aStoppedAddressCannotBeNamedKeeper() public {
        address bad = makeAddr("stoppedOne");
        vm.prank(owner);
        AdminFacet(address(diamond)).stopKeeper(bad);
        vm.prank(aggregator);
        vm.expectRevert(abi.encodeWithSelector(AggregatorAdapterImplementation.KeeperStopped.selector, bad));
        adapter.setKeeper(bad);
        vm.prank(aggregator);
        vm.expectRevert(AggregatorAdapterImplementation.ZeroAddress.selector);
        adapter.setKeeper(address(0));
    }

    /// @dev Set-up asks the same rule as a later change of keeper, and a
    ///      refused set-up leaves nothing registered.
    function test_4325_aStoppedAddressCannotBeTheFirstKeeper() public {
        vm.prank(owner);
        AdminFacet(address(diamond)).stopKeeper(keeper);
        address p = makeAddr("newAggregator");
        AggregatorAdapterFactoryFacet factory = AggregatorAdapterFactoryFacet(address(diamond));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(AggregatorAdapterImplementation.KeeperStopped.selector, keeper));
        factory.createAggregatorAdapter(
            p, mockERC20, mockCollateralERC20, HAIRCUT_BPS, keeper, "T", "T",
            MAX_EXPOSURE, MIN_RATE, MAX_LTV, MAX_DUR, MIN_FILL
        );
        vm.prank(owner);
        vm.expectRevert(AggregatorAdapterImplementation.ZeroAddress.selector);
        factory.createAggregatorAdapter(
            p, mockERC20, mockCollateralERC20, HAIRCUT_BPS, address(0), "T", "T",
            MAX_EXPOSURE, MIN_RATE, MAX_LTV, MAX_DUR, MIN_FILL
        );
        vm.prank(owner);
        AdminFacet(address(diamond)).unstopKeeper(keeper);
        assertTrue(_create(p) != address(0), "allowed again, it is set up");
    }

    // ─── 1. Provisioning ───────────────────────────────────────────────────────

    function test_provision_registersIntentAndKeeper() public {
        assertTrue(
            AggregatorAdapterFactoryFacet(address(diamond))
                .isAggregatorAdapter(address(adapter)),
            "registered"
        );
        assertEq(adapter.asset(), mockERC20, "asset = lending asset");
        assertEq(adapter.authorizedPrincipal(), aggregator, "principal");
        assertEq(adapter.haircutBps(), HAIRCUT_BPS, "haircut");
        // The adapter registered its standing intent (keeper-gated) as itself.
        LibVaipakam.LenderIntent memory it = LenderIntentViewFacet(address(diamond))
            .getLenderIntent(address(adapter), mockERC20, mockCollateralERC20, 0);
        assertTrue(it.active, "intent active");
        assertTrue(it.requiresKeeperAuth, "keeper-gated");
        assertEq(it.maxExposure, MAX_EXPOSURE, "bounds");
    }

    // ─── 2. Deposit → funds the intent ──────────────────────────────────────────

    function test_deposit_fundsIntent_mintsShares() public {
        _deposit(DEPOSIT);
        assertEq(_idle(), DEPOSIT, "idle == deposit");
        assertEq(adapter.totalAssets(), DEPOSIT, "NAV == deposit (no loans)");
        assertGt(adapter.balanceOf(aggregator), 0, "shares minted");
        assertEq(adapter.maxWithdraw(aggregator), DEPOSIT, "all idle withdrawable");
    }

    function test_deposit_unauthorizedCaller_reverts() public {
        address rando = makeAddr("rando");
        ERC20Mock(mockERC20).mint(rando, DEPOSIT);
        vm.prank(rando);
        ERC20(mockERC20).approve(address(adapter), DEPOSIT);
        vm.prank(rando);
        // Rejected at the `maxDeposit == 0` gate (the principal restriction)
        // before reaching `_deposit` — reverts the OZ ERC-4626 max-deposit error.
        vm.expectRevert();
        adapter.deposit(DEPOSIT, rando);
    }

    function test_maxDeposit_zeroForNonPrincipal() public {
        assertEq(adapter.maxDeposit(makeAddr("other")), 0, "non-principal: 0");
        assertGt(adapter.maxDeposit(aggregator), 0, "principal: depositable");
    }

    // ─── 3. E1 — non-transferable shares + no approved-spender exit ─────────────

    function test_shares_nonTransferable() public {
        _deposit(DEPOSIT);
        vm.prank(aggregator);
        vm.expectRevert(
            AggregatorAdapterImplementation.SharesNonTransferable.selector
        );
        adapter.transfer(makeAddr("buyer"), 1);
    }

    function test_withdraw_byApprovedSpender_reverts() public {
        _deposit(DEPOSIT);
        address spender = makeAddr("spender");
        vm.prank(aggregator);
        adapter.approve(spender, type(uint256).max);
        // Even an ERC-20-approved spender cannot pull assets to itself.
        vm.prank(spender);
        vm.expectRevert(
            AggregatorAdapterImplementation.WithdrawNotPrincipal.selector
        );
        adapter.withdraw(1 ether, spender, aggregator);
    }

    // ─── 4. Match → idle→live, conservative-haircut NAV ─────────────────────────

    /// The adapter's fill runs its slot's calm-price check like any intent
    /// fill, and the adapter cannot switch it off.
    function test_match_movingPair_isRefused() public {
        _deposit(DEPOSIT);
        uint256 cp = _postBorrower(500 ether);
        mockOraclePrice(mockCollateralERC20, 1.5e8, 8);
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(OfferPriceGuardFacet.IntentPairNotCalm.selector, mockERC20, mockCollateralERC20)
        );
        adapter.matchLoan(cp, 500 ether);

        vm.prank(address(adapter));
        vm.expectRevert(abi.encodeWithSelector(OfferPriceGuardFacet.IntentCalmCheckRequired.selector, address(adapter)));
        OfferPriceGuardFacet(address(diamond)).setIntentCalmCheck(mockERC20, mockCollateralERC20, 0, false);
    }

    function test_match_movesIdleToLive_haircutNav() public {
        _deposit(DEPOSIT);
        uint256 fill = 500 ether;
        _match(fill);

        // idle == deposit - fill exactly. The adapter sends the match, but it
        // is also the lender (its slot funds the loan), a party to the loan,
        // so no matcher slice of the opening fee is paid to it (#4226).
        uint256 idle = _idle();
        assertEq(idle, DEPOSIT - fill, "no matcher slice to the lending adapter");
        uint256 live = LenderIntentViewFacet(address(diamond))
            .getLenderIntentLivePrincipal(
                address(adapter), mockERC20, mockCollateralERC20, 0
            );
        // totalAssets = idle + risk-adjusted live (exact, from live state).
        assertEq(
            adapter.totalAssets(),
            idle + (live * (BPS - HAIRCUT_BPS)) / BPS,
            "NAV = idle + haircut(live)"
        );
        // NAV is below face by ~the haircut on live principal.
        assertLt(adapter.totalAssets(), DEPOSIT, "haircut applied");
        // maxWithdraw is CAPPED to idle (live capital is illiquid). It may be a
        // wei below idle when the post-haircut share value rounds down — the
        // load-bearing property is that it never exceeds idle.
        assertLe(adapter.maxWithdraw(aggregator), idle, "withdraw capped to idle");
        assertApproxEqAbs(adapter.maxWithdraw(aggregator), idle, 2, "withdraw ~ idle");
    }

    // ─── 5. Roll compounds realized interest into idle ──────────────────────────

    function test_roll_compoundsIntoIdle() public {
        _deposit(DEPOSIT);
        uint256 fill = 500 ether;
        uint256 loanId = _match(fill);

        // Borrower repays in full.
        address borrower =
            LoanFacet(address(diamond)).getLoanDetails(loanId).borrower;
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        // Keeper auto-rolls via the adapter's screened forwarder: proceeds
        // (principal + interest) re-lien into idle.
        vm.prank(keeper);
        adapter.rollLoan(loanId);

        // idle is back up to deposit + realized interest; live is 0.
        assertGt(_idle(), DEPOSIT, "idle compounded above deposit");
        assertEq(adapter.totalAssets(), _idle(), "no live; NAV == idle");
        assertGt(adapter.totalAssets(), DEPOSIT, "NAV grew by realized interest");
    }

    // ─── 6. Withdraw returns assets to the principal ────────────────────────────

    function test_withdraw_returnsAssetsToPrincipal() public {
        _deposit(DEPOSIT);
        uint256 walletBefore = ERC20(mockERC20).balanceOf(aggregator);
        vm.prank(aggregator);
        adapter.withdraw(DEPOSIT, aggregator, aggregator);
        assertEq(
            ERC20(mockERC20).balanceOf(aggregator),
            walletBefore + DEPOSIT,
            "assets returned"
        );
        assertEq(_idle(), 0, "idle drained");
    }

    /// @notice #5003 — the platform's withdrawal limit binds the adapter as it
    ///         binds any lender: the vault face offers only what is paid at
    ///         once, a larger exit is queued by {requestWithdrawal} with NAV
    ///         and shares unchanged, and once released it is withdrawable.
    function test_withdraw_pastTheLimit_isRequestedThenWithdrawn() public {
        _deposit(DEPOSIT);
        LibTestOutflowLimit.set(address(diamond), 300e18, 1_000_000e18, 1_000_000e18);
        uint256 nav = adapter.totalAssets();
        uint256 shares = adapter.balanceOf(aggregator);
        assertEq(adapter.maxWithdraw(aggregator), 300 ether, "only what is paid at once");
        assertLe(adapter.convertToAssets(adapter.maxRedeem(aggregator)), 300 ether, "the same in shares");
        vm.prank(aggregator);
        vm.expectRevert();
        adapter.withdraw(DEPOSIT, aggregator, aggregator);

        vm.prank(keeper);
        vm.expectRevert(AggregatorAdapterImplementation.NotAuthorizedPrincipal.selector);
        adapter.requestWithdrawal(DEPOSIT);
        vm.prank(aggregator);
        uint256 id = adapter.requestWithdrawal(DEPOSIT);
        assertGt(id, 0, "queued");
        assertEq(_idle(), 0, "no longer lent from");
        assertEq(adapter.totalAssets(), nav, "NAV counts it while it waits");
        assertEq(adapter.balanceOf(aggregator), shares, "no share burned");
        assertEq(adapter.maxWithdraw(aggregator), 0, "nothing payable yet");

        vm.warp(vm.getBlockTimestamp() + 24 hours);
        VaultPayoutFacet(address(diamond)).releasePayout(id);
        assertEq(adapter.totalAssets(), nav, "NAV counts it once it is here");
        assertEq(adapter.maxWithdraw(aggregator), DEPOSIT, "withdrawable");
        uint256 walletBefore = ERC20(mockERC20).balanceOf(aggregator);
        vm.prank(aggregator);
        adapter.withdraw(DEPOSIT, aggregator, aggregator);
        assertEq(ERC20(mockERC20).balanceOf(aggregator), walletBefore + DEPOSIT, "paid to the principal");
        assertEq(adapter.totalSupply(), 0, "shares burned");
    }

    /// @notice #5003 — what is already on the adapter pays first, and only the
    ///         rest is drawn from the lending balance.
    function test_withdraw_paysFromTheAdapterFirst() public {
        _deposit(DEPOSIT);
        LibTestOutflowLimit.set(address(diamond), 1_000_000e18, 1_000_000e18, 1_000_000e18);
        vm.prank(aggregator);
        assertEq(adapter.requestWithdrawal(200 ether), 0, "under the limit it arrives at once");
        assertEq(ERC20(mockERC20).balanceOf(address(adapter)), 200 ether, "on the adapter");
        vm.prank(aggregator);
        adapter.withdraw(500 ether, aggregator, aggregator);
        assertEq(ERC20(mockERC20).balanceOf(address(adapter)), 0, "used first");
        assertEq(_idle(), 500 ether, "300 came from the lending balance");
    }

    /// @notice #5003 — once the escape opens in a long pause, the principal
    ///         withdraws the whole idle balance, limit or not.
    function test_withdraw_duringPause_onceTheEscapeOpens() public {
        _deposit(DEPOSIT);
        LibTestOutflowLimit.set(address(diamond), 300e18, 1_000_000e18, 1_000_000e18);
        vm.prank(owner);
        AdminFacet(address(diamond)).pause();
        assertEq(adapter.maxWithdraw(aggregator), 0, "not before it opens");
        vm.warp(vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT);
        assertEq(adapter.maxWithdraw(aggregator), DEPOSIT, "all of it");
        vm.prank(aggregator);
        adapter.withdraw(DEPOSIT, aggregator, aggregator);
        assertEq(adapter.totalSupply(), 0, "withdrawn");
    }

    // ─── 7. Principal wind-down ─────────────────────────────────────────────────

    function test_windDownIntent_principalOnly() public {
        _deposit(DEPOSIT);
        // Non-principal can't wind down.
        vm.prank(keeper);
        vm.expectRevert(
            AggregatorAdapterImplementation.NotAuthorizedPrincipal.selector
        );
        adapter.windDownIntent();
        // Principal winds down: intent inactive afterward.
        vm.prank(aggregator);
        adapter.windDownIntent();
        assertFalse(
            LenderIntentViewFacet(address(diamond))
                .getLenderIntent(address(adapter), mockERC20, mockCollateralERC20, 0)
                .active,
            "intent cancelled"
        );
        // Idle is still withdrawable after wind-down.
        assertEq(adapter.maxWithdraw(aggregator), DEPOSIT, "idle still withdrawable");
    }

    // ─── 8. Aggregator-pull upgrade ─────────────────────────────────────────────

    function test_pullMigrate_bumpsVersion() public {
        AggregatorAdapterImplementation newImpl =
            new AggregatorAdapterImplementation();
        vm.prank(owner);
        AggregatorAdapterFactoryFacet(address(diamond))
            .upgradeAdapterImplementation(address(newImpl));
        // Aggregator pulls the migration (gated to the principal for voluntary
        // upgrades — no silent push under a live integration).
        vm.prank(aggregator);
        AggregatorAdapterFactoryFacet(address(diamond))
            .upgradeAggregatorAdapter(address(adapter));
        assertEq(
            AggregatorAdapterFactoryFacet(address(diamond))
                .getAggregatorAdapterVersion(address(adapter)),
            AggregatorAdapterFactoryFacet(address(diamond))
                .currentAggregatorAdapterVersion(),
            "adapter migrated to current version"
        );
    }

    /// @dev #626 round-3 P1 — keeper/principal claims a resolved loan's proceeds
    ///      back into the adapter (empty retry list for a clean Repaid loan) and
    ///      re-funds them into idle.
    function test_claimAndCompound_recoversAndReFunds() public {
        _deposit(DEPOSIT);
        uint256 fill = 500 ether;
        uint256 loanId = _match(fill);
        address borrower =
            LoanFacet(address(diamond)).getLoanDetails(loanId).borrower;
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);
        // Recover via claimAndCompound (keeper) instead of rollLoan.
        vm.prank(keeper);
        adapter.claimAndCompound(loanId, 0, new LibSwap.AdapterCall[](0));
        assertGt(_idle(), DEPOSIT, "recovered proceeds compounded into idle");
        // Unauthorized caller is rejected.
        vm.prank(makeAddr("rando"));
        vm.expectRevert(
            AggregatorAdapterImplementation.NotKeeperOrPrincipal.selector
        );
        adapter.claimAndCompound(loanId, 0, new LibSwap.AdapterCall[](0));
    }

    /// @dev #626 round-4 P2 — `initialize` is gated to the Diamond deploy path;
    ///      a rogue proxy over the shared impl can't initialize against the real
    ///      Diamond.
    function test_initialize_onlyDiamond_reverts() public {
        AggregatorAdapterImplementation impl =
            new AggregatorAdapterImplementation();
        ERC1967Proxy proxy = ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(impl), ""))));
        AggregatorAdapterImplementation rogue =
            AggregatorAdapterImplementation(address(proxy));
        // msg.sender == this test contract != the real Diamond → NotDiamond.
        vm.expectRevert(AggregatorAdapterImplementation.NotDiamond.selector);
        rogue.initialize(
            address(diamond), aggregator, mockERC20, mockCollateralERC20,
            HAIRCUT_BPS, keeper, "x", "x",
            MAX_EXPOSURE, MIN_RATE, MAX_LTV, MAX_DUR, MIN_FILL
        );
    }

    // ─── 8b. Round-2 gates ──────────────────────────────────────────────────────

    function test_matchLoan_unauthorizedCaller_reverts() public {
        _deposit(DEPOSIT);
        uint256 cp = _postBorrower(500 ether);
        vm.prank(makeAddr("notKeeper"));
        vm.expectRevert(
            AggregatorAdapterImplementation.NotKeeperOrPrincipal.selector
        );
        adapter.matchLoan(cp, 500 ether);
    }

    /// @dev #626 round-2 P1 — a mandated upgrade floor halts new deposits
    ///      (upgrade-or-halt); withdraw stays open.
    function test_mandatoryFloor_blocksDeposit() public {
        _deposit(DEPOSIT); // funds fine before the mandate
        // Adapter is at version 0; mandate version 1 → below floor.
        vm.prank(owner);
        AggregatorAdapterFactoryFacet(address(diamond))
            .setMandatoryAdapterUpgrade(1);
        assertEq(adapter.maxDeposit(aggregator), 0, "deposit advertised closed");
        ERC20Mock(mockERC20).mint(aggregator, DEPOSIT);
        vm.prank(aggregator);
        ERC20(mockERC20).approve(address(adapter), DEPOSIT);
        vm.prank(aggregator);
        vm.expectRevert();
        adapter.deposit(DEPOSIT, aggregator);
        // Exit still works under the mandate.
        vm.prank(aggregator);
        adapter.withdraw(DEPOSIT, aggregator, aggregator);
    }

    /// @dev #626 round-2 P2 — a voluntary (non-mandated) migration is gated to
    ///      the principal; nobody else can change adapter behaviour silently.
    function test_voluntaryUpgrade_nonPrincipal_reverts() public {
        AggregatorAdapterImplementation newImpl =
            new AggregatorAdapterImplementation();
        vm.prank(owner);
        AggregatorAdapterFactoryFacet(address(diamond))
            .upgradeAdapterImplementation(address(newImpl));
        vm.prank(makeAddr("rando"));
        vm.expectRevert(
            AggregatorAdapterFactoryFacet.NotAdapterPrincipal.selector
        );
        AggregatorAdapterFactoryFacet(address(diamond))
            .upgradeAggregatorAdapter(address(adapter));
    }

    // ─── 9. Governance haircut ──────────────────────────────────────────────────

    function test_setHaircut_viaFactory_changesNav() public {
        _deposit(DEPOSIT);
        uint256 fill = 500 ether;
        _match(fill);
        // Raise the haircut to 10% via governance.
        vm.prank(owner);
        AggregatorAdapterFactoryFacet(address(diamond))
            .setAggregatorHaircutBps(address(adapter), 1000);
        assertEq(adapter.haircutBps(), 1000, "haircut updated");
        uint256 idle = _idle();
        uint256 live = LenderIntentViewFacet(address(diamond))
            .getLenderIntentLivePrincipal(
                address(adapter), mockERC20, mockCollateralERC20, 0
            );
        assertEq(
            adapter.totalAssets(),
            idle + (live * (BPS - 1000)) / BPS,
            "NAV reflects new haircut"
        );
    }

    // ─── 10. Round-6 gates ──────────────────────────────────────────────────────

    /// @dev #626 round-6 P2 — the keeper-callable forwarders call `matchIntent`/
    ///      `rollIntentLoan` AS the adapter, so the Diamond's own `msg.sender`
    ///      sanctions gate only sees the clean adapter. The adapter must screen the
    ///      keeper itself so a keeper that becomes sanctioned can't originate loans.
    function test_sanctionedKeeper_cannotMatch() public {
        _deposit(DEPOSIT);
        MockSanctionsList oracle = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(oracle));
        oracle.setFlagged(keeper, true); // principal stays clean

        uint256 cp = _postBorrower(500 ether);
        vm.prank(keeper);
        vm.expectRevert(
            AggregatorAdapterImplementation.PrincipalSanctioned.selector
        );
        adapter.matchLoan(cp, 500 ether);
        // The clean principal can still match through its own self-branch.
        vm.prank(aggregator);
        adapter.matchLoan(cp, 500 ether);
    }

    /// @dev #626 round-5 P2 — a sanctioned principal can't withdraw (the funds-out
    ///      screen reverts), so the max methods must advertise 0 to routers.
    function test_sanctionedPrincipal_zerosWithdrawCapacity() public {
        _deposit(DEPOSIT);
        assertEq(adapter.maxWithdraw(aggregator), DEPOSIT, "withdrawable before");
        MockSanctionsList oracle = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(oracle));
        oracle.setFlagged(aggregator, true);
        assertEq(adapter.maxWithdraw(aggregator), 0, "maxWithdraw zeroed");
        assertEq(adapter.maxRedeem(aggregator), 0, "maxRedeem zeroed");
    }

    /// @dev #626 round-6 P2 — until its escape opens, a global Diamond pause
    ///      refuses `withdrawLendingBalance`, so the withdraw max methods must
    ///      advertise 0 while paused (they did still report idle).
    function test_globalPause_zerosWithdrawCapacity() public {
        _deposit(DEPOSIT);
        assertEq(adapter.maxWithdraw(aggregator), DEPOSIT, "withdrawable before");
        vm.prank(owner);
        AdminFacet(address(diamond)).pause();
        assertEq(adapter.maxWithdraw(aggregator), 0, "maxWithdraw zeroed while paused");
        assertEq(adapter.maxRedeem(aggregator), 0, "maxRedeem zeroed while paused");
        assertEq(adapter.maxDeposit(aggregator), 0, "maxDeposit zeroed while paused");
    }

    /// @dev #626 round-8 P2 — the adapter is ERC20-on-ERC20 and has no NFT sweep,
    ///      so a safe transfer of any ERC721 to it is refused: it answers no
    ///      receiver question. Its own lender positions are minted to it.
    function test_safeTransferOfAForeignNft_isRefused() public {
        ERC4907Mock nft = new ERC4907Mock("Foreign", "FRGN");
        address holder = makeAddr("nftHolder");
        nft.mint(holder, 1);
        vm.prank(holder);
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721InvalidReceiver.selector, address(adapter)));
        nft.safeTransferFrom(holder, address(adapter), 1);
    }

    /// @dev #626 round-9 P2 — a foreign NFT dumped via NON-safe `transferFrom`
    ///      (no receiver hook) is recoverable by the principal; a Vaipakam
    ///      protocol NFT (nft == diamond) is never sweepable.
    function test_sweepNFTToPrincipal_recoversForeignNft() public {
        ERC4907Mock nft = new ERC4907Mock("Foreign", "FRGN");
        nft.mint(address(adapter), 7); // _mint — no hook, lands on the adapter
        // Protocol NFTs can't be swept (the adapter's own position must stay).
        vm.prank(aggregator);
        vm.expectRevert(
            AggregatorAdapterImplementation.CannotSweepProtocolNFT.selector
        );
        adapter.sweepNFTToPrincipal(address(diamond), 7);
        // Non-principal can't sweep.
        vm.prank(keeper);
        vm.expectRevert(
            AggregatorAdapterImplementation.NotAuthorizedPrincipal.selector
        );
        adapter.sweepNFTToPrincipal(address(nft), 7);
        // Principal recovers the foreign NFT.
        vm.prank(aggregator);
        adapter.sweepNFTToPrincipal(address(nft), 7);
        assertEq(nft.ownerOf(7), aggregator, "foreign NFT returned to principal");
    }

    /// @dev #626 round-9 P2 — the protocol's self-trade guard is preserved: the
    ///      principal can't fill its own intent against a borrow offer it posted.
    function test_matchLoan_selfTrade_reverts() public {
        _deposit(DEPOSIT);
        // The aggregator (principal) posts a borrower offer itself.
        ERC20Mock(mockCollateralERC20).mint(aggregator, 1_000_000 ether);
        vm.prank(aggregator);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(aggregator);
        ProfileFacet(address(diamond)).setUserCountry("US");
        uint256 fill = 500 ether;
        vm.prank(aggregator);
        uint256 selfOffer = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: fill,
                interestRateBps: MIN_RATE,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 2 * fill,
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
                amountMax: fill,
                interestRateBpsMax: MIN_RATE + 100,
                collateralAmountMax: 2 * fill,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: true,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
        vm.prank(keeper);
        vm.expectRevert(AggregatorAdapterImplementation.SelfTrade.selector);
        adapter.matchLoan(selfOffer, fill);
    }

    /// @dev #626 round-9 P3 — the reward-claim forwarder is keeper/principal-gated
    ///      (loans' lender-side emissions accrue under the adapter; only the
    ///      adapter can collect them, then they're swept to the principal).
    function test_claimInteractionRewards_gated() public {
        vm.prank(makeAddr("rando"));
        vm.expectRevert(
            AggregatorAdapterImplementation.NotKeeperOrPrincipal.selector
        );
        adapter.claimInteractionRewards();
        // Keeper passes the adapter gate and forwards to the Diamond — which
        // reverts here because emissions aren't launched in this harness. The
        // protocol-side revert proves the forwarder reached the Diamond.
        vm.prank(keeper);
        vm.expectRevert(
            IVaipakamErrors.InteractionEmissionsNotStarted.selector
        );
        adapter.claimInteractionRewards();
    }

    // ─── 11. #627 — principal KYC screen (fork-only; inert on retail) ───────────

    /// @dev #627 — when KYC enforcement is ON, matchLoan screens the REAL
    ///      principal at the exact accept-path valuation. A fill of 500 (lending)
    ///      + 1000 (collateral) ≈ 1500 numeraire sits in the Tier1 band ([1k,10k)),
    ///      so an unverified aggregator is blocked BEFORE the match (the screen
    ///      fires ahead of the Diamond's acceptor check on the adapter).
    function test_matchLoan_principalKyc_blocksUnverified() public {
        _deposit(DEPOSIT);
        vm.prank(owner);
        AdminFacet(address(diamond)).setKYCEnforcement(true);
        uint256 fill = 500 ether;
        uint256 cp = _postBorrower(fill); // borrower is Tier2; value ≈ 1500
        vm.prank(keeper);
        vm.expectRevert(
            AggregatorAdapterImplementation.PrincipalNotKYCd.selector
        );
        adapter.matchLoan(cp, fill);
    }

    /// @dev #627 — with KYC ON, a Tier1 aggregator (and Tier1 adapter, the
    ///      on-chain lender) clears both the principal screen and the Diamond's
    ///      acceptor check, so the fill proceeds.
    function test_matchLoan_principalKyc_allowsVerified() public {
        _deposit(DEPOSIT);
        vm.startPrank(owner);
        AdminFacet(address(diamond)).setKYCEnforcement(true);
        ProfileFacet(address(diamond))
            .updateKYCTier(aggregator, LibVaipakam.KYCTier.Tier1);
        ProfileFacet(address(diamond))
            .updateKYCTier(address(adapter), LibVaipakam.KYCTier.Tier1);
        vm.stopPrank();
        uint256 loanId = _match(500 ether);
        assertGt(loanId, 0, "verified principal + adapter -> fill succeeds");
    }

    /// @dev #3205 — the PositionNFT core mints, so the adapter must accept the
    ///      core's mint, and the principal can never sweep a position NFT by
    ///      the core's address (its claim follows the token).
    function test_positionNftMintedByTheCore_isAccepted_andNeverSwept() public {
        uint256 tokenId = 990_002;
        vm.prank(address(diamond));
        VaipakamNFTFacet(address(diamond)).mintNFT(
            address(adapter), tokenId, 1, 0, true, LibVaipakam.LoanPositionStatus.OfferCreated
        );
        address core = address(LibTestPositionNFT.core(address(diamond)));
        assertEq(LibTestPositionNFT.core(address(diamond)).ownerOf(tokenId), address(adapter));

        vm.prank(aggregator);
        vm.expectRevert(AggregatorAdapterImplementation.CannotSweepProtocolNFT.selector);
        adapter.sweepNFTToPrincipal(core, tokenId);
    }

    // ─── #3734: the adapter's Terms standing is its principal's ─────────────

    bytes32 internal constant TOS1 = keccak256("adapter ToS v1");
    bytes32 internal constant TOS2 = keccak256("adapter ToS v2");

    function _create(address principal) internal returns (address) {
        vm.prank(owner);
        return AggregatorAdapterFactoryFacet(address(diamond)).createAggregatorAdapter(
            principal, mockERC20, mockCollateralERC20, HAIRCUT_BPS, keeper, "T", "T",
            MAX_EXPOSURE, MIN_RATE, MAX_LTV, MAX_DUR, MIN_FILL
        );
    }

    /// Creation is refused until the principal accepts with its own wallet;
    /// the refusal names the principal, and the adapter answers with the
    /// principal's standing.
    function test_terms_creationNeedsThePrincipal() public {
        LegalFacet(address(diamond)).publishTos(1, TOS1);
        address p = makeAddr("termsPrincipal");
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(LibTerms.TermsNotAccepted.selector, p, uint32(1)));
        AggregatorAdapterFactoryFacet(address(diamond)).createAggregatorAdapter(
            p, mockERC20, mockCollateralERC20, HAIRCUT_BPS, keeper, "T", "T",
            MAX_EXPOSURE, MIN_RATE, MAX_LTV, MAX_DUR, MIN_FILL
        );
        vm.prank(p);
        LegalFacet(address(diamond)).acceptTerms(1, TOS1);
        address a = _create(p);
        assertTrue(LegalFacet(address(diamond)).isTermsCurrent(a), "the adapter answers with its principal");
    }

    /// Funding and fills stop while the principal is behind on the Terms and
    /// resume once it accepts; the refusal names the principal.
    function test_terms_fundingAndFillsFollowThePrincipal() public {
        LegalFacet(address(diamond)).publishTos(1, TOS1);
        assertFalse(LegalFacet(address(diamond)).isTermsCurrent(address(adapter)));
        assertEq(adapter.maxDeposit(aggregator), 0, "funding advertised closed");
        (uint64 closing, address w, uint32 v) =
            LegalFacet(address(diamond)).openingBlocker(address(adapter), address(0));
        assertEq(closing, 0, "the network is open");
        assertEq(w, aggregator, "the blocker names the principal");
        assertEq(v, 1);
        vm.prank(aggregator);
        LegalFacet(address(diamond)).acceptTerms(1, TOS1);
        _deposit(DEPOSIT);
        _match(100 ether);

        // A material change comes into force: fills stop, then resume.
        LegalFacet(address(diamond)).announceTos(2, TOS2, uint64(vm.getBlockTimestamp() + 7 days));
        vm.warp(vm.getBlockTimestamp() + 7 days);
        // The week's wait ages out the pair's hourly checkpoints; take fresh
        // ones so the fill reaches the Terms check, not the calm-price one.
        LibTestCalmPair.checkpoint(address(diamond), mockCollateralERC20, mockERC20);
        address b = makeAddr("adapterBorrower");
        vm.prank(b);
        LegalFacet(address(diamond)).acceptTerms(2, TOS2);
        uint256 cp = _postBorrowerAs(b, 100 ether);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(LibTerms.TermsNotAccepted.selector, aggregator, uint32(2)));
        adapter.matchLoan(cp, 100 ether);
        vm.prank(aggregator);
        LegalFacet(address(diamond)).acceptTerms(2, TOS2);
        vm.prank(keeper);
        assertGt(adapter.matchLoan(cp, 100 ether), 0);
    }

    /// Deposit and mint are refused naming the principal while it is behind;
    /// the max views stay 0 as the standard requires.
    function test_terms_depositAndMintNameThePrincipal() public {
        LegalFacet(address(diamond)).publishTos(1, TOS1);
        assertEq(adapter.maxDeposit(aggregator), 0);
        assertEq(adapter.maxMint(aggregator), 0);
        ERC20Mock(mockERC20).mint(aggregator, 10 ether);
        vm.startPrank(aggregator);
        ERC20(mockERC20).approve(address(adapter), 10 ether);
        vm.expectRevert(abi.encodeWithSelector(LibTerms.TermsNotAccepted.selector, aggregator, uint32(1)));
        adapter.deposit(10 ether, aggregator);
        vm.expectRevert(abi.encodeWithSelector(LibTerms.TermsNotAccepted.selector, aggregator, uint32(1)));
        adapter.mint(10 ether, aggregator);
        LegalFacet(address(diamond)).acceptTerms(1, TOS1);
        adapter.deposit(10 ether, aggregator);
        vm.stopPrank();
    }

    /// The reordered creation: a failed initialize reverts the registration
    /// with it, and nobody but the Diamond can initialize a proxy over the
    /// template, so the uninitialized step cannot be reached from outside.
    function test_terms_failedCreationLeavesNoRegistration() public {
        LegalFacet(address(diamond)).publishTos(1, TOS1);
        address p = makeAddr("termsPrincipal2");
        address predicted = vm.computeCreateAddress(address(diamond), vm.getNonce(address(diamond)));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(LibTerms.TermsNotAccepted.selector, p, uint32(1)));
        AggregatorAdapterFactoryFacet(address(diamond)).createAggregatorAdapter(
            p, mockERC20, mockCollateralERC20, HAIRCUT_BPS, keeper, "T", "T",
            MAX_EXPOSURE, MIN_RATE, MAX_LTV, MAX_DUR, MIN_FILL
        );
        assertFalse(AggregatorAdapterFactoryFacet(address(diamond)).isAggregatorAdapter(predicted), "no registration");
        assertEq(predicted.code.length, 0, "no proxy");

        ERC1967Proxy proxy = ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(AggregatorAdapterFactoryFacet(address(diamond)).aggregatorAdapterTemplate(), ""))));
        vm.expectRevert(AggregatorAdapterImplementation.NotDiamond.selector);
        AggregatorAdapterImplementation(address(proxy)).initialize(
            address(diamond), p, mockERC20, mockCollateralERC20, HAIRCUT_BPS, keeper, "x", "x",
            MAX_EXPOSURE, MIN_RATE, MAX_LTV, MAX_DUR, MIN_FILL
        );
    }

    /// A claim never waits on the Terms: with the principal behind, the
    /// claim succeeds and the re-fund (new lending) is skipped.
    function test_terms_claimSucceedsAndSkipsTheReFund() public {
        _deposit(DEPOSIT);
        uint256 loanId = _match(500 ether);
        address b = LoanFacet(address(diamond)).getLoanDetails(loanId).borrower;
        vm.prank(b);
        RepayFacet(address(diamond)).repayLoan(loanId);
        LegalFacet(address(diamond)).publishTos(1, TOS1);
        uint256 rawBefore = IERC20(mockERC20).balanceOf(address(adapter));
        vm.prank(keeper);
        adapter.claimAndCompound(loanId, 0, new LibSwap.AdapterCall[](0));
        assertGt(IERC20(mockERC20).balanceOf(address(adapter)), rawBefore, "proceeds held in the adapter, sweepable");
    }

    // ─── NAV counts everything the adapter owns in its lending asset ────────

    function _live() internal view returns (uint256) {
        return LenderIntentViewFacet(address(diamond)).getLenderIntentLivePrincipal(
            address(adapter), mockERC20, mockCollateralERC20, 0
        );
    }

    function _vaultHolding() internal view returns (uint256) {
        return VaultFactoryFacet(address(diamond)).getTrackedHolding(address(adapter), mockERC20, 0);
    }

    function _repay(uint256 loanId) internal {
        address borrower = LoanFacet(address(diamond)).getLoanDetails(loanId).borrower;
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);
    }

    /// @dev The repaid claim is counted at face from the repayment on: NAV does
    ///      not dip between the repayment and the roll, and the roll changes it
    ///      by nothing.
    function test_nav_noDipBetweenRepayAndRoll() public {
        _deposit(DEPOSIT);
        uint256 loanId = _match(500 ether);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        uint256 navLive = adapter.totalAssets();

        _repay(loanId);
        uint256 navRepaid = adapter.totalAssets();
        assertEq(_live(), 0, "the repaid loan left live principal");
        assertEq(navRepaid, _vaultHolding(), "NAV is the vault holding: the claim is in it");
        // Up by the haircut on the returned principal plus the interest paid.
        assertGe(navRepaid, navLive + (500 ether * uint256(HAIRCUT_BPS)) / BPS, "no dip at the repayment");

        vm.prank(keeper);
        adapter.rollLoan(loanId);
        assertEq(adapter.totalAssets(), navRepaid, "the roll moves nothing in or out");
        assertEq(adapter.totalAssets(), _idle(), "all of it is idle again");
    }

    /// @dev The claim path: NAV is unchanged across the claim, both when the
    ///      proceeds are re-funded and when the re-fund is skipped (they then
    ///      sit on the adapter itself and are still counted). A sweep lowers
    ///      NAV by exactly what the principal receives.
    function test_nav_unchangedAcrossClaim_evenWhenTheRefundIsSkipped() public {
        _deposit(DEPOSIT);
        uint256 loanId = _match(500 ether);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        _repay(loanId);
        uint256 navRepaid = adapter.totalAssets();

        vm.prank(aggregator);
        adapter.windDownIntent(); // the re-fund is skipped from here on
        vm.prank(keeper);
        adapter.claimAndCompound(loanId, 0, new LibSwap.AdapterCall[](0));
        uint256 raw = IERC20(mockERC20).balanceOf(address(adapter));
        assertGt(raw, 500 ether, "the proceeds stayed on the adapter");
        assertEq(adapter.totalAssets(), navRepaid, "and are still counted");

        uint256 before = IERC20(mockERC20).balanceOf(aggregator);
        vm.prank(aggregator);
        adapter.sweepToPrincipal(mockERC20);
        assertEq(IERC20(mockERC20).balanceOf(aggregator) - before, raw, "swept to the principal");
        assertEq(adapter.totalAssets(), navRepaid - raw, "NAV fell by exactly the sweep");
    }

    /// @dev The adapter's own token balance counts, however it got there.
    function test_nav_countsTheAdaptersOwnBalance() public {
        _deposit(DEPOSIT);
        uint256 nav = adapter.totalAssets();
        ERC20Mock(mockERC20).mint(address(adapter), 7 ether);
        assertEq(adapter.totalAssets(), nav + 7 ether, "counted at face");
    }

    /// @dev A payment held for an open adapter loan is counted from the moment
    ///      it is paid, and its re-commit changes nothing.
    function test_nav_unchangedAcrossHeldPaymentAndRecommit() public {
        _deposit(DEPOSIT);
        uint256 loanId = _match(500 ether);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        uint256 navBefore = adapter.totalAssets();

        address borrower = LoanFacet(address(diamond)).getLoanDetails(loanId).borrower;
        vm.prank(borrower);
        uint256 paid = RepayPeriodicFacet(address(diamond)).payInterest(loanId, type(uint256).max);
        assertGt(paid, 0, "interest paid");
        uint256 navHeld = adapter.totalAssets();
        assertGt(navHeld, navBefore, "the held payment is counted when paid");
        assertEq(_live(), 500 ether, "the loan is still out");
        uint256 idleBefore = _idle();

        vm.prank(keeper);
        adapter.recommitHeld(loanId);
        assertGt(_idle(), idleBefore, "the held part is lendable again");
        assertEq(adapter.totalAssets(), navHeld, "the re-commit moves nothing in or out");
    }

    /// @dev A deposit between the repayment and the roll mints at the same
    ///      price as one after the roll.
    function test_depositBetweenRepayAndRoll_mintsAtTheFairPrice() public {
        _deposit(DEPOSIT);
        uint256 loanId = _match(500 ether);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        _repay(loanId);
        uint256 sharesInTheGap = adapter.previewDeposit(100 ether);
        vm.prank(keeper);
        adapter.rollLoan(loanId);
        assertEq(adapter.previewDeposit(100 ether), sharesInTheGap, "same price before and after the roll");
    }

    /// @dev An adapter holds only the lender positions its own slot opens: no
    ///      position token may be moved into one.
    function test_positionToken_cannotBeMovedIntoAnAdapter() public {
        _deposit(DEPOSIT);
        uint256 loanId = _match(500 ether);
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.roll(block.number + 10);
        address core = address(LibTestPositionNFT.core(address(diamond)));
        vm.prank(loan.borrower);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.PositionToAggregatorAdapter.selector, address(adapter))
        );
        IERC721(core).transferFrom(loan.borrower, address(adapter), loan.borrowerTokenId);
    }


    /// @dev The adapter fills only through its slot's match, which refuses a
    ///      lender-sale listing: it never buys a position, so every position it
    ///      holds is one its slot opened (its share price relies on that).
    function test_adapterCannotFillASaleListing() public {
        _deposit(DEPOSIT);
        uint256 cp = _postBorrower(500 ether);
        TestMutatorFacet(address(diamond)).setSaleOfferToLoanIdRaw(cp, 4242);
        vm.prank(keeper);
        vm.expectRevert(LibOfferMatchExecute.SaleVehicleNotMatchable.selector);
        adapter.matchLoan(cp, 500 ether);
    }

}
