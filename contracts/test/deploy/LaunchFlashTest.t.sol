// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LaunchFlash} from "../../script/lib/LaunchFlash.sol";
import {LaunchSettings} from "../../script/lib/LaunchSettings.sol";
import {FlashLoanFacet} from "../../src/facets/FlashLoanFacet.sol";
import {LibTerms} from "../../src/libraries/LibTerms.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibAccessControl} from "../../src/libraries/LibAccessControl.sol";

/// @dev A sanctions list that flags no one unless mocked.
contract LaunchFlashStubSanctions {
    function isSanctioned(address) external pure returns (bool) {
        return false;
    }
}

/// @dev The Diamond reads and steps {LaunchFlash} makes, with each rule the
///      probes test switchable, so a test can break one rule at a time.
contract LaunchFlashStubDiamond {
    bool public enabled = true;
    uint16 public minFee;
    uint16 public maxFee;
    address public asset;
    address public owner;
    address public pauser;
    address public oracle;
    bool public paused;
    uint64 public closingSince;

    bool public screenSanctions = true;
    bool public refuseWhenClosing = true;
    bool public consentWhilePaused = true;
    bool public lendUnconsented;

    constructor(address asset_, address owner_, address pauser_, address oracle_) {
        asset = asset_;
        owner = owner_;
        pauser = pauser_;
        oracle = oracle_;
    }

    uint16 public share;
    bool public shareRouted = true;

    function setShare(uint16 bps, bool routed) external {
        share = bps;
        shareRouted = routed;
    }

    function getFlashPlatformShare() external view returns (uint16, uint256) {
        require(shareRouted, "FunctionDoesNotExist");
        return (share, share);
    }

    function setFees(uint16 lo, uint16 hi) external {
        minFee = lo;
        maxFee = hi;
    }

    function setRules(bool sanctions, bool closing, bool consentPaused, bool unconsented) external {
        screenSanctions = sanctions;
        refuseWhenClosing = closing;
        consentWhilePaused = consentPaused;
        lendUnconsented = unconsented;
    }

    function getFlashLendingConfig() external view returns (bool, uint16, uint16, uint8) {
        return (enabled, minFee, maxFee, 8);
    }

    function isFlashEligible(address a) external view returns (bool) {
        return enabled && a == asset;
    }

    function getSanctionsOracle() external view returns (address) {
        return oracle;
    }

    function hasRole(bytes32 role, address account) external view returns (bool) {
        return role == LibAccessControl.PAUSER_ROLE && account == pauser;
    }

    function pause() external {
        require(msg.sender == pauser, "not pauser");
        paused = true;
    }

    function setNetworkClosing(bool on) external {
        require(msg.sender == owner, "not owner");
        closingSince = on ? uint64(block.timestamp) : 0;
    }

    function setFlashConsent(address, bool, uint16, bool, uint64) external view {
        require(!paused || consentWhilePaused, "EnforcedPause");
    }

    function flashLoan(address, uint256 amount, uint16, address[] calldata, bytes calldata)
        external
        view
        returns (uint256)
    {
        if (screenSanctions && LaunchFlashStubSanctions(oracle).isSanctioned(msg.sender)) {
            revert LibVaipakam.SanctionedAddress(msg.sender);
        }
        if (refuseWhenClosing && closingSince != 0) revert LibTerms.NetworkClosing(closingSince);
        if (!lendUnconsented) revert FlashLoanFacet.FlashShort(0, amount);
        return 0;
    }
}

/// @dev External wrapper so a library revert is a call revert.
contract LaunchSettingsHarness {
    function flashFeeBounds(string memory json, bool production) external view returns (uint16, uint16, uint16) {
        return LaunchSettings.flashFeeBounds(json, production);
    }

    function flashPlatformFee(string memory json, bool production) external view returns (uint16) {
        return LaunchSettings.flashPlatformFee(json, production);
    }
}

/**
 * @title LaunchFlashTest
 * @notice The launch check's flash lending reads (#3937): the governed fee
 *         bounds in launch-settings.json, the fee bounds judgement, and the
 *         four simulated probes, each shown to catch the one rule it tests.
 */
