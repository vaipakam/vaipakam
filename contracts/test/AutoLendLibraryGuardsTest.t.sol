// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibBorrowing} from "../src/libraries/LibBorrowing.sol";
import {LibMarketLedger} from "../src/libraries/LibMarketLedger.sol";

/// @dev Runs the two library guards against its own storage, the layout
///      every facet shares.
contract AutoLendGuardHarness {
    /// @notice Take the borrowing walk lock `times` times in one call,
    ///         releasing it between takes when `release` is set.
    function walk(uint256 times, bool release) external {
        for (uint256 i; i < times; ++i) {
            LibBorrowing.enterWalk();
            if (release) LibBorrowing.exitWalk();
        }
    }

    /// @notice Record, for one lender and lending asset, one slot per entry
    ///         of `lendUntil` (each on its own collateral asset, numbered
    ///         from `first`), each with `exposure` of room.
    function syncSlots(
        address owner,
        address lendingAsset,
        uint160 first,
        uint64[] calldata lendUntil,
        uint256 exposure
    ) external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        for (uint256 i; i < lendUntil.length; ++i) {
            address collateral = address(first + uint160(i));
            bytes32 ik = LibVaipakam.intentKeyHash(owner, lendingAsset, collateral, 0);
            LibVaipakam.LenderIntent storage intent = s.lenderIntent[owner][lendingAsset][collateral][0];
            intent.active = true;
            intent.maxExposure = exposure;
            intent.minFillAmount = 1;
            intent.lendUntil = lendUntil[i];
            LibMarketLedger.syncSlotRoom(s, owner, lendingAsset, ik, intent, 0);
        }
    }

    /// @notice The lender's used closing-day places on the asset.
    function dayCount(address owner, address lendingAsset) external view returns (uint8) {
        return LibVaipakam.storageSlot().lenderLedger[owner][lendingAsset].dayCount;
    }
}

/**
 * @title  AutoLendLibraryGuardsTest
 * @notice The two Auto-lend library refusals no facet path is expected to
 *         reach, each shown at the library: a second borrowing walk inside
 *         a running one (#3808) and a closing day beyond the lender's
 *         record (#3811), which slot setting refuses before it can happen.
 */
contract AutoLendLibraryGuardsTest is Test {
    AutoLendGuardHarness internal h;
    address internal constant LENDER = address(0xA11CE);
    address internal constant ASSET = address(0xA55E7);

    function setUp() public {
        h = new AutoLendGuardHarness();
        vm.warp(400 days);
    }

    /// @notice A walk started while one runs is refused.
    function test_3808_SecondWalkInsideOneIsRefused() public {
        vm.expectRevert(LibBorrowing.BorrowingWalkActive.selector);
        h.walk(2, false);
    }

    /// @notice A released lock may be taken again in the same transaction.
    function test_3808_ReleasedWalkMayStartAgain() public {
        h.walk(3, true);
    }

    /// @notice A lender's record holds `LEDGER_DAY_SLOTS` distinct closing
    ///         days; one more is refused, naming the lender and the asset.
    function test_3811_ClosingDayBeyondTheRecordIsRefused() public {
        uint256 n = LibVaipakam.LEDGER_DAY_SLOTS;
        uint64[] memory until = new uint64[](n);
        for (uint256 i; i < n; ++i) {
            until[i] = uint64(block.timestamp + (i + 3) * 1 days);
        }
        h.syncSlots(LENDER, ASSET, 0x1000, until, 100e18);
        assertEq(h.dayCount(LENDER, ASSET), n, "every place used");

        uint64[] memory one = new uint64[](1);
        one[0] = uint64(block.timestamp + (n + 3) * 1 days);
        vm.expectRevert(abi.encodeWithSelector(LibMarketLedger.LedgerClosingDaysFull.selector, LENDER, ASSET));
        h.syncSlots(LENDER, ASSET, 0x2000, one, 100e18);
    }

    /// @notice A slot closing on a day already in the record shares its place.
    function test_3811_SharedClosingDayTakesNoNewPlace() public {
        uint256 n = LibVaipakam.LEDGER_DAY_SLOTS;
        uint64[] memory until = new uint64[](n + 1);
        for (uint256 i; i < n; ++i) {
            until[i] = uint64(block.timestamp + (i + 3) * 1 days);
        }
        until[n] = until[0];
        h.syncSlots(LENDER, ASSET, 0x1000, until, 100e18);
        assertEq(h.dayCount(LENDER, ASSET), n, "the shared day uses one place");
    }
}
