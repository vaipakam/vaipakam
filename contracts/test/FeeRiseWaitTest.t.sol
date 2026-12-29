// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {LibFeeLevels} from "../src/libraries/LibFeeLevels.sol";
import {HelperTest} from "./HelperTest.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";

/**
 * @title  FeeRiseWaitTest
 * @notice When a change of a fee applies (PLT-130, PLT-132). A change that
 *         makes any payer pay more waits 30 days from its announcement, on
 *         every fee; a change that does not applies at once. Before the first
 *         opening nothing waits, and a test network waits an hour. One table
 *         covers every member of `LibFeeLevels.Fee`, so a new fee fails
 *         {test_theTableNamesEveryFee} until it has its row.
 */
contract FeeRiseWaitTest is Test {
    VaipakamDiamond internal diamond;
    FeeLevelsFacet internal fees;

    address internal constant ASSET = address(0xA55E7);
    uint256 internal constant MAINNET = 8453;
    uint256 internal constant TESTNET = 84532;
    uint64 internal constant WAIT = 30 days;

    /// @dev One fee's row: a call that sets a middle figure, one that raises
    ///      it, one that lowers it, and each one's figure as reported.
    struct Row {
        bytes mid;
        bytes rise;
        bytes cut;
        uint256[] midParts;
        uint256[] riseParts;
        uint256[] cutParts;
    }

    function setUp() public {
        vm.chainId(MAINNET);
        vm.warp(1_800_000_000);
        diamond = new VaipakamDiamond(address(this), ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        HelperTest h = new HelperTest();
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](3);
        cuts[0] = _cut(ArtifactDeploy.deploy(type(AccessControlFacet).name), h.getAccessControlFacetSelectors());
        cuts[1] = _cut(ArtifactDeploy.deploy(type(FeeLevelsFacet).name), h.getFeeLevelsFacetSelectors());
        cuts[2] = _cut(ArtifactDeploy.deploy(type(AdminFacet).name), h.getAdminFacetSelectors());
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        AccessControlFacet(address(diamond)).initializeAccessControl();
        fees = FeeLevelsFacet(address(diamond));
    }

    // ─── The table ───────────────────────────────────────────────────────

    function _row(LibFeeLevels.Fee fee) internal pure returns (Row memory r) {
        if (fee == LibFeeLevels.Fee.OpeningFee) {
            r.mid = abi.encodeCall(FeeLevelsFacet.setLoanInitiationFee, (20, 30, 80, 120));
            r.rise = abi.encodeCall(FeeLevelsFacet.setLoanInitiationFee, (20, 30, 80, 130));
            r.cut = abi.encodeCall(FeeLevelsFacet.setLoanInitiationFee, (20, 40, 80, 110));
            r.midParts = _four(20, 30, 80, 120);
            r.riseParts = _four(20, 30, 80, 130);
            r.cutParts = _four(20, 40, 80, 110);
        } else if (fee == LibFeeLevels.Fee.InterestShare) {
            _one(r, FeeLevelsFacet.setTreasuryFeeBps.selector, 1000, 1200, 800);
        } else if (fee == LibFeeLevels.Fee.HandlingFee) {
            _one(r, FeeLevelsFacet.setLiquidationHandlingFeeBps.selector, 200, 300, 100);
        } else if (fee == LibFeeLevels.Fee.CallerReward) {
            _two(r, FeeLevelsFacet.setCallerReward.selector, [600, 300, 700, 300, 600, uint256(200)]);
        } else if (fee == LibFeeLevels.Fee.FallbackSplit) {
            _two(r, FeeLevelsFacet.setFallbackSplit.selector, [300, 200, 300, 250, 200, uint256(200)]);
        } else if (fee == LibFeeLevels.Fee.MatchFee) {
            _one(r, FeeLevelsFacet.setInternalMatchFeeBps.selector, 150, 250, 0);
        } else if (fee == LibFeeLevels.Fee.NotificationFee) {
            _one(r, FeeLevelsFacet.setNotificationFee.selector, 0.5 ether, 0.6 ether, 0.4 ether);
        } else if (fee == LibFeeLevels.Fee.DiscountTable) {
            // A smaller discount is a rise, and so is a tier that starts later.
            uint256[4] memory at = [uint256(100 ether), 1000 ether, 5000 ether, 20_000 ether];
            uint256[4] memory later = [uint256(200 ether), 1000 ether, 5000 ether, 20_000 ether];
            r.mid = abi.encodeCall(FeeLevelsFacet.setVpfiDiscountTable, ([uint16(1000), 1500, 2000, 2400], at));
            r.rise = abi.encodeCall(FeeLevelsFacet.setVpfiDiscountTable, ([uint16(1000), 1500, 2000, 2400], later));
            r.cut = abi.encodeCall(FeeLevelsFacet.setVpfiDiscountTable, ([uint16(1000), 1500, 2000, 3000], at));
            r.midParts = _table(1000, 1500, 2000, 2400, at);
            r.riseParts = _table(1000, 1500, 2000, 2400, later);
            r.cutParts = _table(1000, 1500, 2000, 3000, at);
        } else if (fee == LibFeeLevels.Fee.InvitedReduction) {
            // The invited borrower's reduction: a smaller one is the rise.
            _one(r, FeeLevelsFacet.setInvitedReductionBps.selector, 1000, 500, 2000);
        } else if (fee == LibFeeLevels.Fee.FlashPlatformShare) {
            _one(r, FeeLevelsFacet.setFlashPlatformShareBps.selector, 300, 500, 0);
        } else if (fee == LibFeeLevels.Fee.AssetRewardCap) {
            // No limit (0) counts as the highest.
            bytes4 sel = FeeLevelsFacet.setAssetRewardCapBps.selector;
            (r.mid, r.rise, r.cut) = (
                abi.encodeWithSelector(sel, ASSET, 200), abi.encodeWithSelector(sel, ASSET, 0), abi.encodeWithSelector(sel, ASSET, 100)
            );
            (r.midParts, r.riseParts, r.cutParts) = (_list(200), _list(0), _list(100));
        }
    }

    function test_theTableNamesEveryFee() public pure {
        assertEq(uint256(type(LibFeeLevels.Fee).max) + 1, LibFeeLevels.FEE_COUNT);
        for (uint256 i; i < LibFeeLevels.FEE_COUNT; ++i) {
            assertGt(_row(LibFeeLevels.Fee(i)).mid.length, 0, "every fee has its row");
        }
    }

    // ─── A rise waits, a cut does not ────────────────────────────────────

    /// Every fee: announced with its date, still the old figure one second
    /// before it, the new one from the date on with nobody writing anything.
    function test_everyFee_aRiseAppliesOnItsDate() public {
        _open();
        for (uint256 i; i < LibFeeLevels.FEE_COUNT; ++i) {
            uint256 state = vm.snapshotState();
            LibFeeLevels.Fee fee = LibFeeLevels.Fee(i);
            Row memory r = _row(fee);
            uint64 at = uint64(vm.getBlockTimestamp()) + WAIT;
            vm.expectEmit(address(diamond));
            emit LibFeeLevels.FeeRiseAnnounced(fee, _assetOf(fee), r.midParts, r.riseParts, at);
            _do(r.rise);
            _assertWaiting(fee, r.midParts, r.riseParts, at);
            assertEq(fees.isFeeRiseWaiting(), fee != LibFeeLevels.Fee.AssetRewardCap, "an asset's own limit is read on its own");

            vm.warp(at - 1);
            _assertWaiting(fee, r.midParts, r.riseParts, at);
            vm.warp(at);
            _assertInForce(fee, r.riseParts);
            assertFalse(fees.isFeeRiseWaiting(), "nothing waits any more");
            vm.revertToState(state);
        }
    }

    function test_everyFee_aCutAppliesAtOnce() public {
        _open();
        for (uint256 i; i < LibFeeLevels.FEE_COUNT; ++i) {
            uint256 state = vm.snapshotState();
            LibFeeLevels.Fee fee = LibFeeLevels.Fee(i);
            Row memory r = _row(fee);
            vm.expectEmit(address(diamond));
            emit LibFeeLevels.FeeLevelChanged(fee, _assetOf(fee), r.midParts, r.cutParts);
            _do(r.cut);
            _assertInForce(fee, r.cutParts);
            vm.revertToState(state);
        }
    }

    /// A cut while a rise waits: the rise is dropped, by name, and the cut
    /// applies at once.
    function test_everyFee_aCutDropsTheWaitingRise() public {
        _open();
        for (uint256 i; i < LibFeeLevels.FEE_COUNT; ++i) {
            uint256 state = vm.snapshotState();
            LibFeeLevels.Fee fee = LibFeeLevels.Fee(i);
            Row memory r = _row(fee);
            uint64 at = uint64(vm.getBlockTimestamp()) + WAIT;
            _do(r.rise);
            vm.warp(at - 1);
            vm.expectEmit(address(diamond));
            emit LibFeeLevels.FeeRiseDropped(fee, _assetOf(fee), r.riseParts, at, false);
            _do(r.cut);
            _assertInForce(fee, r.cutParts);
            vm.warp(uint256(at) + 1);
            _assertInForce(fee, r.cutParts);
            vm.revertToState(state);
        }
    }

    /// The date passed and nobody wrote: a change after it is compared with
    /// the figure that applies, so going back is a cut and applies at once,
    /// and setting the same figure again changes nothing.
    function test_everyFee_afterTheDate_comparedWithWhatApplies() public {
        _open();
        for (uint256 i; i < LibFeeLevels.FEE_COUNT; ++i) {
            uint256 state = vm.snapshotState();
            LibFeeLevels.Fee fee = LibFeeLevels.Fee(i);
            Row memory r = _row(fee);
            _do(r.rise);
            vm.warp(vm.getBlockTimestamp() + WAIT);
            uint256 due = vm.snapshotState();

            _do(r.rise);
            _assertInForce(fee, r.riseParts);

            vm.revertToState(due);
            vm.expectEmit(address(diamond));
            emit LibFeeLevels.FeeLevelChanged(fee, _assetOf(fee), r.riseParts, r.midParts);
            _do(r.mid);
            _assertInForce(fee, r.midParts);
            // The old figure applies again, so the same rise waits again.
            uint64 at = uint64(vm.getBlockTimestamp()) + WAIT;
            _do(r.rise);
            _assertWaiting(fee, r.midParts, r.riseParts, at);
            vm.revertToState(state);
        }
    }

    /// Announcing again starts the wait again: nobody can announce early and
    /// put another figure in later.
    function test_aSecondRiseStartsTheWaitAgain() public {
        _open();
        fees.setTreasuryFeeBps(1100);
        uint64 first = uint64(vm.getBlockTimestamp()) + WAIT;
        vm.warp(first - 1);
        vm.expectEmit(address(diamond));
        emit LibFeeLevels.FeeRiseDropped(LibFeeLevels.Fee.InterestShare, address(0), _list(1100), first, true);
        fees.setTreasuryFeeBps(1500);
        uint64 second = uint64(vm.getBlockTimestamp()) + WAIT;
        vm.warp(first);
        _assertWaiting(LibFeeLevels.Fee.InterestShare, _list(1000), _list(1500), second);
        vm.warp(second);
        _assertInForce(LibFeeLevels.Fee.InterestShare, _list(1500));
    }

    // ─── What counts as a rise ───────────────────────────────────────────

    /// One part up and the others down: the whole change waits, and none of
    /// its parts applies early.
    function test_aMixedChangeWaitsWhole() public {
        _open();
        uint64 at = uint64(vm.getBlockTimestamp()) + WAIT;
        // The first rate falls to zero, the first period gets shorter.
        fees.setLoanInitiationFee(0, 29, 0, 0);
        _assertWaiting(LibFeeLevels.Fee.OpeningFee, _four(20, 30, 80, 120), _four(0, 29, 0, 0), at);
        fees.setCallerReward(500, 400);
        _assertWaiting(LibFeeLevels.Fee.CallerReward, _pair(600, 300), _pair(500, 400), at);
        fees.setFallbackSplit(400, 100);
        _assertWaiting(LibFeeLevels.Fee.FallbackSplit, _pair(300, 200), _pair(400, 100), at);
    }

    /// Each part of the opening fee on its own.
    function test_openingFee_everyPartCounts() public {
        _open();
        uint16[4][4] memory next =
            [[uint16(21), 30, 80, 120], [uint16(20), 29, 80, 120], [uint16(20), 30, 81, 120], [uint16(20), 30, 80, 121]];
        for (uint256 i; i < 4; ++i) {
            uint256 state = vm.snapshotState();
            fees.setLoanInitiationFee(next[i][0], next[i][1], next[i][2], next[i][3]);
            assertTrue(fees.isFeeRiseWaiting(), "a rise");
            (uint256 before,,) = fees.quoteLoanInitiationFee(10_000 ether, 200);
            vm.warp(vm.getBlockTimestamp() + WAIT);
            (uint256 then_,,) = fees.quoteLoanInitiationFee(10_000 ether, 200);
            assertGe(then_, before, "never less");
            vm.revertToState(state);
        }
    }

    /// Setting 0 asks for the default. Where the default is the higher figure
    /// that is a rise like any other, announced with the figure itself.
    function test_theDefaultCanBeTheRise() public {
        fees.setTreasuryFeeBps(800);
        fees.setLiquidationHandlingFeeBps(100);
        fees.setNotificationFee(0.2 ether);
        _open();
        uint64 at = uint64(vm.getBlockTimestamp()) + WAIT;
        fees.setTreasuryFeeBps(0);
        _assertWaiting(LibFeeLevels.Fee.InterestShare, _list(800), _list(1000), at);
        fees.setLiquidationHandlingFeeBps(0);
        _assertWaiting(LibFeeLevels.Fee.HandlingFee, _list(100), _list(200), at);
        fees.setNotificationFee(0);
        _assertWaiting(LibFeeLevels.Fee.NotificationFee, _list(0.2 ether), _list(0.5 ether), at);
    }

    /// An asset that never had a limit gets one: a cut, at once. Taking it
    /// away is a rise.
    function test_assetLimit_noneIsTheHighest() public {
        _open();
        address other = address(0xBEEF);
        fees.setAssetRewardCapBps(other, 300);
        FeeLevelsFacet.FeeLevelView memory v = fees.getAssetRewardCap(other);
        assertEq(v.inForce, _list(300));
        assertEq(v.effectiveAt, 0);
        fees.setAssetRewardCapBps(other, 0);
        v = fees.getAssetRewardCap(other);
        assertEq(v.inForce, _list(300), "still limited");
        assertEq(v.effectiveAt, vm.getBlockTimestamp() + WAIT);
    }

    // ─── Who asks changes nothing ────────────────────────────────────────

    /// The wait is the fee's own. Whoever holds the role, and however short
    /// the delay in front of that holder, the same rise waits as long.
    function test_everyHolderOfTheRoleWaits() public {
        _open();
        address quick = makeAddr("urgentRoute");
        AccessControlFacet(address(diamond)).grantRole(LibAccessControl.ADMIN_ROLE, quick);
        vm.prank(quick);
        fees.setTreasuryFeeBps(1200);
        _assertWaiting(
            LibFeeLevels.Fee.InterestShare, _list(1000), _list(1200), uint64(vm.getBlockTimestamp()) + WAIT
        );
    }

    // ─── Before the first opening, and later pauses ──────────────────────

    function test_beforeTheFirstOpening_nothingWaits() public {
        for (uint256 i; i < LibFeeLevels.FEE_COUNT; ++i) {
            LibFeeLevels.Fee fee = LibFeeLevels.Fee(i);
            Row memory r = _row(fee);
            _do(r.mid);
            _do(r.rise);
            _assertInForce(fee, r.riseParts);
        }
        assertFalse(fees.isFeeRiseWaiting());
    }

    /// A pause after the opening does not bring the set-up time back, and it
    /// does not move the date.
    function test_aLaterPauseChangesNothing() public {
        _open();
        AdminFacet(address(diamond)).pause();
        uint64 at = uint64(vm.getBlockTimestamp()) + WAIT;
        fees.setTreasuryFeeBps(1200);
        _assertWaiting(LibFeeLevels.Fee.InterestShare, _list(1000), _list(1200), at);
        vm.warp(at);
        _assertInForce(LibFeeLevels.Fee.InterestShare, _list(1200));
    }

    // ─── Test networks ───────────────────────────────────────────────────

    function test_aTestNetworkWaitsAnHour() public {
        vm.chainId(TESTNET);
        _open();
        uint64 at = uint64(vm.getBlockTimestamp()) + 1 hours;
        fees.setTreasuryFeeBps(1200);
        _assertWaiting(LibFeeLevels.Fee.InterestShare, _list(1000), _list(1200), at);
        vm.warp(at - 1);
        _assertWaiting(LibFeeLevels.Fee.InterestShare, _list(1000), _list(1200), at);
        vm.warp(at);
        _assertInForce(LibFeeLevels.Fee.InterestShare, _list(1200));
    }

    // ─── What does not wait (PLT-132) ────────────────────────────────────

    /// Dividing a receipt between the treasury, the reserve and the matcher
    /// changes no payer's amount, so it applies at once.
    function test_howAReceiptIsDividedDoesNotWait() public {
        _open();
        fees.setTreasuryFeeSplit(7500, 200);
        (uint256 remainder, uint256 floor) = fees.getTreasuryFeeSplit();
        assertEq(remainder, 7500);
        assertEq(floor, 200);
        FeeLevelsFacet.FeeSettings memory f = fees.getFeeSettings();
        fees.setLifMatcherFeeBps(uint16(f.matcherBps - 100));
        assertEq(fees.getFeeSettings().matcherBps, f.matcherBps - 100);
        assertFalse(fees.isFeeRiseWaiting());
    }

    // ─── Working ─────────────────────────────────────────────────────────

    /// @dev Every fee at its middle figure, then the platform opens.
    function _open() internal {
        for (uint256 i; i < LibFeeLevels.FEE_COUNT; ++i) {
            LibFeeLevels.Fee fee = LibFeeLevels.Fee(i);
            if (_get(fee).isSet) continue;
            _do(_row(fee).mid);
        }
        // Opened as a test network opens, without the launch gate.
        uint256 chain = vm.getChainId();
        vm.chainId(TESTNET);
        AdminFacet(address(diamond)).unpause();
        vm.chainId(chain);
    }

    function _do(bytes memory call) internal {
        (bool ok, bytes memory err) = address(diamond).call(call);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(err, 0x20), mload(err))
            }
        }
    }

    function _assetOf(LibFeeLevels.Fee fee) internal pure returns (address) {
        return fee == LibFeeLevels.Fee.AssetRewardCap ? ASSET : address(0);
    }

    function _get(LibFeeLevels.Fee fee) internal view returns (FeeLevelsFacet.FeeLevelView memory) {
        return fee == LibFeeLevels.Fee.AssetRewardCap ? fees.getAssetRewardCap(ASSET) : fees.getFeeLevels()[uint256(fee)];
    }

    function _assertInForce(LibFeeLevels.Fee fee, uint256[] memory want) internal view {
        FeeLevelsFacet.FeeLevelView memory v = _get(fee);
        assertEq(v.inForce, want, "in force");
        assertEq(v.waiting.length, 0, "nothing waits");
        assertEq(v.effectiveAt, 0, "no date");
    }

    function _assertWaiting(LibFeeLevels.Fee fee, uint256[] memory inForce, uint256[] memory waiting, uint64 at)
        internal
        view
    {
        FeeLevelsFacet.FeeLevelView memory v = _get(fee);
        assertEq(v.inForce, inForce, "the old figure still applies");
        assertEq(v.waiting, waiting, "the announced figure");
        assertEq(v.effectiveAt, at, "its date");
    }

    function _cut(address facet, bytes4[] memory sels) private pure returns (IDiamondCut.FacetCut memory) {
        return IDiamondCut.FacetCut(facet, IDiamondCut.FacetCutAction.Add, sels);
    }

    function _one(Row memory r, bytes4 sel, uint256 mid, uint256 rise, uint256 cut) private pure {
        (r.mid, r.rise, r.cut) =
            (abi.encodeWithSelector(sel, mid), abi.encodeWithSelector(sel, rise), abi.encodeWithSelector(sel, cut));
        (r.midParts, r.riseParts, r.cutParts) = (_list(mid), _list(rise), _list(cut));
    }

    /// @dev `v`: the middle pair, the raised one, the lowered one.
    function _two(Row memory r, bytes4 sel, uint256[6] memory v) private pure {
        r.mid = abi.encodeWithSelector(sel, v[0], v[1]);
        r.rise = abi.encodeWithSelector(sel, v[2], v[3]);
        r.cut = abi.encodeWithSelector(sel, v[4], v[5]);
        (r.midParts, r.riseParts, r.cutParts) = (_pair(v[0], v[1]), _pair(v[2], v[3]), _pair(v[4], v[5]));
    }

    function _list(uint256 a) private pure returns (uint256[] memory p) {
        p = new uint256[](1);
        p[0] = a;
    }

    function _pair(uint256 a, uint256 b) private pure returns (uint256[] memory p) {
        p = new uint256[](2);
        (p[0], p[1]) = (a, b);
    }

    function _four(uint256 a, uint256 b, uint256 c, uint256 d) private pure returns (uint256[] memory p) {
        p = new uint256[](4);
        (p[0], p[1], p[2], p[3]) = (a, b, c, d);
    }

    function _table(uint256 a, uint256 b, uint256 c, uint256 d, uint256[4] memory at)
        private
        pure
        returns (uint256[] memory p)
    {
        p = new uint256[](8);
        (p[0], p[1], p[2], p[3]) = (a, b, c, d);
        for (uint256 i; i < 4; ++i) p[i + 4] = at[i];
    }
}
