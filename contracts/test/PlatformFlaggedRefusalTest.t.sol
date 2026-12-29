// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {TreasuryFacet} from "../src/facets/TreasuryFacet.sol";
import {ReceiverFacet} from "../src/facets/ReceiverFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {MockRentableNFT721} from "./mocks/MockRentableNFT721.sol";
import {ERC1155Mock} from "./mocks/ERC1155Mock.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title PlatformFlaggedRefusalTest
 * @notice Canonical platform statements with no functional test before this file:
 *
 *         - PLT-060, the sanctions refusal, for four roles: a flagged lender
 *           posting, a flagged borrower posting, a flagged filler accepting and
 *           a flagged matcher running a match. Each is refused naming the
 *           wallet, and nothing changed: the wallets, their vaults, the offer
 *           book and the offers it holds read as before.
 *         - PLT-101, an asset reaching the platform's address outside a step:
 *           an NFT whose sender asks the platform to accept it is refused, and
 *           a token sent plainly is credited to no party's balance.
 */
contract PlatformFlaggedRefusalTest is SetupTest {
    MockSanctionsList internal list;

    function setUp() public {
        setupHelper();
        // $100 collateral keeps the wei-scale fixtures inside the risk bounds
        // (same fixture as BorrowerPartialFillTest).
        mockOraclePrice(mockCollateralERC20, 100e8, 8);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);

        list = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));

        // Vaults exist before any snapshot, so a snapshot never creates one.
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
    }

    // ─── Helpers ────────────────────────────────────────────────────────

    function _params(LibVaipakam.OfferType kind, uint256 amountMin, uint256 amountMax, uint256 collateral)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: kind,
            lendingAsset: mockERC20,
            amount: amountMin,
            interestRateBps: 500,
            collateralAsset: mockCollateralERC20,
            collateralAmount: collateral,
            durationDays: 30,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            creatorRiskAndTermsConsent: true,
            prepayAsset: mockERC20,
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: false,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: amountMax,
            interestRateBpsMax: 600,
            collateralAmountMax: collateral,
            periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
            expiresAt: 0,
            fillMode: LibVaipakam.FillMode.Partial,
            refinanceTargetLoanId: 0,
            useFullTermInterest: false,
            linkKind: 0,
            linkMarginBps: 0,
            rateFarFromAverageAcknowledged: false,
            minLiquidationLtvBps: 0,
            maxLiqDiscountBps: 10_000,
            dueBy: 0
        });
    }

    function _lenderParams() internal view returns (LibVaipakam.CreateOfferParams memory) {
        return _params(LibVaipakam.OfferType.Lender, 5_000, 5_000, 1_500);
    }

    function _borrowerParams() internal view returns (LibVaipakam.CreateOfferParams memory) {
        // The collateral is for the whole amount, so half of it goes with a
        // match of half the amount.
        return _params(LibVaipakam.OfferType.Borrower, 1_000, 10_000, 3_000);
    }

    function _post(address creator, LibVaipakam.CreateOfferParams memory p) internal returns (uint256 offerId) {
        vm.prank(creator);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), offerId);
    }

    function _vault(address who) internal view returns (address) {
        return VaultFactoryFacet(address(diamond)).getUserVaultAddress(who);
    }

    /// @dev What "nothing changed" reads for one wallet: both assets in its
    ///      wallet and in its vault.
    struct WalletState {
        uint256 lendWallet;
        uint256 collWallet;
        uint256 lendVault;
        uint256 collVault;
    }

    function _state(address who) internal view returns (WalletState memory w) {
        address v = _vault(who);
        w.lendWallet = ERC20(mockERC20).balanceOf(who);
        w.collWallet = ERC20(mockCollateralERC20).balanceOf(who);
        w.lendVault = ERC20(mockERC20).balanceOf(v);
        w.collVault = ERC20(mockCollateralERC20).balanceOf(v);
    }

    function _assertSame(WalletState memory a, WalletState memory b, string memory who) internal pure {
        assertEq(a.lendWallet, b.lendWallet, string.concat(who, ": lending asset in the wallet"));
        assertEq(a.collWallet, b.collWallet, string.concat(who, ": collateral in the wallet"));
        assertEq(a.lendVault, b.lendVault, string.concat(who, ": lending asset in the vault"));
        assertEq(a.collVault, b.collVault, string.concat(who, ": collateral in the vault"));
    }

    function _activeOffers() internal view returns (uint256) {
        return MetricsFacet(address(diamond)).getActiveOffersCount();
    }

    function _expectFlagged(address who) internal {
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, who));
    }

    // ─── PLT-060: flagged roles ─────────────────────────────────────────

    /// A flagged lender cannot post a lender offer: refused naming the lender,
    /// and nothing moved into or out of its wallet or vault.
    /// @custom:spec PLT-060 functional flagged-lender
    function test_FlaggedLender_PostingRefused_NothingChanged() public {
        list.setFlagged(lender, true);
        WalletState memory before = _state(lender);
        uint256 activeBefore = _activeOffers();
        LibVaipakam.CreateOfferParams memory p = _lenderParams();

        _expectFlagged(lender);
        vm.prank(lender);
        LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);

        _assertSame(before, _state(lender), "lender");
        assertEq(_activeOffers(), activeBefore, "no offer joined the book");
    }

    /// A flagged borrower cannot post a borrower offer: refused naming the
    /// borrower, and its collateral stayed where it was.
    /// @custom:spec PLT-060 functional flagged-borrower
    function test_FlaggedBorrower_PostingRefused_NothingChanged() public {
        list.setFlagged(borrower, true);
        WalletState memory before = _state(borrower);
        uint256 activeBefore = _activeOffers();
        LibVaipakam.CreateOfferParams memory p = _borrowerParams();

        _expectFlagged(borrower);
        vm.prank(borrower);
        LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);

        _assertSame(before, _state(borrower), "borrower");
        assertEq(_activeOffers(), activeBefore, "no offer joined the book");
    }

    /// A flagged wallet filling a clean lender's offer is refused naming the
    /// filler; the offer stays on the book unfilled and neither side moved.
    /// @custom:spec PLT-060 functional flagged-filler
    function test_FlaggedFiller_AcceptRefused_NothingChanged() public {
        uint256 offerId = _post(lender, _lenderParams());
        list.setFlagged(borrower, true);

        // Build and sign first, so the helper's own reads do not consume the
        // expected revert.
        LibAcceptTerms.AcceptTerms memory t =
            LibAcceptTestSigner.buildTerms(address(diamond), borrower, offerId, true, 0);
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);

        WalletState memory lenderBefore = _state(lender);
        WalletState memory fillerBefore = _state(borrower);
        uint256 activeBefore = _activeOffers();

        _expectFlagged(borrower);
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);

        _assertSame(lenderBefore, _state(lender), "lender");
        _assertSame(fillerBefore, _state(borrower), "filler");
        assertEq(_activeOffers(), activeBefore, "the offer is still on the book");
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(offerId);
        assertFalse(o.accepted, "the offer is not taken");
        assertEq(o.amountFilled, 0, "nothing of the offer is filled");
    }

    /// A flagged matcher running a match between two clean offers is refused
    /// naming the matcher; both offers stay as they were, and neither party
    /// nor the matcher moved anything.
    /// @custom:spec PLT-060 functional flagged-matcher
    function test_FlaggedMatcher_MatchRefused_NothingChanged() public {
        uint256 borrowerOfferId = _post(borrower, _borrowerParams());
        uint256 lenderOfferId = _post(lender, _lenderParams());

        address matcher = makeAddr("flaggedMatcher");
        list.setFlagged(matcher, true);

        WalletState memory lenderBefore = _state(lender);
        WalletState memory borrowerBefore = _state(borrower);
        uint256 matcherLendBefore = ERC20(mockERC20).balanceOf(matcher);
        uint256 activeBefore = _activeOffers();

        _expectFlagged(matcher);
        vm.prank(matcher);
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, borrowerOfferId);

        _assertSame(lenderBefore, _state(lender), "lender");
        _assertSame(borrowerBefore, _state(borrower), "borrower");
        assertEq(ERC20(mockERC20).balanceOf(matcher), matcherLendBefore, "no match share paid");
        assertEq(_activeOffers(), activeBefore, "both offers are still on the book");
        LibVaipakam.Offer memory l = OfferCancelFacet(address(diamond)).getOffer(lenderOfferId);
        LibVaipakam.Offer memory b = OfferCancelFacet(address(diamond)).getOffer(borrowerOfferId);
        assertFalse(l.accepted, "lender offer not taken");
        assertFalse(b.accepted, "borrower offer not taken");
        assertEq(b.amountFilled, 0, "nothing of the borrower offer is filled");
        assertEq(b.collateralAmountFilled, 0, "no collateral committed");

        // The same match runs once the matcher is clean: the refusal was the
        // flag, not the offers.
        list.setFlagged(matcher, false);
        vm.prank(matcher);
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, borrowerOfferId);
        assertEq(
            OfferCancelFacet(address(diamond)).getOffer(borrowerOfferId).amountFilled, 5_000, "match runs when clean"
        );
    }

    // ─── PLT-101: assets reaching the platform outside a step ──────────

    /// An ERC-721 sent with `safeTransferFrom` asks the platform to accept it;
    /// outside a step the platform refuses, and the token stays with its sender.
    /// @custom:spec PLT-101 functional
    function test_Nft721SafeTransferOutsideAStep_Refused() public {
        MockRentableNFT721 nft = new MockRentableNFT721();
        address sender = makeAddr("nftSender");
        nft.mint(sender, 7);

        vm.expectRevert(ReceiverFacet.UnexpectedNFTReceipt.selector);
        vm.prank(sender);
        IERC721(address(nft)).safeTransferFrom(sender, address(diamond), 7);

        assertEq(IERC721(address(nft)).ownerOf(7), sender, "the token stays with its sender");
    }

    /// The ERC-1155 single and batch hooks refuse the same way.
    /// @custom:spec PLT-101 functional
    function test_Nft1155SafeTransferOutsideAStep_Refused() public {
        ERC1155Mock nft = new ERC1155Mock();
        address sender = makeAddr("nftSender");
        nft.mint(sender, 3, 10);

        vm.expectRevert(ReceiverFacet.UnexpectedNFTReceipt.selector);
        vm.prank(sender);
        nft.safeTransferFrom(sender, address(diamond), 3, 1, "");

        uint256[] memory ids = new uint256[](1);
        uint256[] memory amounts = new uint256[](1);
        ids[0] = 3;
        amounts[0] = 1;
        vm.expectRevert(ReceiverFacet.UnexpectedNFTReceipt.selector);
        vm.prank(sender);
        nft.safeBatchTransferFrom(sender, address(diamond), ids, amounts, "");

        assertEq(nft.balanceOf(sender, 3), 10, "the sender keeps every unit");
    }

    /// A token sent plainly (no hook to refuse it) lands at the platform's
    /// address but is credited to no party: not the sender's vault holding, not
    /// the treasury's book, and the offer book is unchanged.
    /// @custom:spec PLT-101 unit
    function test_Erc20SentPlainly_CreditedToNoParty() public {
        address sender = makeAddr("strayTokenSender");
        ERC20Mock(mockERC20).mint(sender, 1_000);
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(sender);

        uint256 holdingBefore =
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(sender, mockERC20, 0);
        uint256 treasuryBefore = TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20);
        uint256 senderVaultBefore = ERC20(mockERC20).balanceOf(_vault(sender));
        uint256 activeBefore = _activeOffers();
        uint256 diamondBefore = ERC20(mockERC20).balanceOf(address(diamond));

        vm.prank(sender);
        ERC20(mockERC20).transfer(address(diamond), 1_000);

        assertEq(ERC20(mockERC20).balanceOf(address(diamond)), diamondBefore + 1_000, "the token arrived");
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(sender, mockERC20, 0),
            holdingBefore,
            "not the sender's holding"
        );
        assertEq(ERC20(mockERC20).balanceOf(_vault(sender)), senderVaultBefore, "not in the sender's vault");
        assertEq(TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20), treasuryBefore, "not the treasury's");
        assertEq(_activeOffers(), activeBefore, "the book is unchanged");
    }
}
