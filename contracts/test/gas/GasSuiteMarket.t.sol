// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestAccessLevel} from "../helpers/LibTestAccessLevel.sol";
import {GasSuiteBase, GasSuiteWarmCallProbe} from "./GasSuiteBase.sol";
import {IPriceGuard} from "../../src/interfaces/IPriceGuard.sol";
import {LibTestPriceGuard} from "../helpers/LibTestPriceGuard.sol";
import {InstantMarketBase} from "../InstantMarketTest.t.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LenderIntentFacet} from "../../src/facets/LenderIntentFacet.sol";
import {LendingBalanceFacet} from "../../src/facets/LendingBalanceFacet.sol";
import {InstantMarketFacet} from "../../src/facets/InstantMarketFacet.sol";
import {InstantFillFacet} from "../../src/facets/InstantFillFacet.sol";
import {OfferMatchIntentFacet} from "../../src/facets/OfferMatchIntentFacet.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {LibTestOfferPost} from "../helpers/TestOfferPoster.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/**
 * @title  GasSuiteMarketTest
 * @notice The gas suite's Auto-lend and instant-market actions (#3915,
 *         RefactorRulesDesign §5.1): instant borrow with 1, 2, 4 and 8
 *         sources, the keeper's slot match, and setting, funding and
 *         cancelling a slot. Arranged on {InstantMarketBase}'s fixture (both
 *         pair assets read as liquidity tier 3), measured through
 *         {GasSuiteBase._measure}. `budgets.json` reads the instant-borrow
 *         rows to find the largest source count one transaction can carry.
 *
 * forge-config: default.isolate = true
 */
