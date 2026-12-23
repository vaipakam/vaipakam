// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";

/// @dev Runs LibLoanCollateral against its own copy of the Diamond storage, so
///      a basket record can be written directly and every reader asked.
contract BasketCollateralHarness {
    function setLoan(uint256 id, address asset_, uint256 amount_, LibVaipakam.AssetType kind) external {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[id];
        loan.id = id;
        loan.collateralAsset = asset_;
        loan.collateralAmount = amount_;
        loan.collateralAssetType = kind;
    }

    function setOffer(uint256 id, address asset_, uint256 amount_) external {
        LibVaipakam.Offer storage offer = LibVaipakam.storageSlot().offers[id];
        offer.id = id;
        offer.collateralAsset = asset_;
        offer.collateralAmount = amount_;
    }

    function openLoanBasket(uint256 id, LibVaipakam.BasketLeg[] memory legs_, address lending) external {
        LibLoanCollateral.openBasket(LibVaipakam.storageSlot().loans[id], legs_, lending);
    }

    function openOfferBasket(uint256 id, LibVaipakam.BasketLeg[] memory legs_, address lending) external {
        LibLoanCollateral.openOfferBasket(LibVaipakam.storageSlot().offers[id], legs_, lending);
    }

    function loanAsset(uint256 id) external view returns (address) {
        return LibLoanCollateral.asset(LibVaipakam.storageSlot().loans[id]);
    }

    function loanAmount(uint256 id) external view returns (uint256) {
        return LibLoanCollateral.amount(LibVaipakam.storageSlot().loans[id]);
    }

    function offerAsset(uint256 id) external view returns (address) {
        return LibLoanCollateral.asset(LibVaipakam.storageSlot().offers[id]);
    }

    function loanReduce(uint256 id, uint256 amount_) external {
        LibLoanCollateral.reduce(LibVaipakam.storageSlot().loans[id], amount_);
    }

    function loanIsBasket(uint256 id) external view returns (bool) {
        return LibLoanCollateral.isBasket(LibVaipakam.storageSlot().loans[id]);
    }

    function loanLegs(uint256 id) external view returns (LibVaipakam.BasketLeg[] memory) {
        return LibLoanCollateral.legs(LibVaipakam.storageSlot().loans[id]);
    }

    function offerLegs(uint256 id) external view returns (LibVaipakam.BasketLeg[] memory) {
        return LibLoanCollateral.legs(LibVaipakam.storageSlot().offers[id]);
    }

    function shape(LibVaipakam.BasketLeg[] memory legs_, address lending) external pure {
        LibLoanCollateral.requireBasketShape(legs_, lending);
    }
}

/// @notice #4537 A1 — the basket record and the one collateral reader: a
///         single collateral reads as before, a basket is refused by every
///         single-collateral reader and writer, and its legs read back whole.
contract BasketCollateralLibTest is Test {
    BasketCollateralHarness internal h;
    address internal constant LEND = address(0x1E1D);
    address internal constant A = address(0xA1);
    address internal constant B = address(0xB2);
    address internal constant C = address(0xC3);

    function setUp() public {
        h = new BasketCollateralHarness();
    }

    function _legs(address[] memory assets) internal pure returns (LibVaipakam.BasketLeg[] memory out) {
        out = new LibVaipakam.BasketLeg[](assets.length);
        for (uint256 i; i < assets.length; ++i) {
            out[i] = LibVaipakam.BasketLeg(assets[i], (i + 1) * 1e18, uint16(6000 + i), 0, 0);
        }
    }

    function _two() internal pure returns (LibVaipakam.BasketLeg[] memory) {
        address[] memory a = new address[](2);
        a[0] = A;
        a[1] = B;
        return _legs(a);
    }

    function test_singleLoanReadsAsBefore() public {
        h.setLoan(1, A, 5e18, LibVaipakam.AssetType.ERC20);
        assertFalse(h.loanIsBasket(1));
        assertEq(h.loanAsset(1), A);
        assertEq(h.loanAmount(1), 5e18);
        LibVaipakam.BasketLeg[] memory l = h.loanLegs(1);
        assertEq(l.length, 1);
        assertEq(l[0].asset, A);
        assertEq(l[0].amount, 5e18);
        assertEq(l[0].openingCapBps, 0);
    }

    function test_nftLoanAndUnknownIdHaveNoLegs() public {
        h.setLoan(2, A, 0, LibVaipakam.AssetType.ERC721);
        assertEq(h.loanLegs(2).length, 0);
        assertEq(h.loanLegs(99).length, 0);
        assertEq(h.offerLegs(99).length, 0);
    }

    function test_basketLoanRefusedBySingleReadersAndWriters() public {
        h.setLoan(3, address(0), 0, LibVaipakam.AssetType.ERC20);
        h.openLoanBasket(3, _two(), LEND);
        assertTrue(h.loanIsBasket(3));

        vm.expectRevert(
            abi.encodeWithSelector(
                LibLoanCollateral.BasketNotSupported.selector, BasketCollateralHarness.loanAsset.selector
            )
        );
        h.loanAsset(3);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibLoanCollateral.BasketNotSupported.selector, BasketCollateralHarness.loanAmount.selector
            )
        );
        h.loanAmount(3);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibLoanCollateral.BasketNotSupported.selector, BasketCollateralHarness.loanReduce.selector
            )
        );
        h.loanReduce(3, 1);
    }

    function test_basketLegsReadBackWhole() public {
        h.setLoan(4, address(0), 0, LibVaipakam.AssetType.ERC20);
        h.openLoanBasket(4, _two(), LEND);
        LibVaipakam.BasketLeg[] memory l = h.loanLegs(4);
        assertEq(l.length, 2);
        assertEq(l[0].asset, A);
        assertEq(l[0].amount, 1e18);
        assertEq(l[0].openingCapBps, 6000);
        assertEq(l[1].asset, B);
        assertEq(l[1].amount, 2e18);
        assertEq(l[1].openingCapBps, 6001);
    }

    function test_basketOpensOnce() public {
        h.setLoan(5, address(0), 0, LibVaipakam.AssetType.ERC20);
        h.openLoanBasket(5, _two(), LEND);
        vm.expectRevert(LibLoanCollateral.BasketLegsInvalid.selector);
        h.openLoanBasket(5, _two(), LEND);
    }

    function test_offerBasketRefusedBySingleReader() public {
        h.setOffer(6, address(0), 0);
        h.openOfferBasket(6, _two(), LEND);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibLoanCollateral.BasketNotSupported.selector, BasketCollateralHarness.offerAsset.selector
            )
        );
        h.offerAsset(6);
        assertEq(h.offerLegs(6).length, 2);
    }

    function test_shapeRule() public {
        // One leg, four legs: refused.
        address[] memory one = new address[](1);
        one[0] = A;
        vm.expectRevert(LibLoanCollateral.BasketLegsInvalid.selector);
        h.shape(_legs(one), LEND);

        address[] memory four = new address[](4);
        four[0] = A;
        four[1] = B;
        four[2] = C;
        four[3] = address(0xD4);
        vm.expectRevert(LibLoanCollateral.BasketLegsInvalid.selector);
        h.shape(_legs(four), LEND);

        // An asset twice, the zero asset, the lending asset: refused.
        address[] memory dup = new address[](2);
        dup[0] = A;
        dup[1] = A;
        vm.expectRevert(LibLoanCollateral.BasketLegsInvalid.selector);
        h.shape(_legs(dup), LEND);

        address[] memory zero = new address[](2);
        zero[0] = A;
        zero[1] = address(0);
        vm.expectRevert(LibLoanCollateral.BasketLegsInvalid.selector);
        h.shape(_legs(zero), LEND);

        address[] memory lend = new address[](2);
        lend[0] = A;
        lend[1] = LEND;
        vm.expectRevert(LibLoanCollateral.BasketLegsInvalid.selector);
        h.shape(_legs(lend), LEND);

        // Two and three distinct legs: accepted.
        h.shape(_two(), LEND);
        address[] memory three = new address[](3);
        three[0] = A;
        three[1] = B;
        three[2] = C;
        h.shape(_legs(three), LEND);
    }
}

