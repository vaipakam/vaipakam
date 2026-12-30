// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestExposure} from "./helpers/LibTestExposure.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibBasketSale} from "../src/libraries/LibBasketSale.sol";
import {LibBasketAcceptTerms} from "../src/libraries/LibBasketAcceptTerms.sol";
import {LibVaultLienTypes as LT} from "../src/vault/LibVaultLienTypes.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {BasketAcceptFacet} from "../src/facets/BasketAcceptFacet.sol";
import {BasketExitFacet} from "../src/facets/BasketExitFacet.sol";
import {BasketExitPlanFacet} from "../src/facets/BasketExitPlanFacet.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketInKindFacet} from "../src/facets/BasketInKindFacet.sol";
import {BasketLiquidationFacet} from "../src/facets/BasketLiquidationFacet.sol";
import {BasketOfferFacet} from "../src/facets/BasketOfferFacet.sol";
import {BasketReduceFacet} from "../src/facets/BasketReduceFacet.sol";
import {BasketSaleFacet} from "../src/facets/BasketSaleFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ExitInstructionSettingsFacet} from "../src/facets/ExitInstructionSettingsFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {IBasketHealth} from "../src/interfaces/IBasketHealth.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestBasketLien} from "./helpers/LibTestBasketLien.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title BasketFlaggedBorrowerTest
/// @notice PLT-066: a basket loan opened by a real offer and acceptance, with
///         its real lien, whose borrower is flagged afterwards. The borrower
///         can't send the default or its own exit runs; a clean caller still
///         can. A close holds what is left of every leg under the lien, and
///         the borrower's claim releases it once the flag clears.
contract BasketFlaggedBorrowerTest is SetupTest {
    uint256 internal constant ADAPTER_IDX = 1;
    uint256 internal constant PLEDGED = 500 ether;
    uint64 internal constant LEVEL = 1.3e18;
    uint64 internal constant TARGET = 1.6e18;

    MockSwapAdapter internal adapter;
    MockSanctionsList internal list;
    address internal legB;
    address internal caller = makeAddr("cleanCaller");
    uint256 internal loanId;

    function setUp() public {
        setupHelper();
        adapter = new MockSwapAdapter("basket");
        ERC20Mock(mockERC20).mint(address(adapter), 1_000_000 ether);
        AdminFacet(address(diamond)).addSwapAdapter(address(adapter));
        legB = address(new ERC20Mock("BasketLegB", "BLB", 18));
        _prices(400 * 1e8, 100 * 1e8);
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOracleLiquidity(legB, LibVaipakam.LiquidityStatus.Liquid);

        ERC20Mock(mockCollateralERC20).mint(borrower, PLEDGED);
        ERC20Mock(legB).mint(borrower, PLEDGED);
        vm.startPrank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        IERC20(legB).approve(address(diamond), type(uint256).max);
        vm.stopPrank();
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(true);
        admitBasketTiers();

        // 50,000 of leg B: above what a tier 1 asset may back, and this suite
        // is not about that limit.
        LibTestExposure.deepAsset(address(diamond), legB, 3);
        loanId = _open();
        list = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _price(address token, uint256 price8) private {
        mockOraclePrice(token, price8, 8);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, token),
            abi.encode(OracleFacet.PriceStatus.Priced, price8, uint8(8))
        );
        adapter.setTokenPrice(token, price8);
    }

    /// @dev Fresh prices: the lending asset at 1,000, the legs as given.
    function _prices(uint256 a, uint256 b) private {
        _price(mockERC20, 1_000 * 1e8);
        _price(mockCollateralERC20, a);
        _price(legB, b);
    }

    /// @dev A lender's basket offer, accepted by the borrower's signature.
    function _open() private returns (uint256) {
        LibVaipakam.CreateOfferParams memory p;
        p.offerType = LibVaipakam.OfferType.Lender;
        p.lendingAsset = mockERC20;
        p.amount = 100 ether;
        p.amountMax = 100 ether;
        p.interestRateBps = 500;
        p.interestRateBpsMax = 500;
        p.durationDays = 90;
        p.assetType = LibVaipakam.AssetType.ERC20;
        p.collateralAssetType = LibVaipakam.AssetType.ERC20;
        p.creatorRiskAndTermsConsent = true;
        p.prepayAsset = mockERC20;
        p.fillMode = LibVaipakam.FillMode.Partial;
        p.allowsPartialRepay = true;
        LibVaipakam.BasketLeg[] memory named = new LibVaipakam.BasketLeg[](2);
        named[0] = LibVaipakam.BasketLeg(mockCollateralERC20, 0, 0, 6_000, 0);
        named[1] = LibVaipakam.BasketLeg(legB, 0, 0, 5_000, 0);
        vm.prank(lender);
        uint256 offerId = BasketOfferFacet(address(diamond)).createBasketOffer(p, named, type(uint64).max);

        LibBasketAcceptTerms.BasketAcceptTerms memory b;
        b.terms = LibAcceptTestSigner.buildTerms(address(diamond), borrower, offerId, true, 0);
        b.terms.maxLiqDiscountBps = 0;
        b.legs = new LibBasketAcceptTerms.CollateralLeg[](2);
        b.legs[0] = LibBasketAcceptTerms.CollateralLeg(mockCollateralERC20, PLEDGED, 0, 0);
        b.legs[1] = LibBasketAcceptTerms.CollateralLeg(legB, PLEDGED, 0, 0);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(
            borrowerPk, LibBasketAcceptTerms.digestFor(b, LibAcceptTestSigner.vaultOf(address(diamond), borrower))
        );
        vm.prank(borrower);
        return BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, abi.encodePacked(r, s, v));
    }

    function _status() private view returns (LibVaipakam.LoanStatus) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId).status;
    }

    function _hf() private view returns (uint256 hf) {
        (hf,,) = IBasketHealth(address(diamond)).basketHealthFactor(loanId);
    }

    function _quotes(LibBasketSale.Plan memory p) private pure returns (BasketSaleFacet.LegQuotes memory q) {
        q.quotes = new uint256[](p.legs.length);
        q.calls = new LibSwap.AdapterCall[][](p.legs.length);
        for (uint256 k; k < p.legs.length; ++k) {
            q.quotes[k] = p.legs[k].sell;
            q.calls[k] = new LibSwap.AdapterCall[](1);
            q.calls[k][0] = LibSwap.AdapterCall({adapterIdx: ADAPTER_IDX, data: ""});
        }
    }

    function _refusedNext(address who) private {
        vm.prank(who);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, who));
    }

    /// @dev The exit instruction set by the borrower, the health below its
    ///      level, and the borrower flagged since.
    function _exitDue(uint8 form) private returns (BasketSaleFacet.LegQuotes memory q, uint64 until) {
        vm.warp(vm.getBlockTimestamp() + 10 days);
        _prices(400 * 1e8, 100 * 1e8);
        vm.prank(borrower);
        ExitInstructionSettingsFacet(address(diamond)).setExitInstruction(
            0,
            loanId,
            ExitInstructionSettingsFacet.ExitInput({
                form: form,
                actInFastMarket: true,
                toleranceBps: 0,
                levelHf: LEVEL,
                targetHf: form == LibVaipakam.EXIT_FORM_REDUCE ? TARGET : 0
            })
        );
        _prices(210 * 1e8, 50 * 1e8);
        list.setFlagged(borrower, true);
        BasketExitPlanFacet.BasketExitPreview memory v =
            BasketExitPlanFacet(address(diamond)).previewBasketExit(loanId);
        assertTrue(v.due, "due below the level");
        q = _quotes(v.plan);
        until = uint64(vm.getBlockTimestamp() + 1 hours);
    }

    /// @dev What a close left is held for the flagged borrower, all of it
    ///      under the basket's own lien; cleared, the borrower's claim
    ///      releases it into the borrower's vault and the lien ends.
    function _assertHeldThenClaimed() private {
        (, uint256[] memory held) = BasketInKindFacet(address(diamond)).getBasketRestHeld(loanId);
        LT.Leg[] memory l = LibTestBasketLien.loanLegs(address(diamond), borrower, loanId);
        assertEq(l.length, 2, "the lien stands");
        assertGt(held[0] + held[1], 0, "something is held");
        for (uint256 i; i < 2; ++i) assertEq(l[i].amount, held[i], "the lien covers exactly what is held");

        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, borrower));
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);

        list.setFlagged(borrower, false);
        uint256 freeA = _holding(mockCollateralERC20);
        uint256 freeB = _holding(legB);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        (, uint256[] memory left) = BasketInKindFacet(address(diamond)).getBasketRestHeld(loanId);
        assertEq(left[0] + left[1], 0, "the claim released it");
        assertEq(LibTestBasketLien.loanLegs(address(diamond), borrower, loanId).length, 0, "the lien ended");
        assertEq(_holding(mockCollateralERC20) - freeA, held[0], "leg A is the borrower's to withdraw");
        assertEq(_holding(legB) - freeB, held[1], "leg B is the borrower's to withdraw");
    }

    /// @dev What the borrower may withdraw of `token` from their vault.
    function _holding(address token) private view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, token, 0);
    }

    // ─── The three steps ──────────────────────────────────────────────────

    function test_PLT066_default_realBasket_flaggedBorrower_cleanCallerCloses() public {
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices(400 * 1e8, 100 * 1e8);
        list.setFlagged(borrower, true);
        BasketSaleFacet.LegQuotes memory q = _quotes(
            BasketReduceFacet(address(diamond)).previewBasketSale(
                loanId, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault
            )
        );
        _refusedNext(borrower);
        BasketLiquidationFacet(address(diamond)).triggerBasketDefault(loanId, q.quotes, q.calls);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "a refusal closes nothing");

        vm.prank(caller);
        BasketLiquidationFacet(address(diamond)).triggerBasketDefault(loanId, q.quotes, q.calls);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted), "a clean caller closes it");
        _assertHeldThenClaimed();
    }

    function test_PLT066_exitClose_realBasket_flaggedHolder_cleanCallerRuns() public {
        (BasketSaleFacet.LegQuotes memory q, uint64 until) = _exitDue(LibVaipakam.EXIT_FORM_CLOSE);
        _refusedNext(borrower);
        BasketExitFacet(address(diamond)).runBasketExit(loanId, q, until);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "a refusal closes nothing");

        vm.prank(caller);
        BasketExitFacet(address(diamond)).runBasketExit(loanId, q, until);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Repaid), "a clean caller runs it");
        _assertHeldThenClaimed();
    }

    function test_PLT066_exitReduce_realBasket_flaggedHolder_cleanCallerRuns() public {
        (BasketSaleFacet.LegQuotes memory q, uint64 until) = _exitDue(LibVaipakam.EXIT_FORM_REDUCE);
        uint256 hf = _hf();
        _refusedNext(borrower);
        BasketExitFacet(address(diamond)).runBasketReduce(loanId, q, until);
        assertEq(_hf(), hf, "a refusal sells nothing");

        vm.prank(caller);
        BasketExitFacet(address(diamond)).runBasketReduce(loanId, q, until);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "the loan stays open");
        assertGt(_hf(), hf, "a clean caller reduces it");
    }
}