contract GasSuiteMarketTest is GasSuiteBase, InstantMarketBase {
    uint256 internal constant SLOT_SIZE = 1000 ether;

    /// @dev The instant-market setup, with SetupTest's fixed health-factor
    ///      and LTV answers removed ({GasSuiteBase._clearRiskMocks}) and the
    ///      base's liquidity-tier answers put back.
    function setUp() public override {
        super.setUp();
        _clearRiskMocks();
        LibTestAccessLevel.mockFirst(address(diamond), mockERC20, mockCollateralERC20);
        vm.mockCall(
            address(diamond), abi.encodeWithSignature("getEffectiveLiquidityTier(address)", mockERC20), abi.encode(uint8(3))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSignature("getEffectiveLiquidityTier(address)", mockCollateralERC20),
            abi.encode(uint8(3))
        );
    }

    // ─── Instant borrow ──────────────────────────────────────────────────

    function test_gas_instant_borrow_1() public {
        _instantBorrow(1);
    }

    /// @dev Two fills need a 32M-gas network since #3851 stage 0 set the
    ///      fill bound to one under EIP-7825, so this runs on Arbitrum's id.
    function test_gas_instant_borrow_2() public {
        vm.chainId(42161);
        _instantBorrow(2);
    }

    /// @dev The protocol bounds the fills of one instant borrow by the
    ///      network's per-transaction gas limit (#3811): since #3851 stage 0,
    ///      one fill on an EIP-7825 network and three on a 32M one. Three
    ///      fills are measured where they can happen, on Arbitrum's chain id;
    ///      more never can, so no larger case is measured.
    function test_gas_instant_borrow_3() public {
        vm.chainId(42161);
        _instantBorrow(3);
    }

    /// @dev `n` Auto-lend slots of {SLOT_SIZE}, each one rate step dearer,
    ///      and one borrow that takes all of them.
    function _instantBorrow(uint256 n) internal {
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](n);
        for (uint256 i; i < n; i++) {
            address who = _newParty(string.concat("gasSlot", vm.toString(i)));
            _slot(who, 500 + 10 * i, SLOT_SIZE, true);
            srcs[i] = _src(who);
        }
        _age();
        _measure(
            string.concat("instant_borrow_", vm.toString(n)),
            taker,
            abi.encodeCall(
                InstantMarketFacet.borrowInstant,
                (_req(n * SLOT_SIZE, n * SLOT_SIZE * 2, 500 + 10 * n, n * SLOT_SIZE), srcs)
            )
        );
    }

    /// @dev One skipped source, then one fill. The skip refuses EARLY: the
    ///      slot carries no instant-market consent. Its cost is this figure
    ///      less `instant_borrow_1`.
    function test_gas_instant_borrow_1_skip_early() public {
        address skipped = _newParty("gasSkipEarly");
        _slot(skipped, 500, SLOT_SIZE, false);
        _borrowAfterSkip("instant_borrow_1_skip_early", skipped);
    }

    /// @dev One skipped source, then one fill. The skip refuses LATE: the
    ///      slot's owner fails the opening rule (`requireMayOpen`, #3864),
    ///      which loan creation asks after the fill has sized the loan and
    ///      materialized both offers. A skip costs what was spent before its
    ///      refusal, so this is the dearer kind. The mock names the rule loan
    ///      creation asks today: when #3864 moved it from
    ///      `requireCurrentTerms`, a mock left on the old name refused
    ///      nothing, the "skipped" slot filled the whole request and this
    ///      figure measured one plain fill. The asserts after the
    ///      measurement keep that from passing silently again.
    function test_gas_instant_borrow_1_skip_late() public {
        address skipped = _newParty("gasSkipLate");
        _slot(skipped, 500, SLOT_SIZE, true);
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSignature("requireMayOpen(address)", skipped),
            abi.encodeWithSignature("TermsNotAccepted(address,uint32)", skipped, uint32(1))
        );
        _borrowAfterSkip("instant_borrow_1_skip_late", skipped);
    }

    function _borrowAfterSkip(string memory action, address skipped) internal {
        address filler = _newParty("gasSkipFiller");
        _slot(filler, 510, SLOT_SIZE, true);
        InstantFillFacet.InstantSource[] memory srcs = new InstantFillFacet.InstantSource[](2);
        srcs[0] = _src(skipped);
        srcs[1] = _src(filler);
        _age();
        Measured memory m = _measure(
            action,
            taker,
            abi.encodeCall(InstantMarketFacet.borrowInstant, (_req(SLOT_SIZE, SLOT_SIZE * 2, 510, SLOT_SIZE), srcs))
        );
        assertGt(m.gas, 0, "measured");
        // The first source was skipped and the second filled: the skipped
        // slot's money is untouched and the filler's is drawn.
        LendingBalanceFacet lb = LendingBalanceFacet(address(diamond));
        assertEq(lb.getLendingBalance(skipped, mockERC20), SLOT_SIZE, "the first source was skipped");
        assertEq(lb.getLendingBalance(filler, mockERC20), 0, "the second source filled");
    }

    /// @dev The instant market's fill bound as the code holds it: the default
    ///      a fresh Diamond reads, and the top of the range governance may set
    ///      (found by setting it). The check applies the source rule to both.
    ///      The list's length cap is the top of the range today.
    function test_gas_instant_config() public {
        (, uint8 dflt) = InstantMarketFacet(address(diamond)).getInstantMarketConfig();
        uint8 top;
        for (uint256 v = 2; v <= 255; v++) {
            vm.prank(owner);
            (bool ok,) = address(diamond).call(abi.encodeCall(InstantMarketFacet.setInstantMaxFills, (uint8(v))));
            if (!ok) break;
            top = uint8(v);
        }
        string memory o = "instantConfig";
        vm.serializeString(o, "forge", vm.getFoundryVersion());
        vm.serializeUint(o, "defaultBound", dflt);
        vm.serializeUint(o, "topBound", top);
        string memory json = vm.serializeUint(o, "maxSources", top);
        vm.createDir(string.concat(OUT_DIR, "config/"), true);
        vm.writeJson(json, string.concat(OUT_DIR, "config/instant.json"));
    }

    /// @dev The cheapest price read the suite's own guard serves inside a
    ///      transaction: each of the four pricing calls, for each pair asset,
    ///      repeated in one frame (warm). Every instant-borrow figure already
    ///      holds each of its price reads at no less than this, so the check
    ///      adds only the mainnet-shaped read's cost above it.
    function test_gas_guard_suite_read() public {
        address guard = LibTestPriceGuard.guardOf(address(diamond));
        GasSuiteWarmCallProbe probe = new GasSuiteWarmCallProbe();
        address[2] memory assets = [mockERC20, mockCollateralERC20];
        uint256 least = type(uint256).max;
        string memory leastName;
        for (uint256 i; i < 2; i++) {
            address a = assets[i];
            bytes[4] memory calls = [
                abi.encodeCall(IPriceGuard.getAssetPrice, (a)),
                abi.encodeCall(IPriceGuard.getAssetPriceStatus, (a)),
                abi.encodeCall(IPriceGuard.tryGetAssetPrice, (a)),
                abi.encodeCall(IPriceGuard.countLiveSecondaryOracleFeeds, (a))
            ];
            string[4] memory names = ["getAssetPrice", "getAssetPriceStatus", "tryGetAssetPrice", "countLiveSecondaryOracleFeeds"];
            for (uint256 f; f < 4; f++) {
                uint256 g = probe.warmCost(guard, calls[f]);
                if (g < least) {
                    least = g;
                    leastName = names[f];
                }
            }
        }
        assertGt(least, 0, "measured");
        string memory o = "guardSuiteRead";
        vm.serializeString(o, "forge", vm.getFoundryVersion());
        vm.serializeString(o, "read", leastName);
        string memory json = vm.serializeUint(o, "gas", least);
        vm.createDir(string.concat(OUT_DIR, "config/"), true);
        vm.writeJson(json, string.concat(OUT_DIR, "config/guard-suite-read.json"));
    }

    // ─── Auto-lend slots ─────────────────────────────────────────────────

    function test_gas_slot_set() public {
        _measure("slot_set", lender2, _setSlotCall());
    }

    function test_gas_slot_fund() public {
        vm.prank(lender2);
        (bool ok,) = address(diamond).call(_setSlotCall());
        assertTrue(ok, "slot set");
        // A slot lends from the owner's one lending balance per asset (#3811),
        // so funding a slot is adding to that balance.
        ERC20Mock(mockERC20).mint(lender2, SLOT_SIZE);
        vm.prank(lender2);
        ERC20(mockERC20).approve(address(diamond), SLOT_SIZE);
        _measure(
            "slot_fund",
            lender2,
            abi.encodeCall(
                LendingBalanceFacet.addLendingBalance,
                (
                    mockERC20,
                    SLOT_SIZE,
                    0,
                    false,
                    0,
                    LibTestOfferPost.signedLendingBalance(
                        address(diamond), lender2, uint256(keccak256("instantLender2")), mockERC20, SLOT_SIZE
                    )
                )
            )
        );
    }

    function test_gas_slot_cancel() public {
        _slot(lender2, 500, SLOT_SIZE, false);
        _measure(
            "slot_cancel",
            lender2,
            abi.encodeCall(LenderIntentFacet.cancelLenderIntent, (mockERC20, mockCollateralERC20, 0))
        );
    }

    /// @dev The keeper fills a borrower's offer from a slot (matchIntent).
    function test_gas_slot_match() public {
        _slot(lender2, RATE_BPS, SLOT_SIZE, false);
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Borrower);
        p.durationDays = TERM;
        uint256 offerId = _createOffer(taker, p);
        _age();
        _measure(
            "slot_match",
            makeAddr("gasSolver"),
            abi.encodeCall(OfferMatchIntentFacet.matchIntent, (lender2, mockERC20, mockCollateralERC20, 0, offerId, PRINCIPAL))
        );
    }

    function _setSlotCall() internal view returns (bytes memory) {
        return abi.encodeCall(
            LenderIntentFacet.setLenderIntent,
            (
                mockERC20,
                mockCollateralERC20,
                0,
                SLOT_SIZE,
                RATE_BPS,
                MAX_INIT_LTV_BPS,
                TERM,
                MIN_FILL,
                false,
                0,
                true,
                true,
                LibVaipakam.IntentRateTerms(0, 0, false),
                type(uint64).max
            )
        );
    }
}
