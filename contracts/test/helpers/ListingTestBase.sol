// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "../SetupTest.t.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {ConfigFacet} from "../../src/facets/ConfigFacet.sol";
import {LoanFacet} from "../../src/facets/LoanFacet.sol";
import {OfferCancelFacet} from "../../src/facets/OfferCancelFacet.sol";
import {OfferParallelSaleFacet} from "../../src/facets/OfferParallelSaleFacet.sol";
import {PrepayListingFacet} from "../../src/facets/PrepayListingFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {FeeLeg} from "../../src/seaport/PrepayTypes.sol";
import {ERC1155Mock} from "../mocks/ERC1155Mock.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {MockRentableNFT721} from "../mocks/MockRentableNFT721.sol";
import {LibTestTiming} from "./LibTestTiming.sol";
import {LibTestVaultBeacon} from "./LibTestVaultBeacon.sol";
import {LibTestOfferPost} from "./TestOfferPoster.sol";

/**
 * @title  ListingTestBase
 * @notice What the collateral-listing suites share: an NFT and an ERC-1155 lot
 *         pledged through real offers and loans, listed through the real
 *         steps. The suite brings the marketplace ({_openMarket}): a recorder
 *         stand-in, or the real Seaport with the real listing executor.
 */
abstract contract ListingTestBase is SetupTest {
    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal constant ASK = 1100 ether;
    uint256 internal constant NFT_A = 42;
    uint256 internal constant NFT_B = 43;
    uint256 internal constant DELAY = 24 hours;

    MockRentableNFT721 internal nft;
    ERC1155Mock internal multi;
    bytes32 internal conduitKey;
    address internal buyer = makeAddr("positionBuyer");
    address internal incoming = makeAddr("incomingBorrower");
    address internal anyone = makeAddr("anyone");

    /// @dev Stand the marketplace up: the listing executor bound to the
    ///      Diamond, and an approved conduit with its key.
    function _openMarket() internal virtual returns (address executor_, address conduit, bytes32 key);

    function setUp() public virtual {
        setupHelper();
        (address executor_, address conduit, bytes32 key) = _openMarket();
        conduitKey = key;

        vm.startPrank(owner);
        PrepayListingFacet(address(diamond)).setCollateralListingExecutor(executor_);
        LibTestVaultBeacon.sync(address(diamond));
        LibTestVaultBeacon.setConduit(address(diamond), conduit, conduitKey);
        ConfigFacet(address(diamond)).setPrepayListingBufferBps(200);
        ConfigFacet(address(diamond)).setPrepayListingEnabled(true);
        ConfigFacet(address(diamond)).setPrepayListingAutoListConduitKey(conduitKey);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        vm.stopPrank();

        nft = MockRentableNFT721(ArtifactDeploy.deploy(type(MockRentableNFT721).name));
        multi = ERC1155Mock(ArtifactDeploy.deploy(type(ERC1155Mock).name));
        nft.mint(borrower, NFT_A);
        multi.mint(borrower, NFT_A, 5);
        multi.mint(incoming, NFT_A, 5);
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(mockERC20, 1e8, 8);
        mockOracleLiquidity(address(nft), LibVaipakam.LiquidityStatus.Illiquid);
        mockOracleLiquidity(address(multi), LibVaipakam.LiquidityStatus.Illiquid);
        _approve(borrower);
        _approve(incoming);
        deal(mockERC20, lender, 1_000_000 ether);
        deal(mockERC20, borrower, 1_000_000 ether);
        vm.prank(lender);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
    }

    function _approve(address who) internal {
        vm.startPrank(who);
        nft.setApprovalForAll(address(diamond), true);
        multi.setApprovalForAll(address(diamond), true);
        vm.stopPrank();
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _params(LibVaipakam.OfferType kind, address coll, uint256 tokenId)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory p)
    {
        bool borrowerSide = kind == LibVaipakam.OfferType.Borrower;
        p.offerType = kind;
        p.lendingAsset = mockERC20;
        p.amount = PRINCIPAL;
        p.amountMax = PRINCIPAL;
        p.interestRateBps = 500;
        p.interestRateBpsMax = 500;
        p.collateralAsset = coll;
        p.durationDays = 30;
        p.assetType = LibVaipakam.AssetType.ERC20;
        p.creatorRiskAndTermsConsent = true;
        p.prepayAsset = mockERC20;
        p.collateralAssetType =
            coll == address(multi) ? LibVaipakam.AssetType.ERC1155 : LibVaipakam.AssetType.ERC721;
        p.collateralTokenId = tokenId;
        p.collateralQuantity = coll == address(multi) ? 5 : 1;
        p.allowsParallelSale = borrowerSide;
        p.allowsPrepayListing = true; // both offers of a match agree on it
        p.fillMode = LibVaipakam.FillMode.Aon;
        p.maxLiqDiscountBps = borrowerSide ? 10_000 : 0;
    }

    function _offer(address coll) internal returns (uint256 id) {
        vm.prank(borrower);
        id = LibTestOfferPost.poster().createOffer(
            address(diamond), _params(LibVaipakam.OfferType.Borrower, coll, NFT_A), type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), id);
    }

    /// @dev The incoming borrower's offer to take `loanId` over, against
    ///      `units` of token `tokenId` of `coll`.
    function _takeoverParams(address coll, uint256 tokenId, uint256 units)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory p)
    {
        p = _params(LibVaipakam.OfferType.Borrower, coll, tokenId);
        p.collateralQuantity = units;
        p.allowsParallelSale = false; // a takeover offer carries no listing of its own
        p.durationDays = 27; // inside what is left of the loan's term, some days after it opened
    }

    /// @dev The same ERC-1155 token the loan is secured by, `units` of it.
    function _takeover(uint256 loanId, uint256 units) internal returns (uint256 id) {
        LibVaipakam.CreateOfferParams memory p = _takeoverParams(address(multi), NFT_A, units);
        vm.prank(incoming);
        id = LibTestOfferPost.poster().createTakeoverOffer(address(diamond), loanId, p, type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), id);
    }

    function _post(address by, uint256 offerId) internal returns (bytes32 h) {
        vm.prank(by);
        h = OfferParallelSaleFacet(address(diamond)).postParallelSaleListing(
            uint96(offerId), ASK, conduitKey, new FeeLeg[](0)
        );
    }

    function _accept(uint256 offerId) internal returns (uint256) {
        return _signAndAcceptOffer(lender, lenderPk, offerId);
    }

    function _loan(uint256 loanId) internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId);
    }

    function _offerToken(uint256 offerId) internal view returns (uint256) {
        return OfferCancelFacet(address(diamond)).getOffer(offerId).positionTokenId;
    }

    function _vault(address who) internal returns (address) {
        return VaultFactoryFacet(address(diamond)).getOrCreateUserVault(who);
    }
}
