// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {GasSuiteBase} from "./GasSuiteBase.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {ConfigFacet} from "../../src/facets/ConfigFacet.sol";
import {DefaultedFacet} from "../../src/facets/DefaultedFacet.sol";
import {LoanFacet} from "../../src/facets/LoanFacet.sol";
import {RiskMatchLiquidationFacet} from "../../src/facets/RiskMatchLiquidationFacet.sol";
import {IZeroExProxy} from "../../src/interfaces/IZeroExProxy.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {LibTestFallbackGate} from "../helpers/LibTestFallbackGate.sol";
import {defaultAdapterCalls} from "../helpers/AdapterCallHelpers.sol";
import {defaultQuote} from "../helpers/ForcedSaleQuote.sol";

/**
 * @title  GasSuiteMatchTest
 * @notice The gas suite's internal match actions (#4131): a two-loan match
 *         and a three-loan chain, each measured as its own isolated
 *         transaction, with every leg clearing principal and the matcher's
 *         fee paid on every leg.
 * @dev    The loans reach a matchable state from real prices and real
 *         entry points: the counter-loans enter the in-kind fallback through
 *         a time-based default whose every swap route fails (a fallback leg
 *         needs no LTV reading), and the active loan becomes liquidatable
 *         when its collateral's price falls on the guard. Nothing about the
 *         match itself is mocked.
 *
 * forge-config: default.isolate = true
 */
contract GasSuiteMatchTest is GasSuiteBase {
    /// @dev The active loan's collateral price after the fall (8 decimals):
    ///      2,000 units then back 1,000 of debt at 1,100 of value, over its
    ///      liquidation threshold.
    int256 internal constant FALLEN_PRICE = 0.55e8;

    address internal matcher;
    address internal thirdAsset;

    function setUp() public {
        _setUpGasSuite();
        matcher = makeAddr("gasMatcher");
        thirdAsset = address(new ERC20Mock("Third", "THD", 18));
        mockOracleLiquidity(thirdAsset, LibVaipakam.LiquidityStatus.Liquid);
        _priceOnGuard(thirdAsset, 1e8);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setInternalMatchEnabled(true);
    }

    /// @dev A two-loan match: A (the suite's loan, lending asset X against
    ///      collateral Y) is liquidatable; B (lending Y against X) waits in the
    ///      fallback. Both legs clear principal.
    function test_gas_internal_match_two_loans() public {
        uint256 b = _fallbackLoan("gasMatchB", mockCollateralERC20, mockERC20);
        uint256 a = _openLoan();
        _priceOnGuard(mockCollateralERC20, FALLEN_PRICE);
        _measure(
            "internal_match_two_loans",
            matcher,
            abi.encodeCall(RiskMatchLiquidationFacet.triggerInternalMatchLiquidation, (a, b, 0))
        );
        _assertLegsClearedPrincipalAndPaidTheFee(a, b, 0);
    }

    /// @dev A three-loan chain: A (X against Y) is liquidatable; B (Z against
    ///      X) and C (Y against Z) wait in the fallback. Every leg clears
    ///      principal.
    function test_gas_internal_match_three_loans() public {
        uint256 b = _fallbackLoan("gasMatchB", thirdAsset, mockERC20);
        uint256 c = _fallbackLoan("gasMatchC", mockCollateralERC20, thirdAsset);
        uint256 a = _openLoan();
        _priceOnGuard(mockCollateralERC20, FALLEN_PRICE);
        _measure(
            "internal_match_three_loans",
            matcher,
            abi.encodeCall(RiskMatchLiquidationFacet.triggerInternalMatchLiquidation, (a, b, c))
        );
        _assertLegsClearedPrincipalAndPaidTheFee(a, b, c);
    }

    /// @dev A loan lending `lending` against `collateral`, by a fresh lender
    ///      and borrower, taken past grace and defaulted with every swap route
    ///      failing, so it waits in the in-kind fallback.
    function _fallbackLoan(string memory name, address lending, address collateral) internal returns (uint256 id) {
        (address l,) = _actor(string.concat(name, "Lender"));
        (address br, uint256 brPk) = _actor(string.concat(name, "Borrower"));
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Lender);
        p.lendingAsset = lending;
        p.prepayAsset = lending;
        p.collateralAsset = collateral;
        id = _signAndAcceptOffer(br, brPk, _createOffer(l, p));
        _skip((DURATION_DAYS + 30) * 1 days);
        vm.mockCallRevert(mockZeroExProxy, abi.encodeWithSelector(IZeroExProxy.swap.selector), "swap failed");
        LibTestFallbackGate.open(address(diamond), id);
        uint256 quote = defaultQuote(address(diamond), id);
        vm.prank(makeAddr("gasKeeper"));
        DefaultedFacet(address(diamond)).triggerDefault(id, quote, defaultAdapterCalls());
        require(_status(id) == LibVaipakam.LoanStatus.FallbackPending, "fixture: the default entered the fallback");
    }

    /// @dev A funded actor holding all three assets, approved to the Diamond.
    function _actor(string memory name) internal returns (address who, uint256 pk) {
        (who, pk) = makeAddrAndKey(name);
        address[3] memory assets = [mockERC20, mockCollateralERC20, thirdAsset];
        for (uint256 i; i < 3; ++i) {
            ERC20Mock(assets[i]).mint(who, 100_000 ether);
            vm.prank(who);
            ERC20(assets[i]).approve(address(diamond), type(uint256).max);
        }
    }

    /// @dev Fixture-live: every loan in the match lost principal (a full leg
    ///      clears it all), and the matcher was paid a fee in each paying
    ///      collateral asset.
    function _assertLegsClearedPrincipalAndPaidTheFee(uint256 a, uint256 b, uint256 c) internal view {
        uint256[3] memory ids = [a, b, c];
        uint256 n = c == 0 ? 2 : 3;
        for (uint256 k; k < n; ++k) {
            LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(ids[k]);
            require(l.principal < PRINCIPAL, "fixture: every leg cleared principal");
            LibVaipakam.Loan memory payer = LoanFacet(address(diamond)).getLoanDetails(ids[(k + 1) % n]);
            require(ERC20(payer.collateralAsset).balanceOf(matcher) > 0, "fixture: the matcher was paid a fee");
        }
    }

    function _status(uint256 id) internal view returns (LibVaipakam.LoanStatus) {
        return LoanFacet(address(diamond)).getLoanDetails(id).status;
    }
}
