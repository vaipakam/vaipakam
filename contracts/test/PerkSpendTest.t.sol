// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {Vm} from "forge-std/Vm.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";

import {VPFIToken} from "../src/token/VPFIToken.sol";
import {VPFIDiscountFacet} from "../src/facets/VPFIDiscountFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {PerkFacet} from "../src/facets/PerkFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {LibVpfiRecycle} from "../src/libraries/LibVpfiRecycle.sol";
import {LibOwnSpend} from "../src/libraries/LibOwnSpend.sol";
import {LibReadyBalance} from "../src/libraries/LibReadyBalance.sol";
import {ReadyBalanceFacet} from "../src/facets/ReadyBalanceFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";

/**
 * @title  PerkSpendTest
 * @notice #1204 (E-2, plan §M6) — the spend-gated perk channel.
 *
 *         The property under test is ABSORPTION, not the perks themselves:
 *         a purchase must move VPFI from the buyer's vault into Diamond
 *         custody and credit the recycle bucket under its own source, so the
 *         day feed and the reported cumulative can tell perk spend apart from
 *         the notification tariff and the Full tariff.
 *
 *         The design's open decisions — which perks ship, at what price —
 *         are configuration, so the tests assert the DARK default as
 *         carefully as the armed behaviour: a perk with no configured price
 *         cannot be bought at all, and that is what a fresh deployment has.
 */
