// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketOfferFacet} from "../src/facets/BasketOfferFacet.sol";
import {BasketAcceptFacet} from "../src/facets/BasketAcceptFacet.sol";
import {BasketLoanFacet} from "../src/facets/BasketLoanFacet.sol";
import {BasketSlotFacet} from "../src/facets/BasketSlotFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibBasketAcceptTerms} from "../src/libraries/LibBasketAcceptTerms.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice #4829 (VLT-179, PRM-133) — the lowest liquidity tier an asset may
///         have to be named in a basket: the setting's default, who may move
///         it which way, and the one rule at posting, at every fill and in the
///         accept preview.
contract BasketLowestTierTest is SetupTest {
    event BasketLowestTierSet(uint8 previous, uint8 tier, address indexed by);

    address internal legB;
    address internal legC;
    address internal pauserOnly;
    address internal constant STRANGER = address(0xBEEF);

    function setUp() public {
        setupHelper();
        legB = address(new ERC20Mock("MockLegB", "MLB", 18));
        legC = address(new ERC20Mock("MockLegC", "MLC", 18));
        ERC20Mock(legB).mint(borrower, 100_000 ether);
        ERC20Mock(legC).mint(borrower, 100_000 ether);
        _priced(mockCollateralERC20);
        _priced(legB);
        _priced(legC);
        vm.startPrank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        IERC20(legB).approve(address(diamond), type(uint256).max);
        IERC20(legC).approve(address(diamond), type(uint256).max);
        vm.stopPrank();
        pauserOnly = makeAddr("pauserOnly");
        vm.startPrank(owner);
        AccessControlFacet(address(diamond)).grantRole(LibAccessControl.PAUSER_ROLE, pauserOnly);
        BasketFacet(address(diamond)).setBasketsEnabled(true);
        vm.stopPrank();
        // Every asset reads the middle tier unless a test says otherwise.
        mockBasketTiers(2);
    }

    // ── Helpers ──────────────────────────────────────────────────────────

    function _priced(address asset) internal {
        mockOracleLiquidity(asset, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(asset, 1e8, 8);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, asset),
            abi.encode(OracleFacet.PriceStatus.Priced, uint256(1e8), uint8(8))
        );
    }

    function _tier(address asset, uint8 tier) internal {
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, asset), abi.encode(tier)
        );
    }

    function _setLowest(uint8 tier) internal {
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketLowestTier(tier);
    }

    function _params() internal view returns (LibVaipakam.CreateOfferParams memory p) {
        p.offerType = LibVaipakam.OfferType.Lender;
        p.lendingAsset = mockERC20;
        p.amount = 1_000 ether;
        p.amountMax = 1_000 ether;
        p.interestRateBps = 500;
        p.interestRateBpsMax = 500;
        p.durationDays = 30;
        p.assetType = LibVaipakam.AssetType.ERC20;
        p.collateralAssetType = LibVaipakam.AssetType.ERC20;
        p.creatorRiskAndTermsConsent = true;
        p.prepayAsset = mockERC20;
        p.fillMode = LibVaipakam.FillMode.Partial;
        p.maxLiqDiscountBps = 0;
    }

    function _named() internal view returns (LibVaipakam.BasketLeg[] memory named) {
        named = new LibVaipakam.BasketLeg[](3);
        named[0] = LibVaipakam.BasketLeg(mockCollateralERC20, 0, 0, 6000, 0);
        named[1] = LibVaipakam.BasketLeg(legB, 0, 0, 5000, 0);
        named[2] = LibVaipakam.BasketLeg(legC, 0, 0, 4000, 0);
    }

    function _postLender() internal returns (uint256 offerId) {
        LibVaipakam.BasketLeg[] memory named = _named();
        vm.prank(lender);
        offerId = BasketOfferFacet(address(diamond)).createBasketOffer(_params(), named, type(uint64).max);
        // Past the offer terms' minimum age, so a fill may run.
        vm.warp(block.timestamp + 1 hours);
    }

    function _legs(address a, address b) internal pure returns (LibBasketAcceptTerms.CollateralLeg[] memory legs) {
        legs = new LibBasketAcceptTerms.CollateralLeg[](2);
        legs[0] = LibBasketAcceptTerms.CollateralLeg(a, 1_500 ether, 0, 0);
        legs[1] = LibBasketAcceptTerms.CollateralLeg(b, 1_300 ether, 0, 0);
    }

    /// @dev The borrower's acceptance of `legs`, signed for its own vault.
    function _signed(uint256 offerId, LibBasketAcceptTerms.CollateralLeg[] memory legs)
        internal
        returns (LibBasketAcceptTerms.BasketAcceptTerms memory b, bytes memory sig)
    {
        b.terms = LibAcceptTestSigner.buildTerms(address(diamond), borrower, offerId, true, 0);
        b.terms.maxLiqDiscountBps = 0;
        b.legs = legs;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(
            borrowerPk, LibBasketAcceptTerms.digestFor(b, LibAcceptTestSigner.vaultOf(address(diamond), borrower))
        );
        sig = abi.encodePacked(r, s, v);
    }

    /// @dev The accept is refused with `expected`. Signed first, since the
    ///      signing reads the Diamond.
    function _refused(uint256 offerId, LibBasketAcceptTerms.CollateralLeg[] memory legs, bytes memory expected)
        internal
    {
        (LibBasketAcceptTerms.BasketAcceptTerms memory b, bytes memory sig) = _signed(offerId, legs);
        vm.prank(borrower);
        vm.expectRevert(expected);
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }

    /// @dev The accept opens the loan with exactly `legs` as its basket.
    function _fills(uint256 offerId, LibBasketAcceptTerms.CollateralLeg[] memory legs) internal {
        (LibBasketAcceptTerms.BasketAcceptTerms memory b, bytes memory sig) = _signed(offerId, legs);
        vm.prank(borrower);
        uint256 loanId = BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
        (, LibVaipakam.BasketLeg[] memory held) = BasketFacet(address(diamond)).getLoanCollateral(loanId);
        assertEq(held.length, legs.length, "every pledged asset is a leg");
        for (uint256 i; i < legs.length; ++i) {
            assertEq(held[i].asset, legs[i].asset);
            assertEq(held[i].amount, legs[i].amount);
        }
    }

    function _below(address asset, uint8 tier, uint8 lowest) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(BasketFacet.BasketLegTierBelowLowest.selector, asset, tier, lowest);
    }

    function _expectBelow(address asset, uint8 tier, uint8 lowest) internal {
        vm.expectRevert(_below(asset, tier, lowest));
    }

    // ── The setting ──────────────────────────────────────────────────────

    /// @notice Unset reads the deepest tier.
    function test_unsetReadsTheDeepest() public view {
        assertEq(BasketFacet(address(diamond)).getBasketLowestTier(), 3);
    }

    /// @notice The admin widens and narrows; every call is on record with the
    ///         setting before and after and who made it, the same value too.
    function test_adminWidensAndNarrows() public {
        vm.expectEmit(true, true, true, true, address(diamond));
        emit BasketLowestTierSet(3, 1, owner);
        _setLowest(1);
        assertEq(BasketFacet(address(diamond)).getBasketLowestTier(), 1);

        vm.expectEmit(true, true, true, true, address(diamond));
        emit BasketLowestTierSet(1, 2, owner);
        _setLowest(2);

        vm.expectEmit(true, true, true, true, address(diamond));
        emit BasketLowestTierSet(2, 2, owner);
        _setLowest(2);
        assertEq(BasketFacet(address(diamond)).getBasketLowestTier(), 2);
    }

    /// @notice The pauser narrows at once and may repeat the value, but may
    ///         not widen.
    function test_pauserNarrowsButNeverWidens() public {
        _setLowest(1);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit BasketLowestTierSet(1, 3, pauserOnly);
        vm.prank(pauserOnly);
        BasketFacet(address(diamond)).setBasketLowestTier(3);
        vm.prank(pauserOnly);
        BasketFacet(address(diamond)).setBasketLowestTier(3);

        vm.prank(pauserOnly);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAccessControl.AccessControlUnauthorizedAccount.selector, pauserOnly, LibAccessControl.ADMIN_ROLE
            )
        );
        BasketFacet(address(diamond)).setBasketLowestTier(2);
        assertEq(BasketFacet(address(diamond)).getBasketLowestTier(), 3);
    }

    /// @notice Anyone else is refused both ways, naming the role each way
    ///         needs.
    function test_strangerRefusedBothWays() public {
        _setLowest(2);
        vm.prank(STRANGER);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAccessControl.AccessControlUnauthorizedAccount.selector, STRANGER, LibAccessControl.ADMIN_ROLE
            )
        );
        BasketFacet(address(diamond)).setBasketLowestTier(1);
        vm.prank(STRANGER);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAccessControl.AccessControlUnauthorizedAccount.selector, STRANGER, LibAccessControl.PAUSER_ROLE
            )
        );
        BasketFacet(address(diamond)).setBasketLowestTier(3);
    }

    /// @notice 0 and anything above 3 are not tiers the setting may take.
    function test_outOfRangeRefusedByName() public {
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLowestTierOutOfRange.selector, uint8(0)));
        BasketFacet(address(diamond)).setBasketLowestTier(0);
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLowestTierOutOfRange.selector, uint8(4)));
        BasketFacet(address(diamond)).setBasketLowestTier(4);
        vm.stopPrank();
    }

    // ── The rule: posting ────────────────────────────────────────────────

    /// @notice A lender's basket offer naming one asset below the setting is
    ///         refused by name; at the setting it posts.
    function test_offerPostRefusesAnAssetBelow() public {
        _setLowest(2);
        _tier(legC, 1);
        LibVaipakam.BasketLeg[] memory named = _named();
        LibVaipakam.CreateOfferParams memory p = _params();
        vm.prank(lender);
        _expectBelow(legC, 1, 2);
        BasketOfferFacet(address(diamond)).createBasketOffer(p, named, type(uint64).max);

        _tier(legC, 2);
        uint256 offerId = _postLender();
        assertGt(offerId, 0);
    }

    /// @notice A basket slot naming one asset below the setting is refused by
    ///         name; at the setting it is set.
    function test_slotSetRefusesAnAssetBelow() public {
        _setLowest(2);
        _tier(legB, 1);
        LibVaipakam.BasketLeg[] memory legs = new LibVaipakam.BasketLeg[](2);
        legs[0] = LibVaipakam.BasketLeg(mockCollateralERC20, 0, 0, 6000, 0);
        legs[1] = LibVaipakam.BasketLeg(legB, 0, 0, 5000, 0);
        BasketSlotFacet.BasketSlotTerms memory t = BasketSlotFacet.BasketSlotTerms({
            maxExposure: 1_000 ether,
            minRateBps: 500,
            maxDurationDays: 30,
            minFillAmount: 100 ether,
            requiresKeeperAuth: false,
            lendUntil: 0,
            acceptsProRata: false
        });
        vm.prank(lender);
        _expectBelow(legB, 1, 2);
        BasketSlotFacet(address(diamond)).setBasketSlot(
            mockERC20, 2, t, legs, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );

        _tier(legB, 2);
        vm.prank(lender);
        BasketSlotFacet(address(diamond)).setBasketSlot(
            mockERC20, 2, t, legs, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
    }

    /// @notice An asset that has earned no tier is below every setting.
    function test_tierZeroRefusedUnderEverySetting() public {
        _tier(legC, 0);
        for (uint8 lowest = 1; lowest <= 3; ++lowest) {
            _setLowest(lowest);
            LibVaipakam.BasketLeg[] memory named = _named();
            LibVaipakam.CreateOfferParams memory p = _params();
            vm.prank(lender);
            if (lowest > 2) _expectBelow(mockCollateralERC20, 2, lowest);
            else _expectBelow(legC, 0, lowest);
            BasketOfferFacet(address(diamond)).createBasketOffer(p, named, type(uint64).max);
        }
    }

    // ── The rule: every fill ─────────────────────────────────────────────

    /// @notice A fill naming an asset below the setting is refused by name;
    ///         at the setting the same fill passes the opening checks.
    function test_acceptRefusesALegBelow() public {
        _setLowest(2);
        uint256 offerId = _postLender();
        _tier(legC, 1);
        _refused(offerId, _legs(mockCollateralERC20, legC), _below(legC, 1, 2));

        _tier(legC, 2);
        _fills(offerId, _legs(mockCollateralERC20, legC));
    }

    /// @notice A narrowing after posting is asked at the fill: the offer
    ///         posted under the wider setting no longer fills with the asset
    ///         now below it, and still fills with the borrower's other named
    ///         assets.
    function test_narrowingRefusesALaterFillOfAnEarlierOffer() public {
        _setLowest(1);
        _tier(legC, 1);
        uint256 offerId = _postLender();

        vm.prank(pauserOnly);
        BasketFacet(address(diamond)).setBasketLowestTier(2);

        _refused(offerId, _legs(mockCollateralERC20, legC), _below(legC, 1, 2));
        _fills(offerId, _legs(mockCollateralERC20, legB));
    }

    /// @notice The accept preview reports the refusal the accept raises.
    function test_previewReportsTheSameRefusal() public {
        _setLowest(2);
        uint256 offerId = _postLender();
        _tier(legC, 1);
        BasketLoanFacet.BasketAcceptPreview memory p =
            BasketLoanFacet(address(diamond)).previewBasketAccept(offerId, borrower, _legs(mockCollateralERC20, legC));
        assertEq(
            p.refusal, abi.encodeWithSelector(BasketFacet.BasketLegTierBelowLowest.selector, legC, uint8(1), uint8(2))
        );

        p = BasketLoanFacet(address(diamond)).previewBasketAccept(offerId, borrower, _legs(mockCollateralERC20, legB));
        assertEq(p.refusal.length, 0);
    }
}
