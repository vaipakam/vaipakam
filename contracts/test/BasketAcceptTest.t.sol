// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestAccessLevel} from "./helpers/LibTestAccessLevel.sol";
import {LibTestBasketLien} from "./helpers/LibTestBasketLien.sol";
import {LibVaultLienTypes as LT} from "../src/vault/LibVaultLienTypes.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketOfferFacet} from "../src/facets/BasketOfferFacet.sol";
import {MulticallFacet} from "../src/facets/MulticallFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {BasketAcceptFacet} from "../src/facets/BasketAcceptFacet.sol";
import {BasketLoanFacet} from "../src/facets/BasketLoanFacet.sol";
import {SignedOfferFacet} from "../src/facets/SignedOfferFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {LibRiskAccess} from "../src/libraries/LibRiskAccess.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibBasketAcceptTerms} from "../src/libraries/LibBasketAcceptTerms.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {VaultCommitments} from "../src/vault/VaultCommitments.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {LibVaultCommitmentTypes} from "../src/vault/LibVaultCommitmentTypes.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {CollateralLienFacet} from "../src/facets/CollateralLienFacet.sol";
import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {OutflowReason} from "../src/vault/VaultOutflowTypes.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice #4537 A3b — accepting a basket offer: the typed signed legs, the
///         route refusal by name, the opening through part A2's rule, and
///         the borrower's line bound per leg (#4475).
/// @dev #4537 part B — stands in for the close-out's split step: marks a
///      basket loan's lien split, as that step does.
contract BasketSplitMarkerHost {
    function markBasketSplitForTest(uint256 loanId) external {
        LibEncumbrance.markBasketLienSplit(loanId);
    }

    function releaseBasketForTest(uint256 loanId) external {
        LibEncumbrance.releaseBasketCollateralLien(loanId);
    }
}

