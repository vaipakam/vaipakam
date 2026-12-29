// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {BasketSaleBase, BasketSaleTestHost} from "./BasketSaleTest.t.sol";
import {LibBasketSale} from "../src/libraries/LibBasketSale.sol";
import {BasketSaleFacet} from "../src/facets/BasketSaleFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {IBasketSaleEvents} from "../src/interfaces/IBasketSaleEvents.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title BasketSaleRangeTest
/// @notice #4537 — how much of each asset a basket sale may sell: the least
///         covers what is still unraised, and the most keeps the whole call,
///         each amount at its own floor, within the need plus 2%.
contract BasketSaleRangeTest is BasketSaleBase {
    uint256 internal constant BPS = 10_000;

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _h() internal view returns (BasketSaleTestHost) {
        return BasketSaleTestHost(address(diamond));
    }

    /// @dev Price asset A so the whole of it covers `pctBps` of the need at
    ///      its floor, leaving the rest to asset B. The need is in the lending
    ///      asset, so it does not move with asset A's price.
    function _firstAssetCovers(uint256 pctBps) internal returns (LibBasketSale.Plan memory p) {
        p = _plan();
        uint256 price8 =
            (p.need * pctBps * 1_000 * 1e8) / (PLEDGED_A * (BPS - p.legs[0].floorBps));
        _price(mockCollateralERC20, price8);
        p = _plan();
        assertEq(p.legs[0].asset, mockCollateralERC20, "asset A first");
        assertEq(p.legs[0].sell, PLEDGED_A, "asset A whole");
        assertLt(p.legs[0].floor, p.need, "asset A alone is short");
        assertTrue(p.covered, "both cover");
    }

    /// @dev The caller's rule: each asset for the need plus 1%, less the
    ///      floors of what is already quoted; the whole asset where that is
    ///      not enough.
    function _quoted(LibBasketSale.Plan memory p) internal view returns (uint256[] memory q) {
        q = new uint256[](p.legs.length);
        uint256 target = p.need + p.need / 100;
        uint256 floors;
        for (uint256 k; k < q.length && floors < target; ++k) {
            LibBasketSale.LegPlan memory lp = _h().sizeLegOf(LOAN, p.legs[k], target, floors, floors);
            q[k] = lp.sell;
            floors += lp.floor;
        }
    }

    /// @dev The range the sale holds asset B to after asset A was sold whole:
    ///      read from the refusal of a quote no range admits.
    function _rangeOfB(uint256[] memory q) internal returns (uint256 least, uint256 most) {
        uint256 keep = q[1];
        q[1] = type(uint256).max;
        try this._sellExact(q) {
            fail("no range admits this quote");
        } catch (bytes memory err) {
            assertEq(bytes4(err), IBasketSaleEvents.BasketLegQuoteOutOfRange.selector, "refused by name");
            address asset;
            (, asset,, least, most) = abi.decode(_args(err), (uint256, address, uint256, uint256, uint256));
            assertEq(asset, tokB, "asset B's range");
        }
        q[1] = keep;
    }

    /// @dev A route landing anywhere from asset A's floor to the full price.
    function _land(LibBasketSale.Plan memory p, uint256 seed) internal {
        uint256 tighter = p.legs[0].floorBps > p.legs[1].floorBps ? p.legs[1].floorBps : p.legs[0].floorBps;
        adapter.setOutputMultiplierBps(bound(seed, BPS - tighter + 1, BPS));
    }

    // ─── 1. One asset ─────────────────────────────────────────────────────

    /// @dev Sold first and alone, an asset's range is the one-asset rule's:
    ///      up to 2% above the least.
    function test_firstAsset_rangeIsTheOneAssetRule() public view {
        LibBasketSale.LegPlan memory lp = _plan().legs[0];
        assertLt(lp.maxSell, lp.pledged, "covers alone");
        assertApproxEqAbs(lp.maxSell, lp.sell + (lp.sell * 200) / BPS, 10, "the least plus 2%");
    }

    // ─── 2 and 3. A quote from the preview stands ─────────────────────────

    /// @dev Wherever the first asset's route lands above its floor, and with
    ///      prices up to 0.9% away from the preview's, the quotes taken from
    ///      the preview are inside every range and the need is raised.
    function testFuzz_previewQuotesAccepted(uint256 share, uint256 land, uint256 moveA, uint256 moveB) public {
        uint256[3] memory shares = [uint256(9_000), 9_700, 9_850];
        LibBasketSale.Plan memory p = _firstAssetCovers(shares[share % 3]);
        uint256[] memory q = _quoted(p);
        uint256 a8 = (p.need * shares[share % 3] * 1_000 * 1e8) / (PLEDGED_A * (BPS - p.legs[0].floorBps));
        _price(mockCollateralERC20, (a8 * bound(moveA, 9_910, 10_090)) / BPS);
        _price(tokB, (100 * 1e8 * bound(moveB, 9_910, 10_090)) / BPS);
        _land(p, land);
        BasketSaleFacet.BasketSaleOutcome memory out = this._sellExact(q);
        assertGe(out.proceeds, p.need, "the need is raised");
        assertEq(out.lenderPaid + out.treasuryInterest, p.debt, "the lender side whole");
    }

    /// @dev A price 2% above the quote's makes the quote sell too much: it is
    ///      refused by name, nothing moves.
    function test_priceUpTwoPercent_refused() public {
        LibBasketSale.Plan memory p = _plan();
        uint256[] memory q = _quoted(p);
        _price(mockCollateralERC20, 408 * 1e8);
        vm.expectPartialRevert(IBasketSaleEvents.BasketLegQuoteOutOfRange.selector);
        this._sellExact(q);
        assertEq(_legs()[0].amount, PLEDGED_A, "nothing sold");
    }

    // ─── 4. The margin is counted once ────────────────────────────────────

    /// @dev Three assets, each sold at its most, each route landing anywhere
    ///      from its floor to its price: the floors sold never pass the need
    ///      plus 2% (one unit of rounding per asset aside).
    function testFuzz_threeAssetsAtTheirMost_marginOnce(uint256 need, uint96[3] memory pledged, uint256[3] memory land)
        public
        view
    {
        need = bound(need, 1e6, 1e24);
        uint256 raised;
        uint256 assured;
        for (uint256 k; k < 3 && raised < need; ++k) {
            LibBasketSale.LegPlan memory lp;
            lp.asset = k == 1 ? tokB : mockCollateralERC20;
            lp.floorBps = 250 + k * 100;
            lp.pledged = bound(pledged[k], 1, type(uint96).max);
            lp = _h().sizeLegOf(LOAN, lp, need, raised, assured);
            assertGe(lp.maxSell, lp.sell, "the most is at least the least");
            assertLe(lp.maxSell, lp.pledged, "never more than pledged");
            uint256 floor = _h().floorOf(LOAN, lp.asset, lp.maxSell, lp.floorBps);
            assured += floor;
            raised += bound(land[k], floor, _h().floorOf(LOAN, lp.asset, lp.maxSell, 0));
        }
        assertLe(assured, need + (need * 200) / BPS + 3, "2% once over the whole sale");
    }

    // ─── 5. Decimals ──────────────────────────────────────────────────────

    /// @dev One unit still unraised and an asset with few decimals: the range
    ///      stays the least amount for each figure, with no rounding scaled up.
    function test_oneUnitLeft_anyDecimals() public {
        uint8[4] memory dec = [2, 6, 8, 18];
        uint256 need = 1_000 ether;
        for (uint256 i; i < dec.length; ++i) {
            address t = address(new ERC20Mock("Coarse", "CRS", dec[i]));
            mockOraclePrice(t, 1_000 * 1e8, 8);
            LibBasketSale.LegPlan memory lp;
            lp.asset = t;
            lp.floorBps = 250;
            lp.pledged = 1_000 * 10 ** dec[i];
            lp = _h().sizeLegOf(LOAN, lp, need, need - 1, need - 1);
            assertGt(lp.sell, 0, "something to sell");
            assertGe(lp.floor, 1, "covers the unit");
            assertGe(lp.maxSell, lp.sell);
            uint256 room = need + (need * 200) / BPS - (need - 1);
            assertGe(_h().floorOf(LOAN, t, lp.maxSell, 250), room, "the most reaches the margin");
            assertLt(_h().floorOf(LOAN, t, lp.maxSell - 1, 250), room, "and is the least that does");
        }
    }

    // ─── 6. The bounds bind ───────────────────────────────────────────────

    /// @dev One unit outside either end is refused; both ends are accepted.
    function test_bothEndsBind() public {
        LibBasketSale.Plan memory p = _firstAssetCovers(9_000);
        uint256[] memory q = _quoted(p);
        (uint256 least, uint256 most) = _rangeOfB(q);
        // The route paid the full price, above asset A's floor: only the
        // least fell.
        assertLt(least, p.legs[1].sell, "the least falls with what asset A raised");
        assertEq(most, p.legs[1].maxSell, "the most does not move");
        q[1] = most + 1;
        vm.expectPartialRevert(IBasketSaleEvents.BasketLegQuoteOutOfRange.selector);
        this._sellExact(q);
        q[1] = least - 1;
        vm.expectPartialRevert(IBasketSaleEvents.BasketLegQuoteOutOfRange.selector);
        this._sellExact(q);
        uint256 snap = vm.snapshotState();
        q[1] = most;
        this._sellExact(q);
        vm.revertToState(snap);
        q[1] = least;
        assertGe(this._sellExact(q).proceeds, p.need, "the least covers");
    }

    /// @dev The most is never above what is pledged, and totals past the need
    ///      leave an empty but valid range rather than an arithmetic failure.
    function test_mostCappedAtPledged_andTotalsPastTheNeed() public view {
        LibBasketSale.LegPlan memory lp = _plan().legs[0];
        uint256 need = _plan().need;
        lp.pledged = lp.sell + 1;
        lp = _h().sizeLegOf(LOAN, lp, need, 0, 0);
        assertEq(lp.maxSell, lp.pledged, "capped at what is pledged");
        lp = _h().sizeLegOf(LOAN, lp, need, need * 2, need * 2);
        assertEq(lp.sell, 0, "nothing left to raise");
        assertEq(lp.maxSell, 0, "nothing left to sell");
    }

    // ─── 7. An asset that arrives short ───────────────────────────────────

    /// @dev Asset A charges 1% on its way out of the vault: only what arrived
    ///      counts, and asset B's range still reaches what is owed.
    function test_assetArrivesShort_nextStillCovers() public {
        LibBasketSale.Plan memory p = _firstAssetCovers(9_000);
        uint256[] memory q = _quoted(p);
        vm.etch(mockCollateralERC20, address(new FeeOnTransferERC20Mock("Short", "SHT", 18)).code);
        FeeOnTransferERC20Mock(mockCollateralERC20).setChargedSender(_vaultOf(borrower));
        FeeOnTransferERC20Mock(mockCollateralERC20).setFeeBps(100);
        // The route lands just above the floor of what arrived.
        adapter.setOutputMultiplierBps(BPS - p.legs[0].floorBps + 1);
        (uint256 least, uint256 most) = _rangeOfB(q);
        assertGt(least, p.legs[1].sell, "more is owed than the preview assumed");
        assertGt(most, p.legs[1].maxSell, "and the most follows what arrived");
        q[1] = least;
        assertGe(this._sellExact(q).proceeds, p.need, "the need is raised");
    }

    // ─── 10. Who gets the extra ───────────────────────────────────────────

    /// @dev On a closing sale the lender side receives the whole debt and the
    ///      fee is the same whatever is sold in the range; the caller's reward
    ///      stays within what the need reserves for it; and the rest is held
    ///      for the borrower position's holder.
    function testFuzz_closingSale_extraIsTheBorrowers(uint256 pick, uint256 land) public {
        LibBasketSale.Plan memory p = _firstAssetCovers(9_000);
        uint256[] memory q = _quoted(p);
        _land(p, land);
        (uint256 least, uint256 most) = _rangeOfB(q);
        uint256 snap = vm.snapshotState();
        q[1] = least;
        BasketSaleFacet.BasketSaleOutcome memory low = this._sellExact(q);
        vm.revertToState(snap);
        q[1] = bound(pick, least, most);
        BasketSaleFacet.BasketSaleOutcome memory out = this._sellExact(q);
        assertEq(out.lenderPaid + out.treasuryInterest, p.debt, "the lender side whole");
        assertEq(out.lenderPaid, low.lenderPaid, "the lender's share unmoved");
        assertEq(out.handlingFee, low.handlingFee, "the fee unmoved");
        assertLe(out.keeperBonus, p.need - p.debt - out.handlingFee, "the reward within its reserve");
        assertEq(
            out.borrowerExtra,
            out.proceeds - p.debt - out.handlingFee - out.keeperBonus,
            "the rest is the borrower side's"
        );
        (address asset, uint256 held,) = ClaimViewFacet(address(diamond)).getBorrowerSurplusClaim(LOAN);
        if (out.borrowerExtra != 0) {
            assertEq(asset, mockERC20, "held in the lending asset");
            assertEq(held, out.borrowerExtra, "held for the borrower position");
        }
    }
}
