// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibKeeperReward} from "../src/libraries/LibKeeperReward.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";

/// @dev Bare host for the reward library: its own Diamond storage, no facets.
contract KeeperRewardSizingHarness {
    function configure(address vpfi, uint256 budget, uint256 maxTipWei, uint256 maxPerCallVpfi) external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.cfgKeeperRewardEnabled = true;
        s.vpfiToken = vpfi;
        s.keeperRewardBudget = budget;
        s.cfgKeeperRewardMaxTipWei = maxTipWei;
        s.cfgKeeperRewardMaxPerCallVpfi = maxPerCallVpfi;
    }

    function pay(address keeper, bytes32 kind, uint256 gasUsed) external returns (uint256) {
        return LibKeeperReward.payVpfiReward(keeper, kind, gasUsed);
    }

    function budget() external view returns (uint256) {
        return LibVaipakam.storageSlot().keeperRewardBudget;
    }
}

/// @title KeeperRewardSizingTest
/// @notice #4350 — a keeper reward is sized at min(tx.gasprice, base fee +
///         the governed tip ceiling), never at the caller's own bid above it,
///         and one reward is clipped to the governed per-call ceiling, which
///         the paid event states.
contract KeeperRewardSizingTest is Test {
    event KeeperRewardPaid(
        address indexed keeper,
        bytes32 indexed actionKind,
        uint256 gasUsed,
        uint256 ethEquivalent,
        uint256 vpfiPaid,
        uint256 gasPrice,
        bool perCallCeilingHit
    );

    KeeperRewardSizingHarness internal h;
    ERC20Mock internal vpfi;
    address internal constant KEEPER = address(0xBEEF);
    bytes32 internal constant KIND = keccak256("autoExtend");
    uint256 internal constant BUDGET = 500_000e18;

    function setUp() public {
        h = new KeeperRewardSizingHarness();
        vpfi = new ERC20Mock("VPFI", "VPFI", 18);
        vpfi.mint(address(h), 1_000_000e18);
        h.configure(address(vpfi), BUDGET, 0, 0);
    }

    /// @dev VPFI for `gasUsed` at `price` and the default 2x multiplier.
    function _vpfiFor(uint256 gasUsed, uint256 price) internal pure returns (uint256 eth, uint256 v) {
        eth = (gasUsed * price * 20_000) / 10_000;
        v = (eth * 1e18) / LibKeeperReward.FIXED_VPFI_PER_ETH_RATE_WEI;
    }

    function test_aBidAboveBaseFeePlusTip_isSizedAtTheCap() public {
        vm.fee(10 gwei);
        vm.txGasPrice(1_000 gwei);
        (uint256 eth, uint256 v) = _vpfiFor(100_000, 12 gwei);
        vm.expectEmit(true, true, false, true, address(h));
        emit KeeperRewardPaid(KEEPER, KIND, 100_000, eth, v, 12 gwei, false);
        assertEq(h.pay(KEEPER, KIND, 100_000), v, "paid at base fee + default 2 gwei tip");
        assertEq(h.budget(), BUDGET - v);
    }

    function test_aBidUnderTheCap_isSizedAsBid() public {
        vm.fee(1 gwei);
        vm.txGasPrice(2 gwei);
        (, uint256 v) = _vpfiFor(100_000, 2 gwei);
        assertEq(h.pay(KEEPER, KIND, 100_000), v);
    }

    function test_zeroBaseFeeChain_theTipCeilingCarriesThePrice() public {
        h.configure(address(vpfi), BUDGET, 1 gwei, 0);
        vm.fee(0);
        vm.txGasPrice(50 gwei);
        (uint256 eth, uint256 v) = _vpfiFor(100_000, 1 gwei);
        vm.expectEmit(true, true, false, true, address(h));
        emit KeeperRewardPaid(KEEPER, KIND, 100_000, eth, v, 1 gwei, false);
        h.pay(KEEPER, KIND, 100_000);
    }

    function test_aRewardAboveThePerCallCeiling_isClippedAndSaysSo() public {
        vm.fee(10 gwei);
        vm.txGasPrice(12 gwei);
        uint256 ceiling = LibKeeperReward.DEFAULT_MAX_PER_CALL_VPFI;
        (uint256 eth, uint256 v) = _vpfiFor(10_000_000, 12 gwei);
        assertGt(v, ceiling, "the unclipped reward is above the ceiling");
        vm.expectEmit(true, true, false, true, address(h));
        emit KeeperRewardPaid(KEEPER, KIND, 10_000_000, eth, ceiling, 12 gwei, true);
        assertEq(h.pay(KEEPER, KIND, 10_000_000), ceiling);
        assertEq(h.budget(), BUDGET - ceiling, "only the clipped reward leaves the budget");
    }

    function test_aGovernedCeiling_replacesTheDefault() public {
        h.configure(address(vpfi), BUDGET, 0, 5e18);
        vm.fee(10 gwei);
        vm.txGasPrice(12 gwei);
        assertEq(h.pay(KEEPER, KIND, 10_000_000), 5e18);
    }
}
