// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Deployments} from "../../script/lib/Deployments.sol";
import {Handover} from "../../script/Handover.s.sol";
import {HandoverGate} from "../../script/HandoverGate.s.sol";
import {LaunchCheck} from "../../script/LaunchCheck.s.sol";
import {Launch} from "../../script/Launch.s.sol";
import {ARTIFACT_SCRATCH_PREFIX, artifactRootState} from "../../script/lib/ArtifactRoot.sol";
import {LaunchPriceFigures} from "../../script/lib/LaunchPriceFigures.sol";
import {PriceGuardState} from "../../src/oracle/PriceGuardState.sol";
import {VaipakamFeedRegistry} from "../../src/oracle/VaipakamFeedRegistry.sol";
import {IPriceGuard} from "../../src/interfaces/IPriceGuard.sol";

contract HandoverRecordHarness is Handover {
    function load() external {
        _loadConfig();
    }
}

contract HandoverGateRecordHarness is HandoverGate {
    function load() external {
        _loadInputs();
    }
}

/// @dev Launch finds its record by the connected chain's id, under the
///      artifact root, so another network's record reaches it only as a file
///      whose content is not its own. The root override is the one way to put
///      such a file there without touching a committed record.
contract LaunchRecordHarness is Launch {
    constructor(string memory root) {
        artifactRootState().rootOverride = root;
    }
}

contract DeploymentsRecordHarness {
    function readOwn(string memory p) external view returns (string memory) {
        return Deployments.readOwnRecord(p);
    }

    function selected() external view returns (string memory) {
        return Deployments.selectedPath();
    }
}

contract FigureStub {
    uint256 internal _decimals;
    bool internal _silent;

    constructor(uint256 d) {
        _decimals = d;
    }

    function set(uint256 d, bool silent) external {
        (_decimals, _silent) = (d, silent);
    }

    function decimals() external view returns (uint256) {
        require(!_silent);
        return _decimals;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        require(!_silent);
        return (1, 0, 1, 1, 1);
    }
}

/// @dev Sequencer feeds the guard refuses though they answer 160 bytes: a
///      round number that is none, and an answer dearer than the guard pays.
contract OddRoundFeed {
    fallback(bytes calldata) external returns (bytes memory) {
        return abi.encode(uint256(1) << 80, 0, 1, 1, 1);
    }
}

contract DearRoundFeed {
    uint256[40] internal _slots;

    fallback(bytes calldata) external returns (bytes memory) {
        uint256 sum;
        for (uint256 i; i < 40; ++i) sum += _slots[i];
        return abi.encode(1 + sum, 0, 1, 1, 1);
    }
}

/// @dev The guard's and the register's reads the figures make.
contract GuardStub {
    uint256 public constant FEED_ROUND_GAS = 25_000;
    address public sequencer;
    bytes32 public crossCheckId;
    uint64 public newest;
    bool public crossCheckReverts;
    address[] internal _bases;
    address[] internal _feeds;
    uint8[] internal _counts;

    function add(address base, address feed, uint8 count) external {
        _bases.push(base);
        _feeds.push(feed);
        _counts.push(count);
    }

    function setSequencer(address s) external {
        sequencer = s;
    }

    function setCrossCheck(bytes32 id, uint64 newest_, bool reverts) external {
        (crossCheckId, newest, crossCheckReverts) = (id, newest_, reverts);
    }

    function config(PriceGuardState.Kind kind, bytes32) external view returns (bytes32) {
        if (kind == PriceGuardState.Kind.FeedRegistry) return bytes32(uint256(uint160(address(this))));
        if (kind == PriceGuardState.Kind.SequencerFeed) return bytes32(uint256(uint160(sequencer)));
        if (kind == PriceGuardState.Kind.CrossCheckFeed) return crossCheckId;
        return bytes32(0);
    }

    function crossCheckState(address) external view returns (IPriceGuard.CrossCheckState memory st) {
        require(!crossCheckReverts);
        st.newestPublishTime = newest;
    }

    function entryCount() external view returns (uint256) {
        return _bases.length;
    }

    function entriesPage(uint256 offset, uint256 limit)
        external
        view
        returns (
            address[] memory bases,
            address[] memory quotes,
            VaipakamFeedRegistry.EntryKind[] memory kinds,
            VaipakamFeedRegistry.Entry[] memory entries
        )
    {
        uint256 n = _bases.length - offset < limit ? _bases.length - offset : limit;
        bases = new address[](n);
        quotes = new address[](n);
        kinds = new VaipakamFeedRegistry.EntryKind[](n);
        entries = new VaipakamFeedRegistry.Entry[](n);
        for (uint256 i; i < n; ++i) {
            bases[i] = _bases[offset + i];
            entries[i].feed = _feeds[offset + i];
            entries[i].feedDecimals = _counts[offset + i];
        }
    }
}

