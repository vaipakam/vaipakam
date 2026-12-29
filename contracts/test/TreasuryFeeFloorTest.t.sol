// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {Vm} from "forge-std/Vm.sol";
import {TreasuryFeeFacet} from "../src/facets/TreasuryFeeFacet.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {ITreasuryFeeHost} from "../src/interfaces/ITreasuryFeeHost.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {LibFeeLevels} from "../src/libraries/LibFeeLevels.sol";

/// @title  TreasuryFeeFloorTest
/// @notice #3649 stage 3 / #4226 — the split between the treasury and the
///         reserve (`ShortfallReserveDesign.md` section 8): an initiation
///         fee's remainder and an extension's added fee at the treasury's
///         part of the remainder (default half), an interest share at its
///         floor (1% of the interest), every other fee the treasury's whole.
///         The reserve's part is counted as held by the treasury until a
///         reserve is named.
contract TreasuryFeeFloorTest is SetupTest {
    event TreasuryFeeSplit(
        uint256 indexed loanId,
        address indexed asset,
        ITreasuryFeeHost.FeeKind indexed kind,
        uint256 treasuryPart,
        uint256 reservePart
    );

    /// @dev The loan the pushed fees are named for.
    uint256 internal constant LOAN = 77;

    address internal treasury;
    TreasuryFeeFacet internal host;
    FeeLevelsFacet internal levels;
    ConfigFacet internal config;

    function setUp() public {
        setupHelper();
        treasury = makeAddr("floorTreasury");
        LibTestVaultBeacon.setTreasury(address(diamond), treasury);
        host = TreasuryFeeFacet(address(diamond));
        levels = FeeLevelsFacet(address(diamond));
        config = ConfigFacet(address(diamond));
    }

    /// @dev The share a test loan opened with: the 10% default.
    uint256 internal constant SHARE = 1000;

    function _basis(ITreasuryFeeHost.FeeKind kind, uint256 base)
        internal
        pure
        returns (ITreasuryFeeHost.FeeBasis memory)
    {
        return ITreasuryFeeHost.FeeBasis(kind, base, kind == ITreasuryFeeHost.FeeKind.Interest ? SHARE : 0);
    }

    function _push(uint256 amount, ITreasuryFeeHost.FeeKind kind, uint256 base) internal returns (uint256 accrued) {
        ERC20Mock(mockERC20).mint(address(diamond), amount);
        vm.prank(address(diamond));
        accrued = host.collectFeeFromDiamond(mockERC20, amount, LOAN, _basis(kind, base));
    }

    /// @dev {_push} with the split event expected from the host call itself
    ///      (the mint's Transfer comes first, so the expectation is set after it).
    function _pushExpect(
        uint256 amount,
        ITreasuryFeeHost.FeeKind kind,
        uint256 base,
        uint256 treasuryPart,
        uint256 reservePart
    ) internal {
        ERC20Mock(mockERC20).mint(address(diamond), amount);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit TreasuryFeeSplit(LOAN, mockERC20, kind, treasuryPart, reservePart);
        vm.prank(address(diamond));
        host.collectFeeFromDiamond(mockERC20, amount, LOAN, _basis(kind, base));
    }

    function _held() internal view returns (uint256) {
        return host.getReservePartHeldByTreasury(mockERC20);
    }

    // ── The split ────────────────────────────────────────────────────────

    /// An initiation remainder of 12 is split half and half: 6 and 6. Both
    /// go to the treasury today.
    function test_initiationRemainder_halfAndHalf() public {
        _pushExpect(12 ether, ITreasuryFeeHost.FeeKind.Initiation, 0, 6 ether, 6 ether);
        assertEq(_held(), 6 ether, "the reserve's part is counted");
        assertEq(ERC20Mock(mockERC20).balanceOf(treasury), 12 ether, "the treasury holds the whole fee today");
    }

    /// The treasury's part rounds up, so it is never short by rounding.
    function test_treasuryPartRoundsUp() public {
        _pushExpect(3, ITreasuryFeeHost.FeeKind.Initiation, 0, 2, 1);
        _pushExpect(1, ITreasuryFeeHost.FeeKind.Initiation, 0, 1, 0);
    }

    /// The treasury's part of the remainder is a setting: at 75% a
    /// remainder of 100 sends 75 to the treasury and 25 to the reserve.
    function test_remainderSplit_followsTheSetting() public {
        levels.setTreasuryFeeSplit(7500, 0);
        _pushExpect(100 ether, ITreasuryFeeHost.FeeKind.Initiation, 0, 75 ether, 25 ether);
        levels.setTreasuryFeeSplit(2500, 0);
        _pushExpect(100 ether, ITreasuryFeeHost.FeeKind.Extension, 0, 25 ether, 75 ether);
    }

    /// The 10% share of 1,000 interest is 100: the floor is 1% of the
    /// interest (10), the reserve's part 90.
    function test_interestShare_floorOnTheInterest() public {
        _pushExpect(100 ether, ITreasuryFeeHost.FeeKind.Interest, 1_000 ether, 10 ether, 90 ether);
        assertEq(_held(), 90 ether);
    }

    /// An extension's added fee carries no slices: split like a remainder.
    function test_extensionFee_splitLikeARemainder() public {
        _pushExpect(5 ether, ITreasuryFeeHost.FeeKind.Extension, 0, 2.5 ether, 2.5 ether);
        assertEq(_held(), 2.5 ether);
    }

    /// Every other fee is the treasury's whole and is not split.
    function test_otherFee_treasuryWhole_noSplitEvent() public {
        vm.recordLogs();
        _push(5 ether, ITreasuryFeeHost.FeeKind.Other, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(logs[i].topics.length == 0 || logs[i].topics[0] != TreasuryFeeSplit.selector, "not split");
        }
        assertEq(_held(), 0);
        assertEq(ERC20Mock(mockERC20).balanceOf(treasury), 5 ether);
    }

    /// One extension from 30 to 365 days and the same extension made in
    /// steps send the same totals to each side (design test 8): an added
    /// fee is split at the same part whatever its size.
    function test_extensionInStepsMatchesOneStep() public {
        _push(80 ether, ITreasuryFeeHost.FeeKind.Extension, 0);
        uint256 oneStep = _held();
        assertEq(oneStep, 40 ether);
        // A fresh asset for the stepped path.
        ERC20Mock other = new ERC20Mock("O", "O", 18);
        address asset = address(other);
        other.mint(address(diamond), 80 ether);
        vm.startPrank(address(diamond));
        for (uint256 i; i < 8; ++i) {
            host.collectFeeFromDiamond(asset, 10 ether, 0, _basis(ITreasuryFeeHost.FeeKind.Extension, 0));
        }
        vm.stopPrank();
        assertEq(host.getReservePartHeldByTreasury(asset), oneStep, "same reserve total");
    }

    /// A loan keeps the share it opened with, so the setters' half rule
    /// alone does not hold for an older loan. The host caps the interest
    /// floor at half of that loan's own share: a loan opened at a 2% share,
    /// collected after the share is raised to 10% and the floor to 5%,
    /// still sends half its undiscounted fee to the reserve.
    function test_interestFloor_cappedAtHalfTheLoansOwnShare() public {
        levels.setTreasuryFeeSplit(5000, 500);
        // 1,000 interest at the loan's 2% share: a 20 fee. The floor in force
        // would be 50; half the loan's share is 10.
        ERC20Mock(mockERC20).mint(address(diamond), 20 ether);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit TreasuryFeeSplit(LOAN, mockERC20, ITreasuryFeeHost.FeeKind.Interest, 10 ether, 10 ether);
        vm.prank(address(diamond));
        host.collectFeeFromDiamond(
            mockERC20, 20 ether, LOAN, ITreasuryFeeHost.FeeBasis(ITreasuryFeeHost.FeeKind.Interest, 1_000 ether, 200)
        );
        assertEq(_held(), 10 ether, "the reserve keeps half");
    }

    /// The cap rounds down, so the reserve's half is never short by rounding.
    function test_interestFloorCap_roundsDown() public {
        levels.setTreasuryFeeSplit(5000, 500);
        // 1,001 wei of interest at a 1% share: a 10 wei fee, half of it 5.005
        // wei, so the treasury keeps 5 and the reserve 5.
        _pushBasis(10, ITreasuryFeeHost.FeeBasis(ITreasuryFeeHost.FeeKind.Interest, 1001, 100));
        assertEq(_held(), 5);
    }

    function _pushBasis(uint256 amount, ITreasuryFeeHost.FeeBasis memory basis) internal {
        ERC20Mock(mockERC20).mint(address(diamond), amount);
        vm.prank(address(diamond));
        host.collectFeeFromDiamond(mockERC20, amount, 0, basis);
    }

    /// The host stays Diamond-only.
    function test_hostIsDiamondOnly() public {
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        host.collectFeeFromDiamond(mockERC20, 1, 0, _basis(ITreasuryFeeHost.FeeKind.Interest, 1));
    }

    // ── Settings ─────────────────────────────────────────────────────────

    function test_splitDefaults() public view {
        (uint256 r, uint256 i) = levels.getTreasuryFeeSplit();
        assertEq(r, 5000, "half of a remainder");
        assertEq(i, 100, "1% of the interest");
    }

    function test_setSplit_appliesAndRestores() public {
        vm.expectEmit(true, false, false, true, address(diamond));
        emit FeeLevelsFacet.TreasuryFeeSplitSet(address(this), 5000, 100, 6000, 200);
        levels.setTreasuryFeeSplit(6000, 200);
        (uint256 r, uint256 i) = levels.getTreasuryFeeSplit();
        assertEq(r, 6000);
        assertEq(i, 200);
        _pushExpect(100 ether, ITreasuryFeeHost.FeeKind.Interest, 1_000 ether, 20 ether, 80 ether);
        levels.setTreasuryFeeSplit(5000, 0);
        (r, i) = levels.getTreasuryFeeSplit();
        assertEq(r, 5000);
        assertEq(i, 100, "0 restores the interest floor's default");
    }

    function test_setSplit_bounds() public {
        vm.expectRevert(abi.encodeWithSelector(FeeLevelsFacet.InvalidTreasuryFeeSplit.selector, 2499, 100));
        levels.setTreasuryFeeSplit(2499, 100);
        vm.expectRevert(abi.encodeWithSelector(FeeLevelsFacet.InvalidTreasuryFeeSplit.selector, 7501, 100));
        levels.setTreasuryFeeSplit(7501, 100);
        vm.expectRevert(abi.encodeWithSelector(FeeLevelsFacet.InvalidTreasuryFeeSplit.selector, 0, 100));
        levels.setTreasuryFeeSplit(0, 100);
        vm.expectRevert(abi.encodeWithSelector(FeeLevelsFacet.InvalidTreasuryFeeSplit.selector, 5000, 501));
        levels.setTreasuryFeeSplit(5000, 501);
        levels.setTreasuryFeeSplit(2500, 500); // half of the 10% share
        levels.setTreasuryFeeSplit(7500, 500);
    }

    /// The half rule (design thread 2026-11-17) on the interest share: its
    /// floor may not exceed half the share, checked from both sides, so the
    /// reserve's part never closes.
    function test_halfRule_bothSides() public {
        levels.setTreasuryFeeBps(400);
        vm.expectRevert(abi.encodeWithSelector(FeeLevelsFacet.InvalidTreasuryFeeSplit.selector, 5000, 201));
        levels.setTreasuryFeeSplit(5000, 201);
        // The share may not fall below twice the floor in force.
        vm.expectRevert(abi.encodeWithSelector(
                FeeLevelsFacet.FeeOutOfRange.selector, LibFeeLevels.Fee.InterestShare, 0, 199, 200, 1500
            ));
        levels.setTreasuryFeeBps(199);
        levels.setTreasuryFeeBps(200);
    }

    function test_setSplit_adminOnly() public {
        vm.prank(makeAddr("stranger"));
        vm.expectRevert();
        levels.setTreasuryFeeSplit(5000, 100);
    }
}
