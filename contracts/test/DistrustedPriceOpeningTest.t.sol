// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {PlainOfferFixture} from "./helpers/PlainOfferFixture.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestOfferPost, TestOfferPoster} from "./helpers/TestOfferPoster.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {EarlyWithdrawalFacet} from "../src/facets/EarlyWithdrawalFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferBookFacet} from "../src/facets/OfferBookFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {LibSaleSolvency} from "../src/libraries/LibSaleSolvency.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";

/// @title  DistrustedPriceOpeningTest
/// @notice A price nobody can vouch for now is not "no price": posting an
///         offer and opening a loan are refused with the price's own error,
///         while a token with no price source at all stays "not liquid" and
///         two parties who both name it can still open a loan.
/// @dev    `odd` is never mocked on the Diamond, so the real classification
///         runs. Its price answer is set on the price guard.
contract DistrustedPriceOpeningTest is PlainOfferFixture {
    address internal odd;
    address internal guard;

    function setUp() public override {
        super.setUp();
        guard = LibTestPriceGuard.guardOf(address(diamond));
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.Weth, makeAddr("weth"));
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.EthNumeraireFeed, makeAddr("ethFeed"));
        odd = address(new ERC20Mock("Odd", "ODD", 18));
        deal(odd, lender, 1_000_000 ether);
        deal(odd, borrower, 1_000_000 ether);
        vm.prank(lender);
        ERC20Mock(odd).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        ERC20Mock(odd).approve(address(diamond), type(uint256).max);
    }

    // ── helpers ──────────────────────────────────────────────────────────

    /// @dev From here on the price of `asset` is one the guard doesn't trust.
    function _distrust(address asset) internal {
        vm.mockCall(
            guard,
            abi.encodeWithSelector(IPriceGuard.getAssetPriceStatus.selector, asset),
            abi.encode(IPriceGuard.PriceStatus.Divergent, uint256(0), uint8(0))
        );
        vm.mockCallRevert(
            guard,
            abi.encodeWithSelector(IPriceGuard.getAssetPrice.selector, asset),
            abi.encodeWithSelector(IPriceGuard.OraclePriceDivergence.selector)
        );
    }

    function _post(address lent, address coll) internal returns (uint256 id) {
        LibVaipakam.CreateOfferParams memory p = _buildLenderParams(0);
        p.lendingAsset = lent;
        p.collateralAsset = coll;
        vm.prank(lender);
        id = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
    }

    /// @dev Signed terms that name every leg that is not liquid.
    function _terms(uint256 id) internal returns (LibAcceptTerms.AcceptTerms memory) {
        return LibAcceptTestSigner.buildTerms(address(diamond), borrower, id, true, 0);
    }

    function _accept(uint256 id, LibAcceptTerms.AcceptTerms memory t) internal returns (uint256) {
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
        vm.prank(borrower);
        return OfferAcceptFacet(address(diamond)).acceptOffer(id, t, sig);
    }

    function _acceptRefused(uint256 id, LibAcceptTerms.AcceptTerms memory t, bytes4 why) internal {
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
        vm.expectRevert(why);
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(id, t, sig);
    }

    // ── a price nobody can vouch for now refuses the opening ─────────────

    /// @notice Both parties named the collateral as not liquid; its price is
    ///         distrusted when the loan would open: no loan opens.
    function test_accept_distrustedCollateral_refused() public {
        uint256 id = _post(mockERC20, odd);
        LibAcceptTerms.AcceptTerms memory t = _terms(id);
        assertEq(t.acknowledgedIlliquidCollateralAsset, odd, "fixture: both named it");
        _distrust(odd);
        _acceptRefused(id, t, IPriceGuard.OraclePriceDivergence.selector);
    }

    /// @notice The same for the lending asset.
    function test_accept_distrustedLendingAsset_refused() public {
        uint256 id = _post(odd, mockCollateralERC20);
        LibAcceptTerms.AcceptTerms memory t = _terms(id);
        _distrust(odd);
        _acceptRefused(id, t, IPriceGuard.OraclePriceDivergence.selector);
    }

    /// @notice No price is vouched for while the network's sequencer is down.
    function test_accept_sequencerDown_refused() public {
        uint256 id = _post(mockERC20, odd);
        LibAcceptTerms.AcceptTerms memory t = _terms(id);
        vm.mockCall(guard, abi.encodeWithSelector(IPriceGuard.sequencerHealthy.selector), abi.encode(false));
        vm.mockCallRevert(
            guard,
            abi.encodeWithSelector(IPriceGuard.getAssetPrice.selector, odd),
            abi.encodeWithSelector(IPriceGuard.SequencerDown.selector)
        );
        _acceptRefused(id, t, IPriceGuard.SequencerDown.selector);
    }

    /// @notice No offer is posted on a leg whose price is distrusted, so no
    ///         offer records a class nobody could read.
    function test_post_distrustedLeg_refused() public {
        _distrust(odd);
        LibVaipakam.CreateOfferParams memory p = _buildLenderParams(0);
        p.collateralAsset = odd;
        TestOfferPoster poster = LibTestOfferPost.poster(); // bound first: a cheat reaches the next call
        vm.expectRevert(IPriceGuard.OraclePriceDivergence.selector);
        vm.prank(lender);
        poster.createOffer(address(diamond), p, type(uint64).max);
    }

    /// @notice The value floor is never skipped because a price is distrusted,
    ///         and a form that asks for the smallest amount is not told
    ///         "no floor".
    function test_valueFloor_distrustedPrincipal_refused() public {
        OfferBookFacet book = OfferBookFacet(address(diamond));
        book.requireOfferValueAdmitted(odd, LibVaipakam.AssetType.ERC20, 1);
        _distrust(odd);
        vm.expectRevert(IPriceGuard.OraclePriceDivergence.selector);
        book.requireOfferValueAdmitted(odd, LibVaipakam.AssetType.ERC20, 1);
        vm.expectRevert(IPriceGuard.OraclePriceDivergence.selector);
        book.getMinOfferAmount(odd);
    }

    // ── what does not change ─────────────────────────────────────────────

    /// @notice No price source at all: "not liquid", and the loan both
    ///         parties agreed on opens.
    function test_accept_noSource_opens() public {
        (LibVaipakam.LiquidityStatus status, address distrusted) =
            OracleFacet(address(diamond)).liquidityAnswer(odd);
        assertEq(uint8(status), uint8(LibVaipakam.LiquidityStatus.Illiquid));
        assertEq(distrusted, address(0));
        uint256 id = _post(mockERC20, odd);
        uint256 loanId = _accept(id, _terms(id));
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(l.status), uint8(LibVaipakam.LoanStatus.Active));
        assertEq(uint8(l.collateralLiquidity), uint8(LibVaipakam.LiquidityStatus.Illiquid));
    }

    /// @notice A loan whose collateral has no price can't be listed for sale;
    ///         a price nobody can vouch for gives the same answer.
    function test_listedSale_unpricedCollateral_sameAnswerWhenDistrusted() public {
        uint256 id = _post(mockERC20, odd);
        uint256 loanId = _accept(id, _terms(id));
        bytes memory why = abi.encodeWithSelector(LibSaleSolvency.SaleLegUnpriceable.selector, loanId, uint8(0));
        for (uint256 i; i < 2; ++i) {
            vm.prank(lender);
            vm.expectRevert(why);
            EarlyWithdrawalFacet(address(diamond)).createLoanSaleOffer(
                loanId, 500, true, 1 days, 0, type(uint256).max, type(uint64).max
            );
            _distrust(odd);
        }
    }

    /// @notice An identity limit's value counts a distrusted asset as nothing
    ///         and never refuses: a close-out asks it too.
    function test_liquidValue_distrusted_isZeroNotARefusal() public {
        _distrust(odd);
        assertEq(NumeraireValueFacet(address(diamond)).getLiquidNumeraireValue(odd, 1 ether), 0);
    }
}