contract BasketAcceptTest is SetupTest {
    address internal legB;
    address internal legC;

    function setUp() public {
        setupHelper();
        legB = address(new ERC20Mock("MockLegB", "MLB", 18));
        // A leg whose transfer can be made short (its fee is 0 until a test sets it).
        legC = address(new FeeOnTransferERC20Mock("MockLegC", "MLC", 18));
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

    /// @dev The term the offers of a test name.
    uint256 internal termDays = 30;

    function _params() internal view returns (LibVaipakam.CreateOfferParams memory p) {
        p.offerType = LibVaipakam.OfferType.Lender;
        p.lendingAsset = mockERC20;
        p.amount = 1_000 ether;
        p.amountMax = 1_000 ether;
        p.interestRateBps = 500;
        p.interestRateBpsMax = 500;
        p.durationDays = termDays;
        p.assetType = LibVaipakam.AssetType.ERC20;
        p.collateralAssetType = LibVaipakam.AssetType.ERC20;
        p.creatorRiskAndTermsConsent = true;
        p.prepayAsset = mockERC20;
        p.fillMode = LibVaipakam.FillMode.Partial;
        p.maxLiqDiscountBps = 0; // #4475: a basket states its bound per leg
    }

    /// @dev A lender's basket offer naming three assets, each with its cap.
    function _postLender() internal returns (uint256 offerId) {
        LibVaipakam.BasketLeg[] memory named = new LibVaipakam.BasketLeg[](3);
        named[0] = LibVaipakam.BasketLeg(mockCollateralERC20, 0, 0, 6000, 0);
        named[1] = LibVaipakam.BasketLeg(legB, 0, 0, 5000, 0);
        named[2] = LibVaipakam.BasketLeg(legC, 0, 0, 4000, 0);
        vm.prank(lender);
        offerId = BasketOfferFacet(address(diamond)).createBasketOffer(_params(), named, type(uint64).max);
    }

    /// @dev The borrower's side: two of the three named assets.
    function _twoLegs() internal view returns (LibBasketAcceptTerms.CollateralLeg[] memory legs) {
        legs = new LibBasketAcceptTerms.CollateralLeg[](2);
        legs[0] = LibBasketAcceptTerms.CollateralLeg(mockCollateralERC20, 1_500 ether, 0, 0);
        legs[1] = LibBasketAcceptTerms.CollateralLeg(legC, 1_300 ether, 0, 0);
    }

    function _basket(uint256 offerId, LibBasketAcceptTerms.CollateralLeg[] memory legs)
        internal
        returns (LibBasketAcceptTerms.BasketAcceptTerms memory b)
    {
        b.terms = LibAcceptTestSigner.buildTerms(address(diamond), borrower, offerId, true, 0);
        // #4475: a basket's bound is per leg; the single bound fields are 0.
        b.terms.maxLiqDiscountBps = 0;
        b.legs = legs;
    }

    function _sign(LibBasketAcceptTerms.BasketAcceptTerms memory b, uint256 pk) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(pk, LibBasketAcceptTerms.digestFor(b, LibAcceptTestSigner.vaultOf(address(diamond), b.terms.acceptor)));
        return abi.encodePacked(r, s, v);
    }

    // ── The path ─────────────────────────────────────────────────────────

    /// @notice A well-formed basket accept runs the whole accept, pulls the
    ///         borrower's signed legs into its vault, passes part A2's
    ///         opening rule and the stamps, and opens the basket's lien: one
    ///         row in the borrower's vault naming each leg with its amount
    ///         and opening cap (#4537 part B).
    function test_basketAcceptOpensTheLien() public {
        uint256 offerId = _postLender();
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, _twoLegs());
        bytes memory sig = _sign(b, borrowerPk);
        vm.prank(borrower);
        uint256 loanId = BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
        _assertLoanLien(loanId);
        // #4537 part B: the lien opened under the borrower's own basket
        // acceptance, checked and held by its vault, with the terms it signed.
        LT.Lien memory r = LibTestBasketLien.row(address(diamond), borrower, LT.COLLATERAL, loanId);
        assertEq(r.commitment, LibBasketAcceptTerms.commitmentHash(b), "the lien stands under the acceptance");
        assertEq(r.termsFrom, LT.TERMS_SIGNED, "with the loan terms the borrower signed");
        assertEq(r.principalOwed, b.terms.amount);
    }

    /// @notice A smart account authorizes its basket acceptance in its own
    ///         vault in the same transaction and accepts with no signature.
    function test_basketAcceptProvenByTheVaultCallWithNoSignature() public {
        uint256 offerId = _postLender();
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, _twoLegs());
        uint256 loanId = this.authorizeThenAccept(offerId, b);
        assertEq(
            LibTestBasketLien.row(address(diamond), borrower, LT.COLLATERAL, loanId).commitment,
            LibBasketAcceptTerms.commitmentHash(b)
        );
    }

    /// @dev One top-level call, so the vault's authorization lives through it.
    function authorizeThenAccept(uint256 offerId, LibBasketAcceptTerms.BasketAcceptTerms memory b)
        external
        returns (uint256)
    {
        address vault = LibAcceptTestSigner.vaultOf(address(diamond), borrower);
        vm.prank(borrower);
        VaultCommitments(vault).authorize(LibBasketAcceptTerms.commitmentHash(b));
        vm.prank(borrower);
        return BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, "");
    }

    /// @notice A lender accepts a borrower's posted basket offer directly: the
    ///         offer's lien on the legs becomes the loan's, for the same
    ///         amounts, and nothing is returned, since a basket offer has no
    ///         collateral range.
    function test_borrowersBasketOfferAcceptedDirectly() public {
        LibVaipakam.CreateOfferParams memory p = _params();
        p.offerType = LibVaipakam.OfferType.Borrower;
        p.fillMode = LibVaipakam.FillMode.Aon;
        LibVaipakam.BasketLeg[] memory posted = new LibVaipakam.BasketLeg[](2);
        posted[0] = LibVaipakam.BasketLeg(mockCollateralERC20, 1_500 ether, 0, 0, 0);
        posted[1] = LibVaipakam.BasketLeg(legC, 1_300 ether, 0, 0, 0);
        vm.prank(borrower);
        uint256 offerId = BasketOfferFacet(address(diamond)).createBasketOffer(p, posted, type(uint64).max);

        LibBasketAcceptTerms.BasketAcceptTerms memory b;
        b.terms = LibAcceptTestSigner.buildTerms(address(diamond), lender, offerId, true, 0);
        b.terms.maxLiqDiscountBps = 0;
        b.legs = _twoLegs();
        bytes memory sig = _sign(b, lenderPk);
        address vault = LibAcceptTestSigner.vaultOf(address(diamond), borrower);
        uint256 heldA = IERC20(mockCollateralERC20).balanceOf(vault);
        uint256 heldC = IERC20(legC).balanceOf(vault);
        vm.prank(lender);
        uint256 loanId = BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);

        _assertLoanLien(loanId);
        assertEq(LibTestBasketLien.offerLegs(address(diamond), borrower, offerId).length, 0, "the offer's lien ended");
        assertEq(IERC20(mockCollateralERC20).balanceOf(vault), heldA, "the first leg never moved");
        assertEq(IERC20(legC).balanceOf(vault), heldC, "nor the second");
    }

    // ── Risk access per leg (Codex #4563) ────────────────────────────────

    function _mockTier(address asset, uint8 tier) internal {
        LibTestAccessLevel.mockForTier(address(diamond), asset, tier);
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, asset), abi.encode(tier)
        );
    }

    /// @notice With the risk-access gate on, each party's access is asked for
    ///         the lending asset with EVERY leg the basket opens, before the
    ///         basket's lien: a leg on a pair the offer's holder may not
    ///         enter refuses by the gate's own error, naming that party.
    function test_riskAccessAskedPerLegBeforeTheLien() public {
        _mockTier(mockERC20, 3);
        _mockTier(mockCollateralERC20, 3);
        // The second leg's pair needs more than the default access. A tier 0
        // asset is refused earlier, by the lowest tier allowed (VLT-179).
        _mockTier(legC, 1);
        uint256 offerId = _postLender();
        vm.prank(owner);
        ConfigFacet(address(diamond)).setRiskAccessGateEnabled(true);
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, _twoLegs());
        bytes memory sig = _sign(b, borrowerPk);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibRiskAccess.RiskTierTooLow.selector,
                lender,
                uint8(LibVaipakam.RiskAccessLevel.BroadLiquid),
                uint8(LibVaipakam.RiskAccessLevel.BlueChipOnly)
            )
        );
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }

    /// @notice The same basket with every leg's pair at the top tier passes
    ///         the gate for both parties and reaches the lien.
    function test_riskAccessPassesWhenEveryLegAdmitted() public {
        _mockTier(mockERC20, 3);
        _mockTier(mockCollateralERC20, 3);
        _mockTier(legC, 3);
        uint256 offerId = _postLender();
        vm.prank(owner);
        ConfigFacet(address(diamond)).setRiskAccessGateEnabled(true);
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, _twoLegs());
        bytes memory sig = _sign(b, borrowerPk);
        vm.prank(borrower);
        uint256 loanId = BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
        _assertLoanLien(loanId);
    }

    function _assertLoanLien(uint256 loanId) internal {
        LT.Leg[] memory l = LibTestBasketLien.loanLegs(address(diamond), borrower, loanId);
        assertEq(l.length, 2, "one lien names both legs");
        assertEq(l[0].asset, mockCollateralERC20);
        assertEq(l[0].amount, 1_500 ether);
        assertEq(l[1].asset, legC);
        assertEq(l[1].amount, 1_300 ether);
        assertGt(l[0].ltvBps, 0, "each leg carries its opening cap");
    }

    // ── #4537 part B: the basket's legs follow the borrower position ──────

    event BasketLegMoved(
        uint256 indexed loanId,
        uint256 legIndex,
        address asset,
        address indexed from,
        address indexed to,
        uint256 asked,
        uint256 arrived,
        uint8 reason
    );

    function _openBasketLoan() internal returns (uint256 loanId) {
        uint256 offerId = _postLender();
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, _twoLegs());
        bytes memory sig = _sign(b, borrowerPk);
        vm.prank(borrower);
        loanId = BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }

    /// @notice Two basket loans opened in one transaction join one borrowing,
    ///         kept under the lending asset alone.
    function test_basketLoansOpenedTogether_joinOneBorrowing() public {
        MulticallFacet.Call[] memory calls = new MulticallFacet.Call[](3);
        for (uint256 i; i < 2; ++i) {
            uint256 offerId = _postLender();
            LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, _twoLegs());
            b.terms.nonce += i;
            calls[i] = MulticallFacet.Call(
                abi.encodeCall(BasketAcceptFacet.acceptBasketOffer, (offerId, b, _sign(b, borrowerPk))), false
            );
        }
        calls[2] = MulticallFacet.Call(abi.encodeCall(BorrowingFacet.groupOpenedLoans, (borrower)), false);
        vm.prank(borrower);
        MulticallFacet.Result[] memory r = MulticallFacet(address(diamond)).multicall(calls);
        BorrowingFacet.BorrowingView memory v =
            BorrowingFacet(address(diamond)).getBorrowing(abi.decode(r[2].returnData, (uint256)));
        assertEq(v.countedLoans.length, 2);
        assertEq(v.collateralAsset, address(0));
        assertEq(v.lendingAsset, mockERC20);
    }

    /// @notice A moved borrower position takes both legs, under their lien,
    ///         to the holder's vault: the lien moves first, each leg moves
    ///         through the consolidation class with one event naming what was
    ///         asked and what arrived, and a leg that arrives short lowers its
    ///         lien and the loan's leg record to what the holder's vault holds.
    function test_consolidationMovesEveryLegUnderTheLien_shortLegLowered() public {
        uint256 loanId = _openBasketLoan();
        address holder = makeAddr("basketHolder");
        address fromVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower);
        // The second leg loses 10% leaving the borrower's vault.
        FeeOnTransferERC20Mock(legC).setChargedSender(fromVault);
        FeeOnTransferERC20Mock(legC).setFeeBps(1_000);
        LibTestPositionNFT.mockHolder(address(diamond), LoanFacet(address(diamond)).getLoanDetails(loanId).borrowerTokenId, holder);

        vm.expectEmit(true, true, true, true, address(diamond));
        emit BasketLegMoved(loanId, 0, mockCollateralERC20, borrower, holder, 1_500 ether, 1_500 ether, OutflowReason.CONSOLIDATION);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit BasketLegMoved(loanId, 1, legC, borrower, holder, 1_300 ether, 1_170 ether, OutflowReason.CONSOLIDATION);
        vm.prank(holder);
        ConsolidationFacet(address(diamond)).consolidateCollateralToHolder(loanId);

        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).borrower, holder, "re-anchored");
        assertEq(LibTestBasketLien.loanLegs(address(diamond), borrower, loanId).length, 0, "no lien left behind");
        LT.Leg[] memory l = LibTestBasketLien.loanLegs(address(diamond), holder, loanId);
        assertEq(l.length, 2, "one lien on the holder's vault");
        assertEq(l[0].amount, 1_500 ether);
        assertEq(l[1].amount, 1_170 ether, "the short leg's lien is what arrived");
        (, LibVaipakam.BasketLeg[] memory rec) = BasketFacet(address(diamond)).getLoanCollateral(loanId);
        assertEq(rec[0].amount, 1_500 ether);
        assertEq(rec[1].amount, 1_170 ether, "the leg record is what arrived");
        address toVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(holder);
        assertEq(IERC20(mockCollateralERC20).balanceOf(toVault), 1_500 ether);
        assertEq(IERC20(legC).balanceOf(toVault), 1_170 ether);
    }

    /// @notice Naming the stored borrower moves nothing: the lien stays.
    function test_consolidateBasketLegsToTheStoredBorrowerIsANoOp() public {
        uint256 loanId = _openBasketLoan();
        address fromVault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower);
        uint256 before = IERC20(legC).balanceOf(fromVault);
        vm.recordLogs();
        vm.prank(address(diamond));
        CollateralLienFacet(address(diamond)).consolidateBasketLegs(loanId, borrower);
        assertEq(vm.getRecordedLogs().length, 0, "nothing emitted");
        assertEq(IERC20(legC).balanceOf(fromVault), before, "nothing moved");
        assertEq(LibTestBasketLien.loanLegs(address(diamond), borrower, loanId).length, 2, "the lien stays");
    }

    /// @notice A loan that is not a basket is refused by name; the host is
    ///         Diamond-only.
    function test_consolidateBasketLegsRefusesANonBasketLoan() public {
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(CollateralLienFacet.NotABasketLoan.selector, uint256(999)));
        CollateralLienFacet(address(diamond)).consolidateBasketLegs(999, borrower);
        vm.expectRevert(CollateralLienFacet.OnlyDiamondInternal.selector);
        CollateralLienFacet(address(diamond)).consolidateBasketLegs(999, borrower);
    }

    /// @notice A leg drawn off its lien for a sale no route took goes back
    ///         under it, only as far as the borrower's vault holds it free.
    function test_incrementBasketLegLienPutsALegBack() public {
        uint256 loanId = _openBasketLoan();
        vm.startPrank(address(diamond));
        CollateralLienFacet(address(diamond)).decrementBasketLegLien(loanId, 1, 100 ether);
        assertEq(LibTestBasketLien.loanLegs(address(diamond), borrower, loanId)[1].amount, 1_200 ether);
        CollateralLienFacet(address(diamond)).incrementBasketLegLien(loanId, 1, 100 ether);
        vm.stopPrank();
        assertEq(LibTestBasketLien.loanLegs(address(diamond), borrower, loanId)[1].amount, 1_300 ether, "back under");

        address vault = LibAcceptTestSigner.vaultOf(address(diamond), borrower);
        (uint256 tracked, uint256 liened, uint256 held) = abi.decode(
            VaipakamVaultImplementation(payable(vault)).ledger(abi.encodeCall(VaultLedger.figures, (legC, uint256(0)))),
            (uint256, uint256, uint256)
        );
        uint256 free = tracked - liened - held;
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(LibEncumbrance.BasketLegNotFree.selector, loanId, uint256(1), free, free + 1)
        );
        CollateralLienFacet(address(diamond)).incrementBasketLegLien(loanId, 1, free + 1);

        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(LibEncumbrance.BasketLegNotLiened.selector, loanId, uint256(3)));
        CollateralLienFacet(address(diamond)).incrementBasketLegLien(loanId, 3, 1);
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(CollateralLienFacet.NotABasketLoan.selector, uint256(999)));
        CollateralLienFacet(address(diamond)).incrementBasketLegLien(999, 0, 1);
        vm.expectRevert(CollateralLienFacet.OnlyDiamondInternal.selector);
        CollateralLienFacet(address(diamond)).incrementBasketLegLien(loanId, 1, 1);
    }

    function _markSplit(uint256 loanId) internal {
        _cutMarkerHost();
        BasketSplitMarkerHost(address(diamond)).markBasketSplitForTest(loanId);
    }

    function _cutMarkerHost() internal {
        BasketSplitMarkerHost host = new BasketSplitMarkerHost();
        bytes4[] memory sel = new bytes4[](2);
        sel[0] = BasketSplitMarkerHost.markBasketSplitForTest.selector;
        sel[1] = BasketSplitMarkerHost.releaseBasketForTest.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(host), action: IDiamondCut.FacetCutAction.Add, functionSelectors: sel
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    /// @notice A split basket lien (design ruling (a)): the legs hold the
    ///         lender's waiting slices; only the claim's hand-over lowers
    ///         them, never past the record; every other step refuses.
    function test_splitBasketLienAllowsOnlyTheClaimHandOver() public {
        uint256 loanId = _openBasketLoan();
        _markSplit(loanId);
        (address user,, bool split, uint256[3] memory amounts) =
            CollateralLienFacet(address(diamond)).getBasketLien(loanId);
        assertEq(user, borrower);
        assertTrue(split, "the view states the split");
        assertEq(amounts[1], 1_300 ether);

        vm.startPrank(address(diamond));
        CollateralLienFacet(address(diamond)).decrementBasketLegLien(loanId, 1, 300 ether);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibEncumbrance.BasketLienUnderflow.selector, loanId, uint256(1), 1_000 ether + 1, 1_000 ether
            )
        );
        CollateralLienFacet(address(diamond)).decrementBasketLegLien(loanId, 1, 1_000 ether + 1);
        vm.expectRevert(abi.encodeWithSelector(LibEncumbrance.BasketLienSplit.selector, loanId));
        CollateralLienFacet(address(diamond)).incrementBasketLegLien(loanId, 1, 1);
        vm.expectRevert(abi.encodeWithSelector(LibEncumbrance.BasketLienSplit.selector, loanId));
        CollateralLienFacet(address(diamond)).consolidateBasketLegs(loanId, makeAddr("holder"));
        vm.stopPrank();
        vm.expectRevert(abi.encodeWithSelector(LibEncumbrance.BasketLienSplit.selector, loanId));
        BasketSplitMarkerHost(address(diamond)).markBasketSplitForTest(loanId);
        vm.expectRevert(abi.encodeWithSelector(LibEncumbrance.BasketLienEnded.selector, uint256(999)));
        BasketSplitMarkerHost(address(diamond)).markBasketSplitForTest(999);

        // The lien ends only once every slice has been handed over.
        vm.expectRevert(abi.encodeWithSelector(LibEncumbrance.BasketLienSplit.selector, loanId));
        BasketSplitMarkerHost(address(diamond)).releaseBasketForTest(loanId);
        vm.startPrank(address(diamond));
        CollateralLienFacet(address(diamond)).decrementBasketLegLien(loanId, 0, 1_500 ether);
        CollateralLienFacet(address(diamond)).decrementBasketLegLien(loanId, 1, 1_000 ether);
        vm.stopPrank();
        BasketSplitMarkerHost(address(diamond)).releaseBasketForTest(loanId);
        (, bool released,,) = CollateralLienFacet(address(diamond)).getBasketLien(loanId);
        assertTrue(released, "the emptied split lien has ended");
    }

    /// @notice The leg read the gate asks is Diamond-only.
    function test_basketLegAssetsIsDiamondOnly() public {
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        BasketLoanFacet(address(diamond)).basketLegAssets(1);
    }

    // ── Route refusal ────────────────────────────────────────────────────

    /// @notice The single accept refuses a basket offer by name.
    function test_singleAcceptRefusesBasketOffer() public {
        uint256 offerId = _postLender();
        LibAcceptTerms.AcceptTerms memory t =
            LibAcceptTestSigner.buildTerms(address(diamond), borrower, offerId, true, 0);
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.BasketOfferNeedsBasketAccept.selector, offerId));
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);
    }

    // ── The signed legs ──────────────────────────────────────────────────

    /// @notice A leg the lender did not name is refused before anything is
    ///         pulled.
    function test_unnamedLegRefused() public {
        uint256 offerId = _postLender();
        address stranger = address(new ERC20Mock("Stranger", "STR", 18));
        LibBasketAcceptTerms.CollateralLeg[] memory legs = _twoLegs();
        legs[1].asset = stranger;
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, legs);
        bytes memory sig = _sign(b, borrowerPk);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(BasketLoanFacet.BasketLegNotOffered.selector, stranger));
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }

    /// @notice A borrower may not set a cap on a lender's offer: the caps
    ///         are the lender's, on its offer.
    function test_borrowerCapOnLenderOfferRefused() public {
        uint256 offerId = _postLender();
        LibBasketAcceptTerms.CollateralLeg[] memory legs = _twoLegs();
        legs[0].capBps = 9000;
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, legs);
        bytes memory sig = _sign(b, borrowerPk);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(BasketLoanFacet.BasketLegNotOffered.selector, mockCollateralERC20));
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }

    /// @notice #4475: the borrower's line bound per leg is checked against
    ///         the line the leg is stamped with; one leg's line below its
    ///         bound refuses the whole opening, naming the leg's asset.
    function test_legLineBelowBorrowerBoundRefused() public {
        uint256 offerId = _postLender();
        LibBasketAcceptTerms.CollateralLeg[] memory legs = _twoLegs();
        legs[1].minLineBps = 10_000;
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, legs);
        bytes memory sig = _sign(b, borrowerPk);
        vm.prank(borrower);
        vm.expectPartialRevert(BasketFacet.BasketLegLineBelowBound.selector);
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }

    /// @notice #4475: a basket acceptance's single bound fields are zero;
    ///         the borrower's bound is per leg.
    function test_singleBoundOnBasketAcceptRefused() public {
        uint256 offerId = _postLender();
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, _twoLegs());
        b.terms.minLiquidationLtvBps = 7000;
        bytes memory sig = _sign(b, borrowerPk);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.OfferTermsMismatch.selector, uint8(5)));
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }

    /// @notice The legs signed are a basket: two or three, each with an
    ///         asset and an amount, none twice, none the lending asset.
    function test_legsSignedAreABasket() public {
        uint256 offerId = _postLender();
        LibBasketAcceptTerms.CollateralLeg[] memory legs = _twoLegs();
        legs[1].amount = 0;
        _expectShapeRefused(offerId, legs);
        legs = _twoLegs();
        legs[0].asset = address(0);
        _expectShapeRefused(offerId, legs);
        legs = _twoLegs();
        legs[1].asset = legs[0].asset;
        _expectShapeRefused(offerId, legs);
        legs = new LibBasketAcceptTerms.CollateralLeg[](1);
        legs[0] = _twoLegs()[0];
        _expectShapeRefused(offerId, legs);
        _expectShapeRefused(offerId, new LibBasketAcceptTerms.CollateralLeg[](0));
    }

    function _expectShapeRefused(uint256 offerId, LibBasketAcceptTerms.CollateralLeg[] memory legs) private {
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, legs);
        bytes memory sig = _sign(b, borrowerPk);
        vm.prank(borrower);
        vm.expectRevert(LibLoanCollateral.BasketLegsInvalid.selector);
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }

    /// @notice The legs are signed: legs changed after signing fail the
    ///         acceptor's vault's check of the commitment.
    function test_legsChangedAfterSigningRefused() public {
        uint256 offerId = _postLender();
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, _twoLegs());
        bytes memory sig = _sign(b, borrowerPk);
        b.legs[0].amount = 1 ether;
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultCommitments.CommitmentNotProven.selector, LibBasketAcceptTerms.commitmentHash(b), uint8(1)
            )
        );
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }

    /// @notice A single acceptance's signature over the same terms is not a
    ///         basket acceptance.
    function test_singleSignatureIsNotABasketAcceptance() public {
        uint256 offerId = _postLender();
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, _twoLegs());
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), b.terms, borrowerPk);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultCommitments.CommitmentNotProven.selector, LibBasketAcceptTerms.commitmentHash(b), uint8(1)
            )
        );
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }

    /// @notice The basket acceptance's single-collateral fields name none.
    function test_singleCollateralFieldRefused() public {
        uint256 offerId = _postLender();
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, _twoLegs());
        b.terms.collateralAmount = 1;
        bytes memory sig = _sign(b, borrowerPk);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.OfferTermsMismatch.selector, uint8(5)));
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }

    /// @notice The basket and single acceptances share one nonce space: a
    ///         nonce marked spent in the single acceptance's ledger refuses
    ///         the basket acceptance.
    function test_nonceSharedWithSingleAcceptance() public {
        uint256 offerId = _postLender();
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, _twoLegs());
        // One ledger for single and basket acceptances: voiding is its one
        // direct write.
        vm.prank(borrower);
        SignedOfferFacet(address(diamond)).voidAcceptNonce(b.terms.nonce);
        bytes memory sig = _sign(b, borrowerPk);
        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.AcceptNonceUsed.selector);
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }

    /// @notice Only the signer may use its acceptance.
    function test_otherCallerRefused() public {
        uint256 offerId = _postLender();
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, _twoLegs());
        bytes memory sig = _sign(b, borrowerPk);
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.AcceptorMismatch.selector);
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }

    /// @dev Accept a posted basket offer as `who` with the list flagging
    ///      `who`, expecting the refusal that names it.
    function _listedBasketAcceptRefused(address who, uint256 pk) internal {
        uint256 offerId = _postLender();
        LibBasketAcceptTerms.BasketAcceptTerms memory b;
        b.terms = LibAcceptTestSigner.buildTerms(address(diamond), who, offerId, true, 0);
        b.terms.maxLiqDiscountBps = 0;
        b.legs = _twoLegs();
        bytes memory sig = _sign(b, pk);
        MockSanctionsList list = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        list.setFlagged(who, true);
        vm.expectRevert(abi.encodeWithSelector(ProfileFacet.SanctionedAddress.selector, who));
        vm.prank(who);
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }

    /// @notice A listed acceptor that has a vault is refused by name.
    function test_listedAcceptorWithAVault_refusedByName() public {
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        _listedBasketAcceptRefused(borrower, borrowerPk);
    }

    /// @notice A listed acceptor with no vault gets the same refusal, and no
    ///         vault is created for it.
    function test_listedAcceptorWithoutAVault_refusedByName() public {
        (address fresh, uint256 pk) = makeAddrAndKey("listed-basket-acceptor-no-vault");
        assertEq(VaultFactoryFacet(address(diamond)).getUserVaultAddress(fresh), address(0), "the case needs no vault");
        _listedBasketAcceptRefused(fresh, pk);
        assertEq(VaultFactoryFacet(address(diamond)).getUserVaultAddress(fresh), address(0), "no vault for a listed wallet");
    }

    /// @notice The basket switch is asked at fill, not only at posting.
    function test_switchAskedAtFill() public {
        uint256 offerId = _postLender();
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(false);
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, _twoLegs());
        bytes memory sig = _sign(b, borrowerPk);
        vm.prank(borrower);
        vm.expectRevert(BasketFacet.BasketsDisabled.selector);
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }

    /// @notice The opening host is Diamond-only.
    function test_hostsAreDiamondOnly() public {
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        BasketLoanFacet(address(diamond)).openBasketCollateral(1, 1);
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        BasketLoanFacet(address(diamond)).takeBasketCollateralIn(1, borrower);
    }

    // ── The accept preview (one read: per-leg access + opening verdict) ──

    function _preview(uint256 offerId, LibBasketAcceptTerms.CollateralLeg[] memory legs)
        internal
        view
        returns (BasketLoanFacet.BasketAcceptPreview memory)
    {
        return BasketLoanFacet(address(diamond)).previewBasketAccept(offerId, borrower, legs);
    }

    /// @notice With the gate off, every leg reads clear and the preview
    ///         returns the opening verdict the accept would meet.
    function test_previewClearWithVerdict() public {
        uint256 offerId = _postLender();
        BasketLoanFacet.BasketAcceptPreview memory p = _preview(offerId, _twoLegs());
        assertEq(p.assets.length, 2);
        assertEq(p.assets[0], mockCollateralERC20);
        assertEq(p.assets[1], legC);
        assertEq(p.holderBlock[0] + p.holderBlock[1] + p.acceptorBlock[0] + p.acceptorBlock[1], 0);
        assertEq(p.refusal.length, 0);
        assertGt(p.healthFactor, 0);
        assertGt(p.powerValue, 0);
    }

    /// @notice The leg on a pair a party may not enter shows in the preview,
    ///         per party, with the code the accept's gate refuses on
    ///         ({test_riskAccessAskedPerLegBeforeTheLien}).
    function test_previewNamesTheBlockedLeg() public {
        _mockTier(mockERC20, 3);
        _mockTier(mockCollateralERC20, 3);
        _mockTier(legC, 1);
        uint256 offerId = _postLender();
        vm.prank(owner);
        ConfigFacet(address(diamond)).setRiskAccessGateEnabled(true);
        BasketLoanFacet.BasketAcceptPreview memory p = _preview(offerId, _twoLegs());
        assertEq(p.holderBlock[0], 0);
        assertEq(p.acceptorBlock[0], 0);
        assertEq(p.holderBlock[1], 1);
        assertEq(p.acceptorBlock[1], 1);
    }

    /// @notice An admission refusal comes back as the refusal, not a revert.
    function test_previewReturnsAdmissionRefusal() public {
        uint256 offerId = _postLender();
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(false);
        BasketLoanFacet.BasketAcceptPreview memory p = _preview(offerId, _twoLegs());
        assertEq(p.refusal, abi.encodeWithSelector(BasketFacet.BasketsDisabled.selector));
        assertEq(p.healthFactor, 0);
    }

    /// @notice A leg bound above the leg's line, which the opening refuses
    ///         at the stamp ({test_legLineBelowBorrowerBoundRefused}), comes
    ///         back as that refusal; the verdict's figures are kept.
    function test_previewNamesTheLineBound() public {
        uint256 offerId = _postLender();
        LibBasketAcceptTerms.CollateralLeg[] memory legs = _twoLegs();
        legs[1].minLineBps = 10_000;
        BasketLoanFacet.BasketAcceptPreview memory p = _preview(offerId, legs);
        assertEq(bytes4(p.refusal), BasketFacet.BasketLegLineBelowBound.selector);
        (address asset,, uint256 bound) = abi.decode(_args(p.refusal), (address, uint256, uint256));
        assertEq(asset, legC);
        assertEq(bound, 10_000);
        assertGt(p.healthFactor, 0);
    }

    /// @notice A cadence the opening refuses is named by the preview with the
    ///         opening's own error, and clears when the opening would: an
    ///         offer posted for two years without instalments while periodic
    ///         interest was off, accepted after it was switched on.
    function test_previewNamesTheCadenceRefusal() public {
        vm.prank(owner);
        ConfigFacet(address(diamond)).setMaxOfferDurationDays(2 * 365);
        termDays = 2 * 365;
        uint256 offerId = _postLender();
        assertEq(_preview(offerId, _twoLegs()).refusal.length, 0, "admitted while the switch is off");
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, _twoLegs());
        bytes memory sig = _sign(b, borrowerPk);
        vm.prank(owner);
        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(true);
        BasketLoanFacet.BasketAcceptPreview memory p = _preview(offerId, _twoLegs());
        assertEq(bytes4(p.refusal), IVaipakamErrors.CadenceNotAllowed.selector, "the opening's own error");
        assertGt(p.healthFactor, 0, "the verdict's figures are kept");
        vm.prank(borrower);
        vm.expectRevert(p.refusal);
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }

    function _args(bytes memory r) internal pure returns (bytes memory a) {
        a = new bytes(r.length - 4);
        for (uint256 i; i < a.length; ++i) a[i] = r[i + 4];
    }

    /// @notice A leg the offer does not allow refuses by the accept's own
    ///         error; an offer that is not a basket refuses by name.
    function test_previewRefusesWhatTheAcceptRefuses() public {
        uint256 offerId = _postLender();
        LibBasketAcceptTerms.CollateralLeg[] memory legs = _twoLegs();
        legs[1].asset = mockERC20;
        vm.expectRevert(abi.encodeWithSelector(BasketLoanFacet.BasketLegNotOffered.selector, mockERC20));
        _preview(offerId, legs);
        vm.expectRevert(abi.encodeWithSelector(BasketLoanFacet.NotABasketOffer.selector, uint256(999)));
        _preview(999, _twoLegs());
    }

    /// @notice The lent asset is no longer liquid, as the lender's offer
    ///         recorded it: the basket rule on the lent asset refuses the accept
    ///         and its preview alike.
    function test_lentAssetNoLongerLiquid_refused() public {
        uint256 offerId = _postLender();
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _basket(offerId, _twoLegs());
        bytes memory sig = _sign(b, borrowerPk);
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        bytes memory refusal = abi.encodeWithSelector(BasketFacet.BasketLendingAssetNotLiquid.selector, mockERC20);
        assertEq(_preview(offerId, _twoLegs()).refusal, refusal, "the preview returns it");
        vm.prank(borrower);
        vm.expectRevert(refusal);
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(offerId, b, sig);
    }
}