/// @notice #4537 A1 — the basket switch on the Diamond: on is the admin's,
///         off is the admin's or the pauser's, and the views answer.
contract BasketSwitchTest is SetupTest {
    event BasketsEnabledSet(bool enabled, address indexed by);

    address internal constant STRANGER = address(0xBEEF);
    address internal pauserOnly;

    function setUp() public {
        setupHelper();
        pauserOnly = makeAddr("pauserOnly");
        vm.prank(owner);
        AccessControlFacet(address(diamond)).grantRole(LibAccessControl.PAUSER_ROLE, pauserOnly);
    }

    function test_shipsOff() public view {
        assertFalse(BasketFacet(address(diamond)).basketsEnabled());
    }

    function test_adminTurnsOnAndOff() public {
        vm.expectEmit(true, true, true, true, address(diamond));
        emit BasketsEnabledSet(true, owner);
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(true);
        assertTrue(BasketFacet(address(diamond)).basketsEnabled());

        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(false);
        assertFalse(BasketFacet(address(diamond)).basketsEnabled());
    }

    function test_pauserTurnsOffButNotOn() public {
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(true);

        vm.expectEmit(true, true, true, true, address(diamond));
        emit BasketsEnabledSet(false, pauserOnly);
        vm.prank(pauserOnly);
        BasketFacet(address(diamond)).setBasketsEnabled(false);
        assertFalse(BasketFacet(address(diamond)).basketsEnabled());

        vm.prank(pauserOnly);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAccessControl.AccessControlUnauthorizedAccount.selector, pauserOnly, LibAccessControl.ADMIN_ROLE
            )
        );
        BasketFacet(address(diamond)).setBasketsEnabled(true);
    }

    function test_strangerRefusedBothWays() public {
        vm.prank(STRANGER);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAccessControl.AccessControlUnauthorizedAccount.selector, STRANGER, LibAccessControl.ADMIN_ROLE
            )
        );
        BasketFacet(address(diamond)).setBasketsEnabled(true);

        vm.prank(STRANGER);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAccessControl.AccessControlUnauthorizedAccount.selector, STRANGER, LibAccessControl.PAUSER_ROLE
            )
        );
        BasketFacet(address(diamond)).setBasketsEnabled(false);
    }

    function test_viewsOnUnknownIds() public view {
        (LibVaipakam.CollateralKind k, LibVaipakam.BasketLeg[] memory l) =
            BasketFacet(address(diamond)).getLoanCollateral(123_456);
        assertEq(uint8(k), uint8(LibVaipakam.CollateralKind.Single));
        assertEq(l.length, 0);
        (k, l) = BasketFacet(address(diamond)).getOfferCollateral(123_456);
        assertEq(uint8(k), uint8(LibVaipakam.CollateralKind.Single));
        assertEq(l.length, 0);
    }
}
