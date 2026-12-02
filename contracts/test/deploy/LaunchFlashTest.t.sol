// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LaunchFlash, LaunchFlashBorrower} from "../../script/lib/LaunchFlash.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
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
///      probes test switchable, so a test can break one rule at a time. A
///      consented lender's loan really moves the token: out of the lender's
///      vault to the borrower, and back with a one-unit fee.
contract LaunchFlashStubDiamond {
    bool public enabled = true;
    uint16 public minFee;
    uint16 public maxFee;
    address public asset;
    address public owner;
    address public pauser;
    address public unpauser;
    address public oracle;
    address public treasury = address(0x7EA5);
    bool public paused;
    uint64 public closingSince;

    bool public screenSanctions = true;
    bool public refuseWhenClosing = true;
    bool public consentWhilePaused = true;
    bool public lendUnconsented;
    /// @dev When set, the fee goes to the treasury instead of the lender.
    bool public feeToTreasury;

    mapping(address => bool) public consented;
    mapping(address => address) public vaultOf;

    constructor(address asset_, address owner_, address pauser_, address oracle_) {
        asset = asset_;
        owner = owner_;
        pauser = pauser_;
        unpauser = owner_;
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

    function setFeeToTreasury(bool on) external {
        feeToTreasury = on;
    }

    function setLender(address lender, address vault, bool on) external {
        vaultOf[lender] = vault;
        consented[lender] = on;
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

    function getTreasury() external view returns (address) {
        return treasury;
    }

    function getUserVaultAddress(address user) external view returns (address) {
        return vaultOf[user];
    }

    function hasRole(bytes32 role, address account) external view returns (bool) {
        return (role == LibAccessControl.PAUSER_ROLE && account == pauser)
            || (role == LibAccessControl.UNPAUSER_ROLE && account == unpauser);
    }

    function pause() external {
        require(msg.sender == pauser, "not pauser");
        paused = true;
    }

    function unpause() external {
        require(msg.sender == unpauser, "not unpauser");
        paused = false;
    }

    function setNetworkClosing(bool on) external {
        require(msg.sender == owner, "not owner");
        closingSince = on ? uint64(block.timestamp) : 0;
    }

    function setFlashConsent(address, bool, uint16, bool, uint64) external view {
        require(!paused || consentWhilePaused, "EnforcedPause");
    }

    function flashLoan(address token, uint256 amount, uint16, address[] calldata lenders, bytes calldata data)
        external
        returns (uint256)
    {
        require(!paused, "EnforcedPause");
        if (screenSanctions && LaunchFlashStubSanctions(oracle).isSanctioned(msg.sender)) {
            revert LibVaipakam.SanctionedAddress(msg.sender);
        }
        if (refuseWhenClosing && closingSince != 0) revert LibTerms.NetworkClosing(closingSince);
        address lender = lenders[0];
        if (!consented[lender]) {
            if (!lendUnconsented) revert FlashLoanFacet.FlashShort(0, amount);
            return 0;
        }
        address vault = vaultOf[lender];
        if (IERC20(token).balanceOf(vault) < amount) revert FlashLoanFacet.FlashShort(0, amount);
        uint256 fee = 1;
        IERC20(token).transferFrom(vault, msg.sender, amount);
        LaunchFlashBorrower(msg.sender).onFlashLoan(msg.sender, token, amount, fee, data);
        IERC20(token).transferFrom(msg.sender, vault, amount);
        IERC20(token).transferFrom(msg.sender, feeToTreasury ? treasury : vault, fee);
        return fee;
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
 *         five simulated probes, each shown to catch the one rule it tests.
 */
contract LaunchFlashTest is Test {
    address internal constant OWNER = address(0x0E);
    address internal constant PAUSER = address(0x9A);

    address internal constant LENDER = address(0x1E4D);
    address internal constant VAULT = address(0x7A17);

    LaunchFlashStubDiamond internal d;
    LaunchSettingsHarness internal h;
    ERC20Mock internal token;
    address internal asset;

    function setUp() public {
        token = new ERC20Mock("Probe", "PRB", 18);
        asset = address(token);
        d = new LaunchFlashStubDiamond(asset, OWNER, PAUSER, address(new LaunchFlashStubSanctions()));
        h = new LaunchSettingsHarness();
        token.mint(VAULT, 10);
        vm.prank(VAULT);
        token.approve(address(d), type(uint256).max);
        d.setLender(LENDER, VAULT, true);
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
        LaunchFlash.Result[5] memory r = LaunchFlash.probes(address(d), asset, LENDER, _candidates());
        for (uint256 i; i < 5; ++i) {
            assertEq(uint8(r[i].outcome), uint8(LaunchFlash.Outcome.Holds), r[i].name);
        }
        assertFalse(d.paused(), "the pause is restored");
        assertEq(d.closingSince(), 0, "the closing switch is restored");
        assertEq(token.balanceOf(VAULT), 10, "the lender's vault is restored");
        assertEq(token.balanceOf(LaunchFlash.PROBE_BORROWER), 0, "the probe borrower is restored");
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
        d.setRules(true, true, true, false);
        d.setFeeToTreasury(true);
        _expectOnly(4, "treasuryUnchanged");
    }

    /// @dev Before launch the Diamond is paused: the borrowing probes lift
    ///      the pause on the local copy through the unpauser, and the real
    ///      state keeps its pause.
    function test_Probes_HoldOnAPausedDiamond() public {
        vm.prank(PAUSER);
        d.pause();
        LaunchFlash.Result[5] memory r = LaunchFlash.probes(address(d), asset, LENDER, _candidates());
        for (uint256 i; i < 5; ++i) {
            assertEq(uint8(r[i].outcome), uint8(LaunchFlash.Outcome.Holds), r[i].name);
        }
        assertTrue(d.paused(), "the pause stays");
    }

    function test_Probes_UnknownOnAPausedDiamondWithoutAnUnpauser() public {
        vm.prank(PAUSER);
        d.pause();
        address[] memory c = new address[](1);
        c[0] = PAUSER;
        LaunchFlash.Result[5] memory r = LaunchFlash.probes(address(d), asset, LENDER, c);
        for (uint256 i; i < 5; ++i) {
            LaunchFlash.Outcome want = i == 1 ? LaunchFlash.Outcome.Holds : LaunchFlash.Outcome.Unknown;
            assertEq(uint8(r[i].outcome), uint8(want), r[i].name);
        }
    }

    function test_Probes_TreasuryUnknownWithoutAReadyLender() public {
        LaunchFlash.Result[5] memory r = LaunchFlash.probes(address(d), asset, address(0), _candidates());
        assertEq(uint8(r[4].outcome), uint8(LaunchFlash.Outcome.Unknown), "no lender");
        d.setLender(LENDER, address(0xE3), true);
        r = LaunchFlash.probes(address(d), asset, LENDER, _candidates());
        assertEq(uint8(r[4].outcome), uint8(LaunchFlash.Outcome.Unknown), "an empty vault");
        d.setLender(LENDER, VAULT, false);
        r = LaunchFlash.probes(address(d), asset, LENDER, _candidates());
        assertEq(uint8(r[4].outcome), uint8(LaunchFlash.Outcome.Unknown), "a lender not ready");
    }

    function test_Probes_UnknownWithoutSetUp() public {
        LaunchFlash.Result[5] memory r = LaunchFlash.probes(address(d), address(0), LENDER, _candidates());
        for (uint256 i; i < 5; ++i) {
            assertEq(uint8(r[i].outcome), uint8(LaunchFlash.Outcome.Unknown), r[i].name);
        }
        r = LaunchFlash.probes(address(d), asset, LENDER, new address[](1));
        assertEq(uint8(r[1].outcome), uint8(LaunchFlash.Outcome.Unknown), "no pauser");
        LaunchFlashStubDiamond noList = new LaunchFlashStubDiamond(asset, OWNER, PAUSER, address(0));
        r = LaunchFlash.probes(address(noList), asset, LENDER, _candidates());
        assertEq(uint8(r[2].outcome), uint8(LaunchFlash.Outcome.Unknown), "no sanctions list");
    }

    function _expectOnly(uint256 failing, string memory name) internal {
        LaunchFlash.Result[5] memory r = LaunchFlash.probes(address(d), asset, LENDER, _candidates());
        assertEq(r[failing].name, name);
        for (uint256 i; i < 5; ++i) {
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
