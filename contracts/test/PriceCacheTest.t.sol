// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibPriceCache} from "../src/libraries/LibPriceCache.sol";
import {LibPriceGuard} from "../src/libraries/LibPriceGuard.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {RegistryKeys} from "../src/governance/RegistryKeys.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {MockProtocolRegistry} from "./mocks/MockProtocolRegistry.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";

/// @dev A guard stand-in whose answers, stamp and failures the test sets, and
///      which counts the price reads it serves.
contract ScriptedGuard {
    bytes32 public constant NUMERAIRE_SYMBOL = "USD";
    uint256 public price = 2_000e8;
    uint8 public decimals = 8;
    bytes public refusal; // non-empty: getAssetPrice reverts with it
    uint256 public stamp = 1;
    bool public stampReverts;
    bool public stampMalformed;

    function setPrice(uint256 p) external {
        price = p;
    }

    function setRefusal(bytes calldata r) external {
        refusal = r;
    }

    function setStamp(uint256 s) external {
        stamp = s;
    }

    function setStampReverts(bool v) external {
        stampReverts = v;
    }

    function setStampMalformed(bool v) external {
        stampMalformed = v;
    }

    function getAssetPrice(address) external view returns (uint256, uint8) {
        bytes memory r = refusal;
        if (r.length != 0) {
            assembly ("memory-safe") {
                revert(add(r, 32), mload(r))
            }
        }
        return (price, decimals);
    }

    function answerStamp() external view returns (uint256) {
        if (stampReverts) revert("stamp");
        if (stampMalformed) {
            assembly ("memory-safe") {
                mstore(0, 1)
                return(0, 31)
            }
        }
        return stamp;
    }
}

