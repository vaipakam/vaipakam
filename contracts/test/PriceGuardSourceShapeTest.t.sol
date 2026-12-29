// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {IFeedRegistryPairBase} from "../src/interfaces/IFeedRegistryPairBase.sol";
import {ITellor} from "../src/interfaces/ITellor.sol";
import {IApi3ServerV1} from "../src/interfaces/IApi3ServerV1.sol";
import {IDIAOracleV2} from "../src/interfaces/IDIAOracleV2.sol";
import {FeedRegistryInterface} from "@vaipakam-vendor/chainlink/FeedRegistryInterface.sol";
import {UtilisationIndexReader, IUtilisationMarket} from "../src/oracle/reference/UtilisationIndexReader.sol";
import {RayIndexReader, IReserveMarket} from "../src/oracle/reference/RayIndexReader.sol";
import {Erc4626RateReader} from "../src/oracle/rate/Erc4626RateReader.sol";
import {MockChainlinkAggregator} from "./mocks/MockChainlinkAggregator.sol";
import {MisbehavingPriceSource, ScriptedReplySource} from "./mocks/MisbehavingPriceSource.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";

/**
 * @title  PriceGuardSourceShapeTest
 * @notice An outside source that answers in a shape the guard does not
 *         expect never stops pricing. For each kind of source, a reply that
 *         is short, of another shape, with a bad offset, huge, or a revert
 *         reads as a failed read (no information) and the other sources
 *         still price:
 *           - each secondary (Tellor, API3, DIA): the read reports
 *             ReadFailed, the price stands, and another secondary still
 *             agrees;
 *           - Tellor reads the deployed oracle's three-value reply
 *             (TellorFlex: found flag, value, time);
 *           - the rate readers report no rate (or revert by name, which the
 *             guard's safe read takes as no rate), never a decode revert.
 */
