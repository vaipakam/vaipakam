// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {ListingTestBase} from "./helpers/ListingTestBase.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {RealSeaport} from "./helpers/RealSeaport.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {GraceNftSaleFacet} from "../src/facets/GraceNftSaleFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {NFTPrepayAutoListFacet} from "../src/facets/NFTPrepayAutoListFacet.sol";
import {NFTPrepayListingAtomicFacet} from "../src/facets/NFTPrepayListingAtomicFacet.sol";
import {NFTPrepayListingFacet} from "../src/facets/NFTPrepayListingFacet.sol";
import {PrepayListingFacet} from "../src/facets/PrepayListingFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibNftSale} from "../src/libraries/LibNftSale.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {CollateralListingExecutor} from "../src/seaport/CollateralListingExecutor.sol";
import {CriteriaResolver} from "../src/seaport/ISeaportMatch.sol";
import {
    ConsiderationItem,
    ISeaportOrderHash,
    OfferItem,
    OrderComponents,
    OrderType
} from "../src/seaport/ISeaportOrderHash.sol";
import {ItemType} from "../src/seaport/ISeaportZone.sol";
import {BidderOrder, FeeLeg} from "../src/seaport/PrepayTypes.sol";
import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {MockSequencerUptimeFeed} from "./mocks/MockSequencerUptimeFeed.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

/**
 * @title  GraceNftSaleTest
 * @notice The sale of an overdue loan's NFT at a falling price (#3334), on real
 *         offers and loans and on Seaport as deployed: the price over the
 *         grace period, the three ways to buy (here, on the marketplace, by a
 *         bid) at one price, and where every unit of the money goes.
 */