/// @dev Drives {LibPriceCache} over Diamond-shaped storage, each scenario in
///      ONE call: transient storage does not survive a test's top-level
///      calls.
contract PriceCacheHarness {
    function install(address registry, bytes32 numeraire) external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.protocolRegistry = registry;
        s.numeraireSymbol = numeraire;
    }

    function warmThenRead(address asset, address callTarget, bytes calldata callData)
        external
        returns (bool kept, LibPriceCache.Kept memory r)
    {
        kept = LibPriceCache.warm(asset);
        if (callTarget != address(0)) {
            (bool ok,) = callTarget.call(callData);
            require(ok, "mid call");
        }
        r = LibPriceCache.read(LibPriceGuard.guard(), asset);
    }

    function warmTwice(address asset) external returns (bool a, bool b) {
        a = LibPriceCache.warm(asset);
        b = LibPriceCache.warm(asset);
    }

    function warmWithGas(address asset, uint256 gas) external returns (bool ok, bool kept, bool hit) {
        bytes memory ret;
        (ok, ret) = address(this).call{gas: gas}(abi.encodeCall(this.warmOnly, (asset)));
        if (ok) kept = abi.decode(ret, (bool));
        hit = LibPriceCache.read(LibPriceGuard.guard(), asset).hit;
    }

    function warmOnly(address asset) external returns (bool) {
        return LibPriceCache.warm(asset);
    }

    function readOnly(address asset) external view returns (LibPriceCache.Kept memory) {
        return LibPriceCache.read(LibPriceGuard.guard(), asset);
    }

    /// @dev A read reached by STATICCALL after a warm: it may use the kept
    ///      answer, and it must not write (a TSTORE would revert it).
    function warmThenStaticRead(address asset) external returns (bool kept, LibPriceCache.Kept memory r) {
        kept = LibPriceCache.warm(asset);
        (bool ok, bytes memory ret) = address(this).staticcall(abi.encodeCall(this.readOnly, (asset)));
        require(ok, "static read");
        r = abi.decode(ret, (LibPriceCache.Kept));
    }

    /// @dev A warm attempted inside a static frame reverts (TSTORE is not
    ///      allowed there), so nothing can be kept from a view.
    function staticWarm(address asset) external view returns (bool ok) {
        (ok,) = address(this).staticcall(abi.encodeCall(this.warmOnly, (asset)));
    }

    function warmPairFor(address a, address b) external {
        LibPriceCache.warmPair(a, b);
    }

    /// @dev `OracleFacet.warmPricePair`'s body, so {LibPriceCache.warmPair}'s
    ///      self-call reaches it here as it does on the Diamond.
    function warmPricePair(address a, address b) external returns (address notKept) {
        require(msg.sender == address(this), "self only");
        if (!LibPriceCache.warm(a)) return a;
        if (!LibPriceCache.warm(b)) return b;
    }

    function warmPairThenRead(address a, address b) external returns (bool hitA, bool hitB) {
        LibPriceCache.warmPair(a, b);
        hitA = LibPriceCache.read(LibPriceGuard.guard(), a).hit;
        hitB = LibPriceCache.read(LibPriceGuard.guard(), b).hit;
    }

    /// @dev Warm, then look the guard up `n` more times.
    function warmThenLookups(address asset, uint256 n) external returns (bool kept) {
        kept = LibPriceCache.warm(asset);
        for (uint256 i; i < n; ++i) LibPriceGuard.guard();
    }

    function lookup() external view returns (address) {
        return address(LibPriceGuard.guard());
    }

    /// @dev Warm, change the numeraire the Diamond records, then look the
    ///      guard up again: the result (or the revert data).
    function warmThenRenumeraire(address asset, bytes32 n) external returns (bool ok, bytes memory ret) {
        LibPriceCache.warm(asset);
        LibVaipakam.storageSlot().numeraireSymbol = n;
        (ok, ret) = address(this).call(abi.encodeCall(this.lookup, ()));
    }

    /// @dev `OracleFacet.getAssetPrice`'s order: a kept answer under the
    ///      small budget, the whole budget only for a miss.
    function priceRead(address asset) external view returns (uint256) {
        IPriceGuard guard = LibPriceGuard.guardForKeptRead();
        LibPriceCache.Kept memory k = LibPriceCache.read(guard, asset);
        if (k.hit) return k.price;
        LibPriceGuard.requireReadGas(0);
        (uint256 p,) = guard.getAssetPrice{gas: LibPriceGuard.GUARD_READ_GAS}(asset);
        return p;
    }

    /// @dev Warm `warmAsset`, then read `readAsset` with `gas`.
    function warmThenReadWithGas(address warmAsset, address readAsset, uint256 gas)
        external
        returns (bool ok, bytes memory ret)
    {
        LibPriceCache.warm(warmAsset);
        (ok, ret) = address(this).staticcall{gas: gas}(abi.encodeCall(this.priceRead, (readAsset)));
    }

    function burn() external pure {
        uint256 x;
        while (true) {
            unchecked {
                ++x;
            }
        }
    }

    function emptyRevert() external pure {
        revert();
    }

    function dataRevert() external pure {
        revert("refused");
    }

    function outOfGasRevert() external pure {
        revert LibPriceGuard.PriceReadOutOfGas();
    }

    /// @dev A self-call that refuses with PriceReadOutOfGas: passed on.
    function namedShort() external view returns (bool ok) {
        uint256 before = gasleft();
        bytes memory ret;
        (ok, ret) = address(this).staticcall(abi.encodeCall(this.outOfGasRevert, ()));
        LibPriceGuard.passOnShort(ret, before);
    }

    /// @dev A self-call that refuses with data: passOnShort returns.
    function starvedData() external view returns (bool ok) {
        uint256 before = gasleft();
        bytes memory ret;
        (ok, ret) = address(this).staticcall(abi.encodeCall(this.dataRevert, ()));
        LibPriceGuard.passOnShort(ret, before);
    }

    /// @dev A self-call that fails with empty data, passed through
    ///      {LibPriceGuard.passOnShort}.
    function starved(bool spendAll) external view returns (bool ok) {
        uint256 before = gasleft();
        bytes memory ret;
        (ok, ret) = address(this).staticcall(abi.encodeCall(spendAll ? this.burn : this.emptyRevert, ()));
        LibPriceGuard.passOnShort(ret, before);
    }
}