contract PriceGuardSourceShapeTest is Test {
    PriceGuard internal g;
    address internal registry = makeAddr("registry");
    address internal asset = makeAddr("asset");

    ScriptedReplySource internal tellor;
    ScriptedReplySource internal api3;
    ScriptedReplySource internal dia;

    address internal constant USD = LibTestPriceGuard.USD;

    bytes4 internal constant TELLOR_SEL = ITellor.getDataBefore.selector;
    bytes4 internal constant API3_SEL = IApi3ServerV1.readDataFeedWithDapiNameHash.selector;
    bytes4 internal constant DIA_SEL = IDIAOracleV2.getValue.selector;

    function setUp() public {
        vm.warp(1_000_000);
        g = LibTestPriceGuard.deployGuard(address(this));
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.FeedRegistry, registry);
        MockChainlinkAggregator anchor = new MockChainlinkAggregator(int256(4000e8), block.timestamp, 8);
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.EthNumeraireFeed, address(anchor));
        MisbehavingPriceSource feed = new MisbehavingPriceSource(int256(20e8), block.timestamp, 8);
        vm.mockCall(registry, abi.encodeCall(FeedRegistryInterface.getFeed, (asset, USD)), abi.encode(address(feed)));
        vm.mockCall(
            registry, abi.encodeCall(IFeedRegistryPairBase.pairBase, (asset, USD)), abi.encode(bytes32("LINK"))
        );

        // Each source refuses the question while it is set (the setter's
        // probe accepts a refusal), then is scripted per test.
        tellor = new ScriptedReplySource();
        api3 = new ScriptedReplySource();
        dia = new ScriptedReplySource();
        _setSource(PriceGuardState.Source.Tellor, address(tellor));
        _setSource(PriceGuardState.Source.Api3, address(api3));
        _setSource(PriceGuardState.Source.Dia, address(dia));
    }

    // ─── Tellor ──────────────────────────────────────────────────────────

    function test_TellorReadsTheThreeValueReply() public {
        tellor.reply(TELLOR_SEL, _tellorGood());
        assertEq(uint8(_reading(0)), uint8(PriceGuardState.SecondaryReading.Agree), "the deployed shape agrees");
        assertEq(_priceOf(), 20e8);
    }

    function test_TellorInEveryBadShapeIsNoInformation() public {
        api3.reply(API3_SEL, _api3Good());
        bytes memory good = _tellorGood();
        bytes[] memory bad = new bytes[](6);
        bad[0] = _short(good);
        // The two-value consumer form, where the oracle's three are expected.
        bad[1] = abi.encode(abi.encode(uint256(20e18)), block.timestamp - 1 hours);
        // Offset pointing outside the reply.
        bad[2] = abi.encode(true, uint256(0x1000), block.timestamp - 1 hours, uint256(32), uint256(20e18));
        // Offset at the second head word.
        bad[3] = abi.encode(true, uint256(0x40), block.timestamp - 1 hours, uint256(32), uint256(20e18));
        // A value longer than one word, in a reply of the right length.
        bad[4] = abi.encode(true, uint256(0x60), block.timestamp - 1 hours, uint256(64), uint256(20e18));
        // A found flag that is not a bool.
        bad[5] = abi.encode(uint256(2), uint256(0x60), block.timestamp - 1 hours, uint256(32), uint256(20e18));
        for (uint256 i; i < bad.length; ++i) {
            tellor.reply(TELLOR_SEL, bad[i]);
            _assertNoInformation(0);
        }
        tellor.huge(TELLOR_SEL, 20_000);
        _assertNoInformation(0);
        tellor.fail(TELLOR_SEL);
        _assertNoInformation(0);
    }

    /// @notice "Nothing found" is the oracle's own valid answer, not a failed
    ///         read: the source has no reading, as when it was set.
    function test_TellorWithNothingFoundHasNoReading() public {
        api3.reply(API3_SEL, _api3Good());
        tellor.reply(TELLOR_SEL, abi.encode(false, bytes(""), uint256(0)));
        assertEq(uint8(_reading(0)), uint8(PriceGuardState.SecondaryReading.NoReading), "asked, nothing held");
        assertEq(uint8(_reading(1)), uint8(PriceGuardState.SecondaryReading.Agree));
        assertEq(_priceOf(), 20e8, "the price stands");
    }

    // ─── API3 ────────────────────────────────────────────────────────────

    function test_Api3InEveryBadShapeIsNoInformation() public {
        tellor.reply(TELLOR_SEL, _tellorGood());
        bytes memory good = _api3Good();
        api3.reply(API3_SEL, good);
        assertEq(uint8(_reading(1)), uint8(PriceGuardState.SecondaryReading.Agree), "the right shape agrees");
        bytes[] memory bad = new bytes[](4);
        bad[0] = _short(good);
        bad[1] = abi.encode(uint256(20e18));
        // A value wider than int224.
        bad[2] = abi.encode(uint256(1) << 230, uint256(block.timestamp));
        // A time wider than uint32.
        bad[3] = abi.encode(int256(20e18), uint256(1) << 40);
        for (uint256 i; i < bad.length; ++i) {
            api3.reply(API3_SEL, bad[i]);
            _assertNoInformation(1);
        }
        api3.huge(API3_SEL, 20_000);
        _assertNoInformation(1);
        api3.fail(API3_SEL);
        _assertNoInformation(1);
    }

    // ─── DIA ─────────────────────────────────────────────────────────────

    function test_DiaInEveryBadShapeIsNoInformation() public {
        tellor.reply(TELLOR_SEL, _tellorGood());
        bytes memory good = abi.encode(uint128(20e8), uint128(block.timestamp));
        dia.reply(DIA_SEL, good);
        assertEq(uint8(_reading(2)), uint8(PriceGuardState.SecondaryReading.Agree), "the right shape agrees");
        bytes[] memory bad = new bytes[](3);
        bad[0] = _short(good);
        bad[1] = abi.encode(uint256(20e8), uint256(block.timestamp), uint256(0));
        bad[2] = abi.encode(uint256(1) << 130, uint256(block.timestamp));
        for (uint256 i; i < bad.length; ++i) {
            dia.reply(DIA_SEL, bad[i]);
            _assertNoInformation(2);
        }
        dia.huge(DIA_SEL, 20_000);
        _assertNoInformation(2);
        dia.fail(DIA_SEL);
        _assertNoInformation(2);
    }

    // ─── The setter takes the three-value Tellor ─────────────────────────

    function test_TheSetterTakesTellorsShapesAndRefusesTheTwoValueForm() public {
        ScriptedReplySource t = new ScriptedReplySource();
        bytes32 subject = bytes32(uint256(PriceGuardState.Source.Tellor));
        PriceGuardState.Kind kind = PriceGuardState.Kind.SecondarySource;

        // The two-value form is not the oracle's: refused.
        t.reply(TELLOR_SEL, abi.encode(abi.encode(uint256(20e18)), block.timestamp - 1 hours));
        vm.expectRevert(abi.encodeWithSelector(PriceGuardState.SourceShapeRefused.selector, kind, address(t)));
        g.proposeChange(kind, subject, bytes32(uint256(uint160(address(t)))));

        // Nothing found, in the oracle's shape: accepted.
        t.reply(TELLOR_SEL, abi.encode(false, bytes(""), uint256(0)));
        g.proposeChange(kind, subject, bytes32(uint256(uint160(address(t)))));
        g.cancelChange(kind, subject);

        // A reading in the oracle's shape: accepted.
        t.reply(TELLOR_SEL, _tellorGood());
        g.proposeChange(kind, subject, bytes32(uint256(uint160(address(t)))));
    }

    // ─── Index readers ───────────────────────────────────────────────────

    /// @dev The shape-2 market's totals: `index` booked at `at`.
    function _totals(uint256 index, uint256 at) internal pure returns (bytes memory) {
        return abi.encode(uint256(1e15), index, uint256(0), uint256(0), uint256(2e6), uint256(1e6), at, uint256(0));
    }

    function test_TheUtilisationReaderReadsEveryBadShapeAsNoIndex() public {
        vm.warp(1_800_000_000);
        UtilisationIndexReader reader = new UtilisationIndexReader();
        ScriptedReplySource market = new ScriptedReplySource();
        address token = makeAddr("token");
        bytes memory good = _totals(2e15, block.timestamp - 100);
        market.reply(IUtilisationMarket.baseToken.selector, abi.encode(token));
        market.reply(IUtilisationMarket.totalsBasic.selector, good);
        market.reply(IUtilisationMarket.getUtilization.selector, abi.encode(uint256(5e17)));
        market.reply(IUtilisationMarket.getBorrowRate.selector, abi.encode(uint64(1e9)));
        (bool ok, uint256 i) = reader.readIndex(token, address(market), bytes32(0));
        assertTrue(ok);
        assertEq(i, 2e15 + 2e15 * 1e9 * 100 / 1e18);
        market.reply(IUtilisationMarket.totalBorrow.selector, abi.encode(1e6 * i / 1e15));
        assertTrue(reader.confirmsIndex(token, address(market), bytes32(0), i));

        bytes4[4] memory asked = [
            IUtilisationMarket.getBorrowRate.selector,
            IUtilisationMarket.totalsBasic.selector,
            IUtilisationMarket.getUtilization.selector,
            IUtilisationMarket.baseToken.selector
        ];
        bytes[4] memory answers = [abi.encode(uint64(1e9)), good, abi.encode(uint256(5e17)), abi.encode(token)];
        for (uint256 k; k < 4; ++k) {
            market.reply(asked[k], hex"0000");
            (ok,) = reader.readIndex(token, address(market), bytes32(0));
            assertFalse(ok, "a short reply is no index");
            market.huge(asked[k], 20_000);
            (ok,) = reader.readIndex(token, address(market), bytes32(0));
            assertFalse(ok, "a huge reply is no index");
            market.fail(asked[k]);
            (ok,) = reader.readIndex(token, address(market), bytes32(0));
            assertFalse(ok, "a revert is no index");
            market.reply(asked[k], answers[k]);
        }
        // Words out of range: a rate above 64 bits, a token above 160, an
        // index below its start or above 64 bits, a booking in the future.
        market.reply(IUtilisationMarket.getBorrowRate.selector, abi.encode(uint256(1) << 70));
        (ok,) = reader.readIndex(token, address(market), bytes32(0));
        assertFalse(ok);
        market.reply(IUtilisationMarket.getBorrowRate.selector, answers[0]);
        bytes[3] memory bad =
            [_totals(1e14, 1), _totals(uint256(1) << 64, 1), _totals(2e15, block.timestamp + 1)];
        for (uint256 k; k < 3; ++k) {
            market.reply(IUtilisationMarket.totalsBasic.selector, bad[k]);
            (ok,) = reader.readIndex(token, address(market), bytes32(0));
            assertFalse(ok);
            assertFalse(reader.confirmsIndex(token, address(market), bytes32(0), i));
        }
        market.reply(IUtilisationMarket.totalsBasic.selector, good);
        market.reply(IUtilisationMarket.baseToken.selector, abi.encode(uint256(1) << 200));
        (ok,) = reader.readIndex(token, address(market), bytes32(0));
        assertFalse(ok);
        market.fail(IUtilisationMarket.totalBorrow.selector);
        assertFalse(reader.confirmsIndex(token, address(market), bytes32(0), i), "no second answer, not borne out");
    }

    function test_TheRayReaderReadsEveryBadShapeAsNoIndex() public {
        RayIndexReader reader = new RayIndexReader();
        ScriptedReplySource market = new ScriptedReplySource();
        bytes4 sel = IReserveMarket.getReserveNormalizedVariableDebt.selector;
        bytes4 record_ = bytes4(keccak256("getReserveData(address)"));
        market.reply(sel, abi.encode(uint256(1.1e27)));
        (bool ok, uint256 i) = reader.readIndex(asset, address(market), bytes32(0));
        assertTrue(ok);
        assertEq(i, 1.1e27);
        uint256[15] memory record;
        record[3] = 1.09e27;
        market.reply(record_, abi.encode(record));
        assertTrue(reader.confirmsIndex(asset, address(market), bytes32(0), i));
        market.reply(record_, abi.encode(uint256(1), uint256(2), uint256(3)));
        assertFalse(reader.confirmsIndex(asset, address(market), bytes32(0), i), "a short record");
        market.huge(record_, 20_000);
        assertFalse(reader.confirmsIndex(asset, address(market), bytes32(0), i), "no index in a huge empty record");
        market.fail(record_);
        assertFalse(reader.confirmsIndex(asset, address(market), bytes32(0), i));

        market.reply(sel, hex"0000");
        (ok,) = reader.readIndex(asset, address(market), bytes32(0));
        assertFalse(ok, "a short reply");
        market.huge(sel, 20_000);
        (ok,) = reader.readIndex(asset, address(market), bytes32(0));
        assertFalse(ok, "a huge reply");
        market.fail(sel);
        (ok,) = reader.readIndex(asset, address(market), bytes32(0));
        assertFalse(ok, "a revert");
    }

    function test_TheVaultReaderRefusesEveryBadShapeByName() public {
        Erc4626RateReader reader = new Erc4626RateReader();
        ScriptedReplySource share = new ScriptedReplySource();
        ScriptedReplySource under = new ScriptedReplySource();
        share.reply(bytes4(keccak256("asset()")), abi.encode(address(under)));
        share.reply(bytes4(keccak256("decimals()")), abi.encode(uint256(18)));
        under.reply(bytes4(keccak256("decimals()")), abi.encode(uint256(6)));
        share.reply(bytes4(keccak256("convertToAssets(uint256)")), abi.encode(uint256(1.05e6)));
        assertEq(reader.rate(address(share), address(under)), 1.05e18);

        share.reply(bytes4(keccak256("decimals()")), abi.encode(uint256(300)));
        vm.expectRevert(abi.encodeWithSelector(Erc4626RateReader.VaultReadFailed.selector, address(share)));
        reader.rate(address(share), address(under));

        share.reply(bytes4(keccak256("decimals()")), abi.encode(uint256(18)));
        share.reply(bytes4(keccak256("convertToAssets(uint256)")), hex"01");
        vm.expectRevert(abi.encodeWithSelector(Erc4626RateReader.VaultReadFailed.selector, address(share)));
        reader.rate(address(share), address(under));

        share.huge(bytes4(keccak256("convertToAssets(uint256)")), 20_000);
        vm.expectRevert(abi.encodeWithSelector(Erc4626RateReader.VaultReadFailed.selector, address(share)));
        reader.rate(address(share), address(under));

        share.reply(bytes4(keccak256("asset()")), abi.encode(uint256(1) << 200));
        vm.expectRevert(abi.encodeWithSelector(Erc4626RateReader.VaultReadFailed.selector, address(share)));
        reader.rate(address(share), address(under));
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _tellorGood() internal view returns (bytes memory) {
        return abi.encode(true, abi.encode(uint256(20e18)), block.timestamp - 1 hours);
    }

    function _api3Good() internal view returns (bytes memory) {
        return abi.encode(int224(20e18), uint32(block.timestamp));
    }

    function _short(bytes memory good) internal pure returns (bytes memory s) {
        s = new bytes(good.length - 1);
        for (uint256 i; i < s.length; ++i) s[i] = good[i];
    }

    /// @dev Source `i` reads as a failed read; the price stands, and another
    ///      configured source still agrees.
    function _assertNoInformation(uint256 i) internal view {
        PriceGuardState.SecondaryReading[3] memory r = g.secondaryReadings(asset);
        assertEq(uint8(r[i]), uint8(PriceGuardState.SecondaryReading.ReadFailed), "a bad shape is a failed read");
        uint256 agreeing;
        for (uint256 j; j < 3; ++j) {
            if (r[j] == PriceGuardState.SecondaryReading.Agree) ++agreeing;
        }
        assertGe(agreeing, 1, "another source still agrees");
        assertEq(_priceOf(), 20e8, "the price stands");
        (IPriceGuard.PriceStatus st,,) = g.getAssetPriceStatus(asset);
        assertEq(uint8(st), uint8(IPriceGuard.PriceStatus.Priced), "still priced");
    }

    function _reading(uint256 i) internal view returns (PriceGuardState.SecondaryReading) {
        return g.secondaryReadings(asset)[i];
    }

    function _setSource(PriceGuardState.Source source, address value) internal {
        LibTestPriceGuard.setOn(
            g, PriceGuardState.Kind.SecondarySource, bytes32(uint256(source)), bytes32(uint256(uint160(value)))
        );
    }

    function _priceOf() internal view returns (uint256 p) {
        (p,) = g.getAssetPrice(asset);
    }
}
