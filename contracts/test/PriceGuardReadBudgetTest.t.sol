// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {LibPriceGuard} from "../src/libraries/LibPriceGuard.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {IFeedRegistryPairBase} from "../src/interfaces/IFeedRegistryPairBase.sol";
import {FeedRegistryInterface} from "@vaipakam-vendor/chainlink/FeedRegistryInterface.sol";
import {GasHogPriceSource} from "./mocks/MisbehavingPriceSource.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";

/**
 * @title  PriceGuardReadBudgetTest
 * @notice The price guard's read budget (#4003). Every outside read has a
 *         fixed bound, and a price read checks it holds the sum of the
 *         bounds of the most reads it can make before it reads anything, so
 *         no source can leave a later one without its bound. Here every
 *         source of a read spends its whole bound, and the read, handed the
 *         Diamond's figure, still answers: it never turns into a refusal for
 *         want of gas.
 */
contract PriceGuardReadBudgetTest is Test {
    PriceGuard internal g;
    address internal asset = makeAddr("asset");

    address internal constant USD = LibTestPriceGuard.USD;
    address internal constant ETH = LibTestPriceGuard.ETH;

    GasHogPriceSource internal registry;

    function setUp() public {
        vm.warp(1_000_000);
        g = LibTestPriceGuard.deployGuard(address(this));
        registry = _hog();
        registry.answerSelector(bytes4(keccak256("epoch()")), abi.encode(uint256(0)));
        registry.answerSelector(FeedRegistryInterface.getFeed.selector, abi.encode(address(0)));
        registry.answerSelector(IFeedRegistryPairBase.pairBase.selector, abi.encode(bytes32(0)));
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.FeedRegistry, address(registry));
    }

    // ─── The figures ─────────────────────────────────────────────────────

    function test_TheDiamondHandsTheGuardItsEntryFigure() public view {
        assertGe(LibPriceGuard.GUARD_READ_GAS, g.GUARD_ENTRY_GAS(), "Diamond budget covers the guard entry figure");
        assertLt(LibPriceGuard.GUARD_READ_GAS - g.GUARD_ENTRY_GAS(), 5_000, "rounded up, not a second figure");
        assertGt(g.PRICE_STATUS_GAS(), (g.PRICE_READ_GAS() * 64) / 63, "status read passes the whole read on");
        assertGt(g.GUARD_ENTRY_GAS(), (g.PRICE_STATUS_GAS() * 64) / 63, "entry passes the status read on");
    }

    /// @dev The most reads one price read can make: the sequencer's state;
    ///      two registry lookups; two feeds each walking every peg reference
    ///      (the industrial route's two parts); a rate source with its market
    ///      feed; two pair-name lookups; the three secondaries; the
    ///      cross-check reading and, on a close-out's announced silence, the
    ///      sequencer's state and its previous round (#4009).
    function test_TheBoundsOfTheMostReadsFitTheReadBudget() public view {
        uint256 feed = g.FEED_ROUND_GAS() + g.FEED_DECIMALS_GAS();
        uint256 walkedFeed = feed * (1 + g.MAX_STABLE_REFS());
        uint256 most = g.FEED_ROUND_GAS() // sequencer
            + 2 * g.REGISTRY_READ_GAS() // two feed lookups
            + 2 * walkedFeed // two feeds, each walking every peg reference
            + g.RATE_READ_GAS() + feed // a rate source and its market feed
            + 2 * g.REGISTRY_READ_GAS() // two pair-name lookups
            + g.TELLOR_READ_GAS() + g.API3_READ_GAS() + g.DIA_READ_GAS()
            + g.PYTH_READ_GAS() // the cross-check reading
            + 2 * g.FEED_ROUND_GAS(); // the silence's outage check: state and previous round
        assertEq(most, 855_000, "the worst path the docs state");
        assertLt(most, g.PRICE_READ_GAS(), "the bounds fit the read budget");
    }

    // ─── Every source spending its whole bound ───────────────────────────

    /// @dev The retail ETH route with every check: sequencer, two registry
    ///      lookups, the asset/ETH feed, the ETH anchor, the Pyth
    ///      cross-check, the asset's own cross-check reading (#4009), two
    ///      pair-name lookups and the three secondaries,
    ///      each spending its whole bound.
    function test_EverySourceSpendingItsBound_TheEthRouteStillAnswers() public {
        GasHogPriceSource perEth = _hogFeed(int256(5e15), 18);
        GasHogPriceSource anchor = _hogFeed(int256(4000e8), 8);
        registry.answerCall(abi.encodeCall(FeedRegistryInterface.getFeed, (asset, ETH)), abi.encode(address(perEth)));
        registry.answerCall(
            abi.encodeCall(IFeedRegistryPairBase.pairBase, (asset, ETH)), abi.encode(bytes32("LINK"))
        );
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.EthNumeraireFeed, address(anchor));

        GasHogPriceSource seq = _hog();
        seq.answerSelector(
            bytes4(keccak256("latestRoundData()")),
            abi.encode(uint80(1), int256(0), block.timestamp - 2 hours, block.timestamp - 2 hours, uint80(1))
        );
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.SequencerFeed, address(seq));

        GasHogPriceSource pyth = _hog();
        pyth.answerSelector(
            bytes4(keccak256("getPriceUnsafe(bytes32)")),
            abi.encode(int64(4000e8), uint64(0), int32(-8), block.timestamp)
        );
        LibTestPriceGuard.setOn(g, PriceGuardState.Kind.PythFeedId, bytes32(0), bytes32("ETH/USD"));
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.PythOracle, address(pyth));
        // The asset's own cross-check reading (#4009), agreeing at $20.
        pyth.answerCall(
            abi.encodeWithSelector(bytes4(keccak256("getPriceUnsafe(bytes32)")), bytes32("LINK/USD")),
            abi.encode(int64(20e8), uint64(0), int32(-8), block.timestamp)
        );
        vm.etch(asset, hex"00"); // a cross-check is set for a token, a contract
        LibTestPriceGuard.setOn(
            g, PriceGuardState.Kind.CrossCheckFeed, bytes32(uint256(uint160(asset))), bytes32("LINK/USD")
        );

        GasHogPriceSource tellor = _hog();
        tellor.answerSelector(
            bytes4(keccak256("getDataBefore(bytes32,uint256)")),
            abi.encode(true, abi.encode(uint256(20e18)), block.timestamp - 30 minutes)
        );
        GasHogPriceSource api3 = _hog();
        api3.answerSelector(
            bytes4(keccak256("readDataFeedWithDapiNameHash(bytes32)")),
            abi.encode(int224(20e18), uint32(block.timestamp))
        );
        GasHogPriceSource dia = _hog();
        dia.answerSelector(bytes4(keccak256("getValue(string)")), abi.encode(uint128(20e8), uint128(block.timestamp)));
        _setSource(PriceGuardState.Source.Tellor, address(tellor));
        _setSource(PriceGuardState.Source.Api3, address(api3));
        _setSource(PriceGuardState.Source.Dia, address(dia));

        PriceGuardState.SecondaryReading[3] memory r = g.secondaryReadings(asset);
        for (uint256 i; i < 3; ++i) {
            assertEq(uint8(r[i]), uint8(PriceGuardState.SecondaryReading.Agree), "every secondary was read");
        }

        uint256 before = gasleft();
        (IPriceGuard.PriceStatus st, uint256 price, uint8 dec) =
            g.getAssetPriceStatus{gas: LibPriceGuard.GUARD_READ_GAS}(asset);
        uint256 used = before - gasleft();
        assertEq(uint8(st), uint8(IPriceGuard.PriceStatus.Priced), "priced with every bound spent");
        assertEq(price, 20 * 10 ** dec, "$20");

        // The read's own work beside the bounds it spent must fit the room
        // the budget leaves above the longest path's bounds.
        uint256 bounds = g.FEED_ROUND_GAS() + 4 * g.REGISTRY_READ_GAS()
            + 2 * (g.FEED_ROUND_GAS() + g.FEED_DECIMALS_GAS()) + 2 * g.PYTH_READ_GAS() + g.TELLOR_READ_GAS()
            + g.API3_READ_GAS() + g.DIA_READ_GAS();
        emit log_named_uint("gas used, every bound spent", used);
        emit log_named_uint("own work beside the bounds", used - bounds);
        assertLt(used - bounds, g.PRICE_READ_GAS() - 855_000, "own work fits the budget's room");
    }

    /// @dev A stable feed's aged answer off every peg walks every peg
    ///      reference, each spending its whole bound, and the status read
    ///      still answers (distrusted: the answer is not fresh).
    function test_EverySourceSpendingItsBound_ThePegWalkStillAnswers() public {
        GasHogPriceSource feed = _hog();
        feed.answerSelector(
            bytes4(keccak256("latestRoundData()")),
            abi.encode(uint80(1), int256(90e6), block.timestamp - 3 hours, block.timestamp - 3 hours, uint80(1))
        );
        feed.answerSelector(bytes4(keccak256("decimals()")), abi.encode(uint256(8)));
        registry.answerCall(abi.encodeCall(FeedRegistryInterface.getFeed, (asset, USD)), abi.encode(address(feed)));

        string[3] memory symbols = ["EUR", "GBP", "XAU"];
        for (uint256 i; i < g.MAX_STABLE_REFS(); ++i) {
            GasHogPriceSource ref = _hogFeed(int256(200e8), 8);
            LibTestPriceGuard.setOn(
                g, PriceGuardState.Kind.StableRef, bytes32(bytes(symbols[i])), bytes32(uint256(uint160(address(ref))))
            );
        }

        (IPriceGuard.PriceStatus st,,) = g.getAssetPriceStatus{gas: LibPriceGuard.GUARD_READ_GAS}(asset);
        assertEq(uint8(st), uint8(IPriceGuard.PriceStatus.Divergent), "an aged answer off every peg is distrusted");
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _hog() internal returns (GasHogPriceSource) {
        return new GasHogPriceSource();
    }

    function _hogFeed(int256 answer, uint8 dec) internal returns (GasHogPriceSource h) {
        h = _hog();
        h.answerSelector(
            bytes4(keccak256("latestRoundData()")),
            abi.encode(uint80(1), answer, block.timestamp, block.timestamp, uint80(1))
        );
        h.answerSelector(bytes4(keccak256("decimals()")), abi.encode(uint256(dec)));
    }

    function _setSource(PriceGuardState.Source source, address value) internal {
        LibTestPriceGuard.setOn(
            g, PriceGuardState.Kind.SecondarySource, bytes32(uint256(source)), bytes32(uint256(uint160(value)))
        );
    }
}
