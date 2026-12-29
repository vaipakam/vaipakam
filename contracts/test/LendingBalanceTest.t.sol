// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {LenderIntentViewFacet} from "../src/facets/LenderIntentViewFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {MarketLedgerFacet} from "../src/facets/MarketLedgerFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {LibLendingBalance} from "../src/libraries/LibLendingBalance.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title  LendingBalanceTest
 * @notice #3811 (LendingBalanceDesign §3, tests §12.3, §12.6, §12.7) — one
 *         lending balance per lender and lending asset: how it is added (free
 *         vault balance first, then the wallet) and withdrawn, the two bounds
 *         on a lender's active slots on one asset, and the ledger's Set aside
 *         and Available recomputed from scratch after random sequences.
 */
contract LendingBalanceTest is SetupTest {
    address internal lender2;
    address internal otherColl;
    address internal thirdColl;

    uint256 internal constant MIN_FILL = 100 ether;

    function setUp() public {
        setupHelper();
        lender2 = makeAddr("balanceLender2");
        otherColl = address(new ERC20Mock("Other", "OTH", 18));
        thirdColl = address(new ERC20Mock("Third", "THR", 18));
        mockOraclePrice(otherColl, 1e8, 8);
        mockOraclePrice(thirdColl, 1e8, 8);
    }

    // ─── helpers ────────────────────────────────────────────────────────────

    function _set(address who, address coll, uint8 slot, uint256 maxExposure, uint256 minFill, uint64 lendUntil)
        internal
    {
        vm.prank(who);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, coll, slot, maxExposure, 500, 5000, 30, minFill, false, lendUntil, false, true,
            LibVaipakam.IntentRateTerms(0, 0, false),
            type(uint64).max
        );
    }

    function _add(address who, uint256 amount) internal {
        ERC20Mock(mockERC20).mint(who, amount);
        vm.prank(who);
        ERC20(mockERC20).approve(address(diamond), amount);
        vm.prank(who);
        LibTestOfferPost.addLendingBalance(address(diamond), mockERC20, amount);
    }

    function _balance(address who) internal view returns (uint256) {
        return LendingBalanceFacet(address(diamond)).getLendingBalance(who, mockERC20);
    }

    function _liens(address who) internal view returns (uint256) {
        return MetricsFacet(address(diamond)).getEncumbered(who, mockERC20, 0);
    }

    // ─── §12.3 add and withdraw ─────────────────────────────────────────────

    /// @dev From the wallet only, from free vault balance only, and from both:
    ///      the event states the wallet part, and the lien total moves with
    ///      the balance after every step. No slot has to exist.
    function test_add_freeBalanceFirst_thenWallet() public {
        _add(lender, 300 ether);
        assertEq(_balance(lender), 300 ether, "from the wallet");
        assertEq(_liens(lender), 300 ether, "liens == balance");

        // 500 of free balance in the vault.
        ERC20Mock(mockERC20).mint(lender, 500 ether);
        vm.startPrank(lender);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), mockERC20, 0, 500 ether);
        uint256 walletBefore = ERC20(mockERC20).balanceOf(lender);

        vm.expectEmit(true, true, false, true, address(diamond));
        emit LendingBalanceFacet.LendingBalanceAdded(lender, mockERC20, 200 ether, 0, 500 ether);
        LibTestOfferPost.addLendingBalance(address(diamond), mockERC20, 200 ether);
        assertEq(ERC20(mockERC20).balanceOf(lender), walletBefore, "free balance only: nothing from the wallet");

        ERC20Mock(mockERC20).mint(lender, 100 ether);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit LendingBalanceFacet.LendingBalanceAdded(lender, mockERC20, 400 ether, 100 ether, 900 ether);
        LibTestOfferPost.addLendingBalance(address(diamond), mockERC20, 400 ether);
        vm.stopPrank();
        assertEq(_balance(lender), 900 ether, "both");
        assertEq(_liens(lender), 900 ether, "liens == balance after both");
    }

    /// @dev Withdrawal is open with every slot switched off, and past the
    ///      balance is refused by name.
    function test_withdraw_withEverySlotOff() public {
        _set(lender, mockCollateralERC20, 0, 5000 ether, MIN_FILL, 0);
        _add(lender, 1000 ether);
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).cancelLenderIntent(mockERC20, mockCollateralERC20, 0);

        uint256 before = ERC20(mockERC20).balanceOf(lender);
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, 400 ether, lender, 400 ether);
        assertEq(ERC20(mockERC20).balanceOf(lender) - before, 400 ether, "paid to the wallet");
        assertEq(_balance(lender), 600 ether, "balance");
        assertEq(_liens(lender), 600 ether, "liens == balance");

        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibEncumbrance.LendingBalanceInsufficient.selector, lender, mockERC20, 600 ether + 1, 600 ether
            )
        );
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, 600 ether + 1, lender, 600 ether + 1);
    }

    /// @dev Only the owner (or its manager) withdraws.
    function test_withdraw_notByAStranger() public {
        _add(lender, 1000 ether);
        vm.prank(lender2);
        vm.expectRevert();
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, 1 ether, lender, 1 ether);
    }

    // ─── §12.6 the two bounds ───────────────────────────────────────────────

    /// @dev The seventeenth active slot on one lending asset, across pairs, is
    ///      refused by name; re-setting a listed slot at the limit is not.
    function test_seventeenthSlotOnAnAsset_refused() public {
        for (uint8 i; i < 8; ++i) _set(lender, mockCollateralERC20, i, 5000 ether, MIN_FILL, 0);
        for (uint8 i; i < 8; ++i) _set(lender, otherColl, i, 5000 ether, MIN_FILL, 0);
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(LibLendingBalance.LendingSlotLimitReached.selector, lender, mockERC20, 16)
        );
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, thirdColl, 0, 5000 ether, 500, 5000, 30, MIN_FILL, false, 0, false, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        _set(lender, otherColl, 7, 4000 ether, MIN_FILL, 0); // a re-set at the limit

        // Switching one off makes room.
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).cancelLenderIntent(mockERC20, otherColl, 7);
        _set(lender, thirdColl, 0, 5000 ether, MIN_FILL, 0);
    }

    /// @dev A fifth distinct closing day is refused by name with the limit at
    ///      the top of its range (4); a slot sharing a day, or with no end
    ///      date, is not.
    function test_fifthClosingDay_refused() public {
        vm.prank(owner);
        LendingBalanceFacet(address(diamond)).setLendingSlotLimits(0, 4);
        uint64 t = uint64(vm.getBlockTimestamp());
        for (uint8 i; i < 4; ++i) _set(lender, mockCollateralERC20, i, 1000 ether, MIN_FILL, t + (i + 1) * 10 days);
        _set(lender, mockCollateralERC20, 4, 1000 ether, MIN_FILL, t + 10 days); // shares a day
        _set(lender, mockCollateralERC20, 5, 1000 ether, MIN_FILL, 0); // no end date
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(LibLendingBalance.LendingClosingDayLimitReached.selector, lender, mockERC20, 4)
        );
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 6, 1000 ether, 500, 5000, 30, MIN_FILL, false, t + 50 days, false,
            true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        // Once a day has passed it frees its place.
        vm.warp(t + 12 days);
        _set(lender, mockCollateralERC20, 6, 1000 ether, MIN_FILL, t + 50 days);
    }

    /// @dev The limits are governed within their bounds; 0 restores a default.
    function test_slotLimits_governed() public {
        vm.startPrank(owner);
        LendingBalanceFacet(address(diamond)).setLendingSlotLimits(8, 2);
        (uint256 maxSlots, uint256 maxDays) = LendingBalanceFacet(address(diamond)).getLendingSlotLimits();
        assertEq(maxSlots, 8);
        assertEq(maxDays, 2);
        vm.expectRevert();
        LendingBalanceFacet(address(diamond)).setLendingSlotLimits(7, 0);
        vm.expectRevert();
        LendingBalanceFacet(address(diamond)).setLendingSlotLimits(0, 9);
        vm.expectRevert();
        LendingBalanceFacet(address(diamond)).setLendingSlotLimits(33, 0);
        vm.expectRevert();
        LendingBalanceFacet(address(diamond)).setLendingSlotLimits(0, 1);
        LendingBalanceFacet(address(diamond)).setLendingSlotLimits(0, 0);
        (maxSlots, maxDays) = LendingBalanceFacet(address(diamond)).getLendingSlotLimits();
        assertEq(maxSlots, 16, "default");
        assertEq(maxDays, 4, "default");
        vm.stopPrank();
    }

    /// @dev The closing-day limit tops out at 4: every value above it is
    ///      refused by name, with the range it must sit in.
    function test_closingDayLimit_refusedAboveFour() public {
        vm.startPrank(owner);
        LendingBalanceFacet(address(diamond)).setLendingSlotLimits(0, 4);
        for (uint256 v = 5; v <= type(uint8).max; ++v) {
            vm.expectRevert(
                abi.encodeWithSelector(IVaipakamErrors.ParameterOutOfRange.selector, bytes32("maxClosingDays"), v, 2, 4)
            );
            // forge-lint: disable-next-line(unsafe-typecast)
            LendingBalanceFacet(address(diamond)).setLendingSlotLimits(0, uint8(v));
        }
        vm.stopPrank();
    }

    // ─── What the indexer reads (test gap report, #3811) ────────────────────

    /// @dev A withdrawal is announced with the account, the asset, who asked,
    ///      the amount and the balance left.
    function test_withdraw_isAnnounced() public {
        _add(lender, 1000 ether);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LendingBalanceFacet.LendingBalanceWithdrawn(
            lender, mockERC20, lender, 400 ether, 600 ether, LendingBalanceFacet.LendingWithdrawal.Paid, 0
        );
        vm.prank(lender);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(lender, mockERC20, 400 ether, lender, 400 ether);
    }

    /// @dev A limits change is announced with the limits as resolved, so a
    ///      0 reads as the default it restores.
    function test_slotLimits_setIsAnnouncedResolved() public {
        vm.startPrank(owner);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LendingBalanceFacet.LendingSlotLimitsSet(8, 2);
        LendingBalanceFacet(address(diamond)).setLendingSlotLimits(8, 2);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit LendingBalanceFacet.LendingSlotLimitsSet(16, 4);
        LendingBalanceFacet(address(diamond)).setLendingSlotLimits(0, 0);
        vm.stopPrank();
    }

    // ─── §12.7 the ledger against its sources ───────────────────────────────

    struct Op {
        uint8 kind; // 0 add, 1 withdraw, 2 set, 3 cancel, 4 warp
        bool second; // which lender
        uint8 slot;
        uint96 amount;
        uint8 days_;
    }

    /// @dev After a random sequence of adds, withdrawals, slot changes and
    ///      time passing, Set aside equals the sum of balances and Available
    ///      equals, per lender, the lesser of balance and open room (zero
    ///      below the floor), summed, recomputed here from the slot views.
    /// forge-config: default.fuzz.runs = 200
    function testFuzz_ledgerMatchesItsSources(Op[12] memory ops) public {
        for (uint256 i; i < ops.length; ++i) {
            Op memory op = ops[i];
            address who = op.second ? lender2 : lender;
            uint8 slot = op.slot % 3;
            uint8 kind = op.kind % 5;
            if (kind == 0) {
                _add(who, (uint256(op.amount) % 5000 ether) + 1);
            } else if (kind == 1) {
                uint256 b = _balance(who);
                if (b != 0) {
                    vm.prank(who);
                    LendingBalanceFacet(address(diamond)).withdrawLendingBalance(
                        who, mockERC20, (uint256(op.amount) % b) + 1, who, (uint256(op.amount) % b) + 1
                    );
                }
            } else if (kind == 2) {
                uint64 until = op.days_ % 3 == 0 ? 0 : uint64(vm.getBlockTimestamp() + (uint256(op.days_ % 40) + 3) * 1 days);
                uint256 minFill = MIN_FILL * (1 + (op.days_ % 4));
                _set(who, mockCollateralERC20, slot, (uint256(op.amount) % 8000 ether) + minFill, minFill, until);
            } else if (kind == 3) {
                if (LenderIntentViewFacet(address(diamond)).getLenderIntent(who, mockERC20, mockCollateralERC20, slot).active) {
                    vm.prank(who);
                    LenderIntentFacet(address(diamond)).cancelLenderIntent(mockERC20, mockCollateralERC20, slot);
                }
            } else {
                vm.warp(vm.getBlockTimestamp() + (uint256(op.days_) % 20) * 1 days + 1 hours);
            }
            _check();
        }
        MarketLedgerFacet(address(diamond)).rollMarketLedger(mockERC20, 10_000);
        _check();
    }

    function _check() internal view {
        (uint256 setAside, uint256 available, , , ) = MarketLedgerFacet(address(diamond)).getMarketLedger(mockERC20);
        assertEq(setAside, _balance(lender) + _balance(lender2), "set aside == sum of balances");
        assertEq(available, _share(lender) + _share(lender2), "available == sum of shares from scratch");
        (, , , uint256 a1) = MarketLedgerFacet(address(diamond)).getLenderLedger(lender, mockERC20);
        assertEq(a1, _share(lender), "the lender view agrees");
        assertEq(_liens(lender), _balance(lender), "liens == balance");
    }

    /// @dev One lender's share recomputed from its slots: open room is the sum
    ///      of each slot's room, the floor the smallest fill of its active
    ///      slots.
    function _share(address who) internal view returns (uint256) {
        uint256 room;
        uint256 floor;
        for (uint8 s; s < 3; ++s) {
            LibVaipakam.LenderIntent memory it =
                LenderIntentViewFacet(address(diamond)).getLenderIntent(who, mockERC20, mockCollateralERC20, s);
            (uint256 r, , ) = MarketLedgerFacet(address(diamond)).getSlotLedger(who, mockERC20, mockCollateralERC20, s);
            room += r;
            if (it.active && (floor == 0 || it.minFillAmount < floor)) floor = it.minFillAmount;
        }
        uint256 b = _balance(who);
        if (b == 0 || b < floor) return 0;
        return b < room ? b : room;
    }
}
