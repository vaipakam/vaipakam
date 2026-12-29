// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {RealListingBase} from "./helpers/RealListingBase.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {RefinancePayoffPermitHelper} from "./helpers/RefinancePayoffPermitHelper.sol";
import {LibTestNftSend} from "./helpers/LibTestNftSend.sol";
import {ERC1155Mock} from "./mocks/ERC1155Mock.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {StickyERC1155Mock} from "./mocks/StickyERC1155Mock.sol";
import {AutoLifecycleSettingsFacet} from "../src/facets/AutoLifecycleSettingsFacet.sol";
import {CollateralLienFacet} from "../src/facets/CollateralLienFacet.sol";
import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {NFTPrepayListingFacet} from "../src/facets/NFTPrepayListingFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {IListedLotHome} from "../src/interfaces/IListedLotHome.sol";
import {IVaultListingLockers} from "../src/interfaces/IVaultListingLockers.sol";
import {LibListingEscrow} from "../src/libraries/LibListingEscrow.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {OrderComponents} from "../src/seaport/ISeaportOrderHash.sol";
import {FeeLeg} from "../src/seaport/PrepayTypes.sol";
import {ListingEscrow} from "../src/vault/ListingEscrow.sol";
import {VaultListingLockers} from "../src/vault/VaultListingLockers.sol";
import {VaultOutflowTypes} from "../src/vault/VaultOutflowTypes.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";

/**
 * @title  ListingLockerTest
 * @notice One listing, one locker (VLT-350 to VLT-355), on the real marketplace:
 *         what an ended locker still answers and accepts (nothing), what the
 *         vault and its owner get out of one, and that no token can hold back
 *         the step that ends a listing. Every figure is read at the vault: its
 *         recorded holding, its lien, the owner's free balance and the units
 *         the token shows in each place.
 */
