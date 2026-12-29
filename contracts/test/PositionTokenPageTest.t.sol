// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {PositionWorthFacet} from "../src/facets/PositionWorthFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaipakamNFTMetadataFacet} from "../src/facets/VaipakamNFTMetadataFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestDataUri} from "./helpers/LibTestDataUri.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";

/**
 * @title  PositionTokenPageTest
 * @notice What a position token's page (`tokenURI`) says about money: all that
 *         waits for the holder in its own token, no figure scaled by a guess,
 *         and no loan state where there is no loan. Every cell reads the
 *         decoded page, as a marketplace or a wallet does.
 */
contract PositionTokenPageTest is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant LENDER_TOKEN_ID = 7777;
    uint256 internal constant BORROWER_TOKEN_ID = 8888;
    uint256 internal constant PRINCIPAL = 500 ether;
    uint256 internal constant COLLATERAL = 1_000 ether;

    TestMutatorFacet internal m;
    address internal usdc;

    function setUp() public {
        setupHelper();
        m = TestMutatorFacet(address(diamond));
        usdc = address(new ERC20Mock("USD Coin", "USDC", 6));
        mockOracleLiquidity(usdc, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(usdc, 1e8, 8);
    }

    // -- Helpers ------------------------------------------------------------

    /// @dev The value the token's page states for `trait`.
    function _trait(uint256 tokenId, string memory trait) internal view returns (string memory) {
        string memory json = LibTestDataUri.decode(VaipakamNFTMetadataFacet(address(diamond)).tokenURI(tokenId));
        for (uint256 i;; ++i) {
            string memory row = string.concat(".attributes[", vm.toString(i), "]");
            if (!vm.keyExistsJson(json, row)) break;
            string memory name = vm.parseJsonString(json, string.concat(row, ".trait_type"));
            if (keccak256(bytes(name)) == keccak256(bytes(trait))) {
                return vm.parseJsonString(json, string.concat(row, ".value"));
            }
        }
        revert(string.concat("no trait ", trait));
    }

    function _summary(uint256 tokenId) internal view returns (PositionWorthFacet.NFTPositionSummary memory) {
        return PositionWorthFacet(address(diamond)).getNFTPositionSummary(tokenId);
    }

    /// @dev A loan in `status` with both position tokens live.
    function _loan(LibVaipakam.LoanStatus status) internal {
        vm.startPrank(address(diamond));
        VaipakamNFTFacet(address(diamond)).mintNFT(
            lender, LENDER_TOKEN_ID, 0, LOAN, true, LibVaipakam.LoanPositionStatus.LoanInitiated
        );
        VaipakamNFTFacet(address(diamond)).mintNFT(
            borrower, BORROWER_TOKEN_ID, 0, LOAN, false, LibVaipakam.LoanPositionStatus.LoanInitiated
        );
        vm.stopPrank();
        LibVaipakam.Loan memory l;
        l.id = LOAN;
        l.status = LibVaipakam.LoanStatus.Active;
        l.lender = lender;
        l.borrower = borrower;
        l.principalAsset = mockERC20;
        l.principal = PRINCIPAL;
        l.collateralAsset = mockCollateralERC20;
        l.collateralAmount = COLLATERAL;
        l.startTime = uint64(block.timestamp);
        l.durationDays = 30;
        l.lenderTokenId = LENDER_TOKEN_ID;
        l.borrowerTokenId = BORROWER_TOKEN_ID;
        l.liquidationLtvBpsAtInit = 8_500;
        l.principalLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        m.scaffoldActiveLoan(LOAN, l);
        if (status != LibVaipakam.LoanStatus.Active) {
            l = LoanFacet(address(diamond)).getLoanDetails(LOAN);
            l.status = status;
            m.setLoan(LOAN, l);
        }
    }

    function _params() internal view returns (LibVaipakam.CreateOfferParams memory p) {
        p.offerType = LibVaipakam.OfferType.Lender;
        p.lendingAsset = mockERC20;
        p.amount = PRINCIPAL;
        p.amountMax = PRINCIPAL;
        p.interestRateBps = 500;
        p.interestRateBpsMax = 500;
        p.collateralAsset = mockCollateralERC20;
        p.collateralAmount = 5_000 ether;
        p.collateralAmountMax = 5_000 ether;
        p.durationDays = 30;
        p.creatorRiskAndTermsConsent = true;
        p.maxLiqDiscountBps = 10_000;
    }

    function _post(LibVaipakam.CreateOfferParams memory p) internal returns (uint256 offerId, uint256 token) {
        vm.prank(lender);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        token = OfferCancelFacet(address(diamond)).getOffer(offerId).positionTokenId;
    }

    // -- Money that waits ---------------------------------------------------

    /// @notice The borrower's collateral was paid and only the surplus waits:
    ///         the claim names the surplus in its own token, and nothing of
    ///         the paid row.
    function test_onlyASurplusWaits_theClaimNamesIt() public {
        _loan(LibVaipakam.LoanStatus.Defaulted);
        m.setBorrowerClaimAssetRaw(LOAN, mockCollateralERC20);
        m.setBorrowerClaimAmountRaw(LOAN, COLLATERAL);
        m.setBorrowerClaimPaidRaw(LOAN);
        m.setBorrowerSurplusClaimRaw(LOAN, usdc, 40e6);

        assertEq(_trait(BORROWER_TOKEN_ID, "Claimable Now"), "40 USDC (terminal)");
        assertEq(_trait(BORROWER_TOKEN_ID, "Surplus Waiting"), "40 USDC");
        assertEq(_trait(LENDER_TOKEN_ID, "Surplus Waiting"), "None", "the lender's token has none");
    }

    /// @notice Both wait: the claim names both, each in its own token.
    function test_claimAndSurplus_bothNamed() public {
        _loan(LibVaipakam.LoanStatus.Defaulted);
        m.setBorrowerClaimAssetRaw(LOAN, mockCollateralERC20);
        m.setBorrowerClaimAmountRaw(LOAN, 3 ether);
        m.setBorrowerSurplusClaimRaw(LOAN, usdc, 40e6);
        assertEq(
            _trait(BORROWER_TOKEN_ID, "Claimable Now"),
            string.concat("3 ", IERC20Metadata(mockCollateralERC20).symbol(), ", 40 USDC (terminal)")
        );
    }

    /// @notice A sale that leaves the loan open can leave a surplus too: it is
    ///         named, and not called terminal.
    function test_surplusOnAnOpenLoan_isNotTerminal() public {
        _loan(LibVaipakam.LoanStatus.Active);
        m.setBorrowerSurplusClaimRaw(LOAN, usdc, 40e6);
        assertEq(_trait(BORROWER_TOKEN_ID, "Claimable Now"), "40 USDC");
    }

    /// @notice A refund held when an offer ended shows on the offer's token,
    ///         with the offer gone, and is gone once collected.
    function test_heldRefund_shownUntilCollected() public {
        deal(mockERC20, lender, 1_000_000 ether);
        vm.prank(lender);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        LibVaipakam.CreateOfferParams memory p = _params();
        p.expiresAt = uint64(block.timestamp + 2 hours);
        (uint256 offerId, uint256 token) = _post(p);
        assertEq(_trait(token, "Refund Waiting"), "None", "nothing waits on an open offer");
        assertEq(_trait(token, "Loan State"), "None", "no loan, no loan state");

        address holder = makeAddr("refundHolder");
        LibTestPositionNFT.move(address(diamond), token, holder);
        MockSanctionsList list = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        list.setFlagged(holder, true);
        vm.warp(block.timestamp + 2 hours + 1);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);

        string memory symbol = IERC20Metadata(mockERC20).symbol();
        assertEq(_trait(token, "Refund Waiting"), string.concat("500 ", symbol));
        PositionWorthFacet.RefundSummary[] memory r = _summary(token).refundsWaiting;
        assertEq(r.length, 1);
        assertEq(r[0].asset, mockERC20);
        assertEq(r[0].amount, PRINCIPAL);
        assertTrue(r[0].scaleKnown);

        _nameItself(mockERC20, 'X","y":"');
        assertEq(_trait(token, "Refund Waiting"), "500 X?,?y?:?", "a symbol never ends the page's text");

        list.setFlagged(holder, false);
        vm.prank(holder);
        OfferCancelFacet(address(diamond)).collectOfferRefund(token, 0, mockERC20, 0);
        assertEq(_trait(token, "Refund Waiting"), "None", "collected");
        assertEq(_summary(token).refundsWaiting.length, 0);
    }

    // -- Figures and states -------------------------------------------------

    /// @notice Tokens whose decimals cannot be read: every amount is stated in
    ///         base units, with the reason, and none is scaled.
    function test_unreadableDecimals_noScaledFigure() public {
        _loan(LibVaipakam.LoanStatus.Active);
        m.setBorrowerSurplusClaimRaw(LOAN, usdc, 40e6);
        bytes memory call = abi.encodeWithSelector(IERC20Metadata.decimals.selector);
        vm.mockCallRevert(mockERC20, call, "no decimals");
        vm.mockCallRevert(mockCollateralERC20, call, "no decimals");
        vm.mockCallRevert(usdc, call, "no decimals");

        string memory lent = IERC20Metadata(mockERC20).symbol();
        string memory pledged = IERC20Metadata(mockCollateralERC20).symbol();
        assertEq(_trait(BORROWER_TOKEN_ID, "Principal"), _raw(PRINCIPAL, lent));
        assertEq(_trait(BORROWER_TOKEN_ID, "Collateral Amount"), _raw(COLLATERAL, pledged));
        assertEq(_trait(BORROWER_TOKEN_ID, "Claimable Now"), _raw(40e6, "USDC"));
        assertEq(_trait(BORROWER_TOKEN_ID, "Surplus Waiting"), _raw(40e6, "USDC"));

        PositionWorthFacet.NFTPositionSummary memory s = _summary(BORROWER_TOKEN_ID);
        assertFalse(s.principalScaleKnown);
        assertFalse(s.collateralScaleKnown);
        assertFalse(s.surplusClaimScaleKnown);
        assertEq(s.principalDecimals, 0, "never a guessed 18");
        assertEq(s.principalAmount, PRINCIPAL, "the amount itself is known");
    }

    function _raw(uint256 amount, string memory symbol) internal pure returns (string memory) {
        return string.concat(vm.toString(amount), " base units of ", symbol, " (scale not known)");
    }

    /// @notice A loan closed by an internal match says so.
    function test_matchedLoan_isNamed() public {
        _loan(LibVaipakam.LoanStatus.InternalMatched);
        assertEq(_trait(LENDER_TOKEN_ID, "Loan State"), "Internally Matched");
    }

    /// @notice A rental's receipt still names the NFT it was about.
    function test_retiredRental_namesItsNft() public {
        ERC20Mock(usdc).mint(borrower, 1_000_000e6);
        vm.prank(borrower);
        ERC20Mock(usdc).approve(address(diamond), type(uint256).max);
        LibVaipakam.CreateOfferParams memory p = _params();
        p.lendingAsset = mockNft721;
        p.assetType = LibVaipakam.AssetType.ERC721;
        p.tokenId = 1;
        p.quantity = 1;
        p.amount = 10e6;
        p.amountMax = 10e6;
        p.interestRateBps = 0;
        p.interestRateBpsMax = 0;
        p.collateralAsset = address(0);
        p.collateralAmount = 0;
        p.collateralAmountMax = 0;
        p.durationDays = 7;
        p.prepayAsset = usdc;
        (uint256 offerId,) = _post(p);
        uint256 loanId = LibAcceptTestSigner.signAndAccept(address(diamond), borrower, borrowerPk, offerId);
        string memory before = _trait(LoanFacet(address(diamond)).getLoanDetails(loanId).lenderTokenId, "Rented Asset");
        vm.warp(block.timestamp + 7 days);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        uint256 token = LoanFacet(address(diamond)).getLoanDetails(loanId).lenderTokenId;
        assertTrue(VaipakamNFTFacet(address(diamond)).isPositionRetired(token), "the token is a receipt");
        PositionWorthFacet.NFTPositionSummary memory s = _summary(token);
        assertEq(s.principalTokenId, 1, "the NFT's id");
        assertEq(s.principalQuantity, 1, "its units");
        assertEq(s.principalAmount, 0, "no live figure");
        assertEq(_trait(token, "Rented Asset"), before, "the page names the same NFT");
    }

    // -- Tokens that answer their symbol badly ------------------------------

    /// @dev `token` answers `symbol` from now on.
    function _nameItself(address token, string memory symbol) internal {
        vm.mockCall(token, abi.encodeWithSelector(IERC20Metadata.symbol.selector), abi.encode(symbol));
    }

    /// @notice A symbol that holds the page's own punctuation adds no field to
    ///         it, wherever the page shows that symbol.
    function test_page_symbolWithQuotes_addsNoField() public {
        _loan(LibVaipakam.LoanStatus.Active);
        m.setBorrowerSurplusClaimRaw(LOAN, usdc, 40e6);
        _nameItself(mockERC20, 'A","y":"');
        _nameItself(mockCollateralERC20, 'B","y":"');
        _nameItself(usdc, 'C","y":"');
        assertEq(_trait(BORROWER_TOKEN_ID, "Principal"), "500 A?,?y?:?");
        assertEq(_trait(BORROWER_TOKEN_ID, "Surplus Waiting"), "40 C?,?y?:?");
        string memory json =
            LibTestDataUri.decode(VaipakamNFTMetadataFacet(address(diamond)).tokenURI(BORROWER_TOKEN_ID));
        assertFalse(vm.keyExistsJson(json, ".y"), "no field of the token's making");
        assertEq(_summary(BORROWER_TOKEN_ID).surplusClaimSymbol, 'C","y":"', "the read states it as the token does");
    }

    /// @dev A token's symbol is the token's own answer, so it can be anything:
    ///      the older 32-byte form is read as text, and what can't be read
    ///      safely shows as "?". The page and the summary always answer.
    function test_page_oddTokenSymbols_stillAnswer() public {
        address none = makeAddr("tokenWithoutCode");
        address old_ = address(new SymbolAnswerMock(abi.encode(bytes32("MKR"))));
        address far = address(new SymbolAnswerMock(abi.encode(uint256(1) << 200, uint256(3), bytes32("ABC"))));
        address long_ = address(new SymbolAnswerMock(abi.encode(uint256(32), uint256(1) << 200, bytes32("ABC"))));
        address[4] memory tokens = [old_, none, far, long_];
        for (uint256 i; i < tokens.length; ++i) {
            uint256 snap = vm.snapshotState();
            _loan(LibVaipakam.LoanStatus.Active);
            LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN);
            l.principalAsset = tokens[i];
            m.setLoan(LOAN, l);
            string memory want = i == 0 ? "MKR" : "?";
            assertEq(_summary(LENDER_TOKEN_ID).principalSymbol, want, "the summary answers");
            string memory json =
                LibTestDataUri.decode(VaipakamNFTMetadataFacet(address(diamond)).tokenURI(LENDER_TOKEN_ID));
            assertTrue(vm.keyExistsJson(json, ".attributes"), "the page answers");
            vm.revertToState(snap);
        }
    }
}

/// @dev A token that answers every call with the same stated bytes.
contract SymbolAnswerMock {
    bytes private _answer;

    constructor(bytes memory answer) {
        _answer = answer;
    }

    fallback(bytes calldata) external returns (bytes memory) {
        return _answer;
    }
}