contract PerkSpendTest is SetupTest {
    VPFIToken internal vpfiToken;
    address internal buyer;

    /// @dev A generic TIMED perk id. It was id 1 until #2550 made id 1 the
    ///      priority-routing perk, which is counted-only and sale-gated on
    ///      deliverability (`PriorityRoutingPerkTest` covers it); the timed-perk
    ///      mechanics this suite pins are id-agnostic, so they moved to id 3.
    uint256 internal constant PERK_TIMED = 3;
    uint256 internal constant PERK_VISIBILITY = 2;

    event PerkPurchased(
        address indexed buyer,
        uint256 indexed perkId,
        uint256 units,
        uint256 vpfiSpent,
        uint64 entitledUntil,
        uint256 creditsAfter
    );

    function setUp() public {
        setupHelper();
        LibTestVaultBeacon.setTreasury(address(diamond), makeAddr("treasury"));

        VPFIToken impl = new VPFIToken();
        ERC1967Proxy proxy = ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(impl), abi.encodeCall(
                VPFIToken.initialize,
                (address(this), address(this), address(this))
            )))));
        vpfiToken = VPFIToken(address(proxy));
        VPFITokenFacet(address(diamond)).setVPFIToken(address(vpfiToken));

        buyer = lender;
        vpfiToken.transfer(buyer, 100e18);
        vm.startPrank(buyer);
        vpfiToken.approve(address(diamond), type(uint256).max);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(50e18);
        vm.stopPrank();
    }

    function _perk() internal view returns (PerkFacet) {
        return PerkFacet(address(diamond));
    }

    /// Vault VPFI held by `who`, read from the vault proxy itself — the same
    /// way the notification-tariff suite measures a debit.
    function _vaultVpfi(address who) internal view returns (uint256) {
        return vpfiToken.balanceOf(
            VaultFactoryFacet(address(diamond)).getUserVaultAddress(who)
        );
    }

    // ── the dark default ────────────────────────────────────────────────

    function testUnpricedPerkCannotBeBought() public {
        // A fresh deployment prices nothing, so the whole channel is closed
        // until an owner arms a perk. This is the state the open design
        // decisions leave it in, and it must be a refusal rather than a
        // free grant.
        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(PerkFacet.PerkNotForSale.selector, PERK_TIMED)
        );
        _perk().purchasePerk(PERK_TIMED, 1, 1e18, 1 days);
    }

    function testDisarmingStopsSalesWithoutTouchingHeldEntitlements() public {
        _perk().setPerkConfig(PERK_TIMED, 1e18, 1 days);
        vm.prank(buyer);
        _perk().purchasePerk(PERK_TIMED, 1, 1e18, 1 days);
        (bool activeBefore, , ) = _perk().getPerkEntitlement(buyer, PERK_TIMED);
        assertTrue(activeBefore, "entitlement held after purchase");

        _perk().setPerkConfig(PERK_TIMED, 0, 1 days);

        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(PerkFacet.PerkNotForSale.selector, PERK_TIMED)
        );
        _perk().purchasePerk(PERK_TIMED, 1, 1e18, 1 days);

        // Disarming is a decision about FUTURE sales. Revoking what someone
        // already paid for would make the purchase refundable-by-governance,
        // which is the deposit shape this channel deliberately is not.
        (bool activeAfter, , ) = _perk().getPerkEntitlement(buyer, PERK_TIMED);
        assertTrue(activeAfter, "held entitlement survives disarming");
    }

    function testOnlyAdminCanConfigure() public {
        vm.prank(buyer);
        vm.expectRevert();
        _perk().setPerkConfig(PERK_TIMED, 1e18, 1 days);
    }

    // ── the absorption property ─────────────────────────────────────────

    /// Protected account mode: once a replacement retires the buyer's
    /// wallet, that wallet can no longer spend the account's vault VPFI on
    /// perks; it lost every right over the account.
    function testRetiredWalletCannotSpendTheAccountOnPerks() public {
        _perk().setPerkConfig(PERK_TIMED, 1e18, 1 days);
        address nominee = makeAddr("perkNominee");
        LibTestProtection.enable(address(diamond), buyer, 2 days);
        LibTestProtection.propose(address(diamond), buyer, buyer, nominee);
        vm.warp(block.timestamp + 2 days);
        LibTestProtection.completeReplacement(address(diamond), buyer);

        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.NotAccountManager.selector, buyer, buyer));
        _perk().purchasePerk(PERK_TIMED, 1, 1e18, 1 days);
    }

    function testPurchaseMovesVaultVpfiIntoTheRecycleBucket() public {
        _perk().setPerkConfig(PERK_TIMED, 3e18, 1 days);

        uint256 bucketBefore = ConfigFacet(address(diamond)).getRecycleBucket();
        uint256 vaultBefore = _vaultVpfi(buyer);
        uint256 diamondBefore = vpfiToken.balanceOf(address(diamond));

        vm.prank(buyer);
        _perk().purchasePerk(PERK_TIMED, 2, 6e18, 1 days);

        uint256 spend = 6e18;
        assertEq(
            vaultBefore - _vaultVpfi(buyer),
            spend,
            "buyer's vault debited by price x units"
        );
        assertEq(
            ConfigFacet(address(diamond)).getRecycleBucket() - bucketBefore,
            spend,
            "bucket credited by the same amount"
        );
        // The Diamond's own VPFI balance rises: unlike a forfeit (a ledger
        // re-label of tokens already held) this is fresh value arriving from
        // a user's vault.
        assertEq(
            vpfiToken.balanceOf(address(diamond)) - diamondBefore,
            spend,
            "tokens really moved into Diamond custody"
        );
        assertEq(_perk().getPerkSpendCumulative(), spend, "channel cumulative");
    }

    function testPurchaseAnnouncesItselfAsSpendGatedPerk() public {
        // The source discriminator is the whole reason for appending an enum
        // member instead of reusing NotificationFee: the day feed has to be
        // readable per class.
        _perk().setPerkConfig(PERK_VISIBILITY, 2e18, 0);

        vm.recordLogs();
        vm.prank(buyer);
        _perk().purchasePerk(PERK_VISIBILITY, 1, 2e18, 0);

        Vm.Log[] memory logs = vm.getRecordedLogs();
        // WHICH event fires depends on whether the emission schedule is
        // active, and on a fresh test deployment it is not — so a credit
        // announces itself as pre-launch. The class discriminator is the
        // assertion either way; keying the test on one event would make it
        // pass for a reason unrelated to the property (and it did fail
        // exactly that way first).
        bytes32 live = keccak256("VpfiRecycled(uint8,uint256,uint256,uint256)");
        bytes32 preLaunch = keccak256("VpfiRecycledPreLaunch(uint8,uint256,uint256)");
        bool seen;
        for (uint256 i = 0; i < logs.length; i++) {
            bytes32 t = logs[i].topics[0];
            if (t != live && t != preLaunch) continue;
            seen = true;
            assertEq(
                uint256(logs[i].topics[1]),
                uint256(uint8(LibVpfiRecycle.RecycleSource.SpendGatedPerk)),
                "source is SpendGatedPerk"
            );
            assertEq(uint256(logs[i].topics[2]), PERK_VISIBILITY, "refId is the perk id");
        }
        assertTrue(seen, "the purchase announced a recycle credit");
    }

    function testCreditedDayFeedCountsPerkSpend() public {
        // Perk spend is fresh-from-user absorption, so it belongs in the
        // day-bucketed feed the governor's trailing average reads — the
        // distinction between `credit` and `creditCustodyRelocated`.
        _perk().setPerkConfig(PERK_TIMED, 4e18, 1 days);
        uint256 cumBefore = ConfigFacet(address(diamond)).getRecycleCreditedCumulative();

        vm.prank(buyer);
        _perk().purchasePerk(PERK_TIMED, 1, 4e18, 1 days);

        assertEq(
            ConfigFacet(address(diamond)).getRecycleCreditedCumulative() - cumBefore,
            4e18,
            "counted as genuine absorption, not relocated custody"
        );
    }

    // ── entitlement shapes ──────────────────────────────────────────────

    function testTimedEntitlementStacksRatherThanBurningTheRemainder() public {
        _perk().setPerkConfig(PERK_TIMED, 1e18, 1 days);

        vm.prank(buyer);
        _perk().purchasePerk(PERK_TIMED, 1, 1e18, 1 days);
        (, uint64 firstUntil, ) = _perk().getPerkEntitlement(buyer, PERK_TIMED);

        // Buy again while the first window is still open. Buying early must
        // not cost the buyer the unused remainder.
        vm.warp(block.timestamp + 1 hours);
        vm.prank(buyer);
        _perk().purchasePerk(PERK_TIMED, 1, 1e18, 1 days);
        (, uint64 secondUntil, ) = _perk().getPerkEntitlement(buyer, PERK_TIMED);

        assertEq(secondUntil, firstUntil + 1 days, "second window extends the first");
    }

    function testLapsedTimedEntitlementRestartsFromNow() public {
        _perk().setPerkConfig(PERK_TIMED, 1e18, 1 days);
        vm.prank(buyer);
        _perk().purchasePerk(PERK_TIMED, 1, 1e18, 1 days);

        vm.warp(block.timestamp + 10 days);
        (bool active, , ) = _perk().getPerkEntitlement(buyer, PERK_TIMED);
        assertFalse(active, "entitlement lapsed");

        vm.prank(buyer);
        _perk().purchasePerk(PERK_TIMED, 1, 1e18, 1 days);
        (, uint64 until, ) = _perk().getPerkEntitlement(buyer, PERK_TIMED);
        assertEq(until, uint64(block.timestamp + 1 days), "restarts from now, not from the stale expiry");
    }

    function testCountedPerkAccumulatesCredits() public {
        _perk().setPerkConfig(PERK_VISIBILITY, 1e18, 0);
        vm.prank(buyer);
        _perk().purchasePerk(PERK_VISIBILITY, 3, 3e18, 0);
        (bool active, uint64 until, uint256 credits) =
            _perk().getPerkEntitlement(buyer, PERK_VISIBILITY);
        assertTrue(active, "counted units make the perk active");
        assertEq(until, 0, "a counted perk has no expiry");
        assertEq(credits, 3, "three units held");
    }

    function testCreditsAreConsumedOnlyThroughTheDiamond() public {
        _perk().setPerkConfig(PERK_VISIBILITY, 1e18, 0);
        vm.prank(buyer);
        _perk().purchasePerk(PERK_VISIBILITY, 1, 1e18, 0);

        // An open `consumePerkCredit` would let anyone burn another user's
        // paid-for units.
        vm.prank(buyer);
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        _perk().consumePerkCredit(buyer, PERK_VISIBILITY);
    }

    function testZeroUnitsIsRefusedRatherThanSilentlyIgnored() public {
        _perk().setPerkConfig(PERK_TIMED, 1e18, 1 days);
        vm.prank(buyer);
        vm.expectRevert(PerkFacet.PerkUnitsZero.selector);
        _perk().purchasePerk(PERK_TIMED, 0, 1e18, 1 days);
    }

    function testHugeUnitCountSaturatesRatherThanWrappingTheExpiry() public {
        // The arithmetic is checked but the uint64 CAST is not, so a wrap
        // would sell the buyer a near expiry for an enormous price — a silent
        // loss in the buyer's direction. Saturation makes it loud-by-absence.
        _perk().setPerkConfig(PERK_TIMED, 1, type(uint32).max);
        uint256 units = uint256(type(uint64).max) / uint256(type(uint32).max) + 2;
        vpfiToken.transfer(buyer, units);
        vm.startPrank(buyer);
        vpfiToken.approve(address(diamond), type(uint256).max);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(units);
        _perk().purchasePerk(
            PERK_TIMED, units, units, type(uint32).max
        );
        vm.stopPrank();

        (, uint64 until, ) = _perk().getPerkEntitlement(buyer, PERK_TIMED);
        assertEq(until, type(uint64).max, "expiry saturates instead of wrapping");
    }

    // ── the terms the buyer signed ──────────────────────────────────────

    function testPurchaseRefusesAPriceRaisedAfterTheBuyerSigned() public {
        _perk().setPerkConfig(PERK_TIMED, 1e18, 1 days);

        // Governance re-prices while the buyer's transaction is in flight.
        // Without the ceiling the buyer is simply debited the new price.
        _perk().setPerkConfig(PERK_TIMED, 5e18, 1 days);

        uint256 vaultBefore = _vaultVpfi(buyer);
        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(
                PerkFacet.PerkPriceExceedsMax.selector, 5e18, 1e18
            )
        );
        _perk().purchasePerk(PERK_TIMED, 1, 1e18, 1 days);
        assertEq(_vaultVpfi(buyer), vaultBefore, "no debit on a refused purchase");
    }

    function testPurchaseRefusesTermsChangedAfterTheBuyerSigned() public {
        // Nothing has sold yet, so the duration is still governance's to
        // change — which is exactly the window this guard covers.
        _perk().setPerkConfig(PERK_TIMED, 1e18, 1 days);
        _perk().setPerkConfig(PERK_TIMED, 1e18, 7 days);

        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(
                PerkFacet.PerkTermsChanged.selector, uint32(1 days), uint32(7 days)
            )
        );
        _perk().purchasePerk(PERK_TIMED, 1, 1e18, 1 days);
    }

    function testTermsAreBoundInBothDirections() public {
        // A LENGTHENED entitlement is still not the one the buyer signed for.
        // Binding only the downside would let governance substitute terms
        // silently whenever the substitution looks generous.
        _perk().setPerkConfig(PERK_TIMED, 1e18, 7 days);
        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(
                PerkFacet.PerkTermsChanged.selector, uint32(1 days), uint32(7 days)
            )
        );
        _perk().purchasePerk(PERK_TIMED, 1, 1e18, 1 days);
    }

    // ── the mode freeze ─────────────────────────────────────────────────

    function testModeIsFrozenOnceThePerkHasSold() public {
        _perk().setPerkConfig(PERK_TIMED, 1e18, 1 days);
        vm.prank(buyer);
        _perk().purchasePerk(PERK_TIMED, 1, 1e18, 1 days);

        // Flipping this timed perk to a counted one would strand the holder
        // above on a basis the perk no longer reads — and there is no way to
        // walk the per-user records and clean up.
        vm.expectRevert(
            abi.encodeWithSelector(PerkFacet.PerkModeLocked.selector, PERK_TIMED)
        );
        _perk().setPerkConfig(PERK_TIMED, 1e18, 0);

        // Re-pricing and disarming stay available: they are decisions about
        // future sales and do not reinterpret what a holder already owns.
        _perk().setPerkConfig(PERK_TIMED, 9e18, 1 days);
        _perk().setPerkConfig(PERK_TIMED, 0, 1 days);
        (uint256 price, uint32 dur, uint256 sold) =
            _perk().getPerkConfig(PERK_TIMED);
        assertEq(price, 0, "disarmed");
        assertEq(dur, 1 days, "mode intact");
        assertEq(sold, 1, "the sale that froze the mode is visible to operators");
    }

    function testModeIsStillFreeBeforeTheFirstSale() public {
        // The freeze must not fire on an unsold perk, or arming would be a
        // one-shot decision made before anyone could have been harmed by it.
        _perk().setPerkConfig(PERK_TIMED, 1e18, 1 days);
        _perk().setPerkConfig(PERK_TIMED, 1e18, 0);
        (, uint32 dur, uint256 sold) = _perk().getPerkConfig(PERK_TIMED);
        assertEq(dur, 0, "duration still free to change");
        assertEq(sold, 0, "nothing sold");
    }

    // ── containment ─────────────────────────────────────────────────────

    function testAPerkCanBeDisarmedWhileTheProtocolIsPaused() public {
        _perk().setPerkConfig(PERK_TIMED, 1e18, 1 days);
        AdminFacet(address(diamond)).pause();

        // The pause is when the lever is most wanted. Gating the setter
        // behind it would leave an armed channel that cannot be shut.
        _perk().setPerkConfig(PERK_TIMED, 0, 1 days);
        (uint256 price, , ) = _perk().getPerkConfig(PERK_TIMED);
        assertEq(price, 0, "disarmed during containment");

        // The purchase path stays closed while the pause holds. Note this
        // does NOT mean the setter cannot arm during a pause — it can, and
        // the write is live on unpause; what the pause guarantees is that
        // nothing can be BOUGHT while it holds (Codex #2031 r13).
        AdminFacet(address(diamond)).unpause();
        _perk().setPerkConfig(PERK_TIMED, 1e18, 1 days);
        AdminFacet(address(diamond)).pause();
        vm.prank(buyer);
        vm.expectRevert();
        _perk().purchasePerk(PERK_TIMED, 1, 1e18, 1 days);
    }

    function testPurchaseWithAnEmptyVaultReverts() public {
        _perk().setPerkConfig(PERK_TIMED, 1e18, 1 days);
        address pauper = makeAddr("pauper");
        vm.prank(pauper);
        vm.expectRevert();
        _perk().purchasePerk(PERK_TIMED, 1, 1e18, 1 days);
    }

    // ─── What the vault says is the owner's follows the payment ───

    /// @dev Deposited 50, spent 20: the vault shows 30 as the owner's, and all
    ///      30 can leave.
    function testAPerkLowersWhatTheVaultShowsAsTheOwners() public {
        VaultDepositoryFacet v = VaultDepositoryFacet(address(diamond));
        _perk().setPerkConfig(PERK_TIMED, 10e18, 1 days);
        vm.prank(buyer);
        _perk().purchasePerk(PERK_TIMED, 2, 20e18, 1 days);
        assertEq(v.getDepositoryHolding(buyer, address(vpfiToken), 0), 30e18, "what is left is what is shown");
        vm.prank(buyer);
        v.withdrawFromVault(buyer, uint8(LibVaipakam.AssetType.ERC20), address(vpfiToken), 0, 30e18, buyer, 30e18);
        assertEq(vpfiToken.balanceOf(buyer), 80e18, "and it can leave");
    }

    /// @dev A purchase spends the buyer's own money only: VPFI that rests in
    ///      the vault for somebody else can never pay for it.
    function testAPerkNeverUsesWhatIsNotTheBuyersOwn() public {
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(buyer);
        vpfiToken.transfer(vault, 30e18);
        vm.prank(address(diamond));
        VaultFactoryFacet(address(diamond)).recordVaultDepositERC20(buyer, address(vpfiToken), 30e18);

        _perk().setPerkConfig(PERK_TIMED, 10e18, 1 days);
        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(LibOwnSpend.VaultOwnBalanceShort.selector, buyer, address(vpfiToken), 50e18, 60e18)
        );
        _perk().purchasePerk(PERK_TIMED, 6, 60e18, 1 days);

        vm.prank(buyer);
        _perk().purchasePerk(PERK_TIMED, 5, 50e18, 1 days);
        assertEq(_own(buyer), 0);
        assertEq(_vaultVpfi(buyer), 30e18, "the rest is untouched");
    }

    /// @dev A reward paid into the vault is the owner's own, and can buy.
    function testARewardCanBuyAPerk() public {
        address earner = makeAddr("earner");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(earner);
        vpfiToken.transfer(address(diamond), 20e18);
        vm.prank(address(diamond));
        VaultFactoryFacet(address(diamond)).vaultCreditFromDiamondERC20(earner, address(vpfiToken), 20e18);
        _perk().setPerkConfig(PERK_TIMED, 10e18, 1 days);
        vm.prank(earner);
        _perk().purchasePerk(PERK_TIMED, 2, 20e18, 1 days);
        assertEq(_own(earner), 0);
    }

    // ─── A protected account buys from its Ready balance only ───

    function _own(address who) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, address(vpfiToken), 0);
    }

    function _ready() internal view returns (ReadyBalanceFacet) {
        return ReadyBalanceFacet(address(diamond));
    }

    function testProtected_APerkDrawsOnReady_AndNeverOnTheRest() public {
        _perk().setPerkConfig(PERK_TIMED, 1e18, 1 days);
        LibTestProtection.enable(address(diamond), buyer, 2 days);
        vm.prank(buyer);
        _ready().depositToReady(address(vpfiToken), 40e18); // own 90, Ready 40

        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibReadyBalance.ReadyBalanceShort.selector, buyer, address(vpfiToken), 40e18, 41e18
            )
        );
        _perk().purchasePerk(PERK_TIMED, 41, 41e18, 1 days);
        assertEq(_own(buyer), 90e18, "nothing moved");

        vm.prank(buyer);
        _perk().purchasePerk(PERK_TIMED, 40, 40e18, 1 days);
        assertEq(_ready().readySpendable(buyer, address(vpfiToken)), 0);
        assertEq(_own(buyer), 50e18);
    }

    /// @dev Everything the vault holds is Ready: the whole of it can buy.
    function testProtected_APerkCanUseTheWholeReadyBalance() public {
        _perk().setPerkConfig(PERK_TIMED, 1e18, 1 days);
        LibTestProtection.enable(address(diamond), buyer, 2 days);
        vm.prank(buyer);
        _ready().requestReadyTopUp(address(vpfiToken), 50e18);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        vm.prank(buyer);
        _perk().purchasePerk(PERK_TIMED, 50, 50e18, 1 days);
        assertEq(_own(buyer), 0);
        assertEq(_ready().readySpendable(buyer, address(vpfiToken)), 0);
    }

    function testLocked_NoPerk() public {
        _perk().setPerkConfig(PERK_TIMED, 1e18, 1 days);
        LibTestProtection.enable(address(diamond), buyer, 2 days);
        vm.prank(buyer);
        _ready().depositToReady(address(vpfiToken), 40e18);
        LibTestProtection.lock(address(diamond), buyer, buyer);
        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(LibReadyBalance.ReadyBalanceShort.selector, buyer, address(vpfiToken), 0, 1e18)
        );
        _perk().purchasePerk(PERK_TIMED, 1, 1e18, 1 days);
    }
}
