// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {NetworkWindDown} from "../../script/lib/NetworkWindDown.sol";
import {LaunchCheck} from "../../script/LaunchCheck.s.sol";
import {VaultDepositoryFacet} from "../../src/facets/VaultDepositoryFacet.sol";
import {OfferCancelFacet} from "../../src/facets/OfferCancelFacet.sol";
import {LegalFacet} from "../../src/facets/LegalFacet.sol";
import {ClaimFacet} from "../../src/facets/ClaimFacet.sol";

/// @dev A Diamond stand-in with the reads the wind-down check makes.
contract WindDownStub {
    uint256[] internal ids;
    mapping(uint256 => uint256) public graceEnd; // 0 = reverts (not Active)
    uint256 public offers;
    bool public countsRevert;
    mapping(bytes4 => bool) public unrouted;
    bool public closing;
    bool public closingReverts;

    function setClosing(bool v) external {
        closing = v;
    }

    function setClosingReverts(bool v) external {
        closingReverts = v;
    }

    function getNetworkClosing() external view returns (bool, uint64) {
        require(!closingReverts, "down");
        return (closing, closing ? uint64(1) : uint64(0));
    }

    function setLoans(uint256[] memory l, uint256[] memory g) external {
        ids = l;
        for (uint256 i; i < l.length; ++i) {
            graceEnd[l[i]] = g[i];
        }
    }

    function setOffers(uint256 n) external {
        offers = n;
    }

    function setCountsRevert(bool v) external {
        countsRevert = v;
    }

    function setUnrouted(bytes4 s) external {
        unrouted[s] = true;
    }

    function getActiveLoansCount() external view returns (uint256) {
        require(!countsRevert, "down");
        return ids.length;
    }

    function getActiveOffersCount() external view returns (uint256) {
        require(!countsRevert, "down");
        return offers;
    }

    function getActiveLoansPaginated(uint256 offset, uint256 limit) external view returns (uint256[] memory out) {
        if (offset >= ids.length) return new uint256[](0);
        uint256 end = offset + limit > ids.length ? ids.length : offset + limit;
        out = new uint256[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            out[i - offset] = ids[i];
        }
    }

    function getLoanDeadlines(uint256 id) external view returns (uint256, uint256, uint256, uint256) {
        require(graceEnd[id] != 0, "InvalidLoanStatus");
        return (0, 0, 0, graceEnd[id]);
    }

    function facetAddress(bytes4 s) external view returns (address) {
        return unrouted[s] ? address(0) : address(this);
    }
}

contract NetworkWindDownHarness {
    function recorded(string memory json) external view returns (NetworkWindDown.Recorded) {
        return NetworkWindDown.recorded(json);
    }
}

contract LaunchCheckNetworkHarness is LaunchCheck {
    function network(string memory json, address diamond, string memory topology)
        external
        view
        returns (string memory, string memory)
    {
        return _network(json, diamond, topology);
    }

    function factsText(address diamond) external view returns (string memory) {
        return _factsText(NetworkWindDown.facts(diamond));
    }
}

