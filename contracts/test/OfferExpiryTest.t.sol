// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibOfferMatch} from "../src/libraries/LibOfferMatch.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {MatchPreviewFacet} from "../src/facets/MatchPreviewFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibPositionTokenId} from "../src/libraries/LibPositionTokenId.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/// @title OfferExpiryTest
/// @notice #195 — GTT (Good-Till-Time) offer-expiry coverage. The
///         contract change is small but the surface is broad: the
///         expiry guard fires at every offer-read consumer (direct
///         accept, matchOffers, previewAccept, previewMatch) AND the
///         cancel-access gate widens. This file pins each branch.
contract OfferExpiryTest is SetupTest {
    uint64 internal constant ONE_HOUR = 60 * 60;

    function setUp() public {
        setupHelper();
        // Pre-seed both sides with ample balance + approvals so the
        // tests stay focused on the expiry logic.
        deal(mockERC20, lender, 1_000_000 ether);
        deal(mockERC20, borrower, 1_000_000 ether);
        deal(mockCollateralERC20, lender, 1_000_000 ether);
        deal(mockCollateralERC20, borrower, 1_000_000 ether);
        vm.prank(lender);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(lender);
        ERC20Mock(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        ERC20Mock(mockCollateralERC20).approve(address(diamond), type(uint256).max);
    }

    // ─── Helpers ────────────────────────────────────────────────────

    /// Build a minimal lender ERC-20 offer with the supplied expiresAt.
    /// All other fields stay at conservative defaults so the legacy
    /// HF >= 1.5e18 admission rule passes (single-value, 1000 principal
    /// against 5000 collateral).
    function _buildLenderParams(uint64 expiresAt)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: LibVaipakam.OfferType.Lender,
            lendingAsset: mockERC20,
            amount: 1000 ether,
            interestRateBps: 500,
            collateralAsset: mockCollateralERC20,
            collateralAmount: 5000 ether,
            durationDays: 30,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            creatorRiskAndTermsConsent: true,
            prepayAsset: address(0),
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: false,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: 1000 ether,
            interestRateBpsMax: 500,
            collateralAmountMax: 5000 ether,
            periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
            expiresAt: expiresAt,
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

    /// Mirror of `_buildLenderParams` for the borrower side. Uses
    /// distinct lender/borrower addresses so previewMatch's #194
    /// self-trade short-circuit does not pre-empt the expiry classifier.
    function _buildBorrowerParams(uint64 expiresAt)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: LibVaipakam.OfferType.Borrower,
            lendingAsset: mockERC20,
            amount: 1000 ether,
            interestRateBps: 500,
            collateralAsset: mockCollateralERC20,
            collateralAmount: 5000 ether,
            durationDays: 30,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            creatorRiskAndTermsConsent: true,
            prepayAsset: address(0),
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: false,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: 1000 ether,
            interestRateBpsMax: 500,
            collateralAmountMax: 5000 ether,
            periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
            expiresAt: expiresAt,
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

    function _createLender(uint64 expiresAt) internal returns (uint256) {
        vm.prank(lender);
        return LibTestOfferPost.poster().createOffer(address(diamond), 
            _buildLenderParams(expiresAt),
            type(uint64).max
        );
    }

    function _createBorrower(uint64 expiresAt) internal returns (uint256) {
        vm.prank(borrower);
        return LibTestOfferPost.poster().createOffer(address(diamond), 
            _buildBorrowerParams(expiresAt),
            type(uint64).max
        );
    }

    // ─── createOffer bounds ─────────────────────────────────────────

    /// @dev #3744 — an offer's refund is its holder's free vault balance.
    function _free(address who, address token) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, token, 0);
    }

    function testCreateOfferGtcDefaultPreservesLegacyBehaviour() public {
        uint256 id = _createLender(0);
        LibVaipakam.Offer memory o =
            OfferCancelFacet(address(diamond)).getOffer(id);
        assertEq(o.expiresAt, 0, "GTC sentinel stays zero");
        assertEq(o.amount, 1000 ether, "principal unchanged");
    }

    function testCreateOfferWithFutureExpiryStampsField() public {
        uint64 deadline = uint64(block.timestamp + 1 days);
        uint256 id = _createLender(deadline);
        LibVaipakam.Offer memory o =
            OfferCancelFacet(address(diamond)).getOffer(id);
        assertEq(o.expiresAt, deadline, "expiresAt stamped");
    }

    function testCreateOfferRevertsOnExpiryInPast() public {
        // `expiresAt == block.timestamp` is rejected — boundary uses
        // `<=` so an offer that's expired-on-arrival cannot exist.
        vm.prank(lender);
        vm.expectRevert(OfferCreateFacet.OfferExpiryInPast.selector);
        LibTestOfferPost.poster().createOffer(address(diamond), 
            _buildLenderParams(uint64(block.timestamp)),
            type(uint64).max
        );
    }

    function testCreateOfferRevertsOnExpiryStrictlyBelowNow() public {
        // Time-travel forward so we have a real past timestamp.
        vm.warp(1000 days);
        vm.prank(lender);
        vm.expectRevert(OfferCreateFacet.OfferExpiryInPast.selector);
        LibTestOfferPost.poster().createOffer(address(diamond), 
            _buildLenderParams(uint64(block.timestamp - 1)),
            type(uint64).max
        );
    }

    function testCreateOfferRevertsOnExpiryAboveCap() public {
        uint64 tooFar =
            uint64(block.timestamp + LibVaipakam.MAX_OFFER_EXPIRY_HORIZON + 1);
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(
                OfferCreateFacet.OfferExpiryAboveCap.selector,
                tooFar,
                block.timestamp + LibVaipakam.MAX_OFFER_EXPIRY_HORIZON
            )
        );
        LibTestOfferPost.poster().createOffer(address(diamond), 
            _buildLenderParams(tooFar),
            type(uint64).max
        );
    }

    function testCreateOfferAcceptsExpiryAtCapBoundary() public {
        // `expiresAt == block.timestamp + MAX_OFFER_EXPIRY_HORIZON`
        // is the inclusive upper bound and must succeed.
        uint64 maxAllowed =
            uint64(block.timestamp + LibVaipakam.MAX_OFFER_EXPIRY_HORIZON);
        uint256 id = _createLender(maxAllowed);
        LibVaipakam.Offer memory o =
            OfferCancelFacet(address(diamond)).getOffer(id);
        assertEq(o.expiresAt, maxAllowed, "boundary value stored");
    }

    // ─── Direct accept revert path ──────────────────────────────────

    function testAcceptRevertsOnExpiredOffer() public {
        uint64 deadline = uint64(block.timestamp + ONE_HOUR);
        uint256 id = _createLender(deadline);

        // Travel past the deadline (one second beyond — strict).
        vm.warp(uint256(deadline) + 1);

        // Build + sign FIRST so the helper's diamond view-calls don't consume
        // the expectRevert; the offer-expiry guard then fires.
        LibAcceptTerms.AcceptTerms memory _t =
            LibAcceptTestSigner.buildTerms(address(diamond), borrower, id, true, 0);
        bytes memory _sig =
            LibAcceptTestSigner.sign(address(diamond), _t, borrowerPk);
        vm.expectRevert(
            abi.encodeWithSelector(
                OfferAcceptFacet.OfferExpired.selector,
                id,
                deadline
            )
        );
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(id, _t, _sig);
    }

    function testAcceptRevertsAtExactExpiryBoundary() public {
        // `isOfferExpired` uses `>=` — `block.timestamp == expiresAt`
        // must already revert (matches the createOffer `<=` rejection).
        uint64 deadline = uint64(block.timestamp + ONE_HOUR);
        uint256 id = _createLender(deadline);

        vm.warp(uint256(deadline));

        // Build + sign FIRST so the helper's diamond view-calls don't consume
        // the expectRevert; the boundary-expiry guard then fires.
        LibAcceptTerms.AcceptTerms memory _t =
            LibAcceptTestSigner.buildTerms(address(diamond), borrower, id, true, 0);
        bytes memory _sig =
            LibAcceptTestSigner.sign(address(diamond), _t, borrowerPk);
        vm.expectRevert(
            abi.encodeWithSelector(
                OfferAcceptFacet.OfferExpired.selector,
                id,
                deadline
            )
        );
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(id, _t, _sig);
    }

    function testAcceptSucceedsJustBeforeExpiry() public {
        uint64 deadline = uint64(block.timestamp + ONE_HOUR);
        uint256 id = _createLender(deadline);

        // One second before the deadline — still acceptable.
        vm.warp(uint256(deadline) - 1);

        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, id);
        assertGt(loanId, 0, "loan minted just before expiry");
    }

    // ─── previewAccept classifier ───────────────────────────────────

    function testPreviewAcceptReturnsOfferExpiredClassifier() public {
        uint64 deadline = uint64(block.timestamp + ONE_HOUR);
        uint256 id = _createLender(deadline);

        vm.warp(uint256(deadline) + 1);

        OfferAcceptFacet.AcceptPreview memory p =
            OfferPreviewFacet(address(diamond)).previewAccept(id, borrower);
        assertEq(
            uint256(p.errorCode),
            uint256(OfferAcceptFacet.AcceptError.OfferExpired),
            "preview surfaces OfferExpired classifier"
        );
    }

    function testPreviewAcceptIsCleanWhenUnexpired() public {
        uint64 deadline = uint64(block.timestamp + ONE_HOUR);
        uint256 id = _createLender(deadline);
        // #3443 — past the minimum terms age, so only expiry is in question.
        LibTestTiming.waitOutTermsAge(address(diamond), id);

        OfferAcceptFacet.AcceptPreview memory p =
            OfferPreviewFacet(address(diamond)).previewAccept(id, borrower);
        assertEq(
            uint256(p.errorCode),
            uint256(OfferAcceptFacet.AcceptError.None),
            "unexpired offer clears the classifier"
        );
    }

    // ─── previewMatch classifier ────────────────────────────────────

    function testPreviewMatchReturnsOfferExpiredWhenLenderExpired() public {
        // Matching on: with it off, previewMatch reports the switch
        // before any offer-level verdict (#2812).
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        uint64 deadline = uint64(block.timestamp + ONE_HOUR);
        uint256 lenderId = _createLender(deadline);
        uint256 borrowerId = _createBorrower(0); // GTC borrower

        vm.warp(uint256(deadline) + 1);

        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lenderId, borrowerId, address(this), address(this));
        assertEq(
            uint256(r.errorCode),
            uint256(LibOfferMatch.MatchError.OfferExpired),
            "lender-side expiry surfaces in previewMatch"
        );
    }

    function testPreviewMatchReturnsOfferExpiredWhenBorrowerExpired() public {
        // Matching on: with it off, previewMatch reports the switch
        // before any offer-level verdict (#2812).
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        uint64 deadline = uint64(block.timestamp + ONE_HOUR);
        uint256 lenderId = _createLender(0); // GTC lender
        uint256 borrowerId = _createBorrower(deadline);

        vm.warp(uint256(deadline) + 1);

        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lenderId, borrowerId, address(this), address(this));
        assertEq(
            uint256(r.errorCode),
            uint256(LibOfferMatch.MatchError.OfferExpired),
            "borrower-side expiry surfaces in previewMatch"
        );
    }

    // ─── cancelOffer — creator path unchanged ───────────────────────

    function testCreatorCanStillCancelUnexpiredGTCOffer() public {
        uint256 id = _createLender(0);
        // #664 — the cancel cooldown applies to every fresh offer.
        vm.warp(block.timestamp + LibVaipakam.MIN_OFFER_CANCEL_DELAY);
        vm.prank(lender);
        OfferCancelFacet(address(diamond)).cancelOffer(id);

        LibVaipakam.Offer memory o =
            OfferCancelFacet(address(diamond)).getOffer(id);
        assertEq(o.creator, address(0), "offer storage cleared");
    }

    function testNonCreatorCannotCancelUnexpiredOffer() public {
        uint256 id = _createLender(0);
        // borrower is NOT the creator and the offer is GTC (never
        // expires) — must hit the new typed revert.
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                OfferCancelFacet.NotCreatorOrNotExpired.selector,
                lender,
                uint64(0)
            )
        );
        OfferCancelFacet(address(diamond)).cancelOffer(id);
    }

    function testNonCreatorCannotCancelGTTOfferBeforeExpiry() public {
        uint64 deadline = uint64(block.timestamp + ONE_HOUR);
        uint256 id = _createLender(deadline);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                OfferCancelFacet.NotCreatorOrNotExpired.selector,
                lender,
                deadline
            )
        );
        OfferCancelFacet(address(diamond)).cancelOffer(id);
    }

    // ─── cancelOffer — permissionless lazy-clear path ───────────────

    function testAnyoneCanCancelExpiredOfferAndRefundRoutesToCreator() public {
        uint64 deadline = uint64(block.timestamp + ONE_HOUR);
        uint256 id = _createLender(deadline);

        // Snapshot the lender's wallet balance before warp + clear so
        // we can compare the principal-refund destination.
        uint256 lenderBalBefore = _free(lender, mockERC20);
        uint256 cleanerBalBefore = _free(borrower, mockERC20);

        vm.warp(uint256(deadline) + 1);

        // borrower (NOT the creator) clears the expired offer.
        vm.prank(borrower);
        OfferCancelFacet(address(diamond)).cancelOffer(id);

        // The lender (creator) receives the full pre-vaulted principal
        // back; the cleaner sees no asset flow.
        uint256 lenderBalAfter = _free(lender, mockERC20);
        uint256 cleanerBalAfter = _free(borrower, mockERC20);

        assertEq(
            lenderBalAfter - lenderBalBefore,
            1000 ether,
            "refund routes to creator, not cleaner"
        );
        assertEq(
            cleanerBalAfter,
            cleanerBalBefore,
            "cleaner gets no asset kickback"
        );
    }

    function testCreatorCanCancelOwnExpiredOffer() public {
        uint64 deadline = uint64(block.timestamp + ONE_HOUR);
        uint256 id = _createLender(deadline);

        vm.warp(uint256(deadline) + 1);

        uint256 balBefore = _free(lender, mockERC20);

        vm.prank(lender);
        OfferCancelFacet(address(diamond)).cancelOffer(id);

        uint256 balAfter = _free(lender, mockERC20);
        assertEq(balAfter - balBefore, 1000 ether, "creator self-cancel refunds in full");
    }

    // ─── Cooldown bypass for expired offers ─────────────────────────

    function testExpiredOfferBypassesCancelCooldown() public {
        // Turn partialFillEnabled on so the cooldown becomes live, then
        // create an offer whose deadline is BEFORE the cooldown expiry.
        // The cleaner must succeed despite the cooldown still notionally
        // active for non-expired siblings.
        // The cooldown is governance-flipped; for this test we toggle
        // it via the diamond's ConfigFacet directly. If the flag is
        // already off (default), the test still passes — the bypass
        // branch just isn't load-bearing in that case.

        uint64 deadline = uint64(block.timestamp + 2);
        uint256 id = _createLender(deadline);

        // Move past expiry but stay BEFORE the MIN_OFFER_CANCEL_DELAY
        // window would have elapsed (5 seconds). The bypass is the
        // load-bearing thing here.
        vm.warp(uint256(deadline) + 1);
        assertLt(3, LibVaipakam.MIN_OFFER_CANCEL_DELAY, "still inside the wait");

        // Non-creator cleans up; expiry-bypass means the cooldown
        // check short-circuits to "skip" regardless of partialFillEnabled.
        vm.prank(borrower);
        OfferCancelFacet(address(diamond)).cancelOffer(id);

        LibVaipakam.Offer memory o =
            OfferCancelFacet(address(diamond)).getOffer(id);
        assertEq(o.creator, address(0), "offer cleared despite cooldown window");
    }

    // ─── #664: the cooldown no longer depends on the partial-fill flag ──

    /// A fresh, unfilled, unexpired offer cannot be cancelled inside the
    /// cooldown even with partial-fill matching switched OFF; past the
    /// cooldown the cancel lands.
    function testCancelCooldownAppliesWithPartialFillOff() public {
        ConfigFacet(address(diamond)).setPartialFillEnabled(false);
        uint256 id = _createLender(uint64(block.timestamp + ONE_HOUR));

        vm.prank(lender);
        vm.expectRevert(OfferCancelFacet.CancelCooldownActive.selector);
        OfferCancelFacet(address(diamond)).cancelOffer(id);

        vm.warp(block.timestamp + LibVaipakam.MIN_OFFER_CANCEL_DELAY);
        vm.prank(lender);
        OfferCancelFacet(address(diamond)).cancelOffer(id);
        assertEq(
            OfferCancelFacet(address(diamond)).getOffer(id).creator,
            address(0),
            "cancel lands once the cooldown has passed"
        );
    }

    // ─── #2529: the highest allocated position-NFT id ───────────────────────

    /// The offer's position NFT takes the next id, so the view reads it back;
    /// once the cancel retires it (#3205: the core never burns), the id stays
    /// at or below the view and the Diamond reports it retired.
    function testHighestTokenIdTracksAllocationAndBurn() public {
        VaipakamNFTFacet nft = VaipakamNFTFacet(address(diamond));
        uint256 before_ = nft.highestTokenId();
        uint256 id = _createLender(uint64(block.timestamp + ONE_HOUR));
        uint256 tokenId = OfferCancelFacet(address(diamond)).getOffer(id).positionTokenId;
        assertEq(tokenId, before_ + 1, "offer NFT takes the next id");
        assertEq(nft.highestTokenId(), tokenId);

        vm.warp(block.timestamp + LibVaipakam.MIN_OFFER_CANCEL_DELAY);
        vm.prank(lender);
        OfferCancelFacet(address(diamond)).cancelOffer(id);
        assertEq(nft.highestTokenId(), tokenId, "a retirement does not lower it");
        assertTrue(nft.isPositionRetired(tokenId), "retired, not never-minted");
    }

    // ─── #4365: the network number in position token ids ────────────────────

    /// Setting the base states it (`PositionTokenIdBaseSet`); the first
    /// position then takes base + 1 and the views read the base and that id back.
    function testTokenIdBaseNumbersIdsByNetwork() public {
        VaipakamNFTFacet nft = VaipakamNFTFacet(address(diamond));
        uint256 base = block.chainid * LibPositionTokenId.RANGE;
        vm.expectEmit(false, false, false, true, address(diamond));
        emit VaipakamNFTFacet.PositionTokenIdBaseSet(base);
        nft.setPositionTokenIdBase(base);
        assertEq(nft.positionTokenIdBase(), base);
        assertEq(nft.highestTokenId(), base, "nothing taken yet");
        uint256 id = _createLender(uint64(block.timestamp + ONE_HOUR));
        uint256 tokenId = OfferCancelFacet(address(diamond)).getOffer(id).positionTokenId;
        assertEq(tokenId, base + 1, "the first id is the base + 1");
        assertEq(nft.highestTokenId(), tokenId);
        assertLe(base + LibPositionTokenId.RANGE - 1, LibPositionTokenId.JS_SAFE_MAX);
    }

    function testTokenIdBaseRefusedTwice() public {
        VaipakamNFTFacet nft = VaipakamNFTFacet(address(diamond));
        uint256 base = block.chainid * LibPositionTokenId.RANGE;
        nft.setPositionTokenIdBase(base);
        vm.expectRevert(abi.encodeWithSelector(LibPositionTokenId.PositionTokenIdBaseAlreadySet.selector, base));
        nft.setPositionTokenIdBase(base);
    }

    function testTokenIdBaseRefusedAfterFirstId() public {
        VaipakamNFTFacet nft = VaipakamNFTFacet(address(diamond));
        _createLender(uint64(block.timestamp + ONE_HOUR));
        uint256 highest = nft.highestTokenId();
        vm.expectRevert(abi.encodeWithSelector(LibPositionTokenId.PositionTokenIdBaseAfterFirstId.selector, highest));
        nft.setPositionTokenIdBase(block.chainid * LibPositionTokenId.RANGE);
    }

    function testTokenIdBaseRefusedForAnotherNetwork() public {
        uint256 expected = block.chainid * LibPositionTokenId.RANGE;
        uint256 other = 8453 * LibPositionTokenId.RANGE;
        vm.expectRevert(
            abi.encodeWithSelector(LibPositionTokenId.PositionTokenIdBaseNotThisNetwork.selector, other, expected)
        );
        VaipakamNFTFacet(address(diamond)).setPositionTokenIdBase(other);
    }

    function testTokenIdBaseRefusedPastSafeIntegers() public {
        uint256 tooLarge = LibPositionTokenId.MAX_CHAIN_ID + 1;
        vm.chainId(tooLarge);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibPositionTokenId.PositionTokenIdChainIdTooLarge.selector, tooLarge, LibPositionTokenId.MAX_CHAIN_ID
            )
        );
        VaipakamNFTFacet(address(diamond)).setPositionTokenIdBase(tooLarge * LibPositionTokenId.RANGE);
        // The largest allowed network's whole range stays a safe integer.
        assertLe(
            (LibPositionTokenId.MAX_CHAIN_ID + 1) * LibPositionTokenId.RANGE - 1, LibPositionTokenId.JS_SAFE_MAX
        );
        assertGt((tooLarge + 1) * LibPositionTokenId.RANGE - 1, LibPositionTokenId.JS_SAFE_MAX);
    }

    function testTokenIdBaseAdminOnly() public {
        uint256 base = block.chainid * LibPositionTokenId.RANGE;
        vm.prank(lender);
        vm.expectRevert();
        VaipakamNFTFacet(address(diamond)).setPositionTokenIdBase(base);
    }

    /// The allocator refuses once the network's range is used, and never
    /// spills into the next network's range.
    function testTokenIdRangeFullRefused() public {
        TokenIdHarness h = new TokenIdHarness();
        uint256 base = block.chainid * LibPositionTokenId.RANGE;
        h.setBase(base);
        h.setHighest(base + LibPositionTokenId.RANGE - 2);
        assertEq(h.next(), base + LibPositionTokenId.RANGE - 1, "the last id in range");
        vm.expectRevert(
            abi.encodeWithSelector(
                LibPositionTokenId.PositionTokenIdRangeFull.selector, base, base + LibPositionTokenId.RANGE - 1
            )
        );
        h.next();
    }
}

/// @dev Runs `LibPositionTokenId` against its own copy of the storage.
contract TokenIdHarness {
    function setBase(uint256 base) external {
        LibPositionTokenId.setBase(LibVaipakam.storageSlot(), base);
    }

    function setHighest(uint256 id) external {
        LibVaipakam.storageSlot().nextTokenId = id;
    }

    function next() external returns (uint256) {
        return LibPositionTokenId.next(LibVaipakam.storageSlot());
    }
}
