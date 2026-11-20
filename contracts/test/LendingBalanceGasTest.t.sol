// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {console} from "forge-std/console.sol";
import {InstantMarketBase} from "./InstantMarketTest.t.sol";
import {InstantMarketFacet} from "../src/facets/InstantMarketFacet.sol";
import {InstantFillFacet} from "../src/facets/InstantFillFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {LenderIntentViewFacet} from "../src/facets/LenderIntentViewFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {MarketLedgerFacet} from "../src/facets/MarketLedgerFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title  LendingBalanceGasTest
/// @notice #3811 §16 — the gas of the lending-balance ledger at the TOP of
///         each governed range (32 active slots on one lending asset, 4
///         closing days) and at the bottom of the day range for reference:
///         a repayment, a single slot fill, an eight-fill instant borrow from
///         eight lenders, and the owner's steps and views. Each figure is
///         logged (run with `-vv`) and held under a ceiling, so a change that
///         makes a step at the top of a range much dearer fails here rather
///         than on a chain. The ceilings carry about 10% headroom over the
///         figures measured when the ledger was built (forge 1.5.1); they are
///         a regression bound, not a target.
contract LendingBalanceGasTest is InstantMarketBase {
    address[4] internal colls;

    function setUp() public override {
        super.setUp();
        colls[0] = mockCollateralERC20;
        for (uint256 i = 1; i < 4; ++i) {
            colls[i] = address(new ERC20Mock("GasColl", "GC", 18));
            mockOraclePrice(colls[i], 1e8, 8);
        }
        // The top of both governed ranges.
        vm.prank(owner);
        LenderIntentFacet(address(diamond)).setLendingSlotLimits(32, 4);
    }

    function _set(address who, address coll, uint8 slot, uint256 maxExposure, uint64 lendUntil) internal {
        vm.prank(who);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, coll, slot, maxExposure, 500, MAX_INIT_LTV_BPS, TERM, MIN_FILL, false, lendUntil,
            true, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
    }

    function _add(address who, uint256 amount) internal {
        ERC20Mock(mockERC20).mint(who, amount);
        vm.prank(who);
        ERC20(mockERC20).approve(address(diamond), amount);
        vm.prank(who);
        LendingBalanceFacet(address(diamond)).addLendingBalance(mockERC20, amount);
    }

    /// @dev A lender with eight active slots on the pair closing on `days_`
    ///      different days, a balance of 8000 and the instant consents on
    ///      slot 0. Ages nothing.
    function _lender(string memory name, uint8 days_) internal returns (address l) {
        l = _newParty(name);
        uint64 base = uint64(vm.getBlockTimestamp()) + 120 days;
        for (uint8 i; i < 8; ++i) _set(l, mockCollateralERC20, i, 1000 ether, base + uint64(i % days_) * 1 days);
        _add(l, 8000 ether);
        vm.prank(l);
        InstantMarketFacet(address(diamond)).setInstantSlot(
            mockERC20, mockCollateralERC20, 0, true, true, true, true, type(uint64).max
        );
    }

    /// @dev A repayment of a slot-held loan whose lender has eight active
    ///      slots closing on four different days (the top of the range), with
    ///      a balance large enough that its share falls at each of them: the
    ///      reconcile writes the most day places it can. The fill that opened
    ///      it is the single-source fill at the same top.
    function test_gas_repayWithFourClosingDays() public {
        (uint256 fillGas, uint256 repayGas) = _repayWithClosingDays(4);
        console.log("FILL_4_DAYS", fillGas);
        console.log("REPAY_4_DAYS", repayGas);
        assertLt(fillGas, FILL_CEILING, "fill at four closing days");
        assertLt(repayGas, REPAY_CEILING, "repay at four closing days");
    }

    /// @dev The same with every slot closing on one day, for reference.
    function test_gas_repayWithOneClosingDay() public {
        (uint256 fillGas, uint256 repayGas) = _repayWithClosingDays(1);
        console.log("FILL_1_DAY", fillGas);
        console.log("REPAY_1_DAY", repayGas);
        assertLt(fillGas, FILL_CEILING, "fill at one closing day");
        assertLt(repayGas, REPAY_CEILING, "repay at one closing day");
    }

    function _repayWithClosingDays(uint8 days_) internal returns (uint256 fillGas, uint256 repayGas) {
        address l = _lender(string.concat("gasLender", vm.toString(uint256(days_))), days_);
        _age();

        InstantFillFacet.InstantSource[] memory one = new InstantFillFacet.InstantSource[](1);
        one[0] = _src(l);
        vm.prank(taker);
        (, InstantMarketFacet.InstantFill[] memory f) =
            InstantMarketFacet(address(diamond)).borrowInstant(_req(1000 ether, 2000 ether, 700, 1000 ether), one);
        fillGas = vm.lastCallGas().gasTotalUsed;

        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(taker);
        RepayFacet(address(diamond)).repayLoan(f[0].loanId);
        repayGas = vm.lastCallGas().gasTotalUsed;

        (,, uint256 floor, uint256 available) =
            MarketLedgerFacet(address(diamond)).getLenderLedger(l, mockERC20);
        assertEq(floor, MIN_FILL, "floor");
        assertEq(available, 7000 ether, "the balance left is all available");
    }

    /// @dev An instant borrow filled from eight different lenders, each with
    ///      eight slots closing on four days (the top of the range).
    function test_gas_eightLenderBorrowWithFourClosingDays() public {
        uint256 g = _eightLenderBorrow(4);
        console.log("BORROW_8_LENDERS_4_DAYS", g);
        assertLt(g, BORROW8_CEILING, "eight-lender borrow at four closing days");
    }

    /// @dev The same with each lender's slots closing on one day, so the
    ///      difference is what the extra days cost across eight sources.
    function test_gas_eightLenderBorrowWithOneClosingDay() public {
        uint256 g = _eightLenderBorrow(1);
        console.log("BORROW_8_LENDERS_1_DAY", g);
        assertLt(g, BORROW8_CEILING, "eight-lender borrow at one closing day");
    }

    function _eightLenderBorrow(uint8 days_) internal returns (uint256 gasUsed) {
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](8);
        for (uint256 i; i < 8; ++i) {
            srcs[i] = _src(_lender(string.concat("gasEight", vm.toString(i), "_", vm.toString(uint256(days_))), days_));
        }
        _age();
        vm.prank(taker);
        (, InstantMarketFacet.InstantFill[] memory f) =
            InstantMarketFacet(address(diamond)).borrowInstant(_req(8000 ether, 16_000 ether, 700, 8000 ether), srcs);
        gasUsed = vm.lastCallGas().gasTotalUsed;
        assertEq(f.length, 8, "eight fills");
    }

    /// @dev Instant borrows of 1, 2, 4 and 8 fills from as many lenders
    ///      (each with four closing days), by a taker who has borrowed once
    ///      already, so the figures carry no one-time vault set-up. Logged
    ///      for the per-transaction gas limit question; run with
    ///      `--isolate` for cold per-transaction accounting.
    function test_gas_borrowSizes() public {
        // A first borrow, so the taker's vault and approvals already exist.
        _nLenderBorrow(4, 1, "warm");
        console.log("BORROW_1_FILL", _nLenderBorrow(4, 1, "a"));
        console.log("BORROW_2_FILLS", _nLenderBorrow(4, 2, "b"));
        console.log("BORROW_4_FILLS", _nLenderBorrow(4, 4, "c"));
        console.log("BORROW_8_FILLS", _nLenderBorrow(4, 8, "d"));
    }

    function _nLenderBorrow(uint8 days_, uint256 n, string memory tag) internal returns (uint256 gasUsed) {
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](n);
        for (uint256 i; i < n; ++i) {
            srcs[i] = _src(_lender(string.concat("gasN", tag, vm.toString(i)), days_));
        }
        _age();
        vm.prank(taker);
        (, InstantMarketFacet.InstantFill[] memory f) = InstantMarketFacet(address(diamond)).borrowInstant(
            _req(n * 1000 ether, n * 2000 ether, 700, n * 1000 ether), srcs
        );
        gasUsed = vm.lastCallGas().gasTotalUsed;
        assertEq(f.length, n, "fills");
    }

    /// @dev The owner's steps and views with 32 active slots on one lending
    ///      asset (four collateral assets, eight slots each), spread over
    ///      four closing days.
    function test_gas_ownerStepsWithThirtyTwoSlots() public {
        address l = _newParty("gasLender32");
        uint64 base = uint64(vm.getBlockTimestamp()) + 120 days;
        uint256 lastSet;
        for (uint256 c; c < 4; ++c) {
            for (uint8 i; i < 8; ++i) {
                _set(l, colls[c], i, 1000 ether, base + uint64(i % 4) * 1 days);
                lastSet = vm.lastCallGas().gasTotalUsed;
            }
        }
        console.log("SET_32ND_SLOT", lastSet);
        _add(l, 10_000 ether);
        uint256 addGas = vm.lastCallGas().gasTotalUsed;
        console.log("ADD_32_SLOTS", addGas);

        _set(l, colls[3], 7, 2000 ether, base + 3 days); // a re-set at the limit
        uint256 resetGas = vm.lastCallGas().gasTotalUsed;
        console.log("RESET_32_SLOTS", resetGas);

        vm.prank(l);
        LendingBalanceFacet(address(diamond)).withdrawLendingBalance(l, mockERC20, 1000 ether);
        uint256 withdrawGas = vm.lastCallGas().gasTotalUsed;
        console.log("WITHDRAW_32_SLOTS", withdrawGas);

        vm.prank(l);
        LenderIntentFacet(address(diamond)).cancelLenderIntent(mockERC20, colls[0], 0);
        uint256 cancelGas = vm.lastCallGas().gasTotalUsed;
        console.log("CANCEL_32_SLOTS", cancelGas);

        MarketLedgerFacet(address(diamond)).getLenderLedger(l, mockERC20);
        uint256 ledgerView = vm.lastCallGas().gasTotalUsed;
        console.log("VIEW_LENDER_LEDGER", ledgerView);
        LenderIntentViewFacet(address(diamond)).getLenderIntentsByOwner(l, 0, 32);
        uint256 ownerView = vm.lastCallGas().gasTotalUsed;
        console.log("VIEW_OWNER_SLOTS", ownerView);
        LenderIntentViewFacet(address(diamond)).getFundedBalances(0, 10);
        uint256 feedView = vm.lastCallGas().gasTotalUsed;
        console.log("VIEW_FUNDED_FEED", feedView);

        assertLt(lastSet, STEP_CEILING, "set at 32 slots");
        assertLt(addGas, STEP_CEILING, "add at 32 slots");
        assertLt(resetGas, STEP_CEILING, "re-set at 32 slots");
        assertLt(withdrawGas, STEP_CEILING, "withdraw at 32 slots");
        assertLt(cancelGas, STEP_CEILING, "cancel at 32 slots");
        assertLt(ledgerView, VIEW_CEILING, "lender ledger view");
        assertLt(ownerView, VIEW_CEILING, "owner slots view");
        assertLt(feedView, VIEW_CEILING, "funded-balance feed");
    }

    /// @dev Measured on forge 1.5.1 when the ledger was built (it reads
    ///      about 3% under the CI pin): fill 6.33M at four days, repay 837k
    ///      at four days, eight-lender borrow 39.4M, the dearest owner step
    ///      (set the 32nd slot) 1.03M, the dearest view (owner slots) 940k.
    uint256 internal constant FILL_CEILING = 7_000_000;
    uint256 internal constant REPAY_CEILING = 925_000;
    uint256 internal constant BORROW8_CEILING = 43_500_000;
    uint256 internal constant STEP_CEILING = 1_140_000;
    uint256 internal constant VIEW_CEILING = 1_040_000;
}