contract PriceCacheTest is Test {
    PriceCacheHarness internal h;
    ScriptedGuard internal g;
    MockProtocolRegistry internal registry;
    address internal asset = makeAddr("asset");

    function setUp() public {
        h = new PriceCacheHarness();
        g = new ScriptedGuard();
        registry = new MockProtocolRegistry(address(0));
        registry.setPointer(RegistryKeys.PRICE_GUARD, address(g));
        h.install(address(registry), "USD");
    }

    // ─── Keeping and using an answer ─────────────────────────────────────

    function test_AWarmedPriceIsKeptAndUsed() public {
        (bool kept, LibPriceCache.Kept memory r) = h.warmThenRead(asset, address(0), "");
        assertTrue(kept, "kept");
        assertTrue(r.hit && r.priced, "a priced hit");
        assertEq(r.price, 2_000e8, "the guard's price");
        assertEq(r.decimals, 8, "the guard's decimals");
    }

    function test_NothingWarmedIsAMiss() public view {
        assertFalse(h.readOnly(asset).hit, "nothing kept");
    }

    /// @dev PRC-030 in the cache's own terms: the guard's answer moves after
    ///      the warm (an outside source pushed), and the transaction keeps
    ///      the first answer.
    function test_ASourceMovingAfterTheWarmLeavesTheKeptAnswer() public {
        (, LibPriceCache.Kept memory r) =
            h.warmThenRead(asset, address(g), abi.encodeCall(ScriptedGuard.setPrice, (1_000e8)));
        assertTrue(r.hit, "still a hit");
        assertEq(r.price, 2_000e8, "the first answer the guard gave in this transaction");
    }

    function test_AKeptRefusalStaysRefused() public {
        g.setRefusal(abi.encodeWithSignature("StalePriceData()"));
        (bool kept, LibPriceCache.Kept memory r) =
            h.warmThenRead(asset, address(g), abi.encodeCall(ScriptedGuard.setRefusal, ("")));
        assertTrue(kept, "a refusal is an answer");
        assertTrue(r.hit && !r.priced, "a refused hit");
        assertEq(r.refusal, abi.encodeWithSignature("StalePriceData()"), "the guard's own revert data");
        assertFalse(LibPriceCache.refusalIsUnavailable(r.refusal), "a distrusted price");
    }

    function test_NoPriceFeedReadsAsUnavailable() public {
        g.setRefusal(abi.encodeWithSelector(IPriceGuard.NoPriceFeed.selector));
        (, LibPriceCache.Kept memory r) = h.warmThenRead(asset, address(0), "");
        assertTrue(LibPriceCache.refusalIsUnavailable(r.refusal), "no price");
    }

    function test_ARefusalWithArgumentsIsKeptWhole() public {
        bytes memory reason = abi.encodeWithSignature("OraclePriceDivergence(address,uint256,uint256)", asset, 1, 2);
        g.setRefusal(reason);
        (, LibPriceCache.Kept memory r) = h.warmThenRead(asset, address(0), "");
        assertEq(r.refusal, reason, "every word kept");
    }

    // ─── The stamp ───────────────────────────────────────────────────────

    function test_AStampChangeEndsTheKeptAnswer() public {
        (, LibPriceCache.Kept memory r) =
            h.warmThenRead(asset, address(g), abi.encodeCall(ScriptedGuard.setStamp, (2)));
        assertFalse(r.hit, "a guard write ends reuse");
    }

    function test_AStampReadThatRevertsIsAMiss() public {
        (, LibPriceCache.Kept memory r) =
            h.warmThenRead(asset, address(g), abi.encodeCall(ScriptedGuard.setStampReverts, (true)));
        assertFalse(r.hit, "a failed stamp read is never a hit");
    }

    function test_AMalformedStampIsAMiss() public {
        (, LibPriceCache.Kept memory r) =
            h.warmThenRead(asset, address(g), abi.encodeCall(ScriptedGuard.setStampMalformed, (true)));
        assertFalse(r.hit, "a malformed stamp read is never a hit");
    }

    function test_AnUnreadableStampKeepsNothing() public {
        g.setStampReverts(true);
        (bool kept, LibPriceCache.Kept memory r) = h.warmThenRead(asset, address(0), "");
        assertFalse(kept, "nothing kept");
        assertFalse(r.hit, "and nothing used");
    }

    function test_AZeroStampKeepsNothing() public {
        g.setStamp(0);
        (bool kept,) = h.warmThenRead(asset, address(0), "");
        assertFalse(kept, "a zero stamp is no stamp");
    }

    function test_ASecondWarmWithTheSameStampReadsNothing() public {
        vm.expectCall(address(g), abi.encodeCall(ScriptedGuard.getAssetPrice, (asset)), 1);
        (bool a, bool b) = h.warmTwice(asset);
        assertTrue(a && b, "both kept, the guard read once");
    }

    // ─── Two guards never share an answer ────────────────────────────────

    function test_AnotherGuardDoesNotSeeTheKeptAnswer() public {
        ScriptedGuard other = new ScriptedGuard();
        other.setPrice(5e8);
        (, LibPriceCache.Kept memory r) = h.warmThenRead(
            asset,
            address(registry),
            abi.encodeCall(MockProtocolRegistry.setPointer, (RegistryKeys.PRICE_GUARD, address(other)))
        );
        assertFalse(r.hit, "the kept answer is the first guard's");
    }

    // ─── What warm refuses to keep ───────────────────────────────────────

    function test_AnOutOfGasRefusalKeepsNothing() public {
        g.setRefusal(abi.encodeWithSelector(LibPriceGuard.PriceReadOutOfGas.selector));
        (bool kept, LibPriceCache.Kept memory r) = h.warmThenRead(asset, address(0), "");
        assertFalse(kept, "out of gas is not an answer");
        assertFalse(r.hit, "nothing used");
    }

    function test_AnEmptyRevertKeepsNothing() public {
        g.setRefusal(hex"00"); // one byte: shorter than a selector
        (bool kept,) = h.warmThenRead(asset, address(0), "");
        assertFalse(kept, "not the guard's refusal");
    }

    function test_AnOversizedRevertKeepsNothing() public {
        g.setRefusal(new bytes(LibPriceCache.MAX_REFUSAL + 1));
        (bool kept,) = h.warmThenRead(asset, address(0), "");
        assertFalse(kept, "not the reader's refusal");
    }

    function test_AStarvedWarmKeepsNothing() public {
        // Enough for the lookup and the stamp, not for the read's budget.
        (bool ok, bool kept, bool hit) = h.warmWithGas(asset, 400_000);
        assertFalse(ok && kept, "a starved warm keeps nothing");
        assertFalse(hit, "and nothing is used");
    }

    function test_NoGuardIsNotAKeptAnswer() public {
        registry.setPointer(RegistryKeys.PRICE_GUARD, address(0));
        vm.expectCall(address(g), abi.encodeCall(ScriptedGuard.getAssetPrice, (asset)), 0);
        (bool kept,) = h.warmTwice(asset);
        assertTrue(kept, "nothing to keep: the reads refuse by their own name");
    }

    function test_WarmPairNamesTheAssetItCouldNotKeep() public {
        g.setStamp(0); // a zero stamp keeps nothing
        vm.expectRevert(abi.encodeWithSelector(LibPriceCache.PriceNotKept.selector, asset));
        h.warmPairFor(asset, makeAddr("other"));
    }

    function test_WarmPairKeepsBothAssets() public {
        (bool a, bool b) = h.warmPairThenRead(asset, makeAddr("other"));
        assertTrue(a && b);
    }

    // ─── Views never keep ────────────────────────────────────────────────

    function test_AStaticReadUsesTheKeptAnswer() public {
        (bool kept, LibPriceCache.Kept memory r) = h.warmThenStaticRead(asset);
        assertTrue(kept && r.hit && r.priced, "a view uses what the entry kept");
    }

    // ─── The numeraire seen and the read budget ──────────────────────────

    function test_TheNumeraireIsAskedOncePerTransaction() public {
        vm.expectCall(address(g), abi.encodeWithSignature("NUMERAIRE_SYMBOL()"), 1);
        assertTrue(h.warmThenLookups(asset, 3));
    }

    function test_ANumeraireRecordedMidTransactionIsCheckedAgain() public {
        (bool ok, bytes memory ret) = h.warmThenRenumeraire(asset, "EUR");
        assertFalse(ok);
        assertEq(
            ret,
            abi.encodeWithSelector(LibPriceGuard.PriceGuardNumeraireMismatch.selector, address(g), bytes32("EUR"), bytes32("USD"))
        );
    }

    function test_AKeptAnswerIsReadOnTheSmallBudget() public {
        uint256 gas = LibPriceGuard.KEPT_READ_GAS + 30_000;
        (bool ok, bytes memory ret) = h.warmThenReadWithGas(asset, asset, gas);
        assertTrue(ok);
        assertEq(abi.decode(ret, (uint256)), 2_000e8);
    }

    function test_AMissOnTheSmallBudgetRevertsByName() public {
        uint256 gas = LibPriceGuard.KEPT_READ_GAS + 30_000;
        (bool ok, bytes memory ret) = h.warmThenReadWithGas(asset, makeAddr("other"), gas);
        assertFalse(ok);
        assertEq(ret, abi.encodeWithSelector(LibPriceGuard.PriceReadOutOfGas.selector));
    }

    function test_BelowTheSmallBudgetRevertsByName() public {
        (bool ok, bytes memory ret) = h.warmThenReadWithGas(asset, asset, LibPriceGuard.KEPT_READ_GAS - 1_000);
        assertFalse(ok);
        assertEq(ret, abi.encodeWithSelector(LibPriceGuard.PriceReadOutOfGas.selector));
    }

    function test_ACallThatRanOutOfGasIsPassedOnByName() public {
        vm.expectRevert(LibPriceGuard.PriceReadOutOfGas.selector);
        h.starved{gas: 2_000_000}(true);
    }

    function test_AnEmptyRevertWithGasLeftIsPassedOnByName() public {
        vm.expectRevert(LibPriceGuard.PriceReadEmptyRevert.selector);
        h.starved{gas: 2_000_000}(false);
    }

    function test_ANamedShortReadIsPassedOn() public {
        vm.expectRevert(LibPriceGuard.PriceReadOutOfGas.selector);
        h.namedShort();
    }

    function test_ADataRevertIsLeftToTheCaller() public view {
        assertFalse(h.starvedData());
    }

    function test_AWarmInsideAStaticFrameFails() public view {
        assertFalse(h.staticWarm(asset), "TSTORE is refused in a static frame");
    }
}

/// @dev The real guard's stamp: it moves with every write, and only then.
contract PriceGuardAnswerStampTest is Test {
    PriceGuard internal g;

    function setUp() public {
        g = LibTestPriceGuard.deployGuard(address(this));
    }

    function test_TheStampIsStableAcrossReads() public view {
        assertEq(g.answerStamp(), g.answerStamp(), "a read changes nothing");
        assertGt(g.answerStamp(), 0, "never zero");
    }

    function test_ASequencerRecordMovesTheStamp() public {
        uint256 before = g.answerStamp();
        g.recordSequencerState();
        assertNotEq(g.answerStamp(), before, "a write moves the stamp");
    }

    function test_AGuardianChangeMovesTheStamp() public {
        uint256 before = g.answerStamp();
        g.setGuardian(makeAddr("guardian"));
        assertNotEq(g.answerStamp(), before, "every writer moves it");
    }
}