contract LaunchFlashTest is Test {
    address internal constant ASSET = address(0xA55E7);
    address internal constant OWNER = address(0x0E);
    address internal constant PAUSER = address(0x9A);

    LaunchFlashStubDiamond internal d;
    LaunchSettingsHarness internal h;

    function setUp() public {
        vm.etch(ASSET, hex"00");
        d = new LaunchFlashStubDiamond(ASSET, OWNER, PAUSER, address(new LaunchFlashStubSanctions()));
        h = new LaunchSettingsHarness();
    }

    // ── The settings file ───────────────────────────────────────────────

    function test_Settings_LaunchValuesEverywhere() public view {
        string memory json = LaunchSettings.load();
        (uint16 lo, uint16 hi, uint16 ceiling) = h.flashFeeBounds(json, true);
        assertEq(lo, 5);
        assertEq(hi, 5);
        assertEq(ceiling, 100);
        (lo, hi,) = h.flashFeeBounds(json, false);
        assertEq(lo, 5);
        assertEq(hi, 5);
        assertEq(h.flashPlatformFee(json, true), 0);
        assertEq(h.flashPlatformFee(json, false), 0);
    }

    function test_Settings_RefusesBoundsAboveTheCeiling() public {
        vm.expectRevert(bytes("LaunchSettings: flash-fee-bounds is not min <= max <= ceiling"));
        h.flashFeeBounds(
            '{"schema":1,"settings":[{"id":"flash-fee-bounds","ceilingBps":100,"expected":{"mainnet":{"minBps":5,"maxBps":101}}}]}',
            true
        );
    }

    function test_Settings_RefusesAMissingClass() public {
        vm.expectRevert(bytes("LaunchSettings: flash-fee-bounds has no expected value for this class"));
        h.flashFeeBounds(
            '{"schema":1,"settings":[{"id":"flash-fee-bounds","ceilingBps":1000,"expected":{"testnet":{"minBps":0,"maxBps":0}}}]}',
            true
        );
    }

    function test_Settings_RefusesARepeatedSetting() public {
        vm.expectRevert(bytes("LaunchSettings: flash-fee-bounds is listed twice"));
        h.flashFeeBounds(
            '{"schema":1,"settings":[{"id":"flash-fee-bounds"},{"id":"flash-fee-bounds"}]}', true
        );
    }

    // ── Fee bounds ──────────────────────────────────────────────────────

    function test_FeeBounds_HoldWhenEqual() public {
        d.setFees(5, 5);
        (LaunchFlash.Outcome o, string memory t) = LaunchFlash.feeBounds(address(d), 5, 5, 100);
        assertEq(uint8(o), uint8(LaunchFlash.Outcome.Holds));
        assertEq(t, "fee bounds 5-5 bps");
    }

    function test_FeeBounds_DifferFromTheGovernedValues() public {
        d.setFees(1, 100);
        (LaunchFlash.Outcome o, string memory t) = LaunchFlash.feeBounds(address(d), 5, 5, 100);
        assertEq(uint8(o), uint8(LaunchFlash.Outcome.Differs));
        assertEq(t, "fee bounds 1-100 bps, expected 5-5");
    }

    function test_FeeBounds_DifferAboveTheCeiling() public {
        d.setFees(5, 101);
        (LaunchFlash.Outcome o,) = LaunchFlash.feeBounds(address(d), 5, 101, 100);
        assertEq(uint8(o), uint8(LaunchFlash.Outcome.Differs));
    }

    function test_FeeBounds_UnknownWhenUnreadable() public view {
        (LaunchFlash.Outcome o,) = LaunchFlash.feeBounds(address(0xDEAD), 0, 0, 1000);
        assertEq(uint8(o), uint8(LaunchFlash.Outcome.Unknown));
    }

    // ── Platform part ───────────────────────────────────────────────────

    function test_PlatformShare_States() public {
        (LaunchFlash.Outcome o, string memory t) = LaunchFlash.platformShare(address(d), 0);
        assertEq(uint8(o), uint8(LaunchFlash.Outcome.Holds));
        assertEq(t, "platform part 0 bps (in force 0)");
        d.setShare(3, true);
        (o,) = LaunchFlash.platformShare(address(d), 0);
        assertEq(uint8(o), uint8(LaunchFlash.Outcome.Differs));
        d.setShare(0, false);
        (o,) = LaunchFlash.platformShare(address(d), 0);
        assertEq(uint8(o), uint8(LaunchFlash.Outcome.Unknown));
    }

    // ── Probes ──────────────────────────────────────────────────────────

    function test_Probes_AllHold() public {
        LaunchFlash.Result[4] memory r = LaunchFlash.probes(address(d), ASSET, _candidates());
        for (uint256 i; i < 4; ++i) {
            assertEq(uint8(r[i].outcome), uint8(LaunchFlash.Outcome.Holds), r[i].name);
        }
        assertFalse(d.paused(), "the pause is restored");
        assertEq(d.closingSince(), 0, "the closing switch is restored");
    }

    function test_Probes_EachCatchesItsRule() public {
        d.setRules(true, true, true, true);
        _expectOnly(0, "unconsented");
        d.setRules(true, true, false, false);
        _expectOnly(1, "consentOffPaused");
        d.setRules(false, true, true, false);
        _expectOnly(2, "sanctioned");
        d.setRules(true, false, true, false);
        _expectOnly(3, "closing");
    }

    function test_Probes_UnknownWithoutSetUp() public {
        LaunchFlash.Result[4] memory r = LaunchFlash.probes(address(d), address(0), _candidates());
        for (uint256 i; i < 4; ++i) {
            assertEq(uint8(r[i].outcome), uint8(LaunchFlash.Outcome.Unknown), r[i].name);
        }
        r = LaunchFlash.probes(address(d), ASSET, new address[](1));
        assertEq(uint8(r[1].outcome), uint8(LaunchFlash.Outcome.Unknown), "no pauser");
        LaunchFlashStubDiamond noList = new LaunchFlashStubDiamond(ASSET, OWNER, PAUSER, address(0));
        r = LaunchFlash.probes(address(noList), ASSET, _candidates());
        assertEq(uint8(r[2].outcome), uint8(LaunchFlash.Outcome.Unknown), "no sanctions list");
    }

    function _expectOnly(uint256 failing, string memory name) internal {
        LaunchFlash.Result[4] memory r = LaunchFlash.probes(address(d), ASSET, _candidates());
        assertEq(r[failing].name, name);
        for (uint256 i; i < 4; ++i) {
            LaunchFlash.Outcome want = i == failing ? LaunchFlash.Outcome.Differs : LaunchFlash.Outcome.Holds;
            assertEq(uint8(r[i].outcome), uint8(want), r[i].name);
        }
    }

    function _candidates() internal pure returns (address[] memory c) {
        c = new address[](2);
        c[0] = OWNER;
        c[1] = PAUSER;
    }
}
