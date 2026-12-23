// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibBasketInKind} from "../src/libraries/LibBasketInKind.sol";
import {LibFallback} from "../src/libraries/LibFallback.sol";

/// @title LibBasketInKindTest
/// @notice #4537 C4 — the per-leg in-kind split (design 3.5).
contract LibBasketInKindTest is Test {
    function _leg(uint256 amount, bool priced, uint256 num, uint256 den)
        internal
        pure
        returns (LibBasketInKind.LegIn memory)
    {
        return LibBasketInKind.LegIn({amount: amount, priced: priced, rate: LibFallback.Rate({num: num, den: den})});
    }

    /// @notice Two priced legs: the lender's slice and the treasury's share
    ///         come from each leg by its share of the priced value; the rest
    ///         is the borrower's, and each leg's three parts sum to it.
    function test_priced_proportionalSlices() public pure {
        LibBasketInKind.LegIn[] memory legs = new LibBasketInKind.LegIn[](2);
        legs[0] = _leg(100, true, 1, 1); // worth 100
        legs[1] = _leg(600, true, 2, 1); // 2 units per lending unit: worth 300
        (LibBasketInKind.LegSplit[] memory s, bool covered) = LibBasketInKind.split(legs, 200, 40);
        assertTrue(covered);
        assertEq(s[0].lender, 50, "leg 0 gives a quarter of the 200");
        assertEq(s[1].lender, 300, "leg 1 gives three quarters, 150 lending units at 2 per unit");
        assertEq(s[0].treasury, 10);
        assertEq(s[1].treasury, 60);
        for (uint256 i; i < 2; ++i) {
            assertEq(s[i].lender + s[i].treasury + s[i].borrower, legs[i].amount, "parts sum to the leg");
        }
    }

    /// @notice A leg with no price gives nothing while the priced legs cover
    ///         the lender: it is the borrower's whole.
    function test_unpriced_untouchedWhenCovered() public pure {
        LibBasketInKind.LegIn[] memory legs = new LibBasketInKind.LegIn[](2);
        legs[0] = _leg(500, true, 1, 1);
        legs[1] = _leg(77, false, 0, 0);
        (LibBasketInKind.LegSplit[] memory s, bool covered) = LibBasketInKind.split(legs, 200, 10);
        assertTrue(covered);
        assertEq(s[1].lender, 0);
        assertEq(s[1].treasury, 0);
        assertEq(s[1].borrower, 77);
    }

    /// @notice Priced legs short of the lender's due: every leg goes to the
    ///         lender whole, unpriced included; the treasury and borrower get
    ///         nothing.
    function test_short_everyLegToTheLender() public pure {
        LibBasketInKind.LegIn[] memory legs = new LibBasketInKind.LegIn[](2);
        legs[0] = _leg(100, true, 1, 1);
        legs[1] = _leg(77, false, 0, 0);
        (LibBasketInKind.LegSplit[] memory s, bool covered) = LibBasketInKind.split(legs, 200, 10);
        assertFalse(covered);
        assertEq(s[0].lender, 100);
        assertEq(s[1].lender, 77);
        assertEq(s[0].treasury + s[0].borrower + s[1].treasury + s[1].borrower, 0);
    }

    /// @notice Any legs and dues: each leg's parts sum to it, and when
    ///         covered the lender receives at least its due in value.
    function testFuzz_partsSumAndLenderWhole(uint96 a0, uint96 a1, uint64 due, uint64 tdue, uint8 r) public pure {
        LibBasketInKind.LegIn[] memory legs = new LibBasketInKind.LegIn[](2);
        legs[0] = _leg(a0, true, 1, 1);
        legs[1] = _leg(a1, true, uint256(r) + 1, 1);
        (LibBasketInKind.LegSplit[] memory s, bool covered) = LibBasketInKind.split(legs, due, tdue);
        uint256 lenderValue;
        for (uint256 i; i < 2; ++i) {
            assertEq(s[i].lender + s[i].treasury + s[i].borrower, legs[i].amount);
            lenderValue += LibFallback.toPrincipal(legs[i].rate, s[i].lender);
        }
        if (covered) assertGe(lenderValue + 2, due, "lender whole, within rounding");
    }
}