contract ListingLockerTest is RealListingBase {
    uint8 internal constant K1155 = uint8(LibVaipakam.AssetType.ERC1155);

    StickyERC1155Mock internal sticky;

    function setUp() public override {
        super.setUp();
        vm.etch(address(multi), address(new StickyERC1155Mock()).code);
        sticky = StickyERC1155Mock(address(multi));
    }

    // ─── One listing, one locker ─────────────────────────────────────────

    /// @notice A lot listed, changed twice, ended, listed and ended again, and
    ///         listed once more: six listings, six addresses, and only the last
    ///         order ever sells, each of them validated at the marketplace.
    function test_everyListingHasItsOwnLocker_onlyTheLastOneSells() public {
        uint256 loanId = _open(address(multi));
        OrderComponents[6] memory c;
        (, c[0]) = _postLoan(loanId);
        _validate(anyone, c[0]);
        c[1] = _change(loanId, ASK + 1 ether);
        c[2] = _change(loanId, ASK);
        _cancel(loanId);
        (, c[3]) = _postLoan(loanId);
        _validate(anyone, c[3]);
        _cancel(loanId);
        _cancelledTwiceIsRefused(loanId);
        (, c[4]) = _postLoan(loanId);
        _validate(anyone, c[4]);
        c[5] = _change(loanId, ASK);
        for (uint256 i; i < 6; ++i) {
            for (uint256 j; j < i; ++j) {
                assertTrue(c[i].offerer != c[j].offerer, "an address used once is never used again");
            }
            if (i < 5) _refused(c[i]);
        }
        assertEq(multi.balanceOf(c[5].offerer, NFT_A), 5, "the lot is in the last one");
        _buy(buyer, c[5]);
        _assertSold(loanId, address(multi));
        // Sold: the locker is over, and nothing of it is counted any more.
        assertTrue(ListingEscrow(c[5].offerer).ended());
        assertEq(_away(false, loanId), 0);
        assertEq(IVaultListingLockers(_vault(borrower)).unitsHeld(address(multi), NFT_A), 0);
    }

    /// @notice An ended locker approves nothing, takes nothing and answers no
    ///         signature question.
    function test_anEndedLockerApprovesTakesAndAnswersNothing() public {
        multi.mint(anyone, NFT_A, 1);
        uint256 loanId = _open(address(multi));
        (bytes32 h, OrderComponents memory c) = _postLoan(loanId);
        ListingEscrow locker = ListingEscrow(c.offerer);
        address conduit = locker.conduit();
        assertTrue(multi.isApprovedForAll(address(locker), conduit));
        bytes32 digest = _digest(h);
        vm.prank(SEAPORT);
        assertEq(locker.isValidSignature(digest, ""), bytes4(0x1626ba7e));

        _cancel(loanId);
        assertFalse(multi.isApprovedForAll(address(locker), conduit), "the approval is gone");
        vm.prank(SEAPORT);
        assertEq(locker.isValidSignature(digest, ""), bytes4(0xffffffff), "no answer");
        vm.prank(anyone);
        vm.expectRevert(abi.encodeWithSelector(ListingEscrow.UnauthorizedSender.selector, anyone));
        multi.safeTransferFrom(anyone, address(locker), NFT_A, 1, "");
        // Not even its own vault puts anything in again, nor opens it.
        address v = _vault(borrower);
        vm.startPrank(v);
        vm.expectRevert(abi.encodeWithSelector(ListingEscrow.UnauthorizedSender.selector, v));
        multi.safeTransferFrom(v, address(locker), NFT_A, 1, "");
        vm.expectRevert(ListingEscrow.LockerUsed.selector);
        locker.open(address(multi), NFT_A, conduit);
        vm.stopPrank();
    }

    /// @notice The locker's steps answer only its vault, the vault's code only
    ///         the Diamond and only inside a vault.
    function test_whoMayRunALockersSteps() public {
        uint256 loanId = _open(address(multi));
        (, OrderComponents memory c) = _postLoan(loanId);
        ListingEscrow locker = ListingEscrow(c.offerer);
        bytes32 key = LibListingEscrow.key(false, loanId);
        IVaultListingLockers v = IVaultListingLockers(_vault(borrower));
        bytes memory notVault = abi.encodeWithSelector(ListingEscrow.NotVault.selector, borrower);
        bytes memory notDiamond = abi.encodeWithSelector(VaultListingLockers.LockersNotDiamond.selector, borrower);
        vm.startPrank(borrower);
        vm.expectRevert(notVault);
        locker.end();
        vm.expectRevert(notVault);
        locker.revoke();
        vm.expectRevert(notVault);
        locker.sendBack();
        vm.expectRevert(notVault);
        locker.takeOut(VaultOutflowTypes.AssetKind.ERC20, mockERC20, 0);
        vm.expectRevert(notDiamond);
        v.openListingEscrow(key, address(multi), NFT_A, address(1));
        vm.expectRevert(notDiamond);
        v.closeListingEscrow(key);
        vm.expectRevert(notDiamond);
        v.bringBackLot(key);
        vm.stopPrank();
        VaultListingLockers code = new VaultListingLockers();
        vm.expectRevert(VaultListingLockers.NotDelegateCall.selector);
        code.closeListingEscrow(key);
    }

    // ─── What somebody else sent there ───────────────────────────────────

    function test_strays_openLocker() public {
        _strays(false);
    }

    function test_strays_endedLocker() public {
        _strays(true);
    }

    function _strays(bool ended) internal {
        uint256 loanId = _open(address(multi));
        (, OrderComponents memory c) = _postLoan(loanId);
        if (ended) _cancel(loanId);
        address locker = c.offerer;
        address v = _vault(borrower);
        uint256 had = ERC20Mock(mockERC20).balanceOf(v);
        deal(mockERC20, locker, 7 ether);
        nft.mint(locker, 77);
        ERC1155Mock other = new ERC1155Mock();
        other.forceMint(locker, 9, 4);
        VaipakamVaultImplementation vault = VaipakamVaultImplementation(v);

        vm.prank(anyone);
        vm.expectRevert(abi.encodeWithSelector(VaultListingLockers.LockersNotOwner.selector, anyone));
        vault.takeOutOfLocker(locker, VaultOutflowTypes.AssetKind.ERC20, mockERC20, 0);

        vm.startPrank(borrower);
        assertEq(vault.takeOutOfLocker(locker, VaultOutflowTypes.AssetKind.ERC20, mockERC20, 0), 7 ether);
        assertEq(vault.takeOutOfLocker(locker, VaultOutflowTypes.AssetKind.ERC721, address(nft), 77), 1);
        assertEq(vault.takeOutOfLocker(locker, VaultOutflowTypes.AssetKind.ERC1155, address(other), 9), 4);
        // Never the listed collection, whatever id is named.
        vm.expectRevert(abi.encodeWithSelector(ListingEscrow.ListedCollection.selector, address(multi)));
        vault.takeOutOfLocker(locker, VaultOutflowTypes.AssetKind.ERC1155, address(multi), NFT_A);
        vm.expectRevert(abi.encodeWithSelector(ListingEscrow.ListedCollection.selector, address(multi)));
        vault.takeOutOfLocker(locker, VaultOutflowTypes.AssetKind.ERC1155, address(multi), 1);
        vm.stopPrank();

        assertEq(ERC20Mock(mockERC20).balanceOf(v) - had, 7 ether, "into the vault");
        assertEq(nft.ownerOf(77), v);
        assertEq(other.balanceOf(v, 9), 4);
        // Untracked, as anything pushed at the vault: the owner decides.
        VaultDepositoryFacet d = VaultDepositoryFacet(address(diamond));
        assertEq(d.untrackedHolding(borrower, uint8(LibVaipakam.AssetType.ERC20), mockERC20, 0), 7 ether);
        assertEq(d.untrackedHolding(borrower, uint8(LibVaipakam.AssetType.ERC721), address(nft), 77), 1);
        assertEq(d.untrackedHolding(borrower, K1155, address(other), 9), 4);

        // Another vault's owner gets nothing out of this locker.
        VaipakamVaultImplementation theirs = VaipakamVaultImplementation(_vault(lender));
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(VaultListingLockers.UnknownLocker.selector, locker));
        theirs.takeOutOfLocker(locker, VaultOutflowTypes.AssetKind.ERC20, mockERC20, 0);
    }

    /// @notice Units of the listed id somebody pushes at the vault while its
    ///         lot is listed show as untracked, exactly as many as were pushed.
    function test_pushedUnitsShowAsUntracked_whileTheLotIsListed() public {
        uint256 loanId = _open(address(multi));
        _postLoan(loanId);
        assertEq(_untracked(), 0, "a listed lot is not a surplus nor a gap");
        multi.forceMint(_vault(borrower), NFT_A, 3);
        assertEq(_untracked(), 3, "exactly the three");
        _cancel(loanId);
        assertEq(_untracked(), 3);
        assertEq(_recorded(borrower, address(multi)), 5);
        assertEq(_free(), 0);
    }

    // ─── A token that will not give the lot back ─────────────────────────

    /// @notice A default goes through while the token holds the lot; the
    ///         lender's claim brings it back and pays in one step once it can.
    function test_keptLot_default_thenTheClaimBringsItBack() public {
        _keptLotDefault(StickyERC1155Mock.Mode.Refuse);
    }

    function test_keptLot_default_aTokenThatBurnsItsGas() public {
        _keptLotDefault(StickyERC1155Mock.Mode.Burn);
    }

    function _keptLotDefault(StickyERC1155Mock.Mode mode) internal {
        uint256 loanId = _open(address(multi));
        (, OrderComponents memory c) = _postLoan(loanId);
        sticky.setMode(c.offerer, mode);
        vm.warp(block.timestamp + 40 days);
        _default(loanId);
        assertEq(multi.balanceOf(c.offerer, NFT_A), 5, "the token kept it");
        assertEq(_away(false, loanId), 5, "and the vault says so");
        assertEq(_recorded(borrower, address(multi)), 5, "it still counts as the vault's");
        assertEq(_untracked(), 0);
        _refused(c);

        // Nothing is paid out of what other units the vault may hold.
        vm.prank(lender);
        vm.expectRevert();
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        sticky.setMode(c.offerer, StickyERC1155Mock.Mode.Normal);
        _refused(c);
        _assertLenderGets(loanId, address(multi));
        assertEq(multi.balanceOf(c.offerer, NFT_A), 0);
        assertEq(_away(false, loanId), 0);
        assertEq(_recorded(borrower, address(multi)), 0);
        assertEq(_liened(address(multi)), 0);
    }

    /// @notice Repaid while the token holds the lot: the lender is paid, the
    ///         borrower's lien ends, and the lot is the borrower's free balance
    ///         only once it is home. Anyone may bring it home.
    function test_keptLot_repaid_isFreeOnlyOnceHome() public {
        _keptLotRepaid(StickyERC1155Mock.Mode.Refuse);
    }

    function test_keptLot_repaid_aTokenThatBurnsItsGas() public {
        _keptLotRepaid(StickyERC1155Mock.Mode.Burn);
    }

    function _keptLotRepaid(StickyERC1155Mock.Mode mode) internal {
        uint256 loanId = _open(address(multi));
        (, OrderComponents memory c) = _postLoan(loanId);
        sticky.setMode(c.offerer, mode);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        assertEq(_liened(address(multi)), 0, "the lien is over");
        assertEq(_recorded(borrower, address(multi)), 5, "still the vault's");
        assertEq(_free(), 0, "and not to be taken while it is away");
        (,,,, uint256 units, uint256 released) =
            VaultDepositoryFacet(address(diamond)).listedLotAway(borrower, false, loanId);
        assertEq(units, 5);
        assertEq(released, 5, "the owner's, once home");

        // Another loan's units of the same id are in this vault now. The
        // released lot is never paid out of them.
        multi.mint(borrower, NFT_A, 5);
        uint256 other = _open(address(multi));
        assertEq(_free(), 0);
        vm.prank(borrower);
        vm.expectRevert();
        VaultDepositoryFacet(address(diamond)).withdrawFromVault(borrower, K1155, address(multi), NFT_A, 1, borrower, 1);

        vm.prank(anyone);
        vm.expectRevert();
        VaultDepositoryFacet(address(diamond)).bringBackListedLot(borrower, false, loanId);

        sticky.setMode(c.offerer, StickyERC1155Mock.Mode.Normal);
        vm.prank(anyone);
        assertEq(VaultDepositoryFacet(address(diamond)).bringBackListedLot(borrower, false, loanId), 5);
        assertEq(_free(), 5, "home, and free");
        assertEq(_recorded(borrower, address(multi)), 10);
        assertEq(_lien(other).amount, 5, "the other loan's lot is untouched");
        vm.prank(borrower);
        VaultDepositoryFacet(address(diamond)).withdrawFromVault(borrower, K1155, address(multi), NFT_A, 5, borrower, 5);
        assertEq(multi.balanceOf(borrower, NFT_A), 5);
        vm.prank(anyone);
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultDepositoryFacet.NoLotAway.selector, borrower, LibListingEscrow.key(false, loanId)
            )
        );
        VaultDepositoryFacet(address(diamond)).bringBackListedLot(borrower, false, loanId);
    }

    /// @notice An offer is cancelled while the token holds its listed lot.
    function test_keptLot_offerCancelled() public {
        uint256 offerId = _offer(address(multi));
        OrderComponents memory c = _postOffer(offerId);
        sticky.setMode(c.offerer, StickyERC1155Mock.Mode.Refuse);
        skip(1 hours);
        vm.prank(borrower);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        _refused(c);
        assertEq(_liened(address(multi)), 0);
        assertEq(_away(true, offerId), 5);
        assertEq(_free(), 0, "away");
        sticky.setMode(c.offerer, StickyERC1155Mock.Mode.Normal);
        VaultDepositoryFacet(address(diamond)).bringBackListedLot(borrower, true, offerId);
        assertEq(_free(), 5, "home, and free");
    }

    /// @notice The order was validated at the marketplace, the listing ended
    ///         while the token refused, the token works again: no fill, with
    ///         the lot and even the conduit's approval still there.
    function test_keptLotWithItsApproval_sellsNothing() public {
        (uint256 loanId, OrderComponents memory c) = _validated(address(multi));
        sticky.setMode(c.offerer, StickyERC1155Mock.Mode.Refuse);
        sticky.setApprovalStuck(true);
        _cancel(loanId);
        sticky.setMode(c.offerer, StickyERC1155Mock.Mode.Normal);
        sticky.setApprovalStuck(false);
        assertTrue(multi.isApprovedForAll(c.offerer, ListingEscrow(c.offerer).conduit()), "the approval stands");
        assertEq(multi.balanceOf(c.offerer, NFT_A), 5, "over the lot");
        _refused(c);
        VaultDepositoryFacet(address(diamond)).bringBackListedLot(borrower, false, loanId);
        assertFalse(multi.isApprovedForAll(c.offerer, ListingEscrow(c.offerer).conduit()), "withdrawn with the return");
        assertEq(_liened(address(multi)), 5, "home, and under the loan's lien as before");
        assertEq(_free(), 0);
    }

    /// @notice The two attempts are separate: an approval the token will not
    ///         withdraw does not hold the lot.
    function test_refusedRevoke_theLotStillComesHome() public {
        (uint256 loanId, OrderComponents memory c) = _validated(address(multi));
        sticky.setApprovalStuck(true);
        _cancel(loanId);
        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 5, "home");
        assertEq(_away(false, loanId), 0);
        _refused(c);
        (, c) = _postLoan(loanId);
        assertEq(multi.balanceOf(c.offerer, NFT_A), 5, "and it can be listed again");
    }

    /// @notice What came back is what the vault's balance shows, not what the
    ///         token says.
    function test_aLyingReturn_isMeasured() public {
        uint256 loanId = _open(address(multi));
        (, OrderComponents memory c) = _postLoan(loanId);
        sticky.setMode(c.offerer, StickyERC1155Mock.Mode.Lie);
        _cancel(loanId);
        assertEq(_away(false, loanId), 5, "said yes, moved nothing");
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultListingLockers.LotStillKept.selector, LibListingEscrow.key(false, loanId), c.offerer
            )
        );
        VaultDepositoryFacet(address(diamond)).bringBackListedLot(borrower, false, loanId);
        sticky.setMode(c.offerer, StickyERC1155Mock.Mode.Part);
        assertEq(VaultDepositoryFacet(address(diamond)).bringBackListedLot(borrower, false, loanId), 1);
        assertEq(_away(false, loanId), 4, "one of five");
        assertEq(IVaultListingLockers(_vault(borrower)).unitsHeld(address(multi), NFT_A), 5);
        assertEq(_untracked(), 0);
        sticky.setMode(c.offerer, StickyERC1155Mock.Mode.Normal);
        assertEq(VaultDepositoryFacet(address(diamond)).bringBackListedLot(borrower, false, loanId), 4);
        assertEq(_recorded(borrower, address(multi)), 5);
    }

    /// @notice Two loans over one id, both lots kept. A claim brings back the
    ///         lot of its own loan and no other, and neither loan can be listed
    ///         again before its own lot is home.
    function test_twoKeptLotsOfOneId_eachLoanItsOwn() public {
        multi.mint(borrower, NFT_A, 5);
        uint256 one = _open(address(multi));
        uint256 two = _open(address(multi));
        (, OrderComponents memory c1) = _postLoan(one);
        (, OrderComponents memory c2) = _postLoan(two);
        sticky.setMode(c1.offerer, StickyERC1155Mock.Mode.Refuse);
        sticky.setMode(c2.offerer, StickyERC1155Mock.Mode.Refuse);
        _cancel(one);
        _cancel(two);
        sticky.setMode(c1.offerer, StickyERC1155Mock.Mode.Normal);
        // Loan two's lot is still away: no new listing, though loan one's
        // units would be there to take.
        VaultDepositoryFacet(address(diamond)).bringBackListedLot(borrower, false, one);
        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 5);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(StickyERC1155Mock.Sticky.selector, c2.offerer));
        NFTPrepayListingFacet(address(diamond)).postPrepayListing(two, ASK, 9, conduitKey, new FeeLeg[](0));

        vm.warp(block.timestamp + 40 days);
        _default(one);
        _default(two);
        vm.prank(lender);
        vm.expectRevert();
        ClaimFacet(address(diamond)).claimAsLender(two);
        _assertLenderGets(one, address(multi));
        assertEq(_away(false, two), 5, "the other lot stays where it was");
        assertEq(_liened(address(multi)), 5);
        sticky.setMode(c2.offerer, StickyERC1155Mock.Mode.Normal);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(two);
        assertEq(_recorded(lender, address(multi)), 10);
        assertEq(_recorded(borrower, address(multi)), 0);
        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 0);
    }

    // ─── Gas ─────────────────────────────────────────────────────────────

    /// @notice Whatever gas a step that ends a listing is given, it either
    ///         refuses whole or the lot is home: nobody makes a lot stay behind
    ///         by sending little gas.
    function test_littleGas_neverLeavesALotBehind() public {
        uint256 loanId = _open(address(multi));
        (, OrderComponents memory c) = _postLoan(loanId);
        bytes memory step = abi.encodeCall(NFTPrepayListingFacet.cancelPrepayListing, (loanId));
        uint256 refused;
        uint256 passed;
        for (uint256 g = 100_000; g <= 2_500_000; g += 40_000) {
            uint256 snap = vm.snapshotState();
            vm.prank(borrower);
            (bool ok,) = address(diamond).call{gas: g}(step);
            if (ok) {
                ++passed;
                assertEq(multi.balanceOf(c.offerer, NFT_A), 0, "passed with the lot left behind");
                assertEq(_away(false, loanId), 0);
            } else {
                ++refused;
            }
            vm.revertToState(snap);
        }
        assertGt(refused, 10, "the scan reached the refusals");
        assertGt(passed, 5, "and the passes");
    }

    /// @notice What an arrival and a default cost does not grow with the number
    ///         of listings of the id there have been or are.
    function test_manyListingsOfOneId_costNoMore() public {
        multi.mint(borrower, NFT_A, 60);
        uint256 first = _open(address(multi));
        uint256 second = _open(address(multi));
        _postLoan(first);
        _postLoan(second);
        LibTestNftSend.send(address(diamond), borrower, LibVaipakam.AssetType.ERC1155, address(multi), NFT_A, 1);
        uint256 arrivalFew = _arrivalGas();
        uint256 snap = vm.snapshotState();
        vm.warp(block.timestamp + 40 days);
        uint256 defaultFew = _defaultGas(first);
        vm.revertToState(snap);
        for (uint256 i; i < 6; ++i) {
            uint256 id = _open(address(multi));
            _postLoan(id);
            _change(second, ASK + i);
        }
        assertApproxEqRel(_arrivalGas(), arrivalFew, 0.05e18, "arrival");
        vm.warp(block.timestamp + 40 days);
        assertApproxEqRel(_defaultGas(first), defaultFew, 0.01e18, "default");
    }

    function _arrivalGas() internal returns (uint256 used) {
        address v = _vault(borrower);
        used = gasleft();
        vm.prank(borrower);
        multi.safeTransferFrom(borrower, v, NFT_A, 1, "");
        used -= gasleft();
    }

    function _defaultGas(uint256 loanId) internal returns (uint256 used) {
        DefaultedFacet(address(diamond)).triggerDefault(loanId, 0, defaultAdapterCalls());
        // The call's own cost: this test's memory, which the recorded orders
        // grow, is not part of it.
        used = vm.lastCallGas().gasTotalUsed;
    }

    // ─── The lock, and the owner's free balance ──────────────────────────

    /// @notice A token that calls back while it returns a lot meets the
    ///         Diamond's lock.
    function test_callBackDuringTheReturn_isRefused() public {
        uint256 loanId = _open(address(multi));
        (, OrderComponents memory c) = _postLoan(loanId);
        sticky.setHook(
            address(diamond),
            abi.encodeCall(VaultDepositoryFacet.bringBackListedLot, (borrower, false, loanId))
        );
        sticky.setMode(c.offerer, StickyERC1155Mock.Mode.CallBack);
        _cancel(loanId);
        assertEq(sticky.hookCalls(), 1, "it called back");
        assertFalse(sticky.hookOk(), "and was refused");
        assertEq(bytes4(sticky.hookRet()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 5, "home all the same");
        assertEq(_away(false, loanId), 0);
    }

    /// @notice While the lien stands, the owner's free balance is the same with
    ///         the lot at home, listed, kept, and home again.
    function test_freeBalance_doesNotMoveWithTheLot() public {
        uint256 loanId = _open(address(multi));
        multi.mint(borrower, NFT_A, 2);
        LibTestNftSend.send(address(diamond), borrower, LibVaipakam.AssetType.ERC1155, address(multi), NFT_A, 2);
        assertEq(_free(), 2, "at home");
        (, OrderComponents memory c) = _postLoan(loanId);
        assertEq(_free(), 2, "listed");
        sticky.setMode(c.offerer, StickyERC1155Mock.Mode.Refuse);
        _cancel(loanId);
        assertEq(_free(), 2, "kept");
        sticky.setMode(c.offerer, StickyERC1155Mock.Mode.Normal);
        VaultDepositoryFacet(address(diamond)).bringBackListedLot(borrower, false, loanId);
        assertEq(_free(), 2, "home again");
        assertEq(_recorded(borrower, address(multi)), 7);
    }

    // ─── An NFT behind an open offer is liened ───────────────────────────

    function test_offeredNft_isLienedFromPostToCancel_erc721() public {
        _offeredIsLiened(address(nft));
    }

    function test_offeredNft_isLienedFromPostToCancel_erc1155() public {
        _offeredIsLiened(address(multi));
    }

    function _offeredIsLiened(address coll) internal {
        uint256 q = _qty(coll);
        uint256 offerId = _offer(coll);
        assertEq(_liened(coll), q, "liened by the offer");
        uint256 snap = vm.snapshotState();
        skip(1 hours);
        vm.prank(borrower);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        assertEq(_liened(coll), 0, "free after the cancel");
        assertEq(
            VaultDepositoryFacet(address(diamond)).withdrawableNow(
                borrower, coll == address(multi) ? K1155 : uint8(LibVaipakam.AssetType.ERC721), coll, NFT_A
            ),
            q
        );
        vm.revertToState(snap);
        uint256 loanId = _opened(offerId);
        assertEq(_liened(coll), q, "one lien, the loan's now");
        assertEq(_lien(loanId).amount, q);
        assertEq(_recorded(borrower, coll), q);
    }

    // ─── A lot is home before its loan's collateral changes hands ────────

    /// @notice A handover waits for a lot the token keeps, whether it was
    ///         listed on the loan or on its offer, and changes nothing. With
    ///         the lot home it goes through: the leaving borrower has their own
    ///         units back, their other loan keeps its own, and a default pays
    ///         the incoming borrower's.
    function test_keptLot_handoverWaits() public {
        for (uint256 i; i < 4; ++i) {
            uint256 snap = vm.snapshotState();
            _handoverWaits(i & 1 == 0, i & 2 == 0 ? StickyERC1155Mock.Mode.Refuse : StickyERC1155Mock.Mode.Lie);
            vm.revertToState(snap);
        }
    }

    function _handoverWaits(bool onTheOffer, StickyERC1155Mock.Mode mode) internal {
        (uint256 loanId, address locker) = _listedLoan(onTheOffer);
        multi.mint(borrower, NFT_A, 5);
        uint256 other = _open(address(multi));
        uint256 takeover = _takeover(loanId, address(multi));

        sticky.setMode(locker, mode);
        vm.expectRevert(_kept(mode, onTheOffer, loanId, locker));
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(loanId, takeover, type(uint64).max);
        assertEq(_loan(loanId).borrower, borrower, "the loan did not move");
        assertEq(multi.balanceOf(locker, NFT_A), 5);
        assertEq(_liened(address(multi)), 10);

        sticky.setMode(locker, StickyERC1155Mock.Mode.Normal);
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(loanId, takeover, type(uint64).max);
        assertEq(_loan(loanId).borrower, incoming);
        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 10, "every unit is home");
        assertEq(_free(), 5, "their own lot is free");
        assertEq(_lien(other).amount, 5, "the other loan's is not");

        vm.warp(vm.getBlockTimestamp() + 40 days);
        _default(loanId);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(multi.balanceOf(_vault(lender), NFT_B), 5, "the lender has the incoming lot");
        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 10, "and nothing of the leaving borrower's");
    }

    /// @notice After a handover the loan's number names a lot in the incoming
    ///         borrower's vault. A lot of theirs that is still away is noted for
    ///         them alone.
    function test_keptLot_afterAHandover_isNotedForTheNewBorrowerAlone() public {
        (uint256 loanId,) = _listedLoan(false);
        uint256 takeover = _takeover(loanId, address(multi));
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(loanId, takeover, type(uint64).max);
        skip(1 days);

        vm.startStateDiffRecording();
        vm.prank(incoming);
        bytes32 h = NFTPrepayListingFacet(address(diamond)).postPrepayListing(
            loanId, ASK, 1, conduitKey, new FeeLeg[](0)
        );
        address locker = _registeredOrder(h).offerer;
        sticky.setMode(locker, StickyERC1155Mock.Mode.Refuse);
        deal(mockERC20, incoming, 10_000 ether);
        vm.startPrank(incoming);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        vm.stopPrank();

        VaultDepositoryFacet d = VaultDepositoryFacet(address(diamond));
        (,,,,, uint256 theirs) = d.listedLotAway(incoming, false, loanId);
        (,,,, uint256 units, uint256 his) = d.listedLotAway(borrower, false, loanId);
        assertEq(theirs, 5, "the new borrower's, once home");
        assertEq(units + his, 0, "nothing of the leaving borrower's is away");
        assertEq(_free(), 5, "whose own lot is free");
        sticky.setMode(locker, StickyERC1155Mock.Mode.Normal);
        assertEq(d.bringBackListedLot(incoming, false, loanId), 5);
        assertEq(d.withdrawableNow(incoming, K1155, address(multi), NFT_B), 5);
        assertEq(_free(), 5);
    }

    /// @notice A refinance that keeps the collateral waits the same way: the
    ///         new loan would look for the lot under its own number. With the lot
    ///         home it goes through, and a default pays the lot itself.
    function test_keptLot_carryOverRefinanceWaits() public {
        for (uint256 i; i < 4; ++i) {
            uint256 snap = vm.snapshotState();
            _refinanceWaits(i & 1 == 0, i & 2 == 0 ? StickyERC1155Mock.Mode.Refuse : StickyERC1155Mock.Mode.Lie);
            vm.revertToState(snap);
        }
    }

    function _refinanceWaits(bool onTheOffer, StickyERC1155Mock.Mode mode) internal {
        (uint256 loanId, address locker) = _listedLoan(onTheOffer);
        multi.mint(borrower, NFT_A, 5);
        uint256 other = _open(address(multi));
        uint256 request = _carryOverRequest(loanId);

        sticky.setMode(locker, mode);
        vm.expectRevert(_kept(mode, onTheOffer, loanId, locker));
        this.acceptFromOutside(request);
        vm.stopPrank(); // the refused accept left its own open
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Active), "the old loan stands");
        assertEq(_lien(loanId).amount, 5);
        assertEq(multi.balanceOf(locker, NFT_A), 5);

        sticky.setMode(locker, StickyERC1155Mock.Mode.Normal);
        uint256 fresh = _accept(request);
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid));
        assertEq(_lien(fresh).amount, 5, "the lien moved over");
        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 10, "every unit is home");

        vm.warp(vm.getBlockTimestamp() + 40 days);
        _default(fresh);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(fresh);
        assertEq(multi.balanceOf(_vault(lender), NFT_A), 5, "the lender has this loan's lot");
        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 5, "and the other loan's is there");
        assertEq(_lien(other).amount, 5);
    }

    function acceptFromOutside(uint256 offerId) external {
        _accept(offerId);
    }

    /// @dev A loan of the borrower's whose lot is listed: on the offer it opened
    ///      from, or on the loan.
    function _listedLoan(bool onTheOffer) private returns (uint256 loanId, address locker) {
        uint256 offerId = _offer(address(multi));
        if (onTheOffer) locker = _postOffer(offerId).offerer;
        loanId = _opened(offerId);
        if (onTheOffer) return (loanId, locker);
        (, OrderComponents memory c) = _postLoan(loanId);
        locker = c.offerer;
    }

    /// @dev What a step that needs the lot home reverts with: the token's own
    ///      reason, or, from a token that says yes and moves nothing, the vault's.
    function _kept(StickyERC1155Mock.Mode mode, bool onTheOffer, uint256 loanId, address locker)
        private
        view
        returns (bytes memory)
    {
        if (mode == StickyERC1155Mock.Mode.Refuse) {
            return abi.encodeWithSelector(StickyERC1155Mock.Sticky.selector, locker);
        }
        bytes32 key = LibListingEscrow.key(onTheOffer, onTheOffer ? _loan(loanId).offerId : loanId);
        return abi.encodeWithSelector(VaultListingLockers.LotStillKept.selector, key, locker);
    }

    /// @dev The borrower's request to refinance `loanId` on the same collateral.
    function _carryOverRequest(uint256 loanId) private returns (uint256 id) {
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Borrower, address(multi), NFT_A);
        p.allowsParallelSale = false;
        p.refinanceTargetLoanId = loanId;
        uint64 capsUntil = uint64(vm.getBlockTimestamp() + 365 days);
        vm.prank(borrower);
        AutoLifecycleSettingsFacet(address(diamond)).setAutoRefinanceCaps(loanId, true, 600, capsUntil);
        vm.prank(borrower);
        id = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        assertTrue(OfferCancelFacet(address(diamond)).getOfferDetails(id).refinanceCarryOver, "keeps the collateral");
        LibTestTiming.waitOutTermsAge(address(diamond), id);
        RefinancePayoffPermitHelper.attach(address(diamond), borrower, mockERC20, id);
    }

    // ─── A lot that comes home settles what its owner is owed of it ──────

    /// @notice A loan ended with its lot still in the ended locker: 3 of its 5
    ///         units go back to the borrower, 2 to the lender. Whichever side is
    ///         served first, and by whichever step the lot comes home, the
    ///         borrower's 3 are theirs to withdraw once it is.
    function test_keptLot_twoSides_theLenderFirst() public {
        (uint256 loanId, address locker) = _endedWithItsLotAway();
        assertEq(_release(loanId, 3), 3);
        _assertAway(loanId, 5, 3);
        assertEq(_free(), 0, "away");
        sticky.setMode(locker, StickyERC1155Mock.Mode.Normal);
        _payLender(loanId, 2);
        _assertDivided(loanId);
    }

    function test_keptLot_twoSides_theBorrowerFirst() public {
        (uint256 loanId, address locker) = _endedWithItsLotAway();
        assertEq(_release(loanId, 3), 3);
        sticky.setMode(locker, StickyERC1155Mock.Mode.Normal);
        VaultDepositoryFacet(address(diamond)).bringBackListedLot(borrower, false, loanId);
        assertEq(_free(), 3, "the lender's units are not the borrower's");
        _payLender(loanId, 2);
        _assertDivided(loanId);
    }

    function _assertDivided(uint256 loanId) private {
        _assertAway(loanId, 0, 0);
        assertEq(_free(), 3, "the borrower's part is theirs");
        assertEq(multi.balanceOf(_vault(lender), NFT_A), 2);
        assertEq(_untracked(), 0);
        vm.prank(borrower);
        VaultDepositoryFacet(address(diamond)).withdrawFromVault(borrower, K1155, address(multi), NFT_A, 3, borrower, 3);
        assertEq(multi.balanceOf(borrower, NFT_A), 3);
        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 0);
    }

    /// @notice A token that gives back one unit at a time: each unit is counted
    ///         once, for what was noted first, and the note is never more than
    ///         what is still away.
    function test_keptLot_comesHomeInParts_isCountedOnce() public {
        (uint256 loanId, address locker) = _endedWithItsLotAway();
        _release(loanId, 3);
        sticky.setMode(locker, StickyERC1155Mock.Mode.Part);
        _release(loanId, 2);
        _assertAway(loanId, 4, 4);
        assertEq(_free(), 1, "the one unit that is home");
        for (uint256 home = 2; home <= 5; ++home) {
            assertEq(VaultDepositoryFacet(address(diamond)).bringBackListedLot(borrower, false, loanId), 1);
            _assertAway(loanId, 5 - home, 5 - home);
            assertEq(_free(), home);
        }
    }

    /// @notice Part of an open loan's lot was released while it was away, and
    ///         the rest is listed again: the new listing brings the whole lot
    ///         home, the released part is the borrower's, and no later lot of
    ///         this loan is counted against it.
    function test_keptLot_aNewListingSettlesTheReleasedPart() public {
        uint256 loanId = _open(address(multi));
        (, OrderComponents memory c) = _postLoan(loanId);
        sticky.setMode(c.offerer, StickyERC1155Mock.Mode.Refuse);
        _cancel(loanId);
        vm.prank(address(diamond));
        CollateralLienFacet(address(diamond)).decrementCollateralLien(loanId, 3);
        LibVaipakam.Loan memory l = _loan(loanId);
        l.collateralQuantity = 2;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        _release(loanId, 3);
        _assertAway(loanId, 5, 3);

        sticky.setMode(c.offerer, StickyERC1155Mock.Mode.Normal);
        vm.prank(borrower);
        NFTPrepayListingFacet(address(diamond)).postPrepayListing(loanId, ASK, 9, conduitKey, new FeeLeg[](0));
        assertEq(_away(false, loanId), 2, "what is listed now");
        _assertAway(loanId, 2, 0);
        assertEq(_free(), 3, "the released part is the borrower's");
        _cancel(loanId);
        _assertAway(loanId, 0, 0);
        assertEq(_free(), 3, "and the listed part is still the loan's");
    }

    /// @notice Only the platform itself brings a lot home by its vault.
    function test_bringListedLotHome_isTheDiamondsOwn() public {
        address v = _vault(borrower);
        vm.expectRevert(VaultDepositoryFacet.OnlyDiamondInternal.selector);
        IListedLotHome(address(diamond)).bringListedLotHome(v, LibListingEscrow.key(false, 1));
    }

    /// @dev A loan whose listing ended with the lot kept, and whose lien ended:
    ///      what a settlement leaves before it pays the two sides.
    function _endedWithItsLotAway() private returns (uint256 loanId, address locker) {
        loanId = _open(address(multi));
        (, OrderComponents memory c) = _postLoan(loanId);
        locker = c.offerer;
        sticky.setMode(locker, StickyERC1155Mock.Mode.Refuse);
        _cancel(loanId);
        vm.prank(address(diamond));
        CollateralLienFacet(address(diamond)).releaseCollateralLien(loanId);
    }

    /// @dev The settlement's release of the borrower's own units.
    function _release(uint256 loanId, uint256 units) private returns (uint256) {
        return _step(loanId, units, VaultOutflowTypes.OutflowClass.OwnRelease, 0);
    }

    /// @dev The settlement's payment of the lender side.
    function _payLender(uint256 loanId, uint256 units) private {
        uint256 token = _loan(loanId).lenderTokenId;
        assertEq(_step(loanId, units, VaultOutflowTypes.OutflowClass.Counterparty, token), units);
    }

    function _step(uint256 loanId, uint256 units, VaultOutflowTypes.OutflowClass class_, uint256 token)
        private
        returns (uint256 got)
    {
        VaultOutflowTypes.Outflow memory o;
        o.kind = VaultOutflowTypes.AssetKind.ERC1155;
        o.asset = address(multi);
        o.tokenId = NFT_A;
        o.amount = units;
        o.class_ = class_;
        o.ref = loanId;
        o.positionToken = token;
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        got = VaultOutflowFacet(address(diamond)).vaultOutflow(borrower, o);
        LibTestGuard.release(address(diamond));
    }

    function _assertAway(uint256 loanId, uint256 units, uint256 released) private view {
        (,,,, uint256 u, uint256 r) = VaultDepositoryFacet(address(diamond)).listedLotAway(borrower, false, loanId);
        assertEq(u, units, "units in the locker");
        assertEq(r, released, "of them the owner's own");
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _cancel(uint256 loanId) internal {
        vm.prank(borrower);
        NFTPrepayListingFacet(address(diamond)).cancelPrepayListing(loanId);
    }

    function _cancelledTwiceIsRefused(uint256 loanId) internal {
        vm.prank(borrower);
        vm.expectRevert();
        NFTPrepayListingFacet(address(diamond)).cancelPrepayListing(loanId);
    }

    /// @dev Change the loan's listing and validate the new order.
    function _change(uint256 loanId, uint256 ask) internal returns (OrderComponents memory c) {
        vm.startStateDiffRecording();
        vm.prank(borrower);
        bytes32 h = NFTPrepayListingFacet(address(diamond)).updatePrepayListing(
            loanId, ask, 2, conduitKey, new FeeLeg[](0)
        );
        c = _registeredOrder(h);
        _validate(anyone, c);
    }

    function _away(bool offerKeyed, uint256 ref) internal view returns (uint256 units) {
        (,,,, units,) = VaultDepositoryFacet(address(diamond)).listedLotAway(borrower, offerKeyed, ref);
    }

    function _free() internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).withdrawableNow(borrower, K1155, address(multi), NFT_A);
    }

    function _untracked() internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).untrackedHolding(borrower, K1155, address(multi), NFT_A);
    }
}