/**
 * @title LaunchCheckRecordTest
 * @notice Every script that judges a live network from its deployment record
 *         refuses another network's record, and the daily check's price
 *         figures tell what they read, what differs and what they could not
 *         read.
 * @dev The committed records are read as they are: the test's own chain id
 *      stands in for the node a wrong setting would point at. The Diamond has
 *      one address on all three networks, so nothing else tells them apart.
 */
contract LaunchCheckRecordTest is Test {
    string internal constant BASE = "deployments/base-sepolia/addresses.json";
    DeploymentsRecordHarness internal h;

    function setUp() public {
        h = new DeploymentsRecordHarness();
    }

    function _mismatch(string memory p, uint256 recorded, uint256 connected) internal pure returns (bytes memory) {
        return bytes(
            string.concat(
                "Deployments: ",
                p,
                " is the record of chain ",
                vm.toString(recorded),
                ", but the connected network is chain ",
                vm.toString(connected)
            )
        );
    }

    /// @dev One function on purpose: the selection is read from the process
    ///      environment, which every parallel test shares.
    function test_SelectedRecordMustBeTheConnectedNetworks() public {
        LaunchCheck check = new LaunchCheck();
        HandoverGateRecordHarness gate = new HandoverGateRecordHarness();
        HandoverRecordHarness handover = new HandoverRecordHarness();
        vm.chainId(421614);

        vm.setEnv("CHAIN_SLUG", "");
        vm.setEnv("ADDRESSES_JSON_PATH", "");
        vm.expectRevert(bytes("Set CHAIN_SLUG or ADDRESSES_JSON_PATH"));
        h.selected();

        for (uint256 i; i < 2; ++i) {
            vm.setEnv(i == 0 ? "CHAIN_SLUG" : "ADDRESSES_JSON_PATH", i == 0 ? "base-sepolia" : BASE);
            assertEq(h.selected(), BASE);
            bytes memory refused = _mismatch(BASE, 84532, 421614);
            vm.expectRevert(refused);
            check.check();
            vm.expectRevert(refused);
            gate.load();
            vm.expectRevert(refused);
            handover.load();
            vm.setEnv("CHAIN_SLUG", "");
        }
        vm.setEnv("ADDRESSES_JSON_PATH", "");
    }

    function test_LaunchRefusesAnotherNetworksRecord() public {
        string memory root = string.concat(ARTIFACT_SCRATCH_PREFIX, "launch-check-record");
        string memory p = string.concat(root, "/bnb-testnet/addresses.json");
        vm.createDir(string.concat(root, "/bnb-testnet"), true);
        vm.writeFile(p, vm.readFile(BASE));
        Launch c = new LaunchRecordHarness(root);
        vm.chainId(97);
        vm.expectRevert(_mismatch(p, 84532, 97));
        c.run();
        vm.expectRevert(_mismatch(p, 84532, 97));
        c.requireLaunched();
        vm.expectRevert(_mismatch(p, 84532, 97));
        c.requireLaunchable();
        vm.expectRevert(_mismatch(p, 84532, 97));
        c.report();
    }

    function test_OwnRecordIsReadAndOneWithNoChainIdRefused() public {
        vm.chainId(84532);
        assertEq(vm.parseJsonUint(h.readOwn(BASE), ".chainId"), 84532);
        string memory root = string.concat(ARTIFACT_SCRATCH_PREFIX, "launch-check-no-chain");
        vm.createDir(root, true);
        string memory p = string.concat(root, "/addresses.json");
        vm.writeFile(p, "{\"diamond\":\"0x1\"}");
        vm.expectRevert(bytes(string.concat("Deployments: no chainId in ", p)));
        h.readOwn(p);
    }

    // ── The price figures ────────────────────────────────────────────────

    function _guard() internal returns (GuardStub g, FigureStub token, FigureStub feed) {
        (g, token, feed) = (new GuardStub(), new FigureStub(18), new FigureStub(8));
        // The same token under two quotes, and a denominator with no code.
        g.add(address(token), address(feed), 8);
        g.add(address(token), address(new FigureStub(18)), 18);
        g.add(address(0xEEEE), address(feed), 8);
    }

    function _status(GuardStub g) internal view returns (string memory) {
        return LaunchPriceFigures.status(LaunchPriceFigures.read(address(g)));
    }

    function test_FiguresThatAgree() public {
        (GuardStub g,,) = _guard();
        LaunchPriceFigures.Figures memory f = LaunchPriceFigures.read(address(g));
        assertEq(f.feeds, 3);
        assertEq(f.tokens, 1, "a token is counted once, a denominator never");
        assertEq(LaunchPriceFigures.status(f), "ok");
        assertEq(
            LaunchPriceFigures.line(f),
            "decimals of 3 feeds: 0 differ, 0 unread; of 1 tokens: 0 unread; sequencer state not set; cross-checked assets 0: 0 with no reading in a day, 0 unread; pinned price versions and places left unknown"
        );
    }

    function test_FeedDecimalsThatChangedDiffer() public {
        (GuardStub g,, FigureStub feed) = _guard();
        feed.set(18, false);
        assertEq(LaunchPriceFigures.read(address(g)).feedsDiffer, 2);
        assertEq(_status(g), "differs");
    }

    function test_UnreadDecimalsAreUnknown() public {
        (GuardStub g, FigureStub token, FigureStub feed) = _guard();
        token.set(18, true);
        assertEq(_status(g), "unknown", "a token that stops answering");
        token.set(18, false);
        feed.set(8, true);
        assertEq(_status(g), "unknown", "a feed that stops answering");
        feed.set(256, false);
        assertEq(_status(g), "unknown", "an answer that is no decimal count");
    }

    function test_NoEntryIsUnknown() public {
        assertEq(_status(new GuardStub()), "unknown");
    }

    function test_SequencerThatCannotBeReadDiffers() public {
        (GuardStub g,,) = _guard();
        FigureStub seq = new FigureStub(0);
        g.setSequencer(address(seq));
        assertEq(_status(g), "ok");
        seq.set(0, true);
        assertEq(_status(g), "differs");
        g.setSequencer(address(0xBEEF)); // no code answers nothing
        assertEq(_status(g), "differs");
        g.setSequencer(address(new OddRoundFeed()));
        assertEq(_status(g), "differs", "a round number the guard refuses");
        DearRoundFeed dear = new DearRoundFeed();
        vm.cool(address(dear));
        g.setSequencer(address(dear));
        assertEq(_status(g), "differs", "an answer dearer than the guard's bound");
    }

    function test_CrossCheckQuietIsAFigureAndUnreadIsUnknown() public {
        (GuardStub g,,) = _guard();
        vm.warp(10 days);
        g.setCrossCheck("ETH", uint64(9 days), false);
        LaunchPriceFigures.Figures memory f = LaunchPriceFigures.read(address(g));
        assertEq(f.crossChecked, 1);
        assertEq(f.crossCheckQuiet, 0);
        g.setCrossCheck("ETH", uint64(9 days - 1), false);
        f = LaunchPriceFigures.read(address(g));
        assertEq(f.crossCheckQuiet, 1);
        assertEq(LaunchPriceFigures.status(f), "ok", "a quiet day is told, never a difference");
        g.setCrossCheck("ETH", 0, true);
        assertEq(_status(g), "unknown");
    }
}
