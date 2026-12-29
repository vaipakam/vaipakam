// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LaunchList} from "../../script/lib/LaunchList.sol";
import {LaunchRows} from "../../script/lib/LaunchRows.sol";
import {LaunchListCheck} from "../../script/lib/LaunchListCheck.sol";
import {RecordLaunchList} from "../../script/RecordLaunchList.s.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {ConfigFacet} from "../../src/facets/ConfigFacet.sol";
import {FlashLoanFacet} from "../../src/facets/FlashLoanFacet.sol";
import {RegistryKeys} from "../../src/governance/RegistryKeys.sol";

/// @dev A registry that answers only the rate reference pointer.
contract LaunchListStubRegistry {
    mapping(bytes32 => address) public pointer;

    function set(bytes32 key, address a) external {
        pointer[key] = a;
    }
}

/// @dev The Diamond reads {LaunchRows} makes, each settable.
contract LaunchListStubDiamond {
    address public token;
    address public messenger;
    address public buyback;
    uint8 public role = 2; // Unconfigured
    bool public clockActive;
    address public registry;

    function setToken(address t, address m, uint8 r) external {
        token = t;
        messenger = m;
        role = r;
    }

    function setBuyback(address b) external {
        buyback = b;
    }

    function setClock(bool a) external {
        clockActive = a;
    }

    function setRegistry(address r) external {
        registry = r;
    }

    bool public flashOn;
    bool public matchOn;
    bool public switchesUnrouted;

    bool internal graceSalesOn;
    bool internal graceSalesUnrouted;

    function setGraceSales(bool on, bool unrouted) external {
        graceSalesOn = on;
        graceSalesUnrouted = unrouted;
    }

    function graceSaleEnabled() external view returns (bool) {
        require(!graceSalesUnrouted, "FunctionDoesNotExist");
        return graceSalesOn;
    }

    function setSwitches(bool flash, bool matchSwitch) external {
        flashOn = flash;
        matchOn = matchSwitch;
    }

    function setSwitchesUnrouted(bool u) external {
        switchesUnrouted = u;
    }

    function getFlashLendingConfig() external view returns (bool, uint16, uint16, uint8) {
        require(!switchesUnrouted, "FunctionDoesNotExist");
        return (flashOn, 5, 30, 8);
    }

    function getInternalMatchConfigBundle() external view returns (bool, uint256, bool) {
        require(!switchesUnrouted, "FunctionDoesNotExist");
        return (matchOn, 100, false);
    }

    // forge-lint: disable-next-line(mixed-case-function)
    function getVPFIToken() external view returns (address) {
        return token;
    }

    function getCrossChainMessenger() external view returns (address) {
        return messenger;
    }

    function getBuybackRemittanceReceiver() external view returns (address) {
        return buyback;
    }

    function getRewardRole() external view returns (uint8) {
        return role;
    }

    function getInteractionCurrentDay() external view returns (uint256, bool) {
        return (0, clockActive);
    }

    function getProtocolRegistry() external view returns (address) {
        return registry;
    }

    error FunctionDoesNotExist();

    uint256 public basketRoutes;
    bytes public basketRevert = abi.encodeWithSelector(FunctionDoesNotExist.selector);

    /// @dev `revertWith` non-empty = the getter reverts with it.
    function setBasketRoutes(uint256 routes, bytes calldata revertWith) external {
        basketRoutes = routes;
        basketRevert = revertWith;
    }

    function basketRoutesCarried() external view returns (uint256) {
        bytes memory r = basketRevert;
        if (r.length != 0) {
            assembly ("memory-safe") {
                revert(add(r, 0x20), mload(r))
            }
        }
        return basketRoutes;
    }

    uint256 internal holdRule;
    bytes internal holdRevert = abi.encodeWithSelector(FunctionDoesNotExist.selector);

    /// @dev `revertWith` non-empty = the getter reverts with it.
    function setHoldRule(uint256 rule, bytes calldata revertWith) external {
        holdRule = rule;
        holdRevert = revertWith;
    }

    function lastResortHoldRule() external view returns (uint256) {
        bytes memory r = holdRevert;
        if (r.length != 0) {
            assembly ("memory-safe") {
                revert(add(r, 0x20), mload(r))
            }
        }
        return holdRule;
    }

    bool public basketsOn;
    bool public basketSwitchUnreadable;

    function setBasketSwitch(bool on, bool unreadable) external {
        basketsOn = on;
        basketSwitchUnreadable = unreadable;
    }

    function basketsEnabled() external view returns (bool) {
        if (basketSwitchUnreadable) revert FunctionDoesNotExist();
        return basketsOn;
    }

    address public vaultBeacon;

    function setVaultBeacon(address b) external {
        vaultBeacon = b;
    }

    function getVaultBeacon() external view returns (address) {
        return vaultBeacon;
    }
}

