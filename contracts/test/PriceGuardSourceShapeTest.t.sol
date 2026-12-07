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
import {PerSecondUtilisationRateReader, IUtilisationMarket} from "../src/oracle/reference/PerSecondUtilisationRateReader.sol";
import {AnnualRayRateReader} from "../src/oracle/reference/AnnualRayRateReader.sol";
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

    // ─── Rate readers ────────────────────────────────────────────────────

    function test_TheUtilisationReaderReadsEveryBadShapeAsNoRate() public {
        PerSecondUtilisationRateReader reader = new PerSecondUtilisationRateReader();
        ScriptedReplySource market = new ScriptedReplySource();
        address token = makeAddr("token");
        market.reply(IUtilisationMarket.baseToken.selector, abi.encode(token));
        market.reply(IUtilisationMarket.getUtilization.selector, abi.encode(uint256(5e17)));
        market.reply(IUtilisationMarket.getBorrowRate.selector, abi.encode(uint64(1e9)));
        (bool ok, uint256 r) = reader.readRate(token, address(market), bytes32(0));
        assertTrue(ok);
        assertEq(r, 1e9 * 365 days);

        bytes[] memory bad = new bytes[](3);
        bad[0] = hex"0000";
        bad[1] = abi.encode(uint256(1) << 70, uint256(0));
        bad[2] = abi.encode(uint256(1) << 70);
        for (uint256 i; i < bad.length; ++i) {
            market.reply(IUtilisationMarket.getBorrowRate.selector, bad[i]);
            (ok,) = reader.readRate(token, address(market), bytes32(0));
            assertFalse(ok, "a bad shape is no rate");
        }
        market.huge(IUtilisationMarket.getBorrowRate.selector, 20_000);
        (ok,) = reader.readRate(token, address(market), bytes32(0));
        assertFalse(ok, "a huge reply is no rate");
        market.fail(IUtilisationMarket.getBorrowRate.selector);
        (ok,) = reader.readRate(token, address(market), bytes32(0));
        assertFalse(ok, "a revert is no rate");
        // A base token word that is not an address.
        market.reply(IUtilisationMarket.getBorrowRate.selector, abi.encode(uint64(1e9)));
        market.reply(IUtilisationMarket.baseToken.selector, abi.encode(uint256(1) << 200));
        (ok,) = reader.readRate(token, address(market), bytes32(0));
        assertFalse(ok, "a bad address word is no rate");
    }

    function test_TheAnnualRayReaderCopiesOnlyTheWordsItReads() public {
        AnnualRayRateReader reader = new AnnualRayRateReader();
        ScriptedReplySource market = new ScriptedReplySource();
        bytes4 sel = bytes4(keccak256("getReserveData(address)"));
        uint256[15] memory record;
        record[4] = 5e25;
        market.reply(sel, abi.encode(record));
        (bool ok, uint256 r) = reader.readRate(asset, address(market), bytes32(0));
        assertTrue(ok);
        assertEq(r, 5e16);
        market.reply(sel, abi.encode(uint256(1), uint256(2), uint256(3), uint256(4)));
        (ok,) = reader.readRate(asset, address(market), bytes32(0));
        assertFalse(ok, "a short record is no rate");
        market.fail(sel);
        (ok,) = reader.readRate(asset, address(market), bytes32(0));
        assertFalse(ok, "a revert is no rate");
        // A huge record is read up to the rate's word only: no rate in it.
        market.huge(sel, 20_000);
        (ok,) = reader.readRate(asset, address(market), bytes32(0));
        assertFalse(ok, "a huge record with a zero rate word is no rate");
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