contract GraceNftSaleTest is ListingTestBase, RealSeaport {
    uint256 internal constant BIDDER_PK = 0xB1D;

    MockSanctionsList internal flags;

    function _openMarket() internal override returns (address, address conduit, bytes32 key) {
        (conduit, key) = _placeSeaport();
        address executor = ArtifactDeploy.deploy(
            type(ERC1967Proxy).name,
            abi.encode(
                ArtifactDeploy.deploy(type(CollateralListingExecutor).name),
                abi.encodeCall(CollateralListingExecutor.initialize, (SEAPORT, address(diamond), owner, conduit))
            )
        );
        return (executor, conduit, key);
    }

    function setUp() public override {
        super.setUp();
        vm.startPrank(owner);
        ConfigFacet(address(diamond)).setPrepayListingAutoListConduitKey(conduitKey);
        ConfigFacet(address(diamond)).setPrepayListingDutchGraceMarginSec(1 hours);
        _facet().setNftSaleEnabled(true);
        vm.stopPrank();
        deal(mockERC20, buyer, 1e30);
        vm.startPrank(buyer);
        ERC20Mock(mockERC20).approve(SEAPORT, type(uint256).max);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        vm.stopPrank();
    }

    // ─── The price ───────────────────────────────────────────────────────

    function test_price_overAGraceOfAnHour() public {
        _wholeFall(5);
    }

    function test_price_overAGraceOfADay() public {
        _wholeFall(20);
    }

    function test_price_overAGraceOfThreeDays() public {
        _wholeFall(30);
    }

    function test_price_overAGraceOfThirtyDays() public {
        _wholeFall(365);
    }

    /// @notice A sale started close to the end still ends at the end price,
    ///         before the grace period does.
    function test_price_startedLate() public {
        uint256 id = _open(address(nft), 30);
        uint256 end = _graceEnd(id);
        for (uint256 h = 1; h <= 3; ++h) {
            uint256 snap = vm.snapshotState();
            vm.warp(end - h * 1 hours);
            _start(id, anyone);
            GraceNftSaleFacet.NftSaleView memory v = _sale(id);
            assertEq(v.saleFor, (h - 1) * 1 hours, "until an hour before the end");
            if (h == 1) assertEq(v.price, v.endPrice, "at the end price at once");
            else assertGt(v.price, v.endPrice);
            vm.warp(end - 1 hours);
            assertEq(_sale(id).price, _sale(id).endPrice);
            _buyHere(id);
            _assertSold(id, address(nft));
            vm.revertToState(snap);
        }
    }

    /// @notice A part repayment before the due date lowers the end price, not
    ///         where the sale starts: the start follows the opening amount.
    function test_price_aPartRepayment_startsFromTheOpeningAmount() public {
        uint256 id = _open(address(nft), 30);
        uint256 snap = vm.snapshotState();
        _toGrace(id);
        _start(id, anyone);
        GraceNftSaleFacet.NftSaleView memory whole = _sale(id);
        vm.revertToState(snap);

        vm.prank(borrower);
        RepayFacet(address(diamond)).repayPartial(id, PRINCIPAL / 2);
        _toGrace(id);
        _start(id, anyone);
        GraceNftSaleFacet.NftSaleView memory rest = _sale(id);
        assertApproxEqRel(rest.price, whole.price, 0.02e18, "starts where it would have");
        assertApproxEqRel(rest.endPrice, whole.endPrice / 2, 0.02e18, "ends at what is left");
    }

    /// @notice Whoever calls again, the sale keeps its start and its price.
    function test_start_onceOnly() public {
        uint256 id = _onSale(address(nft));
        uint256 at = _sale(id).startedAt;
        skip(1 hours);
        uint256 price = _sale(id).price;
        address[3] memory by = [anyone, borrower, buyer];
        for (uint256 i; i < by.length; ++i) {
            vm.prank(by[i]);
            try NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(id) {} catch {}
            assertEq(_sale(id).startedAt, at);
            assertEq(_sale(id).price, price);
        }
    }

    function test_start_refusals() public {
        uint256 id = _open(address(nft), 30);
        (uint256 due, uint256 end) = (_due(id), _graceEnd(id));
        vm.warp(due - 1);
        _startRefused(id, abi.encodeWithSelector(LibNftSale.GraceNotStarted.selector, id, due - 1, due));
        _buyRefused(id, abi.encodeWithSelector(LibNftSale.GraceNotStarted.selector, id, due - 1, due));
        vm.warp(due);
        _buyRefused(id, abi.encodeWithSelector(LibNftSale.NftSaleNotStarted.selector, id));
        vm.prank(borrower);
        NFTPrepayListingFacet(address(diamond)).optOutOfAutoList(id);
        _startRefused(id, abi.encodeWithSelector(LibNftSale.AutoListBorrowerOptedOut.selector, id));
        vm.prank(borrower);
        NFTPrepayListingFacet(address(diamond)).clearAutoListOptOut(id);
        vm.warp(end);
        _startRefused(id, abi.encodeWithSelector(LibNftSale.GraceExpired.selector, id, end, end));
    }

    // ─── Bought here ─────────────────────────────────────────────────────

    function test_buy_erc721_everyUnitIsSomebodys() public {
        _boughtHere(address(nft));
    }

    function test_buy_erc1155_everyUnitIsSomebodys() public {
        _boughtHere(address(multi));
    }

    /// @notice A lot still listed by its loan's own offer comes back out of
    ///         that listing and goes to the buyer.
    function test_buy_aLotListedByItsOffer() public {
        for (uint256 i; i < 2; ++i) {
            address coll = i == 0 ? address(nft) : address(multi);
            uint256 snap = vm.snapshotState();
            uint256 offerId = _offerFor(coll, 30);
            _post(borrower, offerId);
            uint256 id = _accept(offerId);
            _toGrace(id);
            _start(id, anyone);
            assertFalse(_sale(id).ownOrder, "the cheaper listing stands");
            _buyHere(id);
            _assertSold(id, coll);
            vm.revertToState(snap);
        }
    }

    function test_buy_limitSecondBuyerAndFlaggedBuyer() public {
        uint256 id = _onSale(address(nft));
        uint256 price = _sale(id).price;
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(GraceNftSaleFacet.NftSalePriceAbove.selector, price, price - 1));
        _facet().buyAtNftSale(id, price - 1);

        _flag(buyer);
        _buyRefused(id, abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, buyer));
        flags.setFlagged(buyer, false);

        vm.prank(buyer);
        assertEq(_facet().buyAtNftSale(id, price), price, "at exactly the most they pay");
        _buyRefused(
            id, abi.encodeWithSelector(LibNftSale.PrepayLoanNotActive.selector, id, LibVaipakam.LoanStatus.Repaid)
        );
    }

    /// @notice The purchase needs no live order: not one whose part is over,
    ///         and not one that a change of hands ended.
    function test_buy_withNoLiveOrder() public {
        uint256 id = _open(address(nft), 30);
        _toGrace(id);
        (, OrderComponents memory c) = _startWithOrder(id);
        vm.warp(c.endTime);
        _refusedOnSeaport(c);
        uint256 snap = vm.snapshotState();
        _buyHere(id);
        _assertSold(id, address(nft));
        vm.revertToState(snap);

        // The borrower position changes hands: the rest is its new holder's.
        _vault(incoming);
        LibTestPositionNFT.move(address(diamond), _loan(id).borrowerTokenId, incoming);
        _buyHere(id);
        _assertSold(id, address(nft));
        assertEq(_loan(id).borrower, incoming, "settled for the new holder");
        vm.prank(incoming);
        ClaimFacet(address(diamond)).claimAsBorrower(id);
    }

    // ─── Bought on the marketplace ───────────────────────────────────────

    /// @notice The order and the purchase ask the same in the same second, for
    ///         both kinds, up to the last second of a part; the next part is
    ///         one call away.
    function test_order_asksWhatThePurchaseAsks() public {
        for (uint256 i; i < 2; ++i) {
            address coll = i == 0 ? address(nft) : address(multi);
            uint256 snap = vm.snapshotState();
            uint256 id = _open(coll, 30);
            _toGrace(id);
            (, OrderComponents memory c) = _startWithOrder(id);
            _sameEitherWay(id, c, coll);
            vm.warp(c.endTime - 1);
            _sameEitherWay(id, c, coll);
            vm.warp(c.endTime);
            _refusedOnSeaport(c);
            (, c) = _startWithOrder(id);
            _sameEitherWay(id, c, coll);
            assertTrue(_buy(buyer, c));
            _assertSold(id, coll);
            _claimBoth(id);
            vm.revertToState(snap);
        }
    }

    /// @notice Every part of the fall has its order, down to the last hour.
    function test_order_partAfterPart() public {
        uint256 id = _open(address(nft), 30);
        _toGrace(id);
        OrderComponents memory c;
        uint256 parts;
        while (true) {
            (, c) = _startWithOrder(id);
            ++parts;
            if (_sale(id).pieceEndsAt == 0) break;
            vm.warp(c.endTime);
        }
        assertGt(parts, 3, "one per halving, and the two slower thirds");
        assertLe(parts, LibNftSale.HALVINGS + 3);
        vm.warp(_graceEnd(id) - 1);
        assertTrue(_buy(buyer, c), "the last order sells to the last second");
        _assertSold(id, address(nft));
    }

    // ─── A bid ───────────────────────────────────────────────────────────

    /// @notice Anyone may match a bid that reaches the price, and no lower one.
    function test_bid_fromThePrice() public {
        uint256 id = _onSale(address(nft));
        uint256 price = _sale(id).price;
        _bidRefused(id, price - 1, abi.encodeWithSelector(LibNftSale.NftSaleBelowPrice.selector, id, price - 1, price));
        uint256 snap = vm.snapshotState();
        _match(anyone, id, price);
        _assertBidSold(id);
        vm.revertToState(snap);
        _match(anyone, id, price * 2);
        _assertBidSold(id);
    }

    /// @notice A bid is measured by what is left after the fees it names.
    function test_bid_feesDoNotCountTowardsThePrice() public {
        uint256 id = _onSale(address(nft));
        uint256 price = _sale(id).price;
        uint256 fee = price / 40;
        _matchFeeBid(
            id, price + fee - 1, fee, abi.encodeWithSelector(LibNftSale.NftSaleBelowPrice.selector, id, price - 1, price)
        );
        _matchFeeBid(id, price + fee, fee, "");
        assertEq(ERC20Mock(mockERC20).balanceOf(makeAddr("bid fee")), fee, "the bid's fee");
        _assertBidSold(id);
    }

    function test_bid_byAnotherOnlyWhileTheSaleRuns() public {
        uint256 id = _open(address(nft), 30);
        _bidRefused(id, ASK, abi.encodeWithSelector(LibNftSale.GraceNotStarted.selector, id, block.timestamp, _due(id)));
        _toGrace(id);
        _bidRefused(id, ASK, abi.encodeWithSelector(LibNftSale.NftSaleNotStarted.selector, id));
        // The holder's own choice of a bid is as it always was.
        _start(id, anyone);
        _match(borrower, id, ASK);
        _assertBidSold(id);
    }

    // ─── The borrower side cannot stop it ────────────────────────────────

    /// @notice A flagged borrower side stops none of the four: start, order,
    ///         purchase, another's bid. Its rest waits at its claim.
    function test_aFlaggedBorrowerSide_stopsNothing() public {
        uint256 id = _open(address(nft), 30);
        _toGrace(id);
        _flag(borrower);
        (, OrderComponents memory c) = _startWithOrder(id);
        for (uint256 way; way < 3; ++way) {
            uint256 snap = vm.snapshotState();
            if (way == 0) assertTrue(_buy(buyer, c));
            else if (way == 1) _buyHere(id);
            else _match(anyone, id, _sale(id).price);
            assertEq(uint8(_loan(id).status), uint8(LibVaipakam.LoanStatus.Repaid));
            assertGt(_rest(id), 0, "its rest is recorded");
            vm.prank(borrower);
            vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, borrower));
            ClaimFacet(address(diamond)).claimAsBorrower(id);
            vm.prank(lender);
            ClaimFacet(address(diamond)).claimAsLender(id);
            flags.setFlagged(borrower, false);
            vm.prank(borrower);
            ClaimFacet(address(diamond)).claimAsBorrower(id);
            vm.revertToState(snap);
        }
    }

    /// @notice The borrower side's own cheaper listing stands while it can
    ///         sell. Nobody can fill a flagged side's, so it gives way, whether
    ///         the flag came before the start or after it, and whether the
    ///         listing was made on the loan or on its offer. Lifted before the
    ///         sale, the flag changes nothing but who may claim the rest.
    function test_aFlaggedSidesOwnListing_givesWay() public {
        for (uint256 i; i < 8; ++i) {
            uint256 snap = vm.snapshotState();
            uint256 id = _listedByTheBorrower(i & 1 == 0);
            _toGrace(id);
            if (i & 2 != 0) {
                _start(id, anyone);
                assertFalse(_sale(id).ownOrder, "the cheaper listing stands");
                _startRefused(id, abi.encodeWithSelector(NFTPrepayAutoListFacet.NftSaleOrderCurrent.selector, id));
            }
            _flag(borrower);
            (, OrderComponents memory c) = _startWithOrder(id);
            if (i & 4 != 0) flags.setFlagged(borrower, false);
            uint256 rest = _sale(id).price - RepayFacet(address(diamond)).calculateRepaymentAmount(id);
            assertTrue(_buy(buyer, c));
            _assertSold(id, address(nft));
            assertEq(_rest(id), rest, "all above the debt waits for the borrower side");
            vm.prank(lender);
            ClaimFacet(address(diamond)).claimAsLender(id);
            vm.revertToState(snap);
        }
    }

    /// @dev A loan whose lot the borrower listed for {ASK}: on the loan, or
    ///      on the offer it opened from.
    function _listedByTheBorrower(bool onTheLoan) private returns (uint256 id) {
        if (!onTheLoan) {
            uint256 offerId = _offerFor(address(nft), 30);
            _post(borrower, offerId);
            return _accept(offerId);
        }
        id = _open(address(nft), 30);
        vm.prank(borrower);
        NFTPrepayListingFacet(address(diamond)).postPrepayListing(id, ASK, 1, conduitKey, new FeeLeg[](0));
    }

    /// @notice A holder who may not sell chooses nobody who is paid from the
    ///         sale: their listing gives way without its fee legs, and so does
    ///         the sale's own order when it took them over before.
    function test_aHolderWhoMayNotSell_choosesNoPayee() public {
        address payee = makeAddr("chosen payee");
        for (uint256 i; i < 4; ++i) {
            uint256 snap = vm.snapshotState();
            uint256 id = _open(address(nft), 30);
            FeeLeg[] memory fees = new FeeLeg[](1);
            // Above every price of the sale, or below it: standing, or replaced
            // by the sale's own order, when the sale starts.
            bool replacedFirst = i & 2 != 0;
            uint256 ask = replacedFirst ? 10_000 * ASK : ASK;
            uint96 fee = uint96(ask / 100);
            fees[0] = FeeLeg({recipient: payee, startAmount: fee, endAmount: fee});
            vm.prank(borrower);
            NFTPrepayListingFacet(address(diamond)).postPrepayListing(id, ask, 1, conduitKey, fees);
            _toGrace(id);
            if (replacedFirst) {
                (, OrderComponents memory mine) = _startWithOrder(id);
                assertTrue(_pays(mine, payee), "an able holder's choice is kept");
            }
            if (i & 1 == 0) _flag(borrower);
            else _lockSeller();
            (, OrderComponents memory c) = _startWithOrder(id);
            assertFalse(_pays(c, payee), "nobody of their choosing");
            _startRefused(id, abi.encodeWithSelector(NFTPrepayAutoListFacet.NftSaleOrderCurrent.selector, id));
            assertTrue(_buy(buyer, c));
            _assertSold(id, address(nft));
            assertEq(ERC20Mock(mockERC20).balanceOf(payee), 0);
            vm.revertToState(snap);
            vm.clearMockedCalls(); // the lock stands in as a mock, which a snapshot keeps
        }
    }

    function _pays(OrderComponents memory c, address who) private pure returns (bool) {
        for (uint256 i; i < c.consideration.length; ++i) {
            if (c.consideration[i].recipient == who) return true;
        }
        return false;
    }

    /// @dev The borrower's protected account is locked: no listing of theirs
    ///      may pay anybody.
    function _lockSeller() private {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(ProtectedAccountFacet.isListingLegAllowed.selector, borrower),
            abi.encode(false)
        );
    }

    /// @dev Nor does an account locked by its owner.
    function test_aLockedBorrowerSide_stopsNothing() public {
        uint256 id = _open(address(nft), 30);
        _toGrace(id);
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSignature("requireCanOpenFor(address)", borrower),
            abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, borrower)
        );
        (, OrderComponents memory c) = _startWithOrder(id);
        assertTrue(_buy(buyer, c));
        _assertSold(id, address(nft));
    }

    /// @dev Nor does an account whose owner wallet was replaced: the order is
    ///      posted and filled for either kind of lot.
    function test_aReplacedBorrowerAccount_stopsNothing() public {
        address[2] memory kinds = [address(nft), address(multi)];
        for (uint256 i; i < kinds.length; ++i) {
            uint256 snap = vm.snapshotState();
            uint256 id = _open(kinds[i], 30);
            _toGrace(id);
            LibTestProtection.mockReplaced(address(diamond), borrower, makeAddr("replacing wallet"));
            (, OrderComponents memory c) = _startWithOrder(id);
            assertTrue(_buy(buyer, c));
            _assertSold(id, kinds[i]);
            vm.revertToState(snap);
            vm.clearMockedCalls(); // the replacement stands in as a mock
        }
    }

    // ─── Repaid, defaulted, switched off ─────────────────────────────────

    function test_repay_inTheStartsBlock_eitherOrder() public {
        uint256 id = _open(address(nft), 30);
        _toGrace(id);
        uint256 snap = vm.snapshotState();
        (, OrderComponents memory c) = _startWithOrder(id);
        _repay(id);
        assertEq(_sale(id).orderHash, bytes32(0), "its order is gone");
        _refusedOnSeaport(c);
        bytes memory closed =
            abi.encodeWithSelector(LibNftSale.PrepayLoanNotActive.selector, id, LibVaipakam.LoanStatus.Repaid);
        _buyRefused(id, closed);
        vm.revertToState(snap);

        _repay(id);
        _startRefused(id, closed);
    }

    /// @notice The last second of the grace period sells; the next one is the
    ///         default's, and the lender's.
    function test_graceEnd_theSaleEndsAndTheDefaultRuns() public {
        uint256 id = _onSale(address(nft));
        uint256 end = _graceEnd(id);
        vm.warp(end - 1);
        uint256 snap = vm.snapshotState();
        _buyHere(id);
        _assertSold(id, address(nft));
        vm.revertToState(snap);

        vm.warp(end);
        _buyRefused(id, abi.encodeWithSelector(LibNftSale.GraceExpired.selector, id, end, end));
        vm.warp(end + 1);
        DefaultedFacet(address(diamond)).triggerDefault(id, 0, defaultAdapterCalls());
        assertEq(uint8(_loan(id).status), uint8(LibVaipakam.LoanStatus.Defaulted));
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(id);
        assertEq(nft.ownerOf(NFT_A), _vault(lender), "unsold, it is the lender's");
    }

    /// @notice Switched off, nothing new starts or sells here; an order already
    ///         out still settles.
    function test_switchOff() public {
        uint256 id = _open(address(nft), 30);
        _toGrace(id);
        (, OrderComponents memory c) = _startWithOrder(id);
        vm.prank(owner);
        _facet().setNftSaleEnabled(false);
        bytes memory off = abi.encodeWithSelector(LibNftSale.NftSaleOff.selector);
        _buyRefused(id, off);
        _bidRefused(id, _sale(id).price, off);
        _startRefused(id, off);
        assertTrue(_buy(buyer, c));
        _assertSold(id, address(nft));
        vm.prank(anyone);
        vm.expectRevert();
        _facet().setNftSaleEnabled(true);
    }

    // ─── Time that does not count ────────────────────────────────────────

    /// @notice The price stands still while the platform is paused, in every
    ///         third of the sale.
    function test_pause_standsStill() public {
        uint256 id = _onSale(address(nft));
        (uint256 from, uint256 length) = (vm.getBlockTimestamp(), _sale(id).saleFor);
        for (uint256 i; i < 3; ++i) {
            uint256 snap = vm.snapshotState();
            uint256 ran = i * length / 3 + length / 6;
            vm.warp(from + ran);
            uint256 before = _sale(id).price;
            uint256 end = _graceEnd(id);
            vm.prank(owner);
            AdminFacet(address(diamond)).pause();
            skip(20 hours);
            vm.prank(buyer);
            vm.expectRevert();
            _facet().buyAtNftSale(id, type(uint256).max);
            vm.prank(owner);
            AdminFacet(address(diamond)).unpause();
            assertEq(_sale(id).ran, ran, "none of it counted");
            assertApproxEqRel(_sale(id).price, before, 0.02e18, "but for what the loan earned meanwhile");
            assertEq(_graceEnd(id), end + 20 hours, "and the loan waits as long");
            _buyHere(id);
            _assertSold(id, address(nft));
            vm.revertToState(snap);
        }
    }

    /// @notice Nor does an outage of the network's sequencer count, or the hour
    ///         after it, when nothing sells here.
    function test_outage_standsStill() public {
        skip(2 days);
        MockSequencerUptimeFeed feed = new MockSequencerUptimeFeed(0, vm.getBlockTimestamp() - 1 days);
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.SequencerFeed, address(feed));
        uint256 id = _onSale(address(nft));
        (uint256 from, uint256 length) = (vm.getBlockTimestamp(), _sale(id).saleFor);
        for (uint256 i; i < 3; ++i) {
            uint256 snap = vm.snapshotState();
            uint256 ran = i * length / 3 + length / 6;
            vm.warp(from + ran);
            feed.setStatus(1, vm.getBlockTimestamp());
            skip(5 hours);
            _buyRefused(id, abi.encodeWithSelector(LibNftSale.SequencerUnhealthy.selector));
            feed.setStatus(0, vm.getBlockTimestamp());
            skip(30 minutes);
            _buyRefused(id, abi.encodeWithSelector(LibNftSale.SequencerUnhealthy.selector));
            skip(31 minutes);
            assertApproxEqAbs(_sale(id).ran, ran, 2 minutes, "none of it counted");
            _buyHere(id);
            _assertSold(id, address(nft));
            vm.revertToState(snap);
        }
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _facet() internal view returns (GraceNftSaleFacet) {
        return GraceNftSaleFacet(address(diamond));
    }

    function _sale(uint256 id) internal view returns (GraceNftSaleFacet.NftSaleView memory) {
        return _facet().nftSale(id);
    }

    function _offerFor(address coll, uint256 days_) internal returns (uint256 id) {
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Borrower, coll, NFT_A);
        p.durationDays = days_;
        p.allowsPartialRepay = true;
        vm.prank(borrower);
        id = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), id);
    }

    function _open(address coll, uint256 days_) internal returns (uint256) {
        return _accept(_offerFor(coll, days_));
    }

    function _due(uint256 id) internal view returns (uint256 due) {
        (,, due,) = LoanClockFacet(address(diamond)).getLoanDeadlines(id);
    }

    function _graceEnd(uint256 id) internal view returns (uint256 end) {
        (,,, end) = LoanClockFacet(address(diamond)).getLoanDeadlines(id);
    }

    function _toGrace(uint256 id) internal {
        vm.warp(_due(id));
    }

    function _start(uint256 id, address by) internal {
        vm.prank(by);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(id);
    }

    function _startWithOrder(uint256 id) internal returns (bytes32 h, OrderComponents memory c) {
        vm.startStateDiffRecording();
        _start(id, anyone);
        GraceNftSaleFacet.NftSaleView memory v = _sale(id);
        assertTrue(v.ownOrder, "the sale has its order");
        h = v.orderHash;
        c = _registeredOrder(h);
    }

    function _onSale(address coll) internal returns (uint256 id) {
        id = _open(coll, 30);
        _toGrace(id);
        _start(id, anyone);
    }

    function _startRefused(uint256 id, bytes memory why) internal {
        vm.prank(anyone);
        vm.expectRevert(why);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(id);
    }

    /// @dev The step refuses, and the read had said the same.
    function _buyRefused(uint256 id, bytes memory why) internal {
        if (bytes4(why) != LibVaipakam.SanctionedAddress.selector) assertEq(_sale(id).refusal, why, "the read says so");
        vm.prank(buyer);
        vm.expectRevert(why);
        _facet().buyAtNftSale(id, type(uint256).max);
    }

    function _buyHere(uint256 id) internal returns (uint256 paid) {
        GraceNftSaleFacet.NftSaleView memory v = _sale(id);
        assertEq(v.refusal.length, 0, "the read says it would run");
        uint256 had = ERC20Mock(mockERC20).balanceOf(buyer);
        vm.prank(buyer);
        paid = _facet().buyAtNftSale(id, v.price);
        assertEq(paid, v.price, "at the price read");
        assertEq(had - ERC20Mock(mockERC20).balanceOf(buyer), paid, "and no more");
    }

    function _flag(address who) internal {
        flags = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(flags));
        flags.setFlagged(who, true);
    }

    function _repay(uint256 id) internal {
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(id);
        assertEq(uint8(_loan(id).status), uint8(LibVaipakam.LoanStatus.Repaid));
    }

    /// @dev From the due date to the end: never rising, four times the debt
    ///      after a third, twice after two, the end price at the end and for
    ///      as long as the grace period lasts.
    function _wholeFall(uint256 days_) internal {
        uint256 id = _open(address(nft), days_);
        _toGrace(id);
        uint256 end = _graceEnd(id);
        uint256 from = vm.getBlockTimestamp();
        _start(id, anyone);
        GraceNftSaleFacet.NftSaleView memory v = _sale(id);
        uint256 owed = v.endPrice * 10_000 / 10_200;
        uint256 margin = end - from > 1 hours ? 1 hours : (end - from) / 2;
        assertEq(from + v.saleFor, end - margin, "the fall ends before the grace period does");
        uint256 last = v.price;
        for (uint256 i = 1; i <= 48; ++i) {
            vm.warp(from + v.saleFor * i / 48);
            uint256 price = _sale(id).price;
            assertLe(price, last, "it never rises");
            last = price;
        }
        uint256 third = uint256(v.saleFor) / 3;
        vm.warp(from + third);
        assertApproxEqRel(_sale(id).price, 4 * owed, 0.001e18);
        vm.warp(from + 2 * third);
        assertApproxEqRel(_sale(id).price, 2 * owed, 0.001e18);
        vm.warp(from + v.saleFor);
        assertEq(_sale(id).price, _sale(id).endPrice);
        vm.warp(end - 1);
        assertEq(_sale(id).price, _sale(id).endPrice, "it waits there");
        _buyHere(id);
        _assertSold(id, address(nft));
        _claimBoth(id);
    }

    /// @dev The buyer's money, split: the treasury's part, the lender's and the
    ///      borrower's, to the last unit; nothing stays on the platform.
    function _boughtHere(address coll) internal {
        uint256 id = _onSale(coll);
        skip(20 hours);
        address treasury = AdminFacet(address(diamond)).getTreasury();
        uint256 treasuryHad = ERC20Mock(mockERC20).balanceOf(treasury);
        uint256 diamondHad = ERC20Mock(mockERC20).balanceOf(address(diamond));
        uint256 price = _sale(id).price;
        uint256 quantity = coll == address(multi) ? 5 : 1;
        vm.expectEmit(address(diamond));
        emit GraceNftSaleFacet.NftSaleBought(id, buyer, mockERC20, price, coll, NFT_A, quantity);
        uint256 paid = _buyHere(id);
        _assertSold(id, coll);
        (, uint256 lenders,) = _claimable(id, true);
        uint256 treasurys = ERC20Mock(mockERC20).balanceOf(treasury) - treasuryHad;
        assertGt(treasurys, 0);
        assertEq(lenders + _rest(id) + treasurys, paid, "every unit is somebody's");
        if (treasury != address(diamond)) {
            assertEq(ERC20Mock(mockERC20).balanceOf(address(diamond)), diamondHad, "nothing stays here");
        }
        _claimBoth(id);
    }

    function _claimable(uint256 id, bool isLender) internal view returns (address asset, uint256 amount, bool claimed) {
        (asset, amount, claimed,,,,,) = ClaimViewFacet(address(diamond)).getClaimable(id, isLender);
    }

    function _rest(uint256 id) internal view returns (uint256 amount) {
        (, amount,) = ClaimViewFacet(address(diamond)).getBorrowerSurplusClaim(id);
    }

    function _claimBoth(uint256 id) internal {
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(id);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(id);
        assertEq(uint8(_loan(id).status), uint8(LibVaipakam.LoanStatus.Settled), "both claims settle it");
    }

    function _assertSold(uint256 id, address coll) internal view {
        if (coll == address(multi)) assertEq(multi.balanceOf(buyer, NFT_A), 5, "the buyer has the lot");
        else assertEq(nft.ownerOf(NFT_A), buyer, "the buyer has the token");
        _assertEnded(id, coll);
    }

    function _assertBidSold(uint256 id) internal view {
        assertEq(nft.ownerOf(NFT_A), vm.addr(BIDDER_PK), "the bidder has the token");
        _assertEnded(id, address(nft));
    }

    function _assertEnded(uint256 id, address coll) private view {
        assertEq(uint8(_loan(id).status), uint8(LibVaipakam.LoanStatus.Repaid), "the loan is repaid");
        assertEq(
            VaultFactoryFacet(address(diamond)).getTrackedHolding(borrower, coll, NFT_A), 0, "booked out of the vault"
        );
        assertTrue(MetricsFacet(address(diamond)).getLoanCollateralLien(id).released, "the lien ended");
        assertEq(NFTPrepayListingFacet(address(diamond)).getPrepayListingOrderHash(id), bytes32(0), "no listing left");
    }

    /// @dev Each way in turn from the same state: the same price, the same split.
    function _sameEitherWay(uint256 id, OrderComponents memory c, address coll) internal {
        uint256 snap = vm.snapshotState();
        uint256 paid = _buyHere(id);
        (, uint256 lenders,) = _claimable(id, true);
        uint256 rest = _rest(id);
        vm.revertToState(snap);
        uint256 had = ERC20Mock(mockERC20).balanceOf(buyer);
        assertTrue(_buy(buyer, c));
        _assertSold(id, coll);
        assertApproxEqRel(had - ERC20Mock(mockERC20).balanceOf(buyer), paid, 0.001e18, "one price");
        (, uint256 lendersThere,) = _claimable(id, true);
        assertEq(lendersThere, lenders, "the lender gets the same");
        assertApproxEqRel(_rest(id), rest, 0.001e18);
        vm.revertToState(snap);
    }

    function buyFromOutside(OrderComponents memory c) external {
        _buy(buyer, c);
    }

    function _refusedOnSeaport(OrderComponents memory c) internal {
        vm.expectRevert();
        this.buyFromOutside(c);
    }

    function _bid(uint256 amount) internal returns (BidderOrder memory bo, bytes32 h) {
        return _bidWithFee(amount, 0);
    }

    /// @dev `fee` of `amount` goes to a recipient the bid names.
    function _bidWithFee(uint256 amount, uint256 fee) internal returns (BidderOrder memory bo, bytes32 h) {
        address bidder = vm.addr(BIDDER_PK);
        deal(mockERC20, bidder, amount);
        vm.prank(bidder);
        ERC20Mock(mockERC20).approve(SEAPORT, type(uint256).max);
        OrderComponents memory c;
        c.offerer = bidder;
        c.offer = new OfferItem[](1);
        c.offer[0] = OfferItem(ItemType.ERC20, mockERC20, 0, amount, amount);
        c.consideration = new ConsiderationItem[](fee == 0 ? 1 : 2);
        c.consideration[0] = ConsiderationItem(ItemType.ERC721, address(nft), NFT_A, 1, 1, payable(bidder));
        if (fee != 0) {
            c.consideration[1] = ConsiderationItem(ItemType.ERC20, mockERC20, 0, fee, fee, payable(makeAddr("bid fee")));
        }
        c.orderType = OrderType.FULL_OPEN;
        c.startTime = vm.getBlockTimestamp();
        c.endTime = c.startTime + 60 days;
        bo.components = c;
        h = ISeaportOrderHash(SEAPORT).getOrderHash(c);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(BIDDER_PK, _digest(h));
        bo.signature = abi.encodePacked(r, s, v);
    }

    function _match(address by, uint256 id, uint256 amount) internal {
        (BidderOrder memory bo, bytes32 h) = _bid(amount);
        vm.prank(by);
        NFTPrepayListingAtomicFacet(address(diamond)).matchOpenSeaOffer(
            id, bo, h, new CriteriaResolver[](0), 7, conduitKey
        );
    }

    function _bidRefused(uint256 id, uint256 amount, bytes memory why) internal {
        (BidderOrder memory bo, bytes32 h) = _bid(amount);
        vm.prank(anyone);
        vm.expectRevert(why);
        NFTPrepayListingAtomicFacet(address(diamond)).matchOpenSeaOffer(
            id, bo, h, new CriteriaResolver[](0), 7, conduitKey
        );
    }

    /// @dev `why` empty: the match goes through.
    function _matchFeeBid(uint256 id, uint256 amount, uint256 fee, bytes memory why) internal {
        (BidderOrder memory bo, bytes32 h) = _bidWithFee(amount, fee);
        vm.prank(anyone);
        if (why.length != 0) vm.expectRevert(why);
        NFTPrepayListingAtomicFacet(address(diamond)).matchOpenSeaOffer(
            id, bo, h, new CriteriaResolver[](0), 7, conduitKey
        );
    }
}