/// @dev The vault beacon, its implementation and its ledger code in one
///      stub: each read names the stub itself, and the ledger code states
///      `rule` (or no rule at all).
contract LaunchListStubVaultCode {
    uint8 public rule = 1;
    bool public statesNoRule;
    uint8 public renewalRule;

    function setRule(uint8 r, bool none) external {
        rule = r;
        statesNoRule = none;
    }

    /// @dev 0 = the ledger code states no renewal terms rule.
    function setRenewalRule(uint8 r) external {
        renewalRule = r;
    }

    // forge-lint: disable-next-line(mixed-case-function)
    function RENEWAL_TERMS_RULE() external view returns (uint8) {
        require(renewalRule != 0, "no rule");
        return renewalRule;
    }

    uint8 public increaseRule;

    /// @dev 0 = the ledger code states no lien increase rule.
    function setIncreaseRule(uint8 r) external {
        increaseRule = r;
    }

    // forge-lint: disable-next-line(mixed-case-function)
    function LIEN_INCREASE_RULE() external view returns (uint8) {
        require(increaseRule != 0, "no rule");
        return increaseRule;
    }

    function implementation() external view returns (address) {
        return address(this);
    }

    // forge-lint: disable-next-line(mixed-case-function)
    function LEDGER() external view returns (address) {
        return address(this);
    }

    // forge-lint: disable-next-line(mixed-case-function)
    function COLLATERAL_TERMS_RULE() external view returns (uint8) {
        require(!statesNoRule, "no rule");
        return rule;
    }
}

/// @dev External wrappers so a library revert is a call revert.
contract LaunchListHarness {
    function rows(string memory json, uint256 chainId, bool production)
        external
        view
        returns (LaunchList.Row[] memory)
    {
        return LaunchList.rows(json, chainId, production);
    }

    function compare(string memory listJson, string memory addressesJson, address diamond, bool production)
        external
        view
        returns (LaunchListCheck.Row[] memory)
    {
        return LaunchListCheck.compare(listJson, addressesJson, diamond, production);
    }

    function findings(string memory listJson, string memory addressesJson, bool production)
        external
        view
        returns (string[] memory)
    {
        return LaunchListCheck.findings(listJson, addressesJson, production);
    }

    function read(string memory id, address diamond) external view returns (LaunchRows.Observed, string memory) {
        return LaunchRows.read(id, diamond);
    }

    function publicLine(LaunchListCheck.Row memory r) external pure returns (string memory) {
        return LaunchListCheck.publicLine(r);
    }
}

/**
 * @title LaunchListTest
 * @notice The launch list (#3824): the committed file, how a row resolves
 *         for a chain, the one comparison the handover gate and the daily
 *         launch check share, and the declaration RecordLaunchList writes.
 */
