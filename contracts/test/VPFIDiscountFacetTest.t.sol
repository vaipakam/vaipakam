// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestOutflow} from "./helpers/LibTestOutflow.sol";
import {LibPositionNFT} from "../src/libraries/LibPositionNFT.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {Vm} from "forge-std/Vm.sol";
import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {VPFIToken} from "../src/token/VPFIToken.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {VPFIDiscountFacet} from "../src/facets/VPFIDiscountFacet.sol";
import {MetricsDashboardFacet} from "../src/facets/MetricsDashboardFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {TreasuryFacet} from "../src/facets/TreasuryFacet.sol";
import {TreasuryFeeFacet} from "../src/facets/TreasuryFeeFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {PrepayListingFacet} from "../src/facets/PrepayListingFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {IVaipakamPrepayContext} from "../src/seaport/IVaipakamPrepayContext.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {VaultOutflowTypes, OutflowReason} from "../src/vault/VaultOutflowTypes.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {LibTestListingExecutor} from "./helpers/LibTestListingExecutor.sol";

/// @title VPFIDiscountFacetTest
/// @notice Exercises the borrower VPFI discount mechanism end-to-end
///         (docs/TokenomicsTechSpec.md):
///          - depositVPFIToVault / withdrawVPFIFromVault (encumbrance-aware)
///          - the discount price-anchor config (setVPFIDiscountRate /
///            setVPFIDiscountETHPriceAsset)
///          - OfferAcceptFacet.acceptOffer hold-tier LIF discount gated by
///            the platform-level VPFI-discount consent flag (happy +
///            fallback branches)
///          - the lender yield-fee discount and its access gating
/// @dev #687-A removed the issuer fixed-rate ETH → VPFI sale; this suite now
///      covers only the consumptive fee-discount utility that remains.
contract VPFIDiscountFacetTest is SetupTest {
    // #229: VPFIDiscountFacet is cut + constructed inside
    // `SetupTest.setupHelper()` now; the prior local declaration +
    // local cut was a workaround for the pre-#229 gap and is dropped.
    // References to `vpfiDiscountFacet` below resolve to the inherited
    // SetupTest field.
    VPFIToken internal vpfiToken;
    ERC20Mock internal weth; // ETH price-reference asset

    // Discount price anchor: 1 VPFI = 0.001 ETH → 1e15 wei per VPFI (18 dec).
    // Seeds `setVPFIDiscountRate` so the fee-discount conversion chain has a
    // non-zero VPFI price (the issuer fixed-rate sale was removed in #687-A).
    uint256 internal constant RATE_WEI_PER_VPFI = 1e15;
    // Diamond VPFI reserve seeded for interaction rewards.
    uint256 internal constant DIAMOND_VPFI_RESERVE = 200_000 ether;

    // Price constants for the conversion chain. mockERC20 is the lending
    // asset (already priced in SetupTest at $1 with 8 decimals). WETH is
    // set to $2000 with 8 decimals so the USD→ETH leg produces a sane,
    // non-zero feeWei under default fuzz inputs.
    uint256 internal constant ETH_USD_PRICE = 2000e8;

    address internal treasuryRecipient;

    event VPFIDepositedToVault(
        address indexed user,
        uint256 amount,
        uint256 newVaultBalance
    );
    // RL-2 — VPFI tracked-balance debit observability (VaultFactoryFacet).
    event VaultVpfiDebited(
        address indexed user,
        uint256 amount,
        address recipient
    );
    event VPFIYieldFeeDiscountApplied(
        uint256 indexed loanId,
        address indexed lender,
        address indexed lendingAsset,
        uint256 vpfiDeducted
    );

    function setUp() public {
        setupHelper();

        // Point the protocol's treasury at a real address so the yield-fee /
        // LIF treasury legs don't clash with the diamond balance assertions.
        treasuryRecipient = makeAddr("treasury");
        LibTestVaultBeacon.setTreasury(address(diamond), treasuryRecipient);

        // Deploy VPFI token behind an ERC1967 proxy (UUPS).
        VPFIToken impl = new VPFIToken();
        bytes memory initData = abi.encodeCall(
            VPFIToken.initialize,
            (address(this), address(this), address(this))
        );
        ERC1967Proxy proxy = ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(impl), initData))));
        vpfiToken = VPFIToken(address(proxy));

        // Register VPFI on the diamond + mark this chain as canonical. Fund
        // the diamond's reserve so discount rebates / interaction rewards have
        // VPFI to draw from.
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true);
        VPFITokenFacet(address(diamond)).setVPFIToken(address(vpfiToken));
        vpfiToken.transfer(address(diamond), DIAMOND_VPFI_RESERVE + 1_000 ether);

        // Give `lender`/`borrower` some VPFI in their wallets for deposit
        // + discount tests.
        vpfiToken.transfer(lender, 5_000 ether);
        vpfiToken.transfer(borrower, 5_000 ether);

        // #229 — VPFIDiscountFacet is now cut by `SetupTest.setupHelper()`.
        // The prior local `new VPFIDiscountFacet()` + local diamondCut
        // here would double-cut the same selectors and revert. Dropped.

        // Configure the discount price anchor + ETH reference asset.
        weth = new ERC20Mock("Wrapped Ether", "WETH", 18);
        _facet().setVPFIDiscountRate(RATE_WEI_PER_VPFI);
        _facet().setVPFIDiscountETHPriceAsset(address(weth));

        // Mock the WETH oracle feed. SetupTest already mocks mockERC20 at
        // $1/8dec; we overlay a WETH feed at $2000/8dec.
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, address(weth)),
            abi.encode(ETH_USD_PRICE, uint8(8))
        );
    }

    // ─── Shorthand ───────────────────────────────────────────────────────────

    function _facet() internal view returns (VPFIDiscountFacet) {
        return VPFIDiscountFacet(address(diamond));
    }

    function _buyerVault(address user) internal returns (address) {
        return VaultFactoryFacet(address(diamond)).getOrCreateUserVault(user);
    }

    // ─── depositVPFIToVault ─────────────────────────────────────────────────

    /// @notice Codex #3387 r2 — a same-vault payout (the holder's claim of VPFI
    ///         already in their own vault) changes no tracked ledger, so the
    ///         holder's tier record sees no intermediate dip: the stake start,
    ///         the day's minimum and close and the tracked balance are all
    ///         unchanged, and only the depository credit (their free money)
    ///         rises.
    function test_sameVaultVpfiPayout_leavesTheTierRecordUntouched() public {
        uint256 amount = 100 ether;
        vm.startPrank(borrower);
        vpfiToken.approve(address(diamond), amount);
        _facet().depositVPFIToVault(amount);
        vm.stopPrank();
        vm.warp(block.timestamp + 2 days);

        // A scaffolded loan whose lender position `borrower` holds.
        uint256 loanId = 77_3387;
        LibVaipakam.Loan memory l;
        l.id = loanId;
        l.lender = borrower;
        l.lenderTokenId = 77_33871;
        l.borrowerTokenId = 77_33872;
        l.principalAsset = address(vpfiToken);
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        vm.prank(address(diamond));
        LibTestPositionNFT.core(address(diamond)).mint(borrower, l.lenderTokenId);

        (uint40 start0, uint16 day0, uint120 close0, uint120 min0) =
            TestMutatorFacet(address(diamond)).getStakeRollupStateRaw(borrower);
        uint256 tracked0 = VaultFactoryFacet(address(diamond)).getTrackedHolding(borrower, address(vpfiToken), 0);
        uint256 free0 = VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, address(vpfiToken), 0);

        // The holder payout of 40 VPFI from the holder's own vault.
        vm.recordLogs();
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        VaultOutflowFacet(address(diamond)).vaultOutflowArgs(
            borrower, uint8(VaultOutflowTypes.AssetKind.ERC20), address(vpfiToken), 0, 40 ether, address(0),
            uint8(VaultOutflowTypes.OutflowClass.PositionHolder), loanId, l.lenderTokenId, OutflowReason.CLAIM
        );
        LibTestGuard.release(address(diamond));

        (uint40 start1, uint16 day1, uint120 close1, uint120 min1) =
            TestMutatorFacet(address(diamond)).getStakeRollupStateRaw(borrower);
        assertEq(start1, start0, "the stake start is unchanged");
        assertEq(day1, day0, "no rollup ran");
        assertEq(close1, close0, "the day's close is unchanged");
        assertEq(min1, min0, "the day's minimum saw no dip");
        assertEq(
            VaultFactoryFacet(address(diamond)).getTrackedHolding(borrower, address(vpfiToken), 0), tracked0,
            "the tracked balance is unchanged"
        );
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, address(vpfiToken), 0) - free0,
            40 ether,
            "only the free-money credit moved"
        );
        assertEq(_vpfiDebits(vm.getRecordedLogs()), 0, "no VaultVpfiDebited: nothing left the vault (Codex #3387 r4)");
    }

    /// @notice The counterpart: a holder payout of VPFI into ANOTHER owner's
    ///         vault is a real outflow, so it still emits one VaultVpfiDebited
    ///         for the paying vault, for the amount.
    function test_crossVaultVpfiPayout_emitsTheRetentionDebit() public {
        uint256 amount = 100 ether;
        vm.startPrank(borrower);
        vpfiToken.approve(address(diamond), amount);
        _facet().depositVPFIToVault(amount);
        vm.stopPrank();

        uint256 loanId = 77_3388;
        LibVaipakam.Loan memory l;
        l.id = loanId;
        l.lender = borrower;
        l.lenderTokenId = 77_33881;
        l.borrowerTokenId = 77_33882;
        l.principalAsset = address(vpfiToken);
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        vm.prank(address(diamond));
        LibTestPositionNFT.core(address(diamond)).mint(lender, l.lenderTokenId); // another owner holds it

        vm.recordLogs();
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        VaultOutflowFacet(address(diamond)).vaultOutflowArgs(
            borrower, uint8(VaultOutflowTypes.AssetKind.ERC20), address(vpfiToken), 0, 40 ether, address(0),
            uint8(VaultOutflowTypes.OutflowClass.PositionHolder), loanId, l.lenderTokenId, OutflowReason.CLAIM
        );
        LibTestGuard.release(address(diamond));
        assertEq(_vpfiDebits(vm.getRecordedLogs()), 40 ether, "one retention debit, for what left the vault");
    }

    /// @dev Sum of the VaultVpfiDebited amounts in `logs`.
    function _vpfiDebits(Vm.Log[] memory logs) internal pure returns (uint256 total) {
        bytes32 topic = keccak256("VaultVpfiDebited(address,uint256,address)");
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length != 0 && logs[i].topics[0] == topic) {
                (uint256 amt,) = abi.decode(logs[i].data, (uint256, address));
                total += amt;
            }
        }
    }

    function testDepositVPFIToVaultHappyPath() public {
        uint256 amount = 100 ether;
        vm.prank(borrower);
        vpfiToken.approve(address(diamond), amount);

        vm.expectEmit(true, false, false, true, address(diamond));
        // Fresh borrower → post-deposit vault balance == amount.
        emit VPFIDepositedToVault(borrower, amount, /* newVaultBalance */ amount);

        vm.prank(borrower);
        _facet().depositVPFIToVault(amount);

        address vault = _buyerVault(borrower);
        assertEq(vpfiToken.balanceOf(vault), amount);
    }

    function testDepositVPFIToVaultRevertsOnZero() public {
        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.InvalidAmount.selector);
        _facet().depositVPFIToVault(0);
    }

    // ─── #800 — Tier-1 sanctions gate on the VPFI value-in / value-out paths ──
    //
    // SanctionsOracle.t.sol can't reach these (its diamond doesn't cut the
    // VPFIDiscountFacet selectors), so the VPFI deposit/withdraw Tier-1 gates
    // are pinned here, alongside the rest of the facet's fixture. Deposit is a
    // fresh value-IN path; withdraw routes vault VPFI back OUT to the caller —
    // both must revert `SanctionedAddress` for a flagged wallet.

    function test_depositVPFIToVault_RevertsWhenSanctioned() public {
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);

        vm.prank(borrower);
        vpfiToken.approve(address(diamond), 100 ether);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibVaipakam.SanctionedAddress.selector,
                borrower
            )
        );
        _facet().depositVPFIToVault(100 ether);
    }

    function test_withdrawVPFIFromVault_RevertsWhenSanctioned() public {
        // Deposit while clean, THEN flag — mirrors a wallet added to the SDN
        // list mid-position. The value-OUT withdraw must still be blocked.
        uint256 staked = 100 ether;
        vm.prank(borrower);
        vpfiToken.approve(address(diamond), staked);
        vm.prank(borrower);
        _facet().depositVPFIToVault(staked);

        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);

        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibVaipakam.SanctionedAddress.selector,
                borrower
            )
        );
        _facet().withdrawVPFIFromVault(staked);
    }

    // ─── RL-2 — VaultVpfiDebited observability event ─────────────────────────

    /// @notice RL-2 (VpfiRecyclingLoopClosureDesign §6): every tracked VPFI
    ///         debit through the single decrement chokepoint emits
    ///         {VaultVpfiDebited} so the off-chain reward-retention ledger
    ///         sees vault outflows. A wallet unstake is the canonical debit —
    ///         recipient is the unstaking user.
    function test_RL2_withdrawEmitsVaultVpfiDebited() public {
        uint256 staked = 100 ether;
        vm.prank(borrower);
        vpfiToken.approve(address(diamond), staked);
        vm.prank(borrower);
        _facet().depositVPFIToVault(staked);

        uint256 unstake = 40 ether;
        vm.expectEmit(true, false, false, true, address(diamond));
        emit VaultVpfiDebited(borrower, unstake, borrower);
        vm.prank(borrower);
        _facet().withdrawVPFIFromVault(unstake);
    }

    /// @notice The debit event is VPFI-only by design: a plain ERC-20 vault
    ///         deposit/withdraw of a non-VPFI token must NOT emit it (the
    ///         loop-closure ledger tracks the protocol token, not general
    ///         vault traffic).
    function test_RL2_nonVpfiWithdrawDoesNotEmit() public {
        // Route a non-VPFI ERC-20 through the same chokepoint via the
        // diamond-internal surface (prank as the diamond itself).
        uint256 amount = 25 ether;
        ERC20Mock(mockERC20).mint(borrower, amount);
        vm.prank(borrower);
        ERC20Mock(mockERC20).approve(address(diamond), amount);
        vm.prank(address(diamond));
        VaultFactoryFacet(address(diamond)).vaultDepositERC20(
            borrower, address(mockERC20), amount
        );

        vm.recordLogs();
        vm.prank(address(diamond));
        LibTestOutflow.withdrawERC20(address(diamond), borrower, address(mockERC20), borrower, amount);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 debitedTopic =
            keccak256("VaultVpfiDebited(address,uint256,address)");
        for (uint256 i = 0; i < logs.length; i++) {
            assertTrue(
                logs[i].topics[0] != debitedTopic,
                "non-VPFI withdraw must not emit VaultVpfiDebited"
            );
        }
    }

    // ─── #569 §6 F-1 — withdrawVPFIFromVault respects collateral lien ────────

    /// @notice F-1: VPFI staked into the vault that is ALSO pledged as
    ///         ERC-20 loan collateral (recorded in the encumbrance
    ///         aggregate) cannot be unstaked past the free balance.
    function test_F1_withdrawVPFIFromVault_refusesEncumberedPortion() public {
        uint256 staked = 100 ether;
        vm.prank(borrower);
        vpfiToken.approve(address(diamond), staked);
        vm.prank(borrower);
        _facet().depositVPFIToVault(staked);

        // Simulate 40 VPFI backing a live loan as collateral — the
        // encumbrance aggregate the withdraw guard / F-1 consult reads.
        uint256 encumbered = 40 ether;
        TestMutatorFacet(address(diamond)).setEncumberedRaw(
            borrower, address(vpfiToken), 0, encumbered
        );
        uint256 free = staked - encumbered; // 60

        // Unstaking more than the free balance is refused by the one
        // Withdraw's bound (payout rule 2026-11-19).
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibProtectedAccount.AmountExceedsFree.selector,
                free + 1 ether,
                free
            )
        );
        _facet().withdrawVPFIFromVault(free + 1 ether);

        // Unstaking exactly the free balance succeeds.
        vm.prank(borrower);
        _facet().withdrawVPFIFromVault(free);
        assertEq(
            vpfiToken.balanceOf(_buyerVault(borrower)),
            encumbered,
            "vault retains exactly the encumbered (pledged) VPFI"
        );
    }

    /// @notice F-1 boundary: with zero encumbrance the full staked
    ///         balance is freely unstakable (no behavioural change for
    ///         users with no VPFI-collateralized loan).
    function test_F1_withdrawVPFIFromVault_fullDrainWhenUnencumbered() public {
        uint256 staked = 50 ether;
        vm.prank(borrower);
        vpfiToken.approve(address(diamond), staked);
        vm.prank(borrower);
        _facet().depositVPFIToVault(staked);

        vm.prank(borrower);
        _facet().withdrawVPFIFromVault(staked);
        assertEq(vpfiToken.balanceOf(_buyerVault(borrower)), 0);
    }

    // ─── #569 D-2 — VPFI forbidden as an NFT-rental prepay asset ─────────────

    /// @notice D-2: creating an NFT-rental offer whose prepay asset is
    ///         the platform VPFI token is rejected at offer-create. The
    ///         gate fires before any asset pull, so no NFT funding is
    ///         needed to exercise it.
    /// @dev    The 33-field `CreateOfferParams` literal is built in the
    ///         `_vpfiRentalOfferParams` helper (its own stack frame) so
    ///         this already-large test file stays under viaIR's stack
    ///         ceiling (see #568).
    function test_D2_rentalOfferWithVpfiPrepay_reverts() public {
        LibVaipakam.CreateOfferParams memory p = _vpfiRentalOfferParams();
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.VpfiNotAllowedAsRentalPrepay.selector);
        OfferCreateFacet(address(diamond)).createOffer(p, type(uint64).max);
    }

    /// @dev NFT-rental lender offer whose prepay asset is VPFI (the
    ///      D-2 violation). Extracted to keep `test_D2_*`'s stack shallow.
    function _vpfiRentalOfferParams()
        private
        view
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: LibVaipakam.OfferType.Lender,
            lendingAsset: mockNft721,
            amount: 10,
            interestRateBps: 500,
            collateralAsset: address(0),
            collateralAmount: 0,
            durationDays: 30,
            assetType: LibVaipakam.AssetType.ERC721,
            tokenId: 1,
            quantity: 1,
            creatorRiskAndTermsConsent: true,
            prepayAsset: address(vpfiToken), // ← D-2 violation
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: true,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: 10,
            interestRateBpsMax: 500,
            collateralAmountMax: 0,
            periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
            expiresAt: 0,
            fillMode: LibVaipakam.FillMode.Partial,
            refinanceTargetLoanId: 0,
            useFullTermInterest: false,
            linkKind: 0,
            linkMarginBps: 0,
            rateFarFromAverageAcknowledged: false
        });
    }

    /// @dev Stakes `amount` VPFI for `who` through the platform's deposit, so
    ///      the vault's record counts it.
    function _stakeFor(address who, uint256 amount) internal {
        vpfiToken.transfer(who, amount);
        vm.startPrank(who);
        vpfiToken.approve(address(diamond), amount);
        _facet().depositVPFIToVault(amount);
        vm.stopPrank();
    }

    function testGetVPFIDiscountTier() public {
        _buyerVault(borrower);

        // Tier 0 — empty vault.
        (uint8 t0, uint256 bal0, uint256 bps0) = _facet().getVPFIDiscountTier(
            borrower
        );
        assertEq(t0, 0);
        assertEq(bal0, 0);
        assertEq(bps0, 0);

        // Tier 1: >= 100 and < 1,000 → 10%.
        _stakeFor(borrower, 500 ether);
        (uint8 t1, , uint256 bps1) = _facet().getVPFIDiscountTier(borrower);
        assertEq(t1, 1);
        assertEq(bps1, 1000);

        // Tier 2: >= 1,000 and < 5,000 → 15%. Bump to 2k.
        _stakeFor(borrower, 1_500 ether);
        (uint8 t2, , uint256 bps2) = _facet().getVPFIDiscountTier(borrower);
        assertEq(t2, 2);
        assertEq(bps2, 1500);

        // Tier 3 boundary: 20,000 inclusive. Currently at 2k → top up
        // to exactly 20,000.
        _stakeFor(borrower, 18_000 ether);
        (uint8 t3, uint256 bal3, uint256 bps3) = _facet().getVPFIDiscountTier(
            borrower
        );
        assertEq(bal3, 20_000 ether);
        assertEq(t3, 3, "20k inclusive is tier 3");
        assertEq(bps3, 2000);

        // Tier 4: strictly > 20,000. Add 1 wei.
        _stakeFor(borrower, 1);
        (uint8 t4, , uint256 bps4) = _facet().getVPFIDiscountTier(borrower);
        assertEq(t4, 4);
        assertEq(bps4, 2400);
    }

    /// @notice VLT-114, #4271 — VPFI sent to a vault outside a platform step
    ///         counts for nothing, so it never shows: not in the tier read,
    ///         not in the dashboard figure and not in the deposit or
    ///         withdrawal events. Each shows the smaller of the vault's record
    ///         and its holding.
    function testUntrackedVpfiIsNeverShown() public {
        address vault = _buyerVault(borrower);

        // Untracked only: the record is zero, so nothing shows.
        vpfiToken.transfer(vault, 50_000 ether);
        (uint8 t0, uint256 bal0, uint256 bps0) = _facet().getVPFIDiscountTier(borrower);
        assertEq(bal0, 0, "untracked VPFI is not shown");
        assertEq(t0, 0, "untracked VPFI raises no tier");
        assertEq(bps0, 0);
        assertEq(
            MetricsDashboardFacet(address(diamond)).getUserDashboardSnapshot(borrower).vaultVpfiBalance,
            0,
            "the dashboard figure leaves it out"
        );

        // A deposit shows only what the record counts, in the read and the event.
        vpfiToken.transfer(borrower, 500 ether);
        vm.startPrank(borrower);
        vpfiToken.approve(address(diamond), 500 ether);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit VPFIDiscountFacet.VPFIDepositedToVault(borrower, 500 ether, 500 ether);
        _facet().depositVPFIToVault(500 ether);
        vm.stopPrank();
        (uint8 t1, uint256 bal1, ) = _facet().getVPFIDiscountTier(borrower);
        assertEq(bal1, 500 ether, "the shown figure is the record");
        assertEq(t1, 1, "the tier follows the record, not the 50,500 held");
        assertEq(
            MetricsDashboardFacet(address(diamond)).getUserDashboardSnapshot(borrower).vaultVpfiBalance,
            500 ether
        );

        // A withdrawal's event shows the record left, not the holding.
        vm.expectEmit(true, false, false, true, address(diamond));
        emit VPFIDiscountFacet.VPFIWithdrawnFromVault(borrower, 200 ether, 300 ether);
        vm.prank(borrower);
        _facet().withdrawVPFIFromVault(200 ether);

        // Holding below the record: the smaller of the two shows.
        vm.mockCall(
            address(vpfiToken),
            abi.encodeWithSelector(IERC20.balanceOf.selector, vault),
            abi.encode(uint256(120 ether))
        );
        (, uint256 bal2, ) = _facet().getVPFIDiscountTier(borrower);
        assertEq(bal2, 120 ether, "a holding below the record shows the holding");
        vm.clearMockedCalls();
    }

    // ─── acceptOffer with platform-level consent: happy path ────────────────

    function testAcceptOfferAppliesHoldTierDiscountToLendingAssetLif() public {
        uint256 principal = 10_000 ether;
        uint256 offerId = _createLenderErc20Offer(principal);

        // HoldOnly hybrid (#1352, §F3): a consenting, tier-holding borrower on
        // a LIQUID lending asset pays the DISCOUNTED lending-asset LIF at
        // accept, and no VPFI leaves the borrower's vault (the peg-custody
        // VPFI path was removed in #1980).
        address borrowerVault = _buyerVault(borrower);
        address lenderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(lender);
        // Stake borrower to tier 1 via the sanctioned `depositVPFIToVault`
        // path so the ring-buffer accumulator is populated and the hold-tier
        // discount is live.
        vpfiToken.transfer(borrower, 500 ether);
        vm.startPrank(borrower);
        vpfiToken.approve(address(diamond), 500 ether);
        _facet().depositVPFIToVault(500 ether); // tier 1
        vm.stopPrank();
        // Clear min-history gate so the effective tier releases.
        vm.warp(block.timestamp + 4 days);

        // Borrower opts in to the platform-level VPFI-discount consent.
        vm.prank(borrower);
        _facet().setVPFIDiscountConsent(true);

        // Compute the expected charge from the same inputs the shared helper
        // (`LibVPFIDiscount.holdOnlyBorrowerLif`) uses: base LIF = principal ×
        // LIF bps, discounted by the borrower's hold-tier bps (liquid asset),
        // then the 99/1 treasury/matcher split.
        (, , uint256 dBorrower) = _facet().getVPFIDiscountTier(borrower);
        assertEq(dBorrower, 1000, "tier 1 hold discount = 10%");
        uint256 baseLif = (principal * LibVaipakam.LOAN_INITIATION_FEE_BPS) /
            10_000;
        uint256 discountedLif = (baseLif * (10_000 - dBorrower)) / 10_000;
        // #3649 stage 3 — the matcher's share is sized above the treasury
        // floor (0.1% of the principal, rounded up).
        uint256 floorLif = (principal * LibVaipakam.FEE_FLOOR_INITIATION_BPS_DEFAULT + 9_999) / 10_000;
        uint256 matcherCut = ((discountedLif > floorLif ? discountedLif - floorLif : 0) *
            LibVaipakam.LIF_MATCHER_FEE_BPS) / 10_000;
        uint256 expectedTreasuryLif = discountedLif - matcherCut;

        uint256 treasuryVpfiBefore = vpfiToken.balanceOf(treasuryRecipient);
        uint256 treasuryErc20Before = IERC20(mockERC20).balanceOf(
            treasuryRecipient
        );
        uint256 vaultVpfiBefore = vpfiToken.balanceOf(borrowerVault);
        uint256 lenderVaultBalBefore = IERC20(mockERC20).balanceOf(
            lenderVault
        );
        uint256 diamondVpfiBefore = vpfiToken.balanceOf(address(diamond));

        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);

        // Lender vault is drained by exactly the full principal — the LIF is a
        // borrower cash haircut sourced from the lender's funded principal
        // (treasury cut + matcher cut + net-to-borrower == principal).
        assertEq(
            lenderVaultBalBefore -
                IERC20(mockERC20).balanceOf(lenderVault),
            principal,
            "lender vault debited by principal (fee sourced from principal)"
        );
        // HoldOnly retirement: the treasury GETS the discounted lending-asset
        // LIF (99% after the 1% matcher kickback) — NOT zero, and NOT in VPFI.
        assertEq(
            IERC20(mockERC20).balanceOf(treasuryRecipient) - treasuryErc20Before,
            expectedTreasuryLif,
            "treasury credited 99% of the discounted lending-asset LIF"
        );
        // No VPFI leaves the borrower vault, none enters the Diamond, none
        // reaches treasury.
        assertEq(
            vpfiToken.balanceOf(borrowerVault),
            vaultVpfiBefore,
            "borrower vault VPFI untouched (no custody taken)"
        );
        assertEq(
            vpfiToken.balanceOf(address(diamond)),
            diamondVpfiBefore,
            "Diamond takes no VPFI on the HoldOnly path"
        );
        assertEq(
            vpfiToken.balanceOf(treasuryRecipient),
            treasuryVpfiBefore,
            "no VPFI to treasury"
        );
        assertGt(loanId, 0, "loan created");
    }

    // ─── acceptOffer overload: silent fallback branches ──────────────────────

    function testAcceptOfferFallsBackWhenBorrowerHasInsufficientVPFI() public {
        uint256 principal = 10_000 ether;
        uint256 offerId = _createLenderErc20Offer(principal);

        // Borrower opts in to platform consent but holds ZERO VPFI in
        // vault — tier 0, so the full lending-asset LIF is charged.
        vm.prank(borrower);
        _facet().setVPFIDiscountConsent(true);

        uint256 treasuryErc20Before = IERC20(mockERC20).balanceOf(
            treasuryRecipient
        );
        uint256 treasuryVpfiBefore = vpfiToken.balanceOf(treasuryRecipient);

        _signAndAcceptOffer(borrower, borrowerPk, offerId);

        // Fee = 0.2% of principal (rev-8 freeze, #1352) flows into treasury
        // in the lending asset, MINUS the 1% Range Orders Phase 1 matcher
        // kickback that goes to msg.sender (the borrower in this test).
        uint256 expectedFee = (principal * 20) / 10_000;
        uint256 expectedMatcherCut = ((expectedFee - (principal * LibVaipakam.FEE_FLOOR_INITIATION_BPS_DEFAULT + 9_999) / 10_000)
            * LibVaipakam.LIF_MATCHER_FEE_BPS) / 10_000; // #3649 stage 3: above the floor
        uint256 expectedTreasuryCut = expectedFee - expectedMatcherCut;
        assertEq(
            IERC20(mockERC20).balanceOf(treasuryRecipient) - treasuryErc20Before,
            expectedTreasuryCut,
            "treasury credited the LIF less the matcher's share"
        );
        // #3649 stage 3 — the treasury keeps the floor (0.1% of the
        // principal); the rest of what it received is the reserve's part,
        // counted as held by the treasury until a reserve is named.
        assertEq(
            TreasuryFeeFacet(address(diamond)).getReservePartHeldByTreasury(mockERC20),
            expectedTreasuryCut - (principal * LibVaipakam.FEE_FLOOR_INITIATION_BPS_DEFAULT + 9_999) / 10_000,
            "the reserve's part of the initiation fee is counted"
        );
        // No VPFI moved when fallback fires.
        assertEq(
            vpfiToken.balanceOf(treasuryRecipient),
            treasuryVpfiBefore,
            "no VPFI deducted on fallback"
        );
    }

    function testAcceptOfferFallsBackWhenLendingAssetIlliquid() public {
        // Switch the lending asset's mocked liquidity to Illiquid; the
        // discount path bails silently and normal flow runs.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.checkLiquidity.selector,
                mockERC20
            ),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );
        // Collateral flag also needs consent; we already pass true below.

        uint256 principal = 10_000 ether;
        uint256 offerId = _createLenderErc20Offer(principal);

        address borrowerVault = _buyerVault(borrower);
        vpfiToken.transfer(borrowerVault, 5_000 ether);
        vm.prank(address(diamond));
        VaultFactoryFacet(address(diamond)).recordVaultDepositERC20(borrower, address(vpfiToken), 5_000 ether); // plenty

        // Borrower opts in; discount still skipped because asset is illiquid.
        vm.prank(borrower);
        _facet().setVPFIDiscountConsent(true);

        uint256 treasuryVpfiBefore = vpfiToken.balanceOf(treasuryRecipient);

        _signAndAcceptOffer(borrower, borrowerPk, offerId);

        // No VPFI moved — discount path skipped entirely.
        assertEq(
            vpfiToken.balanceOf(treasuryRecipient),
            treasuryVpfiBefore,
            "treasury VPFI unchanged"
        );
    }

    // ─── emitYieldFeeDiscountApplied access control ──────────────────────────

    function testEmitYieldFeeDiscountAppliedRevertsWhenCalledDirectly() public {
        vm.prank(address(0xBEEF));
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        _facet().emitYieldFeeDiscountApplied(
            1,
            address(this),
            mockERC20,
            1 ether
        );
    }

    // ─── Lender Yield Fee Discount (Tokenomics §6) ───────────────────────────

    /// @notice Happy path: lender has consent + funded vault → on full
    ///         repayment the 1% treasury cut is paid in VPFI from the
    ///         lender's vault, and the lender keeps 100% of interest in
    ///         the lending asset.
    function testRepayAppliesLenderYieldFeeDiscount() public {
        uint256 principal = 10_000 ether;

        // Lender funds vault via the sanctioned deposit path BEFORE the
        // offer is accepted — this is the only path that wires the lender
        // into `rollupUserDiscount`, which stamps their current tier so
        // it applies for the full loan window. Raw `transfer(vault, …)`
        // bypasses the rollup entirely and (correctly) yields a zero
        // time-weighted average at settlement.
        vpfiToken.transfer(lender, 5_000 ether);
        vm.startPrank(lender);
        vpfiToken.approve(address(diamond), 5_000 ether);
        _facet().depositVPFIToVault(5_000 ether);
        _facet().setVPFIDiscountConsent(true);
        vm.stopPrank();
        // T-087 Sub 1.B — elapse the min-history gate so the lender's
        // EFFECTIVE_TIER releases before the loan opens.
        vm.warp(block.timestamp + 4 days);

        uint256 offerId = _createLenderErc20Offer(principal);

        // Borrower accepts normally (no borrower discount).
        _approveAndAcceptForLoan(offerId, principal);
        uint256 loanId = 1;

        address lenderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(lender);

        // Advance past the full loan duration so interest fully accrues.
        vm.warp(block.timestamp + 30 days);

        // Borrower pre-approves the repay amount (principal + interest).
        // interestRateBps = 500 (5%), duration 30d → interest ≈ principal
        // * 500 * 30 / (365 * 10000) ≈ 0.4% of principal. Approve the
        // full principal + a generous interest pad.
        uint256 approvalPad = principal + (principal / 10);
        ERC20Mock(mockERC20).mint(borrower, approvalPad);
        vm.prank(borrower);
        IERC20(mockERC20).approve(address(diamond), approvalPad);

        uint256 treasuryERC20Before = IERC20(mockERC20).balanceOf(
            treasuryRecipient
        );
        uint256 treasuryVpfiBefore = vpfiToken.balanceOf(treasuryRecipient);
        uint256 lenderVaultBefore = IERC20(mockERC20).balanceOf(lenderVault);
        uint256 lenderVpfiBefore = vpfiToken.balanceOf(lenderVault);

        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        // Treasury did NOT receive any lending-asset yield-fee cut.
        assertEq(
            IERC20(mockERC20).balanceOf(treasuryRecipient),
            treasuryERC20Before,
            "treasury ERC20 untouched on lender discount path"
        );
        // Treasury DID receive VPFI (exact amount matches vault debit).
        uint256 treasuryVpfiDelta = vpfiToken.balanceOf(treasuryRecipient) -
            treasuryVpfiBefore;
        uint256 lenderVpfiDelta = lenderVpfiBefore -
            vpfiToken.balanceOf(lenderVault);
        assertGt(treasuryVpfiDelta, 0, "treasury got VPFI");
        assertEq(
            treasuryVpfiDelta,
            lenderVpfiDelta,
            "VPFI conserved: lender vault delta == treasury delta"
        );
        // Lender vault received principal + full interest (no haircut).
        uint256 lenderVaultDelta = IERC20(mockERC20).balanceOf(lenderVault) -
            lenderVaultBefore;
        assertGe(
            lenderVaultDelta,
            principal,
            "lender vault at least principal"
        );
    }

    /// @notice #1352 (Codex P2) — the lender yield-fee discount is clamped at
    ///         the uniform 50% ceiling (`MAX_FEE_DISCOUNT_BPS`), even when
    ///         governance configures a tier discount above it (the setter
    ///         permits up to `MAX_DISCOUNT_BPS = 9000`). Differential proof
    ///         over the direct-reduction path (peg unset, so both loans take
    ///         the SAME settlement branch): two identical loans by the same
    ///         tier-4 lender — one with the tier-4 discount set to exactly 50%,
    ///         one set to 90% — must leave the SAME lending-asset yield fee in
    ///         the treasury. Without the clamp the 90% loan would let the
    ///         treasury collect only 10% (a 90% reduction) vs. 50%, so equality
    ///         ⇒ the 90% tier was clamped to 50%. The full yield fee is
    ///         identical across the two loans (same principal / rate / duration).
    function testLenderYieldFeeDiscountClampedAtFiftyPercent() public {
        uint256 principal = 10_000 ether;

        // Stake the lender above the tier-4 threshold (20,000e18) so both loans
        // resolve at tier 4, and consent so the discount path engages.
        vpfiToken.transfer(lender, 30_000 ether);
        vm.startPrank(lender);
        vpfiToken.approve(address(diamond), 30_000 ether);
        _facet().depositVPFIToVault(25_000 ether); // tier 4 (> 20,000e18)
        _facet().setVPFIDiscountConsent(true);
        vm.stopPrank();
        vm.warp(block.timestamp + 4 days); // clear min-history gate

        // Force the DIRECT-REDUCTION branch (E-1 #1203): with the VPFI price
        // peg unset, `tryApplyYieldFee` fails and settlement reduces the
        // lending-asset treasury cut by the (clamped) tier bps. This keeps both
        // loans on one path, so the treasury delta is a clean, monotonic proxy
        // for the applied discount.
        _facet().setVPFIDiscountRate(0);

        // ── Loan A: tier-4 discount = exactly 50% (the clamp boundary) ──
        ConfigFacet(address(diamond)).setVpfiTierDiscountBps(1000, 1500, 2000, 5000);
        uint256 treasuryFeeA = _openRepayAndMeasureTreasuryYieldFee(principal, 1);

        // ── Loan B: tier-4 discount = 90% (above the clamp) ──
        ConfigFacet(address(diamond)).setVpfiTierDiscountBps(1000, 1500, 2000, 9000);
        uint256 treasuryFeeB = _openRepayAndMeasureTreasuryYieldFee(principal, 2);

        assertGt(treasuryFeeA, 0, "clamp test: treasury collected the un-discounted half");
        assertEq(
            treasuryFeeB,
            treasuryFeeA,
            "90% tier clamps to the same 50% yield-fee discount as the 50% tier"
        );
    }

    /// @dev Opens a fresh lender-funded loan, advances a full 30-day term,
    ///      repays it, and returns the lending-asset yield fee the treasury
    ///      actually collected at settlement. Used by the yield-fee clamp
    ///      differential above. `expectedLoanId` is the sequential id.
    function _openRepayAndMeasureTreasuryYieldFee(
        uint256 principal,
        uint256 expectedLoanId
    ) internal returns (uint256 treasuryFee) {
        uint256 offerId = _createLenderErc20Offer(principal);
        _approveAndAcceptForLoan(offerId, principal);

        // Warp to THIS loan's due, read from storage. Deriving the target from
        // an SLOAD (`loan.startTime`) rather than `block.timestamp + 30 days`
        // is deliberate: this helper runs twice, and viaIR folds a
        // `block.timestamp`-derived warp target (even via a local) back to a
        // single cached `TIMESTAMP`, so the second warp lands at
        // now + 30 days instead of open + 30 days — overshooting the grace
        // period. The per-loan due is full-interest and exactly at maturity.
        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(
            expectedLoanId
        );
        vm.warp(ln.startTime + ln.durationDays * 1 days); // due; full interest, within grace

        uint256 approvalPad = principal + (principal / 10);
        ERC20Mock(mockERC20).mint(borrower, approvalPad);
        vm.prank(borrower);
        IERC20(mockERC20).approve(address(diamond), approvalPad);

        uint256 treasuryErc20Before = IERC20(mockERC20).balanceOf(treasuryRecipient);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(expectedLoanId);

        treasuryFee = IERC20(mockERC20).balanceOf(treasuryRecipient) - treasuryErc20Before;
    }

    /// @notice Fallback: lender has consent but ZERO VPFI in vault → the
    ///         normal 1% split fires. Treasury receives the ERC-20 cut and
    ///         the lender vault receives principal + 99% of interest.
    function testRepayFallsBackWhenLenderHasNoVPFI() public {
        uint256 principal = 10_000 ether;
        uint256 offerId = _createLenderErc20Offer(principal);

        _approveAndAcceptForLoan(offerId, principal);
        uint256 loanId = 1;

        // Lender opts in, but holds ZERO VPFI in vault.
        vm.prank(lender);
        _facet().setVPFIDiscountConsent(true);

        vm.warp(block.timestamp + 30 days);
        uint256 approvalPad = principal + (principal / 10);
        ERC20Mock(mockERC20).mint(borrower, approvalPad);
        vm.prank(borrower);
        IERC20(mockERC20).approve(address(diamond), approvalPad);

        uint256 treasuryERC20Before = IERC20(mockERC20).balanceOf(
            treasuryRecipient
        );

        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        // Fallback fired → treasury received the lending-asset cut.
        assertGt(
            IERC20(mockERC20).balanceOf(treasuryRecipient) - treasuryERC20Before,
            0,
            "treasury ERC20 credited on fallback"
        );
    }

    // ─── E-1 (#1203) — direct-reduction delivery when no VPFI price source ────

    /// @notice Full loan setup with a consenting, tiered lender BUT no VPFI
    ///         price source configured: the hold-tier discount is delivered as
    ///         a direct reduction of the lending-asset treasury fee — treasury
    ///         gets `fullFee × (1 − effBps)`, the lender keeps the difference,
    ///         and NO VPFI moves.
    function testRepayDirectReductionWhenNoPriceSource() public {
        // Unset the price source seeded in setUp → direct-reduction regime.
        _facet().setVPFIDiscountRate(0);

        uint256 principal = 10_000 ether;

        // Lender funds vault via the sanctioned deposit (wires the rollup) +
        // consents, then elapses the min-history gate so the tier releases.
        vpfiToken.transfer(lender, 5_000 ether);
        vm.startPrank(lender);
        vpfiToken.approve(address(diamond), 5_000 ether);
        _facet().depositVPFIToVault(5_000 ether);
        _facet().setVPFIDiscountConsent(true);
        vm.stopPrank();
        vm.warp(block.timestamp + 4 days);

        uint256 offerId = _createLenderErc20Offer(principal);
        _approveAndAcceptForLoan(offerId, principal);
        uint256 loanId = 1;

        // The lender holds 5,000 VPFI steadily from before the loan through
        // settlement (no VPFI moves on the direct path), past the min-history
        // gate, so the effective settlement discount equals the raw tier bps.
        (, , uint256 effBps) = _facet().getVPFIDiscountTier(lender);
        assertGt(effBps, 0, "lender should hold a non-zero tier");

        address lenderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(lender);

        vm.warp(block.timestamp + 30 days);
        uint256 approvalPad = principal + (principal / 10);
        ERC20Mock(mockERC20).mint(borrower, approvalPad);
        vm.prank(borrower);
        IERC20(mockERC20).approve(address(diamond), approvalPad);

        uint256 treasuryErc20Before = IERC20(mockERC20).balanceOf(treasuryRecipient);
        uint256 treasuryVpfiBefore = vpfiToken.balanceOf(treasuryRecipient);
        uint256 lenderVpfiBefore = vpfiToken.balanceOf(lenderVault);
        uint256 borrowerBefore = IERC20(mockERC20).balanceOf(borrower);

        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        // Fee base = interest (+ any late fee) = what the borrower paid over
        // principal; the discount is a treasury→lender reallocation, so the
        // borrower's total is unchanged by it.
        uint256 feeBase = (borrowerBefore -
            IERC20(mockERC20).balanceOf(borrower)) - principal;
        uint256 fullFee = (feeBase * 1000) / 10000; // TREASURY_FEE_BPS = 1000 (#3649)
        // Mirror the contract's rounding EXACTLY: it computes the reduction as
        // `floor(fullFee × effBps / 10000)` then subtracts it, rather than
        // `floor(fullFee × (10000 − effBps) / 10000)` (which can differ by 1 wei).
        uint256 reduction = (fullFee * effBps) / 10000;
        uint256 expectedTreasury = fullFee - reduction;

        // Treasury received the REDUCED lending-asset fee (exact).
        assertEq(
            IERC20(mockERC20).balanceOf(treasuryRecipient) - treasuryErc20Before,
            expectedTreasury,
            "treasury got the tier-reduced lending-asset fee"
        );
        // And strictly less than the undiscounted fee, but non-zero.
        assertLt(expectedTreasury, fullFee, "fee is reduced");
        assertGt(expectedTreasury, 0, "fee not fully waived (partial reduction)");
        // NO VPFI moved on either side — this is a fee schedule, not a payment.
        assertEq(
            vpfiToken.balanceOf(treasuryRecipient),
            treasuryVpfiBefore,
            "no VPFI to treasury"
        );
        assertEq(
            vpfiToken.balanceOf(lenderVault),
            lenderVpfiBefore,
            "no VPFI debited from lender vault"
        );
    }

    /// @notice No price source + lender has NOT consented → the full
    ///         lending-asset treasury fee is charged (direct-reduction inert).
    function testRepayFullFeeWhenConsentOffNoPriceSource() public {
        _facet().setVPFIDiscountRate(0);

        uint256 principal = 10_000 ether;
        // Lender holds a tier but never consents.
        vpfiToken.transfer(lender, 5_000 ether);
        vm.startPrank(lender);
        vpfiToken.approve(address(diamond), 5_000 ether);
        _facet().depositVPFIToVault(5_000 ether);
        vm.stopPrank();
        vm.warp(block.timestamp + 4 days);

        uint256 offerId = _createLenderErc20Offer(principal);
        _approveAndAcceptForLoan(offerId, principal);
        uint256 loanId = 1;

        vm.warp(block.timestamp + 30 days);
        uint256 approvalPad = principal + (principal / 10);
        ERC20Mock(mockERC20).mint(borrower, approvalPad);
        vm.prank(borrower);
        IERC20(mockERC20).approve(address(diamond), approvalPad);

        uint256 treasuryErc20Before = IERC20(mockERC20).balanceOf(treasuryRecipient);
        uint256 borrowerBefore = IERC20(mockERC20).balanceOf(borrower);

        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        uint256 feeBase = (borrowerBefore -
            IERC20(mockERC20).balanceOf(borrower)) - principal;
        uint256 fullFee = (feeBase * 1000) / 10000; // TREASURY_FEE_BPS = 1000 (#3649)
        assertEq(
            IERC20(mockERC20).balanceOf(treasuryRecipient) - treasuryErc20Before,
            fullFee,
            "full fee charged when consent off"
        );
    }

    /// @notice No price source + consent but ZERO vaulted VPFI (tier 0) → the
    ///         full fee is charged (direct-reduction returns 0 on tier 0).
    function testRepayFullFeeWhenTierZeroNoPriceSource() public {
        _facet().setVPFIDiscountRate(0);

        uint256 principal = 10_000 ether;
        uint256 offerId = _createLenderErc20Offer(principal);
        _approveAndAcceptForLoan(offerId, principal);
        uint256 loanId = 1;

        // Consent but no VPFI in vault → tier 0 → no discount.
        vm.prank(lender);
        _facet().setVPFIDiscountConsent(true);

        vm.warp(block.timestamp + 30 days);
        uint256 approvalPad = principal + (principal / 10);
        ERC20Mock(mockERC20).mint(borrower, approvalPad);
        vm.prank(borrower);
        IERC20(mockERC20).approve(address(diamond), approvalPad);

        uint256 treasuryErc20Before = IERC20(mockERC20).balanceOf(treasuryRecipient);
        uint256 borrowerBefore = IERC20(mockERC20).balanceOf(borrower);

        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        uint256 feeBase = (borrowerBefore -
            IERC20(mockERC20).balanceOf(borrower)) - principal;
        uint256 fullFee = (feeBase * 1000) / 10000; // TREASURY_FEE_BPS = 1000 (#3649)
        assertEq(
            IERC20(mockERC20).balanceOf(treasuryRecipient) - treasuryErc20Before,
            fullFee,
            "full fee charged when tier 0"
        );
    }

    /// @notice Helper: borrower accepts a lender ERC-20 offer and the loan
    ///         lands in `Active` status. No VPFI-discount consent is set.
    function _approveAndAcceptForLoan(
        uint256 offerId,
        uint256 principal
    ) internal {
        // Borrower needs to post collateral equal to principal.
        // #998 S15 floor: the offer requires 2x principal collateral now.
        ERC20Mock(mockCollateralERC20).mint(borrower, principal * 2);
        vm.prank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), principal * 2);

        _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────────

    // ─── Collateral sale (#2876) ─────────────────────────────────────────────

    /// @notice #3629 — the sale's remainder is never paid to a wallet: it is
    ///         held on the loan's surplus row, and `claimAsBorrower` pays it
    ///         into the borrower-position holder's vault.
    function testPrepaySaleHoldsTheRemainderForTheBorrowerClaim() public {
        uint256 loanId = _openSaleLoan();
        address executor = _setSaleExecutor();
        uint256 walletBefore = IERC20(mockERC20).balanceOf(borrower);

        vm.recordLogs();
        _finalizeSale(loanId, executor, 5 ether);
        _assertRemainderEvent(loanId, borrower, 5 ether);
        assertEq(IERC20(mockERC20).balanceOf(borrower), walletBefore, "no wallet payment");
        assertEq(_status(loanId), uint256(LibVaipakam.LoanStatus.Repaid), "the sale closed the loan");

        uint256 ownedBefore = _owned(borrower, mockERC20);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        assertEq(IERC20(mockERC20).balanceOf(borrower), walletBefore, "the claim pays the vault, not the wallet");
        assertEq(
            _owned(borrower, mockERC20) - ownedBefore,
            5 ether,
            "the claim paid the held remainder"
        );
    }

    /// @notice #2876 — a flagged LENDER-position holder cannot stop the
    ///         borrower's sale. The lender's leg lands in the stored lender's
    ///         vault behind the claim, frozen there until the holder is clear,
    ///         exactly as after a repayment; the borrower is paid.
    function testPrepaySaleCompletesWhenTheLenderHolderIsFlagged() public {
        uint256 loanId = _openSaleLoan();
        address executor = _setSaleExecutor();
        IVaipakamPrepayContext.PrepayContext memory pctx =
            IVaipakamPrepayContext(address(diamond)).getPrepayContext(loanId, block.timestamp);
        uint256 lenderWalletBefore = IERC20(mockERC20).balanceOf(lender);
        uint256 borrowerWalletBefore = IERC20(mockERC20).balanceOf(borrower);

        MockSanctionsList oracle = new MockSanctionsList();
        oracle.setFlagged(lender, true);
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(oracle));

        vm.recordLogs();
        _finalizeSale(loanId, executor, 5 ether);
        _assertRemainderEvent(loanId, borrower, 5 ether);
        assertEq(_status(loanId), uint256(LibVaipakam.LoanStatus.Repaid), "the sale closed the loan");
        assertEq(IERC20(mockERC20).balanceOf(lender), lenderWalletBefore, "nothing paid to a flagged wallet");
        assertEq(IERC20(mockERC20).balanceOf(borrower), borrowerWalletBefore, "the remainder waits for the claim");
        (address asset, uint256 owed, bool claimed) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertEq(asset, mockERC20, "the lender's claim is in the lending asset");
        assertEq(owed, pctx.lenderLeg, "the lender's leg waits for the claim");
        assertFalse(claimed, "unclaimed");

        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender));
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    /// @notice #2876 — the remainder follows the CURRENT borrower-position
    ///         holder: a clean holder is paid even when the original
    ///         borrower was flagged after the position changed hands.
    function testPrepaySalePaysACleanHolderWhenTheOriginalBorrowerIsFlagged() public {
        uint256 loanId = _openSaleLoan();
        address holder = makeAddr("cleanBorrowerHolder");
        uint256 borrowerTokenId = LoanFacet(address(diamond)).getLoanDetails(loanId).borrowerTokenId;
        LibTestPositionNFT.waitOutCooldown(address(diamond), borrowerTokenId);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).transferFrom(borrower, holder, borrowerTokenId);

        MockSanctionsList oracle = new MockSanctionsList();
        oracle.setFlagged(borrower, true);
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(oracle));
        address executor = _setSaleExecutor();

        vm.recordLogs();
        _finalizeSale(loanId, executor, 5 ether);
        _assertRemainderEvent(loanId, holder, 5 ether);
        uint256 ownedBefore = _owned(holder, mockERC20);
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        assertEq(_owned(holder, mockERC20) - ownedBefore, 5 ether, "the clean holder claimed the remainder");
        assertEq(_status(loanId), uint256(LibVaipakam.LoanStatus.Repaid), "the sale closed the loan");
    }

    function _setSaleExecutor() internal returns (address executor) {
        executor = address(0xE9EC);
        LibTestListingExecutor.bindTo(executor, address(diamond));
        vm.prank(owner);
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(executor);
    }

    function _status(uint256 loanId) internal view returns (uint256) {
        return uint256(LoanFacet(address(diamond)).getLoanDetails(loanId).status);
    }

    /// @dev #2876 — a sale is the borrower's own dealing in their collateral,
    ///      so a flagged CURRENT borrower-position holder cannot sell
    ///      (fail-closed, as the listing executor refuses the fill). The loan
    ///      stays Active, so the lender keeps every repayment and default
    ///      right: the refusal stops only the flagged side's own action.
    function testPrepaySaleRefusedWhenTheBorrowerHolderIsFlagged() public {
        uint256 loanId = _openSaleLoan();
        _buyerVault(borrower);

        MockSanctionsList oracle = new MockSanctionsList();
        oracle.setFlagged(borrower, true);
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(oracle));

        address executor = address(0xE9EC);
        LibTestListingExecutor.bindTo(executor, address(diamond));
        vm.prank(owner);
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(executor);

        uint256 proceeds = _saleFloor(loanId) + 5 ether;
        ERC20Mock(mockERC20).mint(address(diamond), proceeds);
        vm.prank(executor);
        vm.expectRevert(
            abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, borrower)
        );
        PrepayListingFacet(address(diamond)).executorFinalizePrepaySale(loanId, proceeds);
        assertEq(_status(loanId), uint256(LibVaipakam.LoanStatus.Active), "the loan stays open");
    }

    /// @dev The shared fixture of the collateral-sale tests: a
    ///      10,000-ether loan with 30 days elapsed.
    function _openSaleLoan() internal returns (uint256 loanId) {
        uint256 principal = 10_000 ether;
        uint256 offerId = _createLenderErc20Offer(principal);
        ERC20Mock(mockCollateralERC20).mint(borrower, principal * 2);
        vm.prank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), principal * 2);
        loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
        vm.warp(block.timestamp + 30 days);
    }

    /// @dev #2876 / #3629 — the sale's split event named `holder` as owed
    ///      `amount`, which is always held for their claim.
    function _assertRemainderEvent(
        uint256 loanId,
        address holder,
        uint256 amount
    ) internal {
        bytes32 topic = keccak256(
            "CollateralSaleProceedsSplit(uint256,uint96,address,uint256,address,uint256,uint256,uint256,address,uint256)"
        );
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics.length == 3 && logs[i].topics[0] == topic) {
                assertEq(uint256(logs[i].topics[1]), loanId, "split names the loan");
                (, , , , , , address paidHolder, uint256 paid) = abi.decode(
                    logs[i].data,
                    (address, uint256, address, uint256, uint256, uint256, address, uint256)
                );
                assertEq(paidHolder, holder, "split names the holder");
                assertEq(paid, amount, "split names the remainder");
                return;
            }
        }
        revert("no CollateralSaleProceedsSplit");
    }

    /// @dev #2876 — what a sale at this block must pay the Diamond at least:
    ///      the lender's due plus the treasury's share.
    function _saleFloor(uint256 loanId) internal view returns (uint256) {
        IVaipakamPrepayContext.PrepayContext memory pctx =
            IVaipakamPrepayContext(address(diamond)).getPrepayContext(loanId, block.timestamp);
        return pctx.lenderLeg + pctx.treasuryLeg;
    }

    /// @dev #2876 — a loan-keyed sale fill as the executor reports it: the
    ///      buyer's proceeds (the floor plus `extra`) have reached the
    ///      Diamond, and the executor hands that figure over for the split.
    function _finalizeSale(uint256 loanId, address executor, uint256 extra)
        internal
        returns (uint256 proceeds)
    {
        proceeds = _saleFloor(loanId) + extra;
        ERC20Mock(mockERC20).mint(address(diamond), proceeds);
        _openSaleRoute(loanId);
        vm.prank(executor);
        PrepayListingFacet(address(diamond)).executorFinalizePrepaySale(loanId, proceeds);
    }

    function _createLenderErc20Offer(uint256 amount) internal returns (uint256) {
        // Lender funds the offer with `amount` of mockERC20; collateral is
        // the same asset to keep test wiring minimal.
        ERC20Mock(mockERC20).mint(lender, amount);
        vm.prank(lender);
        return
            OfferCreateFacet(address(diamond)).createOffer(
                LibVaipakam.CreateOfferParams({
                    integrator: address(0),
                    lifecycleFlex: 0,
                    offerType: LibVaipakam.OfferType.Lender,
                    lendingAsset: mockERC20,
                    amount: amount,
                    interestRateBps: 500,
                    collateralAsset: mockCollateralERC20,
                    // #998 S15 floor: collateral >= ~1.765x lending on liquid
                    // ERC-20 both-legs offers. 2x clears it (was 1x amount).
                    collateralAmount: amount * 2,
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
                    amountMax: amount,
                    interestRateBpsMax: 500,
                    collateralAmountMax: amount * 2,
                    periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                    expiresAt: 0,
                    fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: false,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false
                }),
                type(uint64).max
            );
    }

    // --- #1354 (M2 PR-6) --- settlement sweep honors the lender Full stamp ----
    //
    // Formula section F2: at every lender-yield settlement the treasury cut is
    // discounted by d = min(d_hold + d_tariff, 5000), where d_hold is the
    // consent-gated hold-tier discount and d_tariff = (lenderMode == Full) ?
    // 1000 : 0. These tests drive the peg-unset DIRECT-REDUCTION path (the
    // Phase-1 delivery mode), where the treasury delta at repay is a clean,
    // exact proxy for the applied d. Each test first measures the undiscounted
    // baseFee from a reference loan (consent off, no stamp) and asserts the
    // treated loan collects baseFee - baseFee*d/BPS -- the exact integer order
    // directReductionYieldFee uses.

    uint256 private constant _SWEEP_PRINCIPAL = 10_000 ether;

    /// @dev Expected discounted treasury fee, matching the contract integer
    ///      order: reduction = full*d/BPS; fee = full - reduction.
    function _discountedFee(uint256 baseFee, uint256 d) internal pure returns (uint256) {
        return baseFee - (baseFee * d) / LibVaipakam.BASIS_POINTS;
    }

    /// @dev Open a fresh lender-funded loan, optionally stamp the
    ///      FeeEntitlement modes the #1347 charger would write, run the full
    ///      30-day term, repay, and return the lending-asset yield fee the
    ///      treasury actually collected. Deriving the warp target from the
    ///      loan's own startTime (an SLOAD) keeps the second call landing at
    ///      open + 30 days under viaIR TIMESTAMP folding, per the clamp helper.
    function _openStampRepayTreasuryFee(
        uint256 loanId,
        LibVaipakam.FeeEntitlementMode lenderMode,
        LibVaipakam.FeeEntitlementMode borrowerMode
    ) internal returns (uint256 treasuryFee) {
        uint256 offerId = _createLenderErc20Offer(_SWEEP_PRINCIPAL);
        _approveAndAcceptForLoan(offerId, _SWEEP_PRINCIPAL);

        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(loanId);

        // Only stamp when a party opts in; a None/None reference loan leaves
        // the zero entitlement struct so it takes the undiscounted path.
        if (
            lenderMode != LibVaipakam.FeeEntitlementMode.None ||
            borrowerMode != LibVaipakam.FeeEntitlementMode.None
        ) {
            TestMutatorFacet(address(diamond)).setFeeEntitlementRaw(
                loanId,
                LibVaipakam.FeeEntitlement({
                    borrowerMode: borrowerMode,
                    lenderMode: lenderMode,
                    openDays: uint32(ln.durationDays),
                    rewardHaircutBpsAtOpen: 0,
                    borrowerTariffPaid: 0,
                    lenderTariffPaid: 0,
                    cStarOpen: 0,
                    loanSideRewardCapOpen: 0,
                    keptFeeOpen: 0, // raw fixture: the reward path reads the cached cap
                    keptFeeNumeraire18: 0
                })
            );
        }

        vm.warp(ln.startTime + ln.durationDays * 1 days); // due; full interest, within grace

        uint256 approvalPad = _SWEEP_PRINCIPAL + (_SWEEP_PRINCIPAL / 10);
        ERC20Mock(mockERC20).mint(borrower, approvalPad);
        vm.prank(borrower);
        IERC20(mockERC20).approve(address(diamond), approvalPad);

        uint256 balBefore = IERC20(mockERC20).balanceOf(treasuryRecipient);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);
        treasuryFee = IERC20(mockERC20).balanceOf(treasuryRecipient) - balBefore;
    }

    /// @dev #1383 — open a fresh loan, optionally stamp the lender mode, run the
    ///      full term, and PARTIAL-repay half the principal, returning the
    ///      lending-asset yield fee the treasury collected on the accrued
    ///      interest. Mirrors {_openStampRepayTreasuryFee} but exercises the
    ///      `repayPartial` secondary settlement path (host-resolved discount).
    function _openStampPartialRepayTreasuryFee(
        uint256 loanId,
        LibVaipakam.FeeEntitlementMode lenderMode
    ) internal returns (uint256 treasuryFee) {
        uint256 offerId = _createLenderErc20Offer(_SWEEP_PRINCIPAL);
        _approveAndAcceptForLoan(offerId, _SWEEP_PRINCIPAL);

        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(loanId);
        // The sweep-harness offer opts OUT of partial repay; flip it on for this
        // path (a mechanical field toggle — the fee-entitlement is a separate
        // mapping, untouched by the round-trip).
        ln.allowsPartialRepay = true;
        TestMutatorFacet(address(diamond)).setLoan(loanId, ln);

        if (lenderMode != LibVaipakam.FeeEntitlementMode.None) {
            TestMutatorFacet(address(diamond)).setFeeEntitlementRaw(
                loanId,
                LibVaipakam.FeeEntitlement({
                    borrowerMode: LibVaipakam.FeeEntitlementMode.None,
                    lenderMode: lenderMode,
                    openDays: uint32(ln.durationDays),
                    rewardHaircutBpsAtOpen: 0,
                    borrowerTariffPaid: 0,
                    lenderTariffPaid: 0,
                    cStarOpen: 0,
                    loanSideRewardCapOpen: 0,
                    keptFeeOpen: 0, // raw fixture: the reward path reads the cached cap
                    keptFeeNumeraire18: 0
                })
            );
        }

        vm.warp(ln.startTime + ln.durationDays * 1 days); // accrue full-term interest, in grace

        uint256 approvalPad = _SWEEP_PRINCIPAL * 2;
        ERC20Mock(mockERC20).mint(borrower, approvalPad);
        vm.prank(borrower);
        IERC20(mockERC20).approve(address(diamond), approvalPad);

        uint256 balBefore = IERC20(mockERC20).balanceOf(treasuryRecipient);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(loanId, _SWEEP_PRINCIPAL / 2);
        treasuryFee = IERC20(mockERC20).balanceOf(treasuryRecipient) - balBefore;
    }

    /// @notice #1383 — a Full-stamped lender settled through `repayPartial` now
    ///         receives the +10% yield-fee discount (peg unset → direct
    ///         reduction of the treasury cut), which the path ignored before.
    function testSettlementSweep_RepayPartial_LenderFull_TenPercentOff() public {
        _facet().setVPFIDiscountRate(0); // direct-reduction regime
        ConfigFacet(address(diamond)).setVpfiTierDiscountBps(1000, 1500, 2000, 2400);

        uint256 base = _openStampPartialRepayTreasuryFee(
            1,
            LibVaipakam.FeeEntitlementMode.None
        );
        assertGt(base, 0, "reference partial collected the full yield fee");

        uint256 fee = _openStampPartialRepayTreasuryFee(
            2,
            LibVaipakam.FeeEntitlementMode.Full
        );
        assertEq(fee, _discountedFee(base, 1000), "repayPartial Full -> 10% off");
    }

    /// @dev #1383 part B3 — open a fresh loan, optionally stamp the lender mode,
    ///      then close it EARLY through `precloseDirect`, returning the
    ///      lending-asset yield fee the treasury collected. Guards the
    ///      conversion of the preclose primary from an inlined discount delivery
    ///      to the shared diamond-internal resolve host: the discount must land
    ///      identically through the cross-facet call.
    function _openStampPrecloseTreasuryFee(
        uint256 loanId,
        LibVaipakam.FeeEntitlementMode lenderMode
    ) internal returns (uint256 treasuryFee) {
        uint256 offerId = _createLenderErc20Offer(_SWEEP_PRINCIPAL);
        _approveAndAcceptForLoan(offerId, _SWEEP_PRINCIPAL);

        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(loanId);

        if (lenderMode != LibVaipakam.FeeEntitlementMode.None) {
            TestMutatorFacet(address(diamond)).setFeeEntitlementRaw(
                loanId,
                LibVaipakam.FeeEntitlement({
                    borrowerMode: LibVaipakam.FeeEntitlementMode.None,
                    lenderMode: lenderMode,
                    openDays: uint32(ln.durationDays),
                    rewardHaircutBpsAtOpen: 0,
                    borrowerTariffPaid: 0,
                    lenderTariffPaid: 0,
                    cStarOpen: 0,
                    loanSideRewardCapOpen: 0,
                    keptFeeOpen: 0, // raw fixture: the reward path reads the cached cap
                    keptFeeNumeraire18: 0
                })
            );
        }

        // Close EARLY (mid-term) — that is the whole point of preclose. The
        // borrower still owes full-term interest (README section 8 Option 1), so
        // the treasury cut is sized on the full term either way.
        vm.warp(ln.startTime + (ln.durationDays / 2) * 1 days);

        uint256 approvalPad = _SWEEP_PRINCIPAL * 2;
        ERC20Mock(mockERC20).mint(borrower, approvalPad);
        vm.prank(borrower);
        IERC20(mockERC20).approve(address(diamond), approvalPad);

        uint256 balBefore = IERC20(mockERC20).balanceOf(treasuryRecipient);
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).precloseDirect(loanId);
        treasuryFee = IERC20(mockERC20).balanceOf(treasuryRecipient) - balBefore;
    }

    /// @notice #1383 part B3 — a Full-stamped lender closing early through
    ///         `precloseDirect` still receives the +10% yield-fee discount after
    ///         the path was switched to the shared resolve host. Regression
    ///         guard for the host conversion (peg unset -> direct reduction).
    function testSettlementSweep_PrecloseDirect_LenderFull_TenPercentOff() public {
        _facet().setVPFIDiscountRate(0); // direct-reduction regime
        ConfigFacet(address(diamond)).setVpfiTierDiscountBps(1000, 1500, 2000, 2400);

        uint256 base = _openStampPrecloseTreasuryFee(
            1,
            LibVaipakam.FeeEntitlementMode.None
        );
        assertGt(base, 0, "reference preclose collected the full yield fee");

        uint256 fee = _openStampPrecloseTreasuryFee(
            2,
            LibVaipakam.FeeEntitlementMode.Full
        );
        assertEq(fee, _discountedFee(base, 1000), "preclose Full -> 10% off");
    }

    /// @dev #2876 — open a fresh loan, optionally stamp the lender mode, run
    ///      the full term, and settle it by a COLLATERAL SALE whose proceeds
    ///      are the live floor plus `_SALE_EXTRA`. `offerKeyed` picks the
    ///      route: the offer-keyed parallel-sale listing
    ///      (`recordOfferSaleProceeds` on an accepted offer) or the
    ///      loan-keyed listing (`executorFinalizePrepaySale`). Returns what
    ///      the treasury received, what the lender holder's claim paid, and
    ///      what the borrower holder's wallet received, in the lending asset.
    function _openStampSale(
        uint256 loanId,
        LibVaipakam.FeeEntitlementMode lenderMode,
        bool offerKeyed
    ) internal returns (uint256 treasuryGot, uint256 lenderGot, uint256 holderGot) {
        uint256 offerId = _createLenderErc20Offer(_SWEEP_PRINCIPAL);
        _approveAndAcceptForLoan(offerId, _SWEEP_PRINCIPAL);

        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(loanId);
        if (lenderMode != LibVaipakam.FeeEntitlementMode.None) {
            TestMutatorFacet(address(diamond)).setFeeEntitlementRaw(
                loanId,
                LibVaipakam.FeeEntitlement({
                    borrowerMode: LibVaipakam.FeeEntitlementMode.None,
                    lenderMode: lenderMode,
                    openDays: uint32(ln.durationDays),
                    rewardHaircutBpsAtOpen: 0,
                    borrowerTariffPaid: 0,
                    lenderTariffPaid: 0,
                    cStarOpen: 0,
                    loanSideRewardCapOpen: 0,
                    keptFeeOpen: 0, // raw fixture: the reward path reads the cached cap
                    keptFeeNumeraire18: 0
                })
            );
        }
        vm.warp(ln.startTime + ln.durationDays * 1 days); // due; full interest, within grace

        address executor = address(0xE9EC);
        LibTestListingExecutor.bindTo(executor, address(diamond));
        vm.prank(owner);
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(executor);
        uint256 proceeds = _saleFloor(loanId) + _SALE_EXTRA;
        ERC20Mock(mockERC20).mint(address(diamond), proceeds);

        uint256 t0 = IERC20(mockERC20).balanceOf(treasuryRecipient);
        uint256 l0 = _owned(lender, mockERC20);
        uint256 h0 = _owned(borrower, mockERC20);

        if (offerKeyed) {
            // The borrower's parallel-sale offer, accepted into this loan.
            uint96 saleOfferId = uint96(9_000 + loanId);
            LibVaipakam.Offer memory o;
            o.id = saleOfferId;
            o.creator = borrower;
            o.offerType = LibVaipakam.OfferType.Borrower;
            o.accepted = true;
            TestMutatorFacet(address(diamond)).setOffer(saleOfferId, o);
            TestMutatorFacet(address(diamond)).setOfferIdToLoanId(saleOfferId, loanId);
            TestMutatorFacet(address(diamond)).setOfferPrepayListingExecutorRaw(saleOfferId, executor);
            vm.prank(executor);
            PrepayListingFacet(address(diamond)).recordOfferSaleProceeds(
                saleOfferId, mockERC20, proceeds
            );
        } else {
            _openSaleRoute(loanId);
            vm.prank(executor);
            PrepayListingFacet(address(diamond)).executorFinalizePrepaySale(loanId, proceeds);
        }

        assertEq(_status(loanId), uint256(LibVaipakam.LoanStatus.Repaid), "the sale repaid the loan");
        treasuryGot = IERC20(mockERC20).balanceOf(treasuryRecipient) - t0;
        // Both legs wait for their claims, as after a repayment (#3629: the
        // borrower's remainder is held too); the two claims settle the loan.
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        lenderGot = _owned(lender, mockERC20) - l0;
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        holderGot = _owned(borrower, mockERC20) - h0;
        assertEq(_status(loanId), uint256(LibVaipakam.LoanStatus.Settled), "the two claims settled it");
    }

    uint256 private constant _SALE_EXTRA = 7 ether;

    /// @notice #2876 — a collateral sale gives the lender holder the same
    ///         yield-fee discount a repayment would (Full lender, direct
    ///         reduction: 10% off the treasury's cut, paid to the lender), and
    ///         the two listing types split one sale identically. The discount
    ///         moves value between the treasury and the lender only: the
    ///         borrower holder's remainder is the same with or without it.
    function testSale_LenderYieldFeeDiscount_BothRoutesSplitAlike() public {
        _facet().setVPFIDiscountRate(0); // direct-reduction regime
        ConfigFacet(address(diamond)).setVpfiTierDiscountBps(1000, 1500, 2000, 2400);

        (uint256 baseFee, uint256 baseLender, uint256 baseHolder) =
            _openStampSale(1, LibVaipakam.FeeEntitlementMode.None, false);
        assertGt(baseFee, 0, "reference sale paid the full yield fee");
        assertEq(baseHolder, _SALE_EXTRA, "the borrower holder took everything above the floor");

        (uint256 fee, uint256 lenderAmt, uint256 holderAmt) =
            _openStampSale(2, LibVaipakam.FeeEntitlementMode.Full, false);
        assertEq(fee, _discountedFee(baseFee, 1000), "loan-keyed sale: Full -> 10% off");
        assertEq(lenderAmt - baseLender, baseFee - fee, "the discount went to the lender");
        assertEq(holderAmt, baseHolder, "the discount did not touch the borrower's remainder");

        (uint256 oFee, uint256 oLender, uint256 oHolder) =
            _openStampSale(3, LibVaipakam.FeeEntitlementMode.Full, true);
        assertEq(oFee, fee, "offer-keyed sale: same treasury share");
        assertEq(oLender, lenderAmt, "offer-keyed sale: same lender payment");
        assertEq(oHolder, holderAmt, "offer-keyed sale: same borrower remainder");
    }

    /// @notice #2876 — the split is stated in one event with every figure as
    ///         its recipient received it, the same from either route.
    function testSale_EmitsTheSplit() public {
        uint256 offerId = _createLenderErc20Offer(_SWEEP_PRINCIPAL);
        _approveAndAcceptForLoan(offerId, _SWEEP_PRINCIPAL);
        uint256 loanId = 1;
        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(loanId);
        vm.warp(ln.startTime + ln.durationDays * 1 days);

        address executor = address(0xE9EC);
        LibTestListingExecutor.bindTo(executor, address(diamond));
        vm.prank(owner);
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(executor);
        IVaipakamPrepayContext.PrepayContext memory pctx =
            IVaipakamPrepayContext(address(diamond)).getPrepayContext(loanId, block.timestamp);
        uint256 proceeds = pctx.lenderLeg + pctx.treasuryLeg + _SALE_EXTRA;
        ERC20Mock(mockERC20).mint(address(diamond), proceeds);

        _openSaleRoute(loanId);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit PrepayListingFacet.CollateralSaleProceedsSplit(
            loanId, 0, mockERC20, proceeds,
            lender, pctx.lenderLeg, 0,
            pctx.treasuryLeg,
            borrower, _SALE_EXTRA
        );
        vm.prank(executor);
        PrepayListingFacet(address(diamond)).executorFinalizePrepaySale(loanId, proceeds);
    }

    /// @notice #2876 — the Diamond re-checks the floor it splits against
    ///         (the executor checks it too), and refuses a fill after grace,
    ///         where only the default may close the loan.
    function testSale_RefusesBelowFloorAndPastGrace() public {
        uint256 offerId = _createLenderErc20Offer(_SWEEP_PRINCIPAL);
        _approveAndAcceptForLoan(offerId, _SWEEP_PRINCIPAL);
        uint256 loanId = 1;
        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(loanId);
        vm.warp(ln.startTime + ln.durationDays * 1 days);

        address executor = address(0xE9EC);
        LibTestListingExecutor.bindTo(executor, address(diamond));
        vm.prank(owner);
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(executor);
        uint256 floor = _saleFloor(loanId);
        ERC20Mock(mockERC20).mint(address(diamond), floor);

        vm.prank(executor);
        vm.expectRevert(
            abi.encodeWithSelector(
                PrepayListingFacet.SaleProceedsBelowFloor.selector, loanId, floor - 1, floor
            )
        );
        PrepayListingFacet(address(diamond)).executorFinalizePrepaySale(loanId, floor - 1);

        vm.warp(block.timestamp + 365 days);
        vm.prank(executor);
        vm.expectPartialRevert(PrepayListingFacet.SaleFillPastGrace.selector);
        PrepayListingFacet(address(diamond)).executorFinalizePrepaySale(loanId, floor);
    }

    /// @dev Stake `amount` VPFI into the lender's vault, consent, and clear the
    ///      min-history gate so the hold tier releases at settlement.
    function _stakeLenderConsent(uint256 amount) internal {
        vpfiToken.transfer(lender, amount);
        vm.startPrank(lender);
        vpfiToken.approve(address(diamond), amount);
        _facet().depositVPFIToVault(amount);
        _facet().setVPFIDiscountConsent(true);
        vm.stopPrank();
        vm.warp(block.timestamp + 4 days);
    }

    /// @notice Lender who absorbed the Full C* tariff but has NO separate
    ///         hold-discount consent still earns the +10% yield-fee discount --
    ///         the Full opt-in is itself the consent (section F2/F3).
    function testSettlementSweep_LenderFullNoConsent_TenPercentOff() public {
        _facet().setVPFIDiscountRate(0); // direct-reduction regime
        ConfigFacet(address(diamond)).setVpfiTierDiscountBps(1000, 1500, 2000, 2400);

        // Reference: no consent, no stamp -> undiscounted 2% treasury fee.
        uint256 baseFee = _openStampRepayTreasuryFee(
            1,
            LibVaipakam.FeeEntitlementMode.None,
            LibVaipakam.FeeEntitlementMode.None
        );
        assertGt(baseFee, 0, "reference collected the full yield fee");

        // Treatment: Full lender, NO consent, NO stake -> d = 0 + 1000 = 1000.
        uint256 fee = _openStampRepayTreasuryFee(
            2,
            LibVaipakam.FeeEntitlementMode.Full,
            LibVaipakam.FeeEntitlementMode.None
        );
        assertEq(fee, _discountedFee(baseFee, 1000), "Full-no-consent -> 10% off");
    }

    /// @notice Full lender + consenting tier-2 hold (15%) => 25% off (F2).
    function testSettlementSweep_LenderFullTier2_TwentyFivePercentOff() public {
        _facet().setVPFIDiscountRate(0);
        ConfigFacet(address(diamond)).setVpfiTierDiscountBps(1000, 1500, 2000, 2400);

        uint256 baseFee = _openStampRepayTreasuryFee(
            1,
            LibVaipakam.FeeEntitlementMode.None,
            LibVaipakam.FeeEntitlementMode.None
        );

        _stakeLenderConsent(2_000 ether); // tier 2 (>= 1,000, < 5,000)
        uint256 fee = _openStampRepayTreasuryFee(
            2,
            LibVaipakam.FeeEntitlementMode.Full,
            LibVaipakam.FeeEntitlementMode.None
        );
        assertEq(fee, _discountedFee(baseFee, 2500), "hold 15% + Full 10% -> 25% off");
    }

    /// @notice Full lender + consenting tier-4 hold (24%) => 34% off (F2).
    function testSettlementSweep_LenderFullTier4_ThirtyFourPercentOff() public {
        _facet().setVPFIDiscountRate(0);
        ConfigFacet(address(diamond)).setVpfiTierDiscountBps(1000, 1500, 2000, 2400);

        uint256 baseFee = _openStampRepayTreasuryFee(
            1,
            LibVaipakam.FeeEntitlementMode.None,
            LibVaipakam.FeeEntitlementMode.None
        );

        _stakeLenderConsent(25_000 ether); // tier 4 (> 20,000)
        uint256 fee = _openStampRepayTreasuryFee(
            2,
            LibVaipakam.FeeEntitlementMode.Full,
            LibVaipakam.FeeEntitlementMode.None
        );
        assertEq(fee, _discountedFee(baseFee, 3400), "hold 24% + Full 10% -> 34% off");
    }

    /// @notice The Full bump never breaches the uniform 50% ceiling: a tier
    ///         whose hold discount is already 50% stays at 50% after +10%
    ///         (F2 min(d_hold + d_tariff, 5000)).
    function testSettlementSweep_LenderFullClampedAtFiftyPercent() public {
        _facet().setVPFIDiscountRate(0);
        // Tier-4 hold discount = 50% (the clamp boundary).
        ConfigFacet(address(diamond)).setVpfiTierDiscountBps(1000, 1500, 2000, 5000);

        uint256 baseFee = _openStampRepayTreasuryFee(
            1,
            LibVaipakam.FeeEntitlementMode.None,
            LibVaipakam.FeeEntitlementMode.None
        );

        _stakeLenderConsent(25_000 ether); // tier 4 -> 50% hold
        uint256 fee = _openStampRepayTreasuryFee(
            2,
            LibVaipakam.FeeEntitlementMode.Full,
            LibVaipakam.FeeEntitlementMode.None
        );
        assertEq(fee, _discountedFee(baseFee, 5000), "50% hold + Full -> clamped 50% off");
    }

    /// @notice A BORROWER Full stamp must never leak into the LENDER's
    ///         yield-fee discount -- only the lender's own hold + own Full count
    ///         (F2 "borrower mode never appears in lender d").
    function testSettlementSweep_BorrowerFullDoesNotDiscountLenderFee() public {
        _facet().setVPFIDiscountRate(0);
        ConfigFacet(address(diamond)).setVpfiTierDiscountBps(1000, 1500, 2000, 2400);

        uint256 baseFee = _openStampRepayTreasuryFee(
            1,
            LibVaipakam.FeeEntitlementMode.None,
            LibVaipakam.FeeEntitlementMode.None
        );

        _stakeLenderConsent(2_000 ether); // lender tier 2 (15% hold)
        // Borrower Full, lender NOT Full -> lender d = hold 15% only, no +10%.
        uint256 fee = _openStampRepayTreasuryFee(
            2,
            LibVaipakam.FeeEntitlementMode.None,
            LibVaipakam.FeeEntitlementMode.Full
        );
        assertEq(fee, _discountedFee(baseFee, 1500), "borrower Full ignored -> 15% off");
    }

    /// @notice DARK no-op proof: with no Full stamp the settlement discount is
    ///         exactly the pre-#1354 consent-gated hold discount (15% for a
    ///         tier-2 lender) -- this card changes nothing until a loan is
    ///         Full-stamped.
    function testSettlementSweep_DarkNoStampMatchesHoldOnly() public {
        _facet().setVPFIDiscountRate(0);
        ConfigFacet(address(diamond)).setVpfiTierDiscountBps(1000, 1500, 2000, 2400);

        uint256 baseFee = _openStampRepayTreasuryFee(
            1,
            LibVaipakam.FeeEntitlementMode.None,
            LibVaipakam.FeeEntitlementMode.None
        );

        _stakeLenderConsent(2_000 ether); // tier 2, consent on, NO stamp
        uint256 fee = _openStampRepayTreasuryFee(
            2,
            LibVaipakam.FeeEntitlementMode.None,
            LibVaipakam.FeeEntitlementMode.None
        );
        assertEq(fee, _discountedFee(baseFee, 1500), "no stamp -> hold-only 15% (dark)");
    }

    /// @notice #1354 Codex r1 P2 — a Full lender with NO hold consent must
    ///         receive the +10% via the no-token-move direct-reduction path
    ///         even when the VPFI price peg IS set, and their vault must NEVER
    ///         be debited. Models the unsolicited-transfer victim: the current
    ///         `loan.lender` holds VPFI but never consented, so the
    ///         VPFI-payment path (which would debit them) must not fire.
    function testSettlementSweep_FullNoConsentPegSet_NoVaultDebit() public {
        // Peg stays SET (setUp seeds it) — VPFI-payment mode is configured.
        ConfigFacet(address(diamond)).setVpfiTierDiscountBps(1000, 1500, 2000, 2400);

        // Reference: no consent, no stamp -> undiscounted 2% treasury fee.
        uint256 baseFee = _openStampRepayTreasuryFee(
            1,
            LibVaipakam.FeeEntitlementMode.None,
            LibVaipakam.FeeEntitlementMode.None
        );

        // Fund the lender's vault with VPFI but do NOT consent — a party who
        // could be VPFI-debited if the guard were missing.
        vpfiToken.transfer(lender, 5_000 ether);
        vm.startPrank(lender);
        vpfiToken.approve(address(diamond), 5_000 ether);
        _facet().depositVPFIToVault(5_000 ether);
        vm.stopPrank();

        address lenderVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        uint256 vaultVpfiBefore = vpfiToken.balanceOf(lenderVault);

        uint256 fee = _openStampRepayTreasuryFee(
            2,
            LibVaipakam.FeeEntitlementMode.Full,
            LibVaipakam.FeeEntitlementMode.None
        );

        // +10% delivered via direct-reduction (treasury keeps 90% of the fee)...
        assertEq(fee, _discountedFee(baseFee, 1000), "Full-no-consent peg-set -> 10% via direct-reduction");
        // ...and NO VPFI left the non-consenting lender's vault.
        assertEq(
            vpfiToken.balanceOf(lenderVault),
            vaultVpfiBefore,
            "non-consenting lender vault must not be VPFI-debited"
        );
    }

    /// @notice #1354 Codex r2 P2 — a Full lender must never be WORSE off for
    ///         having consent. With the peg SET and consent ON but too little
    ///         free VPFI to pay the discounted yield fee, the VPFI-payment
    ///         attempt fails; the paid +10% Full tariff slice must still be
    ///         delivered via the no-token-move direct-reduction fallback (the
    ///         VPFI-contingent hold slice is dropped, which is correct in
    ///         peg-set mode).
    function testSettlementSweep_FullConsentPegSet_InsufficientVpfi_StillGetsBump() public {
        // Peg stays SET (setUp seeds it).
        ConfigFacet(address(diamond)).setVpfiTierDiscountBps(1000, 1500, 2000, 2400);

        // Reference: no consent, no stamp -> undiscounted 2% treasury fee.
        uint256 baseFee = _openStampRepayTreasuryFee(
            1,
            LibVaipakam.FeeEntitlementMode.None,
            LibVaipakam.FeeEntitlementMode.None
        );

        // Lender CONSENTS but holds ZERO VPFI -> VPFI-payment cannot run, and
        // the hold tier is 0 (no stake). Only the paid Full slice remains.
        vm.prank(lender);
        _facet().setVPFIDiscountConsent(true);

        uint256 fee = _openStampRepayTreasuryFee(
            2,
            LibVaipakam.FeeEntitlementMode.Full,
            LibVaipakam.FeeEntitlementMode.None
        );

        // +10% Full slice delivered via direct-reduction despite consent + peg.
        assertEq(
            fee,
            _discountedFee(baseFee, 1000),
            "consenting Full lender w/o free VPFI still gets the paid +10%"
        );
    }

    /// @notice #1354 Codex r3 P2 — a consenting Full lender with unsolicited
    ///         VPFI DUST in the vault (raw balance passes but protocol-tracked
    ///         balance is 0) must NOT revert settlement on the
    ///         `prevTracked - vpfiRequired` underflow. The VPFI-payment attempt
    ///         bails on the tracked-coverage guard and the paid +10% is
    ///         delivered via the direct-reduction fallback instead.
    function testSettlementSweep_FullConsentPegSet_UntrackedDust_NoRevert() public {
        // Peg stays SET (setUp seeds it).
        ConfigFacet(address(diamond)).setVpfiTierDiscountBps(1000, 1500, 2000, 2400);

        // Reference: no consent, no stamp -> undiscounted 2% treasury fee.
        uint256 baseFee = _openStampRepayTreasuryFee(
            1,
            LibVaipakam.FeeEntitlementMode.None,
            LibVaipakam.FeeEntitlementMode.None
        );

        // Lender CONSENTS; seed the vault with raw VPFI dust sent DIRECTLY to
        // the vault (bypassing depositVPFIToVault), so raw `balanceOf` is high
        // while `protocolTrackedVaultBalance` stays 0 — the exact underflow
        // pre-condition (`vaultBal >= vpfiRequired` but `prevTracked == 0`).
        vm.prank(lender);
        _facet().setVPFIDiscountConsent(true);
        address lenderVault = _buyerVault(lender);
        vpfiToken.transfer(lenderVault, 50_000 ether); // untracked dust >> vpfiRequired

        // Full stamp -> eligible. Must NOT revert; +10% via direct-reduction.
        uint256 fee = _openStampRepayTreasuryFee(
            2,
            LibVaipakam.FeeEntitlementMode.Full,
            LibVaipakam.FeeEntitlementMode.None
        );
        assertEq(
            fee,
            _discountedFee(baseFee, 1000),
            "untracked-dust Full lender falls back to +10%, no underflow revert"
        );
    }

    /// @dev The settlement completes the borrower position's
    ///      PrepayCollateralListing route (#3318): a listing opens it, so a
    ///      fixture that settles a sale directly opens it first.
    function _openSaleRoute(uint256 loanId) internal {
        TestMutatorFacet(address(diamond)).lockNFTRaw(
            LoanFacet(address(diamond)).getLoanDetails(loanId).borrowerTokenId,
            LibPositionNFT.RouteReason.PrepayCollateralListing
        );
    }
}