contract NetworkWindDownTest is Test {
    WindDownStub internal d;
    NetworkWindDownHarness internal h;
    LaunchCheckNetworkHarness internal lc;

    function setUp() public {
        d = new WindDownStub();
        h = new NetworkWindDownHarness();
        lc = new LaunchCheckNetworkHarness();
    }

    function _loans(uint256 a, uint256 ga, uint256 b, uint256 gb) internal {
        uint256[] memory l = new uint256[](2);
        uint256[] memory g = new uint256[](2);
        (l[0], g[0], l[1], g[1]) = (a, ga, b, gb);
        d.setLoans(l, g);
    }

    function test_RecordAbsentOrOpenIsOpen() public view {
        assertEq(uint8(h.recorded('{"chainId":1}')), uint8(NetworkWindDown.Recorded.Open));
        assertEq(uint8(h.recorded('{"networkState":"open"}')), uint8(NetworkWindDown.Recorded.Open));
        assertEq(uint8(h.recorded('{"networkState":"closed"}')), uint8(NetworkWindDown.Recorded.Closed));
    }

    function test_RecordOtherValueRefused() public {
        vm.expectRevert(bytes("NetworkWindDown: addresses.json networkState 'closing' is neither open nor closed"));
        h.recorded('{"networkState":"closing"}');
    }

    function _switch() internal view returns (NetworkWindDown.Switch s) {
        (s,) = NetworkWindDown.closingSwitch(address(d));
    }

    function test_SwitchReadOffAndOn() public {
        assertEq(uint8(_switch()), uint8(NetworkWindDown.Switch.Off));
        d.setClosing(true);
        assertEq(uint8(_switch()), uint8(NetworkWindDown.Switch.On));
    }

    function test_SwitchNotRoutedOnAnOlderDiamond() public {
        d.setUnrouted(LegalFacet.getNetworkClosing.selector);
        assertEq(uint8(_switch()), uint8(NetworkWindDown.Switch.NotRouted));
    }

    function test_SwitchUnreadableIsUnknown() public {
        d.setClosingReverts(true);
        assertEq(uint8(_switch()), uint8(NetworkWindDown.Switch.Unknown));
    }

    function test_FactsEarliestDayIsLatestGraceEnd() public {
        _loans(7, 1_800_000_000, 9, 1_900_000_000);
        d.setOffers(4);
        NetworkWindDown.Facts memory f = NetworkWindDown.facts(address(d));
        assertTrue(f.loansRead && f.offersRead);
        assertEq(f.loans, 2);
        assertEq(f.offers, 4);
        assertEq(f.earliestClosed, 1_900_000_000);
        assertEq(f.undated, 0);
    }

    function test_FactsFallbackLoanIsUndated() public {
        _loans(7, 1_800_000_000, 9, 0); // loan 9 is not Active: no dated end
        NetworkWindDown.Facts memory f = NetworkWindDown.facts(address(d));
        assertEq(f.undated, 1);
        assertEq(f.earliestClosed, 1_800_000_000);
    }

    function test_FactsUnreadableCounts() public {
        d.setCountsRevert(true);
        NetworkWindDown.Facts memory f = NetworkWindDown.facts(address(d));
        assertFalse(f.loansRead);
        assertFalse(f.offersRead);
    }

    function test_UnroutedExitsNamed() public {
        assertEq(NetworkWindDown.unroutedExits(address(d)).length, 0);
        d.setUnrouted(OfferCancelFacet.cancelOffer.selector);
        d.setUnrouted(VaultDepositoryFacet.withdrawFromVault.selector);
        string[] memory m = NetworkWindDown.unroutedExits(address(d));
        assertEq(m.length, 2);
        assertEq(m[0], "withdrawFromVault");
        assertEq(m[1], "cancelOffer");
    }

    function test_IsoDay() public pure {
        assertEq(NetworkWindDown.isoDay(0), "1970-01-01");
        assertEq(NetworkWindDown.isoDay(1_709_164_800), "2024-02-29");
        assertEq(NetworkWindDown.isoDay(1_900_000_000), "2030-03-17");
    }

    function test_LineOpenRecordSwitchOff() public view {
        (string memory line, string memory st) = lc.network('{"chainId":1}', address(d), "not recorded");
        assertEq(line, "open");
        assertEq(st, "ok");
    }

    function test_LineOpenRecordOlderDiamondAgrees() public {
        d.setUnrouted(LegalFacet.getNetworkClosing.selector);
        (string memory line, string memory st) = lc.network('{"chainId":1}', address(d), "not recorded");
        assertEq(line, "open: closing switch not routed");
        assertEq(st, "ok");
    }

    function test_LineOpenRecordSwitchUnknown() public {
        d.setClosingReverts(true);
        (, string memory st) = lc.network('{"chainId":1}', address(d), "not recorded");
        assertEq(st, "unknown");
    }

    function test_LineClosingReportsFacts() public {
        d.setClosing(true);
        _loans(7, 1_800_000_000, 9, 1_900_000_000);
        d.setOffers(4);
        (string memory line, string memory st) = lc.network('{"chainId":1}', address(d), "not recorded");
        assertEq(line, "closing: open loans 2, open offers 4, earliest closed 2030-03-17");
        assertEq(st, "ok");
    }

    function test_FactsTextClosing() public {
        _loans(7, 1_800_000_000, 9, 1_900_000_000);
        d.setOffers(4);
        assertEq(lc.factsText(address(d)), "open loans 2, open offers 4, earliest closed 2030-03-17");
        _loans(7, 1_800_000_000, 9, 0);
        assertEq(lc.factsText(address(d)), "open loans 2, open offers 4, earliest closed unknown");
    }

    function test_FactsTextNoLoansIsNow() public view {
        assertEq(lc.factsText(address(d)), "open loans 0, open offers 0, earliest closed now");
    }

    function test_LineClosedRecordSwitchOffFails() public view {
        (string memory line, string memory st) = lc.network('{"networkState":"closed"}', address(d), "pass");
        assertEq(line, "closed: closing switch off");
        assertEq(st, "differs");
    }

    function test_LineClosedRecordOlderDiamondFails() public {
        d.setUnrouted(LegalFacet.getNetworkClosing.selector);
        (string memory line, string memory st) = lc.network('{"networkState":"closed"}', address(d), "pass");
        assertEq(line, "closed: closing switch not routed");
        assertEq(st, "differs");
    }

    function test_LineClosedRecordOpenLoanFails() public {
        d.setClosing(true);
        _loans(7, 1_800_000_000, 9, 1_900_000_000);
        (string memory line, string memory st) = lc.network('{"networkState":"closed"}', address(d), "pass");
        assertEq(line, "closed: open loans 2");
        assertEq(st, "differs");
    }

    function test_LineClosedRecordUnroutedExitFails() public {
        d.setClosing(true);
        d.setUnrouted(ClaimFacet.claimAsLender.selector);
        (string memory line, string memory st) = lc.network('{"networkState":"closed"}', address(d), "pass");
        assertEq(line, "closed: an exit is not routed");
        assertEq(st, "differs");
    }

    function test_LineClosedRecordOwnership() public {
        d.setClosing(true);
        (string memory line, string memory st) = lc.network('{"networkState":"closed"}', address(d), "not recorded");
        assertEq(line, "closed: ownership not proved");
        assertEq(st, "differs");
        (, st) = lc.network('{"networkState":"closed"}', address(d), "unknown");
        assertEq(st, "unknown");
    }

    function test_LineClosedRecordAgrees() public {
        d.setClosing(true);
        (string memory line, string memory st) = lc.network('{"networkState":"closed"}', address(d), "pass");
        assertEq(line, "closed: switch on, no open loans, exits routed");
        assertEq(st, "ok");
    }
}