contract LaunchListTest is Test {
    uint256 internal constant MAINNET = 8453;
    uint256 internal constant TESTNET = 84532;
    string internal constant BOTH_DECLARED =
        '{"notInstalled":["platform-token-and-transport","rate-reference"]}';
    string internal constant NONE_DECLARED = '{"diamond":"0x0000000000000000000000000000000000000001"}';

    LaunchListHarness internal h;
    LaunchListStubDiamond internal diamond;
    LaunchListStubRegistry internal registry;
    LaunchListStubVaultCode internal vaultCode;
    string internal list;

    function setUp() public {
        h = new LaunchListHarness();
        diamond = new LaunchListStubDiamond();
        registry = new LaunchListStubRegistry();
        diamond.setRegistry(address(registry));
        vaultCode = new LaunchListStubVaultCode();
        diamond.setVaultBeacon(address(vaultCode));
        list = LaunchList.load();
    }

    // ── The committed file ──────────────────────────────────────────────

    function test_CommittedList_MainnetValues() public view {
        LaunchList.Row[] memory r = h.rows(list, MAINNET, true);
        assertEq(r.length, 10);
        _expectRow(r[0], LaunchRows.PLATFORM_TOKEN_AND_TRANSPORT, LaunchList.State.NotInstalled);
        _expectRow(r[1], LaunchRows.RATE_REFERENCE, LaunchList.State.NotInstalled);
        _expectRow(r[2], LaunchRows.FLASH_LENDING, LaunchList.State.On);
        _expectRow(r[3], LaunchRows.INTERNAL_MATCH, LaunchList.State.Off);
        _expectRow(r[4], LaunchRows.VAULT_SIGNED_COLLATERAL, LaunchList.State.On);
        _expectRow(r[5], LaunchRows.VAULT_SIGNED_RENEWALS, LaunchList.State.On);
        _expectRow(r[6], LaunchRows.BASKET_LOANS_COMPLETE, LaunchList.State.On);
        _expectRow(r[7], LaunchRows.GRACE_SALES, LaunchList.State.Off);
        _expectRow(r[8], LaunchRows.VAULT_LIEN_INCREASES, LaunchList.State.On);
        _expectRow(r[9], LaunchRows.LAST_RESORT_HOLD, LaunchList.State.On);
    }

    function test_CommittedList_TestnetValues() public view {
        LaunchList.Row[] memory r = h.rows(list, TESTNET, false);
        _expectRow(r[0], LaunchRows.PLATFORM_TOKEN_AND_TRANSPORT, LaunchList.State.On);
        _expectRow(r[1], LaunchRows.RATE_REFERENCE, LaunchList.State.On);
        _expectRow(r[2], LaunchRows.FLASH_LENDING, LaunchList.State.On);
        _expectRow(r[3], LaunchRows.INTERNAL_MATCH, LaunchList.State.Off);
        _expectRow(r[4], LaunchRows.VAULT_SIGNED_COLLATERAL, LaunchList.State.Off);
        _expectRow(r[5], LaunchRows.VAULT_SIGNED_RENEWALS, LaunchList.State.On);
        _expectRow(r[6], LaunchRows.BASKET_LOANS_COMPLETE, LaunchList.State.On);
        _expectRow(r[7], LaunchRows.GRACE_SALES, LaunchList.State.Off);
        _expectRow(r[8], LaunchRows.VAULT_LIEN_INCREASES, LaunchList.State.Off);
        _expectRow(r[9], LaunchRows.LAST_RESORT_HOLD, LaunchList.State.Off);
    }

    /// @dev Every row of the committed file has a rule this checkout reads.
    function test_CommittedList_EveryRowKnown() public view {
        LaunchList.Row[] memory r = h.rows(list, MAINNET, true);
        for (uint256 i; i < r.length; ++i) {
            assertTrue(LaunchRows.known(r[i].id), r[i].id);
        }
    }

    // ── Resolution and refusals ─────────────────────────────────────────

    function test_ChainEntryWinsOverClass() public view {
        string memory j =
            '{"schema":1,"rows":[{"id":"a","launch":{"mainnet":"off","chains":{"8453":"on"}}}]}';
        assertEq(uint8(h.rows(j, MAINNET, true)[0].expected), uint8(LaunchList.State.On));
        assertEq(uint8(h.rows(j, 1, true)[0].expected), uint8(LaunchList.State.Off));
        assertEq(uint8(h.rows(j, TESTNET, false)[0].expected), uint8(LaunchList.State.Unanswered));
    }

    function test_RefusesValueOutsideTheSet() public {
        vm.expectRevert(bytes("LaunchList: 'enabled' is not a launch list value (on, off, not-installed)"));
        h.rows('{"schema":1,"rows":[{"id":"a","launch":{"mainnet":"enabled"}}]}', MAINNET, true);
    }

    function test_RefusesRepeatedId() public {
        vm.expectRevert(bytes("LaunchList: the row a is listed twice"));
        h.rows('{"schema":1,"rows":[{"id":"a","launch":{}},{"id":"a","launch":{}}]}', MAINNET, true);
    }

    function test_RefusesEmptyId() public {
        vm.expectRevert(bytes("LaunchList: a launch list row has no id"));
        h.rows('{"schema":1,"rows":[{"id":"","launch":{}}]}', MAINNET, true);
    }

    function test_RefusesOtherSchema() public {
        vm.expectRevert(bytes("LaunchList: the launch list's schema is not 1"));
        h.rows('{"schema":2,"rows":[{"id":"a","launch":{}}]}', MAINNET, true);
    }

    function test_RefusesNoRows() public {
        vm.expectRevert(bytes("LaunchList: the launch list has no rows"));
        h.rows('{"schema":1,"rows":[]}', MAINNET, true);
    }

    // ── Row reads ───────────────────────────────────────────────────────

    function test_PlatformToken_NotInstalledOnAFreshChain() public view {
        (LaunchRows.Observed o,) = h.read(LaunchRows.PLATFORM_TOKEN_AND_TRANSPORT, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.NotInstalled));
    }

    function test_PlatformToken_On() public {
        diamond.setToken(address(0xA), address(0xB), 0);
        (LaunchRows.Observed o,) = h.read(LaunchRows.PLATFORM_TOKEN_AND_TRANSPORT, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.On));
    }

    /// @dev Every half state reads unknown, never not installed.
    function test_PlatformToken_HalfStatesAreUnknown() public {
        diamond.setToken(address(0xA), address(0), 2);
        _expectUnknownPlatform();
        diamond.setToken(address(0), address(0xB), 2);
        _expectUnknownPlatform();
        diamond.setToken(address(0), address(0), 1);
        _expectUnknownPlatform();
        diamond.setToken(address(0), address(0), 2);
        diamond.setBuyback(address(0xC));
        _expectUnknownPlatform();
        diamond.setBuyback(address(0));
        diamond.setClock(true);
        _expectUnknownPlatform();
    }

    function test_PlatformToken_UnknownWithNoCode() public view {
        (LaunchRows.Observed o,) = h.read(LaunchRows.PLATFORM_TOKEN_AND_TRANSPORT, address(0xdead));
        assertEq(uint8(o), uint8(LaunchRows.Observed.Unknown));
    }

    function test_RateReference_States() public {
        (LaunchRows.Observed o,) = h.read(LaunchRows.RATE_REFERENCE, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.NotInstalled));
        registry.set(RegistryKeys.RATE_REFERENCE, address(0xBEEF));
        (o,) = h.read(LaunchRows.RATE_REFERENCE, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.Unknown), "a pointer with no code is unknown");
        registry.set(RegistryKeys.RATE_REFERENCE, address(registry));
        (o,) = h.read(LaunchRows.RATE_REFERENCE, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.On));
    }

    /// @notice The two switches read on and off from the Diamond's own
    ///         settings getters; a getter that is not routed is unknown.
    function test_Switches_States() public {
        (LaunchRows.Observed f,) = h.read(LaunchRows.FLASH_LENDING, address(diamond));
        (LaunchRows.Observed m,) = h.read(LaunchRows.INTERNAL_MATCH, address(diamond));
        assertEq(uint8(f), uint8(LaunchRows.Observed.Off));
        assertEq(uint8(m), uint8(LaunchRows.Observed.Off));
        diamond.setSwitches(true, true);
        (f,) = h.read(LaunchRows.FLASH_LENDING, address(diamond));
        (m,) = h.read(LaunchRows.INTERNAL_MATCH, address(diamond));
        assertEq(uint8(f), uint8(LaunchRows.Observed.On));
        assertEq(uint8(m), uint8(LaunchRows.Observed.On));
        diamond.setSwitchesUnrouted(true);
        (f,) = h.read(LaunchRows.FLASH_LENDING, address(diamond));
        (m,) = h.read(LaunchRows.INTERNAL_MATCH, address(diamond));
        assertEq(uint8(f), uint8(LaunchRows.Observed.Unknown));
        assertEq(uint8(m), uint8(LaunchRows.Observed.Unknown));
    }

    /// @notice Flash lending is on at launch everywhere (owner decision
    ///         2026-12-02): off differs on both classes, on agrees.
    function test_Compare_FlashLendingOffDiffers() public {
        vm.chainId(MAINNET);
        LaunchListCheck.Row[] memory r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[2].compared && !r[2].agrees, "mainnet off");
        assertEq(h.publicLine(r[2]), "flash-lending: expected on, observed off");
        diamond.setSwitches(true, false);
        r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[2].compared && r[2].agrees, "mainnet on");
        vm.chainId(TESTNET);
        r = h.compare(list, NONE_DECLARED, address(diamond), false);
        assertTrue(r[2].compared && r[2].agrees, "testnet on");
        diamond.setSwitches(false, false);
        r = h.compare(list, NONE_DECLARED, address(diamond), false);
        assertTrue(r[2].compared && !r[2].agrees, "testnet off");
    }

    // ── F5: a feature on beside flash lending names its review ──────────

    function test_FlashReach_RefusesAnOnRowWithoutReview() public {
        vm.expectRevert(
            bytes("LaunchList: the row a is on beside flash lending with no flash-reach review (flashReach)")
        );
        h.rows(
            '{"schema":1,"rows":[{"id":"flash-lending","launch":{"mainnet":"on"}},{"id":"a","launch":{"mainnet":"on"}}]}',
            MAINNET,
            true
        );
    }

    function test_FlashReach_RefusesAnEmptyReview() public {
        vm.expectRevert(
            bytes("LaunchList: the row a is on beside flash lending with no flash-reach review (flashReach)")
        );
        h.rows(
            '{"schema":1,"rows":[{"id":"a","launch":{"chains":{"8453":"on"}},"flashReach":""},{"id":"flash-lending","launch":{"mainnet":"on"}}]}',
            MAINNET,
            true
        );
    }

    function test_FlashReach_AcceptsANamedReview() public view {
        LaunchList.Row[] memory r = h.rows(
            '{"schema":1,"rows":[{"id":"flash-lending","launch":{"mainnet":"on"}},{"id":"a","launch":{"mainnet":"on"},"flashReach":"review 2026-12-10"},{"id":"b","launch":{"mainnet":"off"}}]}',
            MAINNET,
            true
        );
        assertEq(r.length, 3);
    }

    /// @dev Off rows, flash lending off, and test networks need no review.
    function test_FlashReach_NotAskedWhereFlashIsOffOrOnATestNetwork() public view {
        h.rows(
            '{"schema":1,"rows":[{"id":"flash-lending","launch":{"mainnet":"off","testnet":"on"}},{"id":"a","launch":{"mainnet":"on","testnet":"on"}}]}',
            MAINNET,
            true
        );
        h.rows(
            '{"schema":1,"rows":[{"id":"flash-lending","launch":{"mainnet":"off","testnet":"on"}},{"id":"a","launch":{"mainnet":"on","testnet":"on"}}]}',
            TESTNET,
            false
        );
    }

    // ── The one comparison ──────────────────────────────────────────────

    /// @dev A main network as launched: both not-installed rows agree;
    ///      flash lending is on, the internal match off.
    function test_Compare_MainnetAsLaunched() public {
        diamond.setSwitches(true, false);
        vm.chainId(MAINNET);
        LaunchListCheck.Row[] memory r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[0].compared && r[0].agrees, "platform token");
        assertTrue(r[1].compared && r[1].agrees, "rate reference");
        assertTrue(r[2].compared && r[2].agrees, "flash lending on");
        assertTrue(r[3].compared && r[3].agrees, "internal match off");
        vaultCode.setRule(2, false);
        vaultCode.setRenewalRule(1);
        vaultCode.setIncreaseRule(1);
        r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[4].compared && r[4].agrees, "every collateral lien bound to signed terms");
        assertEq(h.findings(list, BOTH_DECLARED, true).length, 0);
    }

    /// @notice #3379 B3 part 2c-3c — a main network is refused while the
    ///         vault code binds only the accepted commitment's collateral
    ///         lien (rule 1), or states no rule; a test network expects
    ///         that and agrees.
    function test_Compare_VaultSignedCollateral() public {
        vm.chainId(MAINNET);
        LaunchListCheck.Row[] memory r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[4].compared && !r[4].agrees, "rule 1 refused on a main network");
        assertEq(h.publicLine(r[4]), "vault-signed-collateral: expected on, observed off");
        vaultCode.setRule(0, true);
        r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[4].compared && !r[4].agrees, "no rule refused on a main network");
        vm.chainId(TESTNET);
        vaultCode.setRule(1, false);
        r = h.compare(list, NONE_DECLARED, address(diamond), false);
        assertTrue(r[4].compared && r[4].agrees, "rule 1 expected on a test network");
    }

    /// @notice #3379 B3 part 2c-3b — every network is refused while the
    ///         vault code does not apply the owner's renewal terms.
    function test_Compare_VaultSignedRenewals() public {
        vm.chainId(MAINNET);
        LaunchListCheck.Row[] memory r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[5].compared && !r[5].agrees, "refused on a main network");
        assertEq(h.publicLine(r[5]), "vault-signed-renewals: expected on, observed off");
        vaultCode.setRenewalRule(1);
        r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[5].compared && r[5].agrees, "bound renewals agree");
        vm.chainId(TESTNET);
        r = h.compare(list, NONE_DECLARED, address(diamond), false);
        assertTrue(r[5].compared && r[5].agrees, "bound renewals agree on a test network");
        vaultCode.setRenewalRule(0);
        r = h.compare(list, NONE_DECLARED, address(diamond), false);
        assertTrue(r[5].compared && !r[5].agrees, "refused on a test network");
        diamond.setVaultBeacon(address(0xBEEF));
        (LaunchRows.Observed o,) = h.read(LaunchRows.VAULT_SIGNED_RENEWALS, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.Unknown), "an unreadable beacon is unknown");
    }

    /// @notice #4537 — a main network is refused until every step on an open
    ///         basket loan works, not repayment alone: each route's bit
    ///         missing on its own still reads off. A test network expects on too.
    function test_Compare_BasketLoansComplete() public {
        vm.chainId(MAINNET);
        LaunchListCheck.Row[] memory r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[6].compared && !r[6].agrees, "no routes stated is refused");
        assertEq(h.publicLine(r[6]), "basket-loans-complete: expected on, observed off");
        uint256 all = (1 << 10) - 1;
        for (uint256 i; i < 10; ++i) {
            diamond.setBasketRoutes(all ^ (1 << i), "");
            r = h.compare(list, BOTH_DECLARED, address(diamond), true);
            assertTrue(r[6].compared && !r[6].agrees, "one route missing is refused");
        }
        diamond.setBasketRoutes(all, "");
        r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[6].compared && r[6].agrees, "every route carried agrees");
        vm.chainId(TESTNET);
        diamond.setBasketRoutes(0, "");
        r = h.compare(list, NONE_DECLARED, address(diamond), false);
        assertTrue(r[6].compared && !r[6].agrees, "expected on on a test network");
    }

    /// @notice The two settings getters are read as the facets answer them,
    ///         so a value added to either is caught here. Each facet reads
    ///         its own empty storage: off.
    function test_Switches_ReadTheFacetsOwnGetters() public {
        (LaunchRows.Observed f,) =
            h.read(LaunchRows.FLASH_LENDING, ArtifactDeploy.deploy(type(FlashLoanFacet).name));
        assertEq(uint8(f), uint8(LaunchRows.Observed.Off), "flash lending");
        (LaunchRows.Observed m,) = h.read(LaunchRows.INTERNAL_MATCH, ArtifactDeploy.deploy(type(ConfigFacet).name));
        assertEq(uint8(m), uint8(LaunchRows.Observed.Off), "internal match");
    }

    /// @notice The basket switch may be on only once every step works: on
    ///         with the steps unstated, none, or any one missing, the row
    ///         differs on a test network and on a main network alike.
    function test_Compare_BasketSwitchNeedsEveryRoute() public {
        uint256 all = (1 << 10) - 1;
        diamond.setBasketSwitch(true, false);
        for (uint256 i; i < 12; ++i) {
            if (i == 10) diamond.setBasketRoutes(0, "");
            else if (i == 11) diamond.setBasketRoutes(0, abi.encodeWithSelector(LaunchListStubDiamond.FunctionDoesNotExist.selector));
            else diamond.setBasketRoutes(all ^ (1 << i), "");
            vm.chainId(TESTNET);
            LaunchListCheck.Row[] memory r = h.compare(list, NONE_DECLARED, address(diamond), false);
            assertTrue(r[6].compared && !r[6].agrees, "refused on a test network");
            assertEq(h.publicLine(r[6]), "basket-loans-complete: expected on, observed unknown");
            vm.chainId(MAINNET);
            r = h.compare(list, BOTH_DECLARED, address(diamond), true);
            assertTrue(r[6].compared && !r[6].agrees, "refused on a main network");
        }
        diamond.setBasketRoutes(all, "");
        LaunchListCheck.Row[] memory done = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(done[6].compared && done[6].agrees, "on with every step agrees");
    }

    /// @notice A basket switch that cannot be read is unknown, with every
    ///         step carried or none.
    function test_BasketLoansComplete_UnreadableSwitch() public {
        diamond.setBasketSwitch(false, true);
        (LaunchRows.Observed o,) = h.read(LaunchRows.BASKET_LOANS_COMPLETE, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.Unknown), "no steps stated");
        diamond.setBasketRoutes((1 << 10) - 1, "");
        (o,) = h.read(LaunchRows.BASKET_LOANS_COMPLETE, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.Unknown), "every step carried");
    }

    /// @notice A main network is refused until the vault code states its lien
    ///         increase rule; a test network expects off.
    function test_Compare_VaultLienIncreases() public {
        vm.chainId(MAINNET);
        LaunchListCheck.Row[] memory r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[8].compared && !r[8].agrees, "no rule stated is refused");
        assertEq(h.publicLine(r[8]), "vault-lien-increases: expected on, observed off");
        vaultCode.setIncreaseRule(1);
        r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[8].compared && r[8].agrees, "the rule stated agrees");
        vm.chainId(TESTNET);
        vaultCode.setIncreaseRule(0);
        r = h.compare(list, NONE_DECLARED, address(diamond), false);
        assertTrue(r[8].compared && r[8].agrees, "expected off on a test network");
    }

    /// @notice #3640 — a main network is refused until the last resort waits
    ///         for an announced move to a new source (#3437); a test network
    ///         expects off.
    function test_Compare_LastResortHold() public {
        vm.chainId(MAINNET);
        LaunchListCheck.Row[] memory r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[9].compared && !r[9].agrees, "no rule stated is refused");
        assertEq(h.publicLine(r[9]), "last-resort-hold: expected on, observed off");
        diamond.setHoldRule(1, "");
        r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[9].compared && r[9].agrees, "the rule stated agrees");
        diamond.setHoldRule(0, "");
        r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[9].compared && !r[9].agrees, "rule 0 is refused");
        vm.chainId(TESTNET);
        r = h.compare(list, NONE_DECLARED, address(diamond), false);
        assertTrue(r[9].compared && r[9].agrees, "expected off on a test network");
        diamond.setHoldRule(0, hex"deadbeef");
        (LaunchRows.Observed o,) = h.read(LaunchRows.LAST_RESORT_HOLD, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.Unknown), "another revert is unknown");
        diamond.setHoldRule(256, "");
        (o,) = h.read(LaunchRows.LAST_RESORT_HOLD, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.Unknown), "a figure that is no rule is unknown");
    }

    /// @notice A network where grace sales are switched on is refused, a main
    ///         network and a test network alike; an unreadable switch is
    ///         unknown, never off.
    function test_Compare_GraceSales() public {
        vm.chainId(MAINNET);
        LaunchListCheck.Row[] memory r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[7].compared && r[7].agrees, "off is what the list expects");
        diamond.setGraceSales(true, false);
        r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertTrue(r[7].compared && !r[7].agrees, "on is refused");
        assertEq(h.publicLine(r[7]), "grace-sales: expected off, observed on");
        diamond.setGraceSales(false, true);
        (LaunchRows.Observed o,) = h.read(LaunchRows.GRACE_SALES, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.Unknown), "a refused read is unknown");
    }

    /// @notice The basket row names each missing route, and a revert other
    ///         than the Diamond's unrouted one is unknown.
    function test_BasketLoansComplete_States() public {
        (LaunchRows.Observed o, string memory what) = h.read(LaunchRows.BASKET_LOANS_COMPLETE, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.Off), "unrouted");
        diamond.setBasketRoutes(3, "");
        (o, what) = h.read(LaunchRows.BASKET_LOANS_COMPLETE, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.Off), "repayment alone");
        assertEq(
            what,
            "the basket switch is off; not carried on a basket loan: adding collateral by hand; partial withdrawal; preclose; the lender's direct sale; the lender's listed sale; payments from the reserve; the public reads; a later asset's sale range, and a liquidation's form chosen before the sale;"
        );
        diamond.setBasketRoutes(0, hex"deadbeef");
        (o,) = h.read(LaunchRows.BASKET_LOANS_COMPLETE, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.Unknown), "another revert");
    }

    /// @notice The vault row reads the beacon's current implementation's
    ///         ledger code: 2 or more on, 1 off, no rule off, and a beacon
    ///         it cannot read unknown.
    function test_VaultSignedCollateral_States() public {
        (LaunchRows.Observed o,) = h.read(LaunchRows.VAULT_SIGNED_COLLATERAL, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.Off), "rule 1");
        vaultCode.setRule(2, false);
        (o,) = h.read(LaunchRows.VAULT_SIGNED_COLLATERAL, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.On), "rule 2");
        vaultCode.setRule(0, true);
        (o,) = h.read(LaunchRows.VAULT_SIGNED_COLLATERAL, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.Off), "no rule");
        diamond.setVaultBeacon(address(0));
        (o,) = h.read(LaunchRows.VAULT_SIGNED_COLLATERAL, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.Unknown), "no beacon");
        diamond.setVaultBeacon(address(0xBEEF));
        (o,) = h.read(LaunchRows.VAULT_SIGNED_COLLATERAL, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.Unknown), "a beacon with no code");
    }

    /// @dev A row with no answer for the chain's class differs on a main
    ///      network (unknown is never a pass) and is not compared on a test
    ///      network.
    function test_Compare_UnansweredRow() public {
        string memory j = '{"schema":1,"rows":[{"id":"internal-match","phase":"1","launch":{}}]}';
        vm.chainId(MAINNET);
        LaunchListCheck.Row[] memory r = h.compare(j, NONE_DECLARED, address(diamond), true);
        assertTrue(r[0].compared && !r[0].agrees, "an unanswered row differs on a main network");
        vm.chainId(TESTNET);
        r = h.compare(j, NONE_DECLARED, address(diamond), false);
        assertFalse(r[0].compared, "not compared on a test network");
        assertTrue(r[0].agrees);
    }

    function test_Compare_ExpectedNotInstalledButUndeclaredDiffers() public {
        vm.chainId(MAINNET);
        LaunchListCheck.Row[] memory r = h.compare(list, NONE_DECLARED, address(diamond), true);
        assertTrue(r[0].compared && !r[0].agrees);
        assertTrue(r[1].compared && !r[1].agrees);
    }

    function test_Compare_DeclaredButExpectedOnDiffers() public {
        vm.chainId(TESTNET);
        diamond.setToken(address(0xA), address(0xB), 0);
        registry.set(RegistryKeys.RATE_REFERENCE, address(registry));
        LaunchListCheck.Row[] memory r = h.compare(list, BOTH_DECLARED, address(diamond), false);
        assertTrue(r[0].compared && !r[0].agrees, "platform token declared on a chain that expects it");
        assertTrue(r[1].compared && !r[1].agrees, "rate reference declared on a chain that expects it");
    }

    function test_Compare_TestnetAgreesWhenInstalled() public {
        vm.chainId(TESTNET);
        diamond.setToken(address(0xA), address(0xB), 0);
        registry.set(RegistryKeys.RATE_REFERENCE, address(registry));
        LaunchListCheck.Row[] memory r = h.compare(list, NONE_DECLARED, address(diamond), false);
        assertTrue(r[0].agrees);
        assertTrue(r[1].agrees);
    }

    function test_Findings_UnlistedAndUnprovableDeclarations() public view {
        string[] memory f = h.findings(list, '{"notInstalled":["no-such-row","internal-match"]}', true);
        assertEq(f.length, 2);
    }

    /// @dev The public line carries the id and two states, never the detail.
    function test_PublicLine_IdAndStatesOnly() public {
        vm.chainId(MAINNET);
        diamond.setToken(address(0xA), address(0), 2);
        LaunchListCheck.Row[] memory r = h.compare(list, BOTH_DECLARED, address(diamond), true);
        assertEq(h.publicLine(r[0]), "platform-token-and-transport: expected not-installed, observed unknown");
    }

    // ── RecordLaunchList ────────────────────────────────────────────────

    function test_Record_DeclaresEveryExpectedNotInstalledRow() public {
        vm.chainId(MAINNET);
        string[] memory ids = new RecordLaunchList().plan(list, address(diamond), true);
        assertEq(ids.length, 2);
        assertEq(ids[0], LaunchRows.PLATFORM_TOKEN_AND_TRANSPORT);
        assertEq(ids[1], LaunchRows.RATE_REFERENCE);
    }

    function test_Record_DeclaresNothingOnATestNetwork() public {
        vm.chainId(TESTNET);
        assertEq(new RecordLaunchList().plan(list, address(diamond), false).length, 0);
    }

    function test_Record_RefusesAChainThatDisagrees() public {
        vm.chainId(MAINNET);
        RecordLaunchList rec = new RecordLaunchList();
        diamond.setToken(address(0xA), address(0), 2);
        vm.expectRevert();
        rec.plan(list, address(diamond), true);
    }

    function test_Record_RefusesAnUnprovableNotInstalledRow() public {
        vm.chainId(MAINNET);
        RecordLaunchList rec = new RecordLaunchList();
        vm.expectRevert(
            bytes("RecordLaunchList: internal-match is expected not-installed but has no on-chain proof")
        );
        rec.plan('{"schema":1,"rows":[{"id":"internal-match","launch":{"mainnet":"not-installed"}}]}', address(diamond), true);
    }

    // ── helpers ─────────────────────────────────────────────────────────

    function _expectRow(LaunchList.Row memory r, string memory id, LaunchList.State s) internal pure {
        assertEq(r.id, id);
        assertEq(uint8(r.expected), uint8(s), id);
    }

    function _expectUnknownPlatform() internal view {
        (LaunchRows.Observed o,) = h.read(LaunchRows.PLATFORM_TOKEN_AND_TRANSPORT, address(diamond));
        assertEq(uint8(o), uint8(LaunchRows.Observed.Unknown));
    }
}
