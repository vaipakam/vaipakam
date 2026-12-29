// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestBasketLien} from "./helpers/LibTestBasketLien.sol";
import {LibVaultLienTypes as LT} from "../src/vault/LibVaultLienTypes.sol";
import {LibOfferPriceGuard} from "../src/libraries/LibOfferPriceGuard.sol";
import {LibSettingsVersion} from "../src/libraries/LibSettingsVersion.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketLoanFacet} from "../src/facets/BasketLoanFacet.sol";
import {BasketSignedOfferFacet} from "../src/facets/BasketSignedOfferFacet.sol";
import {OfferMaterializeFacet} from "../src/facets/OfferMaterializeFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {RiskAccessFacet} from "../src/facets/RiskAccessFacet.sol";
import {SignedOfferFacet} from "../src/facets/SignedOfferFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibBasketAcceptTerms} from "../src/libraries/LibBasketAcceptTerms.sol";
import {LibBasketSignedOffer} from "../src/libraries/LibBasketSignedOffer.sol";
import {LibSignedOffer} from "../src/libraries/LibSignedOffer.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";

/// @notice #4537 A3c — a lender's signed basket offer: its own EIP-712 type
///         (the signed offer plus a typed `CollateralLeg[]`), filled whole by
///         a borrower's basket acceptance, and the refusals by name. The path
///         ends at the basket's opening limit (part A2's seam, a refusing
///         stub until A2 lands).
contract BasketSignedOfferTest is SetupTest {
    address internal signer;
    uint256 internal signerPk;
    address internal legB;
    address internal legC;

    uint256 internal constant PRINCIPAL = 1_000 ether;

    function setUp() public {
        setupHelper();
        (signer, signerPk) = makeAddrAndKey("basketSigner");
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
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(true);
        admitBasketTiers();
        _fundActorVault(signer, mockERC20, PRINCIPAL);
    }

    function _priced(address asset) internal {
        mockOracleLiquidity(asset, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(asset, 1e8, 8);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, asset),
            abi.encode(OracleFacet.PriceStatus.Priced, uint256(1e8), uint8(8))
        );
    }

    // ── The lender's order ───────────────────────────────────────────────

    /// @dev A lender's basket order: the single collateral fields name none.
    function _order(uint256 nonce) internal view returns (LibSignedOffer.SignedOffer memory o) {
        o.offerType = uint8(LibVaipakam.OfferType.Lender);
        o.lendingAsset = mockERC20;
        o.amount = PRINCIPAL;
        o.amountMax = PRINCIPAL;
        o.interestRateBps = 500;
        o.interestRateBpsMax = 500;
        o.durationDays = 30;
        o.assetType = uint8(LibVaipakam.AssetType.ERC20);
        o.collateralAssetType = uint8(LibVaipakam.AssetType.ERC20);
        o.prepayAsset = mockERC20;
        o.fillMode = uint8(LibVaipakam.FillMode.Partial);
        o.periodicInterestCadence = uint8(LibVaipakam.PeriodicInterestCadence.None);
        o.maxTreasuryFeeBps = type(uint16).max;
        o.maxLoanInitiationFeeBps = type(uint16).max;
        o.signer = signer;
        o.nonce = nonce;
    }

    /// @dev The three assets the lender names, each with its cap.
    function _named() internal view returns (LibBasketAcceptTerms.CollateralLeg[] memory legs) {
        legs = new LibBasketAcceptTerms.CollateralLeg[](3);
        legs[0] = LibBasketAcceptTerms.CollateralLeg(mockCollateralERC20, 0, 6000, 0);
        legs[1] = LibBasketAcceptTerms.CollateralLeg(legB, 0, 5000, 0);
        legs[2] = LibBasketAcceptTerms.CollateralLeg(legC, 0, 4000, 0);
    }

    function _domain() internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Vaipakam SignedOffer"),
                keccak256("1"),
                block.chainid,
                address(diamond)
            )
        );
    }

    function _orderHash(LibSignedOffer.SignedOffer memory o, LibBasketAcceptTerms.CollateralLeg[] memory legs)
        internal
        pure
        returns (bytes32)
    {
        return LibBasketSignedOffer.hashStruct(o, legs);
    }

    function _signOrder(LibSignedOffer.SignedOffer memory o, LibBasketAcceptTerms.CollateralLeg[] memory legs)
        internal
        view
        returns (bytes memory)
    {
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", _domain(), _orderHash(o, legs)));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, digest);
        return abi.encodePacked(r, s, v);
    }

    // ── The borrower's acceptance ────────────────────────────────────────

    /// @dev The borrower's side: two of the three named assets.
    function _twoLegs() internal view returns (LibBasketAcceptTerms.CollateralLeg[] memory legs) {
        legs = new LibBasketAcceptTerms.CollateralLeg[](2);
        legs[0] = LibBasketAcceptTerms.CollateralLeg(mockCollateralERC20, 1_500 ether, 0, 0);
        legs[1] = LibBasketAcceptTerms.CollateralLeg(legC, 1_300 ether, 0, 0);
    }

    /// @dev The basket acceptance of order `o`, keyed by the order hash.
    function _basket(
        LibSignedOffer.SignedOffer memory o,
        bytes32 orderHash,
        LibBasketAcceptTerms.CollateralLeg[] memory legs
    ) internal view returns (LibBasketAcceptTerms.BasketAcceptTerms memory b) {
        LibAcceptTerms.AcceptTerms memory t;
        t.acceptor = borrower;
        t.offerCreator = o.signer;
        t.offerKey = orderHash;
        t.offerType = o.offerType;
        t.lendingAsset = o.lendingAsset;
        t.amount = o.amountMax;
        t.interestRateBps = o.interestRateBps;
        t.durationDays = o.durationDays;
        t.assetType = o.assetType;
        t.prepayAsset = o.prepayAsset;
        t.periodicInterestCadence = o.periodicInterestCadence;
        t.riskAndTermsConsent = true;
        t.maxLiqDiscountBps = 0; // #4475: a basket's bound is per leg
        t.nonce = uint256(orderHash);
        t.deadline = block.timestamp + 1 hours;
        t.riskTermsHash = RiskAccessFacet(address(diamond)).getCurrentRiskTermsHash();
        b.terms = t;
        b.legs = legs;
    }

    function _signBasket(LibBasketAcceptTerms.BasketAcceptTerms memory b) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(
            borrowerPk, LibBasketAcceptTerms.digestFor(b, LibAcceptTestSigner.vaultOf(address(diamond), b.terms.acceptor))
        );
        return abi.encodePacked(r, s, v);
    }

    function _noAuth() internal pure returns (LibSignedOffer.FillAuth memory auth) {}

    /// @dev Fill `o` with `orderSig`, the borrower accepting `legs`; expects
    ///      `err`.
    function _expectFill(
        LibSignedOffer.SignedOffer memory o,
        LibBasketAcceptTerms.CollateralLeg[] memory named,
        bytes memory orderSig,
        LibBasketAcceptTerms.CollateralLeg[] memory legs,
        bytes memory err
    ) internal {
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(o, _orderHash(o, named), legs);
        bytes memory acceptSig = _signBasket(b);
        vm.prank(borrower);
        vm.expectRevert(err);
        BasketSignedOfferFacet(address(diamond)).acceptSignedBasketOffer(o, named, orderSig, b, acceptSig, _noAuth());
    }

    // ── The path ─────────────────────────────────────────────────────────

    /// @notice A well-formed signed basket order materializes from the
    ///         lender's vault, runs the whole basket accept, passes part A2's
    ///         opening rule and the stamps, and opens the basket's lien in
    ///         the borrower's vault (#4537 part B).
    function test_signedBasketFillOpensTheLien() public {
        LibSignedOffer.SignedOffer memory o = _order(1);
        LibBasketAcceptTerms.CollateralLeg[] memory named = _named();
        LibBasketAcceptTerms.CollateralLeg[] memory legs = _twoLegs();
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(o, _orderHash(o, named), legs);
        bytes memory orderSig = _signOrder(o, named);
        bytes memory acceptSig = _signBasket(b);
        vm.prank(borrower);
        uint256 loanId = BasketSignedOfferFacet(address(diamond)).acceptSignedBasketOffer(
            o, named, orderSig, b, acceptSig, _noAuth()
        );
        LT.Leg[] memory l = LibTestBasketLien.loanLegs(address(diamond), borrower, loanId);
        assertEq(l.length, legs.length, "one lien names every leg");
        for (uint256 i; i < legs.length; ++i) {
            assertEq(l[i].asset, legs[i].asset);
            assertEq(l[i].amount, legs[i].amount);
        }
    }

    /// @notice With baskets switched off, a signed basket order does not fill.
    function test_basketsOffRefusesTheSignedFill() public {
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(false);
        LibSignedOffer.SignedOffer memory o = _order(1);
        LibBasketAcceptTerms.CollateralLeg[] memory named = _named();
        _expectFill(
            o, named, _signOrder(o, named), _twoLegs(), abi.encodeWithSelector(BasketFacet.BasketsDisabled.selector)
        );
    }

    /// @notice #4475: the borrower's line bound per leg, signed in its
    ///         acceptance of the order, is checked at the stamps.
    function test_signedBasketFillHoldsTheBorrowersLineBound() public {
        LibSignedOffer.SignedOffer memory o = _order(1);
        LibBasketAcceptTerms.CollateralLeg[] memory named = _named();
        LibBasketAcceptTerms.CollateralLeg[] memory legs = _twoLegs();
        legs[0].minLineBps = 10_000;
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(o, _orderHash(o, named), legs);
        bytes memory orderSig = _signOrder(o, named);
        bytes memory acceptSig = _signBasket(b);
        vm.prank(borrower);
        vm.expectPartialRevert(BasketFacet.BasketLegLineBelowBound.selector);
        BasketSignedOfferFacet(address(diamond)).acceptSignedBasketOffer(o, named, orderSig, b, acceptSig, _noAuth());
    }

    /// @notice #4475: the lender's named legs carry no line bound.
    function test_lenderNamedLegWithLineBoundRefused() public {
        LibSignedOffer.SignedOffer memory o = _order(1);
        LibBasketAcceptTerms.CollateralLeg[] memory named = _named();
        named[1].minLineBps = 7000;
        _expectFill(
            o, named, _signOrder(o, named), _twoLegs(), abi.encodeWithSelector(BasketFacet.BasketLegTermsInvalid.selector, legB)
        );
    }

    /// @notice The basket order is its own type: its hash differs from the
    ///         single signed offer's over the same terms.
    function test_basketOrderHashIsNotTheSingleHash() public view {
        LibSignedOffer.SignedOffer memory o = _order(2);
        assertTrue(_orderHash(o, _named()) != LibSignedOffer.hashStruct(o));
    }

    // ── The order's signature ────────────────────────────────────────────

    /// @notice A single signed offer's signature over the same terms does not
    ///         fill a basket.
    function test_singleSignatureDoesNotFillABasket() public {
        LibSignedOffer.SignedOffer memory o = _order(3);
        bytes32 digest = SignedOfferFacet(address(diamond)).hashSignedOffer(o);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, digest);
        _expectFill(
            o,
            _named(),
            abi.encodePacked(r, s, v),
            _twoLegs(),
            abi.encodeWithSelector(LibSignedOffer.SignedOfferBadSignature.selector)
        );
    }

    /// @notice The named legs are signed: a cap raised after signing fails
    ///         the lender's signature.
    function test_namedLegsChangedAfterSigningRefused() public {
        LibSignedOffer.SignedOffer memory o = _order(4);
        LibBasketAcceptTerms.CollateralLeg[] memory named = _named();
        bytes memory sig = _signOrder(o, named);
        named[2].capBps = 9000;
        _expectFill(o, named, sig, _twoLegs(), abi.encodeWithSelector(LibSignedOffer.SignedOfferBadSignature.selector));
    }

    // ── The order's shape ────────────────────────────────────────────────

    /// @notice Only a lender's order is a signed basket order.
    function test_borrowerOrderRefused() public {
        LibSignedOffer.SignedOffer memory o = _order(5);
        o.offerType = uint8(LibVaipakam.OfferType.Borrower);
        LibBasketAcceptTerms.CollateralLeg[] memory named = _named();
        _expectFill(
            o,
            named,
            _signOrder(o, named),
            _twoLegs(),
            abi.encodeWithSelector(OfferMaterializeFacet.SignedOfferUnsupportedShape.selector)
        );
    }

    /// @notice The Full tariff opt-in is not admitted on a basket order.
    function test_creatorFullRefused() public {
        LibSignedOffer.SignedOffer memory o = _order(6);
        o.creatorFull = true;
        LibBasketAcceptTerms.CollateralLeg[] memory named = _named();
        _expectFill(
            o,
            named,
            _signOrder(o, named),
            _twoLegs(),
            abi.encodeWithSelector(OfferMaterializeFacet.SignedOfferUnsupportedShape.selector)
        );
    }

    // ── Cancel ───────────────────────────────────────────────────────────

    /// @notice A cancelled order no longer fills.
    function test_cancelledOrderRefused() public {
        LibSignedOffer.SignedOffer memory o = _order(7);
        LibBasketAcceptTerms.CollateralLeg[] memory named = _named();
        bytes32 orderHash = _orderHash(o, named);
        vm.prank(signer);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit SignedOfferFacet.SignedOfferCancelled(orderHash, signer);
        BasketSignedOfferFacet(address(diamond)).cancelSignedBasketOffer(o, named);
        assertTrue(SignedOfferFacet(address(diamond)).isSignedOfferEnded(orderHash), "the order is over");
        assertEq(SignedOfferFacet(address(diamond)).signedOfferFilledAmount(orderHash), 0, "nothing was lent");
        _expectFill(
            o,
            named,
            _signOrder(o, named),
            _twoLegs(),
            abi.encodeWithSelector(LibSignedOffer.SignedOfferConsumed.selector, orderHash)
        );
    }

    /// @notice Only the signer cancels its order.
    function test_cancelBySomeoneElseRefused() public {
        LibSignedOffer.SignedOffer memory o = _order(8);
        vm.prank(borrower);
        vm.expectRevert(SignedOfferFacet.NotSignedOfferSigner.selector);
        BasketSignedOfferFacet(address(diamond)).cancelSignedBasketOffer(o, _named());
    }

    // ── The borrower's acceptance ────────────────────────────────────────

    /// @notice The acceptance names the order hash: one keyed by the
    ///         materialized offer's id does not bind.
    function test_acceptanceKeyedOtherwiseRefused() public {
        LibSignedOffer.SignedOffer memory o = _order(9);
        LibBasketAcceptTerms.CollateralLeg[] memory named = _named();
        bytes memory orderSig = _signOrder(o, named);
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(o, keccak256(abi.encode(uint256(1))), _twoLegs());
        bytes memory acceptSig = _signBasket(b);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.OfferTermsMismatch.selector, uint8(1)));
        BasketSignedOfferFacet(address(diamond)).acceptSignedBasketOffer(o, named, orderSig, b, acceptSig, _noAuth());
    }

    /// @notice A leg the lender did not name is refused.
    function test_unnamedLegRefused() public {
        LibSignedOffer.SignedOffer memory o = _order(10);
        LibBasketAcceptTerms.CollateralLeg[] memory named = _named();
        address stranger = address(new ERC20Mock("Stranger", "STR", 18));
        LibBasketAcceptTerms.CollateralLeg[] memory legs = _twoLegs();
        legs[1].asset = stranger;
        _expectFill(
            o,
            named,
            _signOrder(o, named),
            legs,
            abi.encodeWithSelector(BasketLoanFacet.BasketLegNotOffered.selector, stranger)
        );
    }

    /// @notice A lender whose vault cannot cover the principal is refused by
    ///         name before anything is filled.
    function test_unfundedSignerRefused() public {
        LibSignedOffer.SignedOffer memory o = _order(11);
        o.amount = PRINCIPAL * 2;
        o.amountMax = PRINCIPAL * 2;
        LibBasketAcceptTerms.CollateralLeg[] memory named = _named();
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(o, _orderHash(o, named), _twoLegs());
        bytes memory acceptSig = _signBasket(b);
        bytes memory orderSig = _signOrder(o, named);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                OfferMaterializeFacet.SignedOfferInsufficientFreeBalance.selector, mockERC20, PRINCIPAL, PRINCIPAL * 2
            )
        );
        BasketSignedOfferFacet(address(diamond)).acceptSignedBasketOffer(o, named, orderSig, b, acceptSig, _noAuth());
    }

    /// @notice VLT-752: the order names the lender's settings version, like
    ///         any signed offer.
    function test_loosenedAfterSigningRefused() public {
        LibSignedOffer.SignedOffer memory o = _order(20);
        LibBasketAcceptTerms.CollateralLeg[] memory named = _named();
        uint8 level = RiskAccessFacet(address(diamond)).getVaultRiskTier(signer);
        vm.prank(signer);
        RiskAccessFacet(address(diamond)).setVaultRiskTier(level + 1);
        _expectFill(
            o,
            named,
            _signOrder(o, named),
            _twoLegs(),
            abi.encodeWithSelector(LibSettingsVersion.SettingsChanged.selector, signer, 0, 1)
        );
    }

    /// @notice A basket has no one price to measure from, so a signed
    ///         price-move limit is refused rather than ignored.
    function test_priceLimitOnABasketRefused() public {
        LibSignedOffer.SignedOffer memory o = _order(21);
        o.maxPriceMoveBps = 500;
        o.refCollateralPrice1e18 = 1e18;
        o.refPrincipalPrice1e18 = 1e18;
        LibBasketAcceptTerms.CollateralLeg[] memory named = _named();
        _expectFill(
            o,
            named,
            _signOrder(o, named),
            _twoLegs(),
            abi.encodeWithSelector(LibOfferPriceGuard.SignedPriceLimitMalformed.selector, 500, 1e18, 1e18)
        );
    }

    /// @notice The order states whether the lent asset is liquid, as any
    ///         signed offer does; a changed standing opens no loan.
    function test_lentAssetNoLongerAsSigned_refused() public {
        LibSignedOffer.SignedOffer memory o = _order(21);
        LibBasketAcceptTerms.CollateralLeg[] memory named = _named();
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        _expectFill(
            o,
            named,
            _signOrder(o, named),
            _twoLegs(),
            abi.encodeWithSelector(BasketFacet.BasketLendingAssetNotLiquid.selector, mockERC20)
        );
    }
}
