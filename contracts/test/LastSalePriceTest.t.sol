// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibLastSale} from "../src/libraries/LibLastSale.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";

/**
 * @title  LastSalePriceTest
 * @notice #3640 — the last sale's price on its own: where it starts, how it
 *         falls in its three thirds, that it never rises, never falls below
 *         what is owed and never refuses, however large or small the figures.
 */
contract LastSalePriceTest is Test {
    LibVaipakam.LastSale internal sale;

    uint256 internal constant MAX = type(uint256).max;

    /// @dev Start a sale: `opened` is what the loan opened with.
    function _start(uint256 setting, uint256 length, uint256 opened, uint256 owed) internal {
        // forge-lint: disable-next-line(unsafe-typecast)
        sale.saleFor = uint32(length);
        uint256 base = opened > owed ? opened : owed;
        (sale.slowFrom, sale.halvings) = LibLastSale.shapeOf(setting, length, base, owed);
    }

    function _at(uint256 owed, uint256 ran) internal view returns (uint256) {
        return LibLastSale.priceAt(sale, owed, ran);
    }

    /// @notice With nothing repaid: 4,096 times what is owed, four times it
    ///         after a third, twice it after two, it at the end, and a
    ///         straight line inside each step.
    function test_shape_nothingRepaid() public {
        _start(10, 72 hours, 100e18, 100e18);
        assertEq(sale.halvings, 10);
        assertEq(_at(100e18, 0), 4096 * 100e18);
        assertEq(_at(100e18, 144 minutes), 2048 * 100e18, "one halving");
        assertEq(_at(100e18, 72 minutes), 3072 * 100e18, "half of one");
        assertEq(_at(100e18, 24 hours), 400e18);
        assertEq(_at(100e18, 36 hours), 300e18);
        assertEq(_at(100e18, 48 hours), 200e18);
        assertEq(_at(100e18, 60 hours), 150e18);
        assertEq(_at(100e18, 72 hours), 100e18);
        assertEq(_at(100e18, 73 hours), 100e18);
    }

    /// @notice 24 hours, 72 hours and 7 days with 6, 10 and 12 halvings: the
    ///         first third holds at most one an hour.
    function test_shape_theSettingsRange() public {
        uint256[3] memory lengths = [uint256(24 hours), 72 hours, 7 days];
        uint256[3] memory settings = [uint256(6), 10, 12];
        for (uint256 i; i < 3; ++i) {
            for (uint256 j; j < 3; ++j) {
                _start(settings[j], lengths[i], 1e6, 1e6);
                uint256 most = lengths[i] / 3 hours;
                uint256 f = settings[j] < most ? settings[j] : most;
                assertEq(sale.halvings, f);
                assertEq(_at(1e6, 0), 4e6 * 2 ** f);
                assertEq(_at(1e6, lengths[i] / 3), 4e6);
            }
        }
    }

    /// @notice A first third under one hour has no halving: four times, also
    ///         after a part repayment.
    function test_shape_aShortSaleStartsAtFourTimes() public {
        _start(10, 2 hours, 100e18, 100e18);
        assertEq(sale.halvings, 0);
        assertEq(_at(100e18, 0), 400e18);
        assertEq(_at(100e18, 39 minutes), 400e18);
        assertEq(_at(100e18, 80 minutes), 200e18);
        _start(10, 2 hours, 100e18, 10e18);
        assertEq(sale.slowFrom, 100e18, "it can't come down faster");
        assertEq(_at(10e18, 0), 400e18);
        assertEq(_at(10e18, 2 hours), 10e18);
    }

    /// @notice A part repayment before the sale leaves the start where it was
    ///         and the buyers their hours: a lot worth 1.5 times what is owed
    ///         is reached with twelve hours left, whatever was repaid.
    function test_partRepaid_theSlowPartFollowsWhatIsOwed() public {
        uint256[4] memory rest = [uint256(100e18), 50e18, 20e18, 10e18];
        for (uint256 i; i < 4; ++i) {
            _start(10, 72 hours, 100e18, rest[i]);
            assertGe(_at(rest[i], 0), 4096 * 100e18, "the start");
            assertEq(_at(rest[i], 60 hours), rest[i] * 3 / 2, "twelve hours left");
        }
    }

    /// @notice One unit owed: the price still passes what the loan opened
    ///         with on its way, at no more than one halving an hour.
    function test_partRepaid_oneUnitLeft() public {
        _start(10, 72 hours, 100e18, 1);
        assertEq(sale.halvings, 24);
        assertGe(_at(1, 0), 4096 * 100e18);
        assertGt(_at(1, 11 hours), 100e18);
        for (uint256 h; h < 24; ++h) {
            assertLe(_at(1, h * 1 hours), 2 * _at(1, (h + 1) * 1 hours) + 2, "at most a half in an hour");
        }
        assertEq(_at(1, 72 hours), 1);
    }

    /// @notice Repaid during the sale: nothing falls before the last third,
    ///         and who repays and then buys pays no less than before.
    function test_partRepaidDuringTheSale_movesOnlyTheEnd() public {
        _start(10, 72 hours, 100e18, 100e18);
        for (uint256 h; h < 72; ++h) {
            uint256 before = _at(100e18, h * 1 hours);
            uint256 then = _at(10e18, h * 1 hours);
            if (h < 48) assertEq(then, before);
            assertGe(90e18 + then, before, "no gain");
        }
    }

    /// @notice What is owed can grow past twice the small figure of the start:
    ///         the price is then what is owed.
    function test_owedGrowsPastTheSlowPart() public {
        _start(10, 72 hours, 100, 1);
        uint256 grown = 4 * sale.slowFrom + 7;
        assertEq(_at(grown, 24 hours), grown);
        assertEq(_at(grown, 50 hours), grown);
        assertEq(_at(grown, 71 hours), grown);
    }

    /// @notice A debt near the largest number never stops the start or a
    ///         purchase, and neither does nothing owed.
    function test_theLargestAndTheSmallest() public {
        _start(12, 7 days, MAX / 2, MAX / 2);
        assertEq(_at(MAX / 2, 0), MAX);
        assertGe(_at(MAX / 2, 5 days), MAX / 2);
        assertEq(_at(MAX / 2, 7 days), MAX / 2);
        _start(12, 7 days, MAX, 1);
        assertEq(_at(1, 0), MAX);
        assertEq(_at(1, 7 days), 1);
        _start(6, 30 days, MAX, MAX);
        assertEq(_at(MAX, 1), MAX);
        _start(10, 72 hours, 0, 0);
        assertEq(sale.slowFrom, 1);
        assertEq(_at(0, 72 hours), 0);
    }

    function testFuzz_fallsWithinItsEnds(
        uint256 opened,
        uint256 owed,
        uint32 length,
        uint8 setting,
        uint256 ran,
        uint256 later
    ) public {
        uint256 for_ = bound(length, 1, 30 days);
        _start(bound(setting, 6, 12), for_, opened, owed);
        ran = bound(ran, 0, for_);
        later = bound(later, ran, for_ + 1 days);
        uint256 then = _at(owed, later);
        assertLe(then, _at(owed, ran), "it never rises");
        assertGe(then, owed, "nor falls below what is owed");
        assertEq(_at(owed, for_), owed, "and ends there");
    }
}
