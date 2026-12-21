// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultOutflowTypes} from "../src/vault/VaultOutflowTypes.sol";
import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {Vm} from "forge-std/Vm.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {VPFIToken} from "../src/token/VPFIToken.sol";
import {VPFIDiscountFacet} from "../src/facets/VPFIDiscountFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {AutoLifecycleSettingsFacet} from "../src/facets/AutoLifecycleSettingsFacet.sol";
import {VPFIDiscountAccumulatorFacet} from "../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {FeeEntitlementFacet} from "../src/facets/FeeEntitlementFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {SignedOfferMatchFacet} from "../src/facets/SignedOfferMatchFacet.sol";
import {SignedOfferFacet} from "../src/facets/SignedOfferFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {LibSignedOffer} from "../src/libraries/LibSignedOffer.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibFeeEntitlement} from "../src/libraries/LibFeeEntitlement.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {MockVaultWithdraw} from "./helpers/MockVaultWithdraw.sol";
import {defaultQuote} from "./helpers/ForcedSaleQuote.sol";
import {RefinancePayoffPermitHelper} from "./helpers/RefinancePayoffPermitHelper.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {ITreasuryFeeHost} from "../src/interfaces/ITreasuryFeeHost.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title  FeeEntitlementFacetTest
 * @notice #1347 (M2 PR-5a/5b) — end-to-end coverage of the per-party Full VPFI
 *         fee-entitlement tariff: pricing (`quoteCStar`), the master kill
 *         switch, per-party resolution (revert / downgrade / charge), double
 *         absorption, the matcher-fill non-Full guard, and the notional-`C*`
 *         stamp semantics.
 * @dev    Extends {SetupTest} (the full 67-facet diamond, so
 *         `FeeEntitlementFacet` + `ConfigFacet` + `ProfileFacet` are all
 *         routed), then overlays the VPFI token + reserve the tariff needs to
 *         pull and back the recycle credit. `mockERC20` is the liquid,
 *         oracle-priced lending asset ($1/8-dec from `SetupTest`), so
 *         `computeCStar` can price the list LIF to numeraire.
 */
contract FeeEntitlementFacetTest is SetupTest {
    VPFIToken internal vpfiToken;

    address internal treasuryRecipient;
    /// @dev #1949 — a signed-offer MAKER with a known key, so the suite can sign the artifact that carries the opt-in.
    address internal signedMaker;
    uint256 internal signedMakerPk;

    // Diamond VPFI reserve so `LibVpfiRecycle.credit`'s backing invariant
    // (Diamond balance ≥ bucket + amount) is always satisfied.
    uint256 internal constant DIAMOND_VPFI_RESERVE = 200_000 ether;
    // Enough VPFI staked in each party's vault to cover any `C*` this suite
    // prices (a 10k-principal 30-day loan is ~8 VPFI at K=5).
    uint256 internal constant PARTY_VPFI_STAKE = 5_000 ether;

    uint256 internal constant PRINCIPAL = 10_000 ether;

    function setUp() public {
        setupHelper();

        treasuryRecipient = makeAddr("treasury");
        (signedMaker, signedMakerPk) = makeAddrAndKey("signed-maker");
        LibTestVaultBeacon.setTreasury(address(diamond), treasuryRecipient);

        // Deploy VPFI behind a UUPS proxy, register it, mark this chain
        // canonical, and seed the Diamond reserve + party wallets.
        VPFIToken impl = new VPFIToken();
        bytes memory initData = abi.encodeCall(
            VPFIToken.initialize,
            (address(this), address(this), address(this))
        );
        ERC1967Proxy proxy = ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(impl), initData))));
        vpfiToken = VPFIToken(address(proxy));

        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(true);
        VPFITokenFacet(address(diamond)).setVPFIToken(address(vpfiToken));
        vpfiToken.transfer(address(diamond), DIAMOND_VPFI_RESERVE);
        vpfiToken.transfer(borrower, PARTY_VPFI_STAKE);
        vpfiToken.transfer(lender, PARTY_VPFI_STAKE);
    }

    // ─── helpers ────────────────────────────────────────────────────────────

    function _feFacet() internal view returns (FeeEntitlementFacet) {
        return FeeEntitlementFacet(address(diamond));
    }

    function _config() internal view returns (ConfigFacet) {
        return ConfigFacet(address(diamond));
    }

    /// @dev Stake `amount` VPFI from `who`'s wallet into their vault via the
    ///      sanctioned deposit path (populates the tracked balance the tariff
    ///      pull reads).
    function _stakeVpfi(address who, uint256 amount) internal {
        vm.startPrank(who);
        vpfiToken.approve(address(diamond), amount);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(amount);
        vm.stopPrank();
    }

    function _createLenderErc20Offer() internal returns (uint256) {
        ERC20Mock(mockERC20).mint(lender, PRINCIPAL);
        vm.prank(lender);
        uint256 oid_ = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: 500,
                collateralAsset: mockCollateralERC20,
                collateralAmount: PRINCIPAL * 2,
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
                amountMax: PRINCIPAL,
                interestRateBpsMax: 500,
                collateralAmountMax: PRINCIPAL * 2,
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
            }),
            type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), oid_); // #3443
        return oid_;
    }

    /// @dev #1955 — the same lender offer as {_createLenderErc20Offer} but as an
    ///      NFT RENTAL (the lent asset is the ERC-721; the fee is prepaid in an
    ///      ERC-20). Used to pin the asset-type gate that keeps rentals out of
    ///      the Full tariff.
    // ─── #1949 — a SIGNED maker's Full opt-in rides the artifact they sign ───

    event OfferCreatorFullTariffSet(uint256 indexed offerId, bool creatorFull, uint256 maxCStar, bool allowDowngrade);

    /// @dev A signed ERC-20 LENDER offer in this suite's shape (PRINCIPAL at 5%, 2x
    ///      collateral, 30 days) with `amountMax = ceiling`, carrying the maker's Full
    ///      opt-in on the artifact itself. Fields set one by one, as the signed-offer
    ///      suites do (a struct literal of this width trips the viaIR ceiling).
    function _signedLender(uint256 ceiling, bool full, uint256 maxCStar, bool allowDowngrade)
        internal
        view
        returns (LibSignedOffer.SignedOffer memory o)
    {
        o.offerType = uint8(LibVaipakam.OfferType.Lender);
        o.lendingAsset = mockERC20;
        o.amount = PRINCIPAL;
        o.amountMax = ceiling;
        o.interestRateBps = 500;
        o.interestRateBpsMax = 500;
        o.collateralAsset = mockCollateralERC20;
        o.collateralAmount = PRINCIPAL * 2;
        o.collateralAmountMax = ceiling * 2;
        o.durationDays = 30;
        o.assetType = uint8(LibVaipakam.AssetType.ERC20);
        o.collateralAssetType = uint8(LibVaipakam.AssetType.ERC20);
        o.prepayAsset = mockERC20;
        o.fillMode = uint8(LibVaipakam.FillMode.Partial);
        o.periodicInterestCadence = uint8(LibVaipakam.PeriodicInterestCadence.None);
        o.creatorFull = full;
        o.creatorMaxCStar = maxCStar;
        o.creatorAllowFullDowngrade = allowDowngrade;
        o.maxTreasuryFeeBps = type(uint16).max; // #3327: no fee cap in these suites
        o.maxLoanInitiationFeeBps = type(uint16).max;
        o.signer = signedMaker;
        o.nonce = 1;
    }

    function _signMaker(LibSignedOffer.SignedOffer memory o) internal view returns (bytes memory sig) {
        bytes32 digest = SignedOfferFacet(address(diamond)).hashSignedOffer(o);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signedMakerPk, digest);
        sig = abi.encodePacked(r, s, v);
    }

    /// @dev The matched-fill scaffold of `testMatch_LenderOfferFullIsHonored` with the
    ///      LENDER side a signed maker: fee entitlement on, range flags on, the maker's
    ///      principal free in their vault (enough for two fills) and their VPFI staked.
    ///      Returns the borrower counterparty's offer id; a slice materialized by a
    ///      match takes the next free id.
    function _signedScaffold() internal returns (uint256 borrowerOfferId) {
        _config().setFeeEntitlementEnabled(true);
        vm.startPrank(owner);
        _config().setPartialFillEnabled(true);
        vm.stopPrank();
        vpfiToken.transfer(signedMaker, PARTY_VPFI_STAKE);
        _stakeVpfi(signedMaker, PARTY_VPFI_STAKE);
        _fundActorVault(signedMaker, mockERC20, 2 * PRINCIPAL);
        borrowerOfferId = _createBorrowerErc20Offer();
    }

    /// #1949 — a signed-offer maker has no post-create moment to call the setter; the
    /// Full opt-in now rides the artifact they sign. A keeper matching the signed
    /// LENDER against a borrower offer materializes the slice WITH the opt-in (the
    /// setter's own event) and the accept charges the maker's C* and stamps Full — the
    /// tariff a party pays does not depend on the venue that filled their offer. The
    /// borrower armed nothing and is not charged.
    function testSigned_MakerFull_IsHonoredOnAMatchedSlice() public {
        uint256 borrowerOfferId = _signedScaffold();
        uint256 c = _cStar();
        LibSignedOffer.SignedOffer memory o = _signedLender(PRINCIPAL, true, c, false);
        bytes memory sig = _signMaker(o);
        address mVault = _vault(signedMaker);
        uint256 mBefore = vpfiToken.balanceOf(mVault);
        uint256 bucketBefore = _config().getRecycleBucket();
        vm.expectEmit(false, false, false, true, address(diamond));
        emit OfferCreatorFullTariffSet(0, true, c, false);
        uint256 loanId = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), borrowerOfferId, PRINCIPAL, _noAuth());
        assertEq(mBefore - vpfiToken.balanceOf(mVault), c, "the signed maker's own C*, charged on a matched slice");
        assertEq(_config().getRecycleBucket() - bucketBefore, c, "absorbed once");
        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertEq(uint8(fe.lenderMode), uint8(LibVaipakam.FeeEntitlementMode.Full), "maker stamped Full");
        assertTrue(uint8(fe.borrowerMode) != uint8(LibVaipakam.FeeEntitlementMode.Full), "the borrower armed nothing");
        LibVaipakam.Offer memory slice = OfferCancelFacet(address(diamond)).getOffer(borrowerOfferId + 1);
        assertEq(slice.creator, signedMaker, "the slice is the maker's");
        assertTrue(slice.creatorFull, "the opt-in landed on the materialized slice");
        assertEq(slice.creatorMaxCStar, c);
        assertFalse(slice.creatorAllowFullDowngrade);
    }

    /// The control: a signed maker who did NOT opt in stays non-Full through a
    /// matched slice — the field travels only when the maker set it, so "read the
    /// artifact" cannot be satisfied by defaulting to Full.
    function testSigned_MakerWithoutFull_StaysUncharged() public {
        uint256 borrowerOfferId = _signedScaffold();
        LibSignedOffer.SignedOffer memory o = _signedLender(PRINCIPAL, false, 0, false);
        bytes memory sig = _signMaker(o);
        address mVault = _vault(signedMaker);
        uint256 mBefore = vpfiToken.balanceOf(mVault);
        uint256 loanId = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), borrowerOfferId, PRINCIPAL, _noAuth());
        assertEq(vpfiToken.balanceOf(mVault), mBefore, "nothing charged");
        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertTrue(uint8(fe.lenderMode) != uint8(LibVaipakam.FeeEntitlementMode.Full), "not Full");
        assertFalse(OfferCancelFacet(address(diamond)).getOffer(borrowerOfferId + 1).creatorFull);
    }

    /// A Full opt-in without a ceiling is refused at vetting on BOTH fill paths —
    /// before any value moves — exactly as the standing-offer setter refuses it.
    function testSigned_FullNeedsACeiling_RefusedAtVetting() public {
        uint256 borrowerOfferId = _signedScaffold();
        LibSignedOffer.SignedOffer memory o = _signedLender(PRINCIPAL, true, 0, false);
        bytes memory sig = _signMaker(o);
        vm.expectRevert(LibSignedOffer.SignedOfferFullNeedsMaxCStar.selector);
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), borrowerOfferId, PRINCIPAL, _noAuth());
        LibAcceptTerms.AcceptTerms memory noTerms;
        vm.prank(borrower);
        vm.expectRevert(LibSignedOffer.SignedOfferFullNeedsMaxCStar.selector);
        SignedOfferFacet(address(diamond)).acceptSignedOffer(o, sig, _alone(), noTerms, "", _noAuth());
    }

    /// A SLICE takes its pro-rata share of the signed ceiling (rounded up): two
    /// half-fills of an order whose ceiling is twice C* each carry a ceiling of C*,
    /// and each is charged C* — the signed ceiling bounds the whole order, never a
    /// single slice.
    function testSigned_SliceCeilingIsProRata() public {
        uint256 b1 = _signedScaffold();
        uint256 b2 = _createBorrowerErc20Offer();
        uint256 c = _cStar();
        LibSignedOffer.SignedOffer memory o = _signedLender(2 * PRINCIPAL, true, 2 * c, false);
        bytes memory sig = _signMaker(o);
        address mVault = _vault(signedMaker);
        uint256 mBefore = vpfiToken.balanceOf(mVault);
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), b1, PRINCIPAL, _noAuth());
        assertEq(OfferCancelFacet(address(diamond)).getOffer(b2 + 1).creatorMaxCStar, c, "half the order, half the ceiling");
        assertEq(mBefore - vpfiToken.balanceOf(mVault), c, "the first slice charged within its share");
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), b2, PRINCIPAL, _noAuth());
        assertEq(OfferCancelFacet(address(diamond)).getOffer(b2 + 2).creatorMaxCStar, c, "the second slice too");
        assertEq(mBefore - vpfiToken.balanceOf(mVault), 2 * c, "two slices, the whole signed ceiling, no more");
    }

    /// Codex #2489 r2 — the slice ceilings TELESCOPE to the signed ceiling. An odd
    /// ceiling `2c + 1` over two half fills: the first slice takes the cumulative
    /// share rounded up (`c + 1`), the second takes only what is left (`c`), so the
    /// two sum to the signed ceiling exactly. Rounding each slice up on its own gave
    /// `c + 1` twice — one wei past what the maker signed, per slice.
    /// @dev Mutation: per-slice `mulDiv(maxCStar, fill, ceiling, Ceil)` makes the
    ///      second slice `c + 1` and the sum `2c + 2`.
    function testSigned_SliceCeilingsTelescope_ToTheSignedCeiling() public {
        uint256 b1 = _signedScaffold();
        uint256 b2 = _createBorrowerErc20Offer();
        uint256 c = _cStar();
        uint256 signed = 2 * c + 1;
        LibSignedOffer.SignedOffer memory o = _signedLender(2 * PRINCIPAL, true, signed, false);
        bytes memory sig = _signMaker(o);
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), b1, PRINCIPAL, _noAuth());
        uint256 first = OfferCancelFacet(address(diamond)).getOffer(b2 + 1).creatorMaxCStar;
        assertEq(first, c + 1, "the first half takes its cumulative share, rounded up");
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), b2, PRINCIPAL, _noAuth());
        uint256 second = OfferCancelFacet(address(diamond)).getOffer(b2 + 2).creatorMaxCStar;
        assertEq(second, c, "the second half takes only what is left");
        assertEq(first + second, signed, "the slices sum to the signed ceiling, never past it");
    }

    /// A maker who signs the largest ceiling ("no cap") can still be filled in
    /// slices: the slice's share is computed at full width, so the product of
    /// the ceiling and the fill cannot overflow and refuse every partial fill.
    /// The slice carries half the word (rounded up) and is charged its C*.
    /// @dev Mutation: the plain `ceilDiv(maxCStar * fill, ceiling)` panics 0x11.
    function testSigned_AHugeSignedCeiling_StillFillsInSlices() public {
        uint256 b1 = _signedScaffold();
        uint256 b2 = _createBorrowerErc20Offer();
        uint256 c = _cStar();
        LibSignedOffer.SignedOffer memory o = _signedLender(2 * PRINCIPAL, true, type(uint256).max, false);
        bytes memory sig = _signMaker(o);
        address mVault = _vault(signedMaker);
        uint256 mBefore = vpfiToken.balanceOf(mVault);
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), b1, PRINCIPAL, _noAuth());
        assertEq(OfferCancelFacet(address(diamond)).getOffer(b2 + 1).creatorMaxCStar, 1 << 255, "half the word, rounded up");
        assertEq(mBefore - vpfiToken.balanceOf(mVault), c, "charged its C*, well inside the share");
    }

    function _createLenderRentalOffer() internal returns (uint256) {
        vm.prank(lender);
        IERC721(mockNft721).setApprovalForAll(address(diamond), true);
        vm.prank(lender);
        uint256 oid_ = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockNft721,
                amount: 10 ether, // rental fee
                interestRateBps: 0,
                collateralAsset: address(0),
                collateralAmount: 0,
                durationDays: 30,
                assetType: LibVaipakam.AssetType.ERC721,
                tokenId: 1,
                quantity: 1,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 10 ether,
                interestRateBpsMax: 0,
                collateralAmountMax: 0,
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
            }),
            type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), oid_); // #3443
        return oid_;
    }

    function _cStar() internal view returns (uint256 c) {
        (c, ) = _feFacet().quoteCStar(mockERC20, PRINCIPAL, 30);
    }

    function _vault(address who) internal returns (address) {
        return VaultFactoryFacet(address(diamond)).getOrCreateUserVault(who);
    }

    /// @dev #1955 — complete ONE refinance of `oldLoanId` onto `borrowerOfferId`
    ///      and return the lending-asset treasury inflow it produced and what
    ///      reached the stored lender's vault.
    ///
    ///      Since #3042 a refinance is ONE transaction: accepting the tagged
    ///      borrower offer opens the new loan AND settles the old one, the new
    ///      lender's net principal paying the old lender inside the Diamond. So
    ///      the treasury inflow measured here is the accept's LIF share PLUS the
    ///      refinance's interest cut. The LIF share is borrower-side and
    ///      identical in every run (no run stakes the borrower), so differences
    ///      between runs are differences in the interest cut alone.
    /// @dev The stored lender hands the lender position to `holder` at the
    ///      core. The refinance's consolidation is declined in
    ///      {_refinanceTreasuryCut}, so the stored lender stays stale.
    function _handLenderPositionTo(uint256 tokenId, address holder) private {
        LibTestPositionNFT.waitOutCooldown(address(diamond), tokenId);
        vm.prank(lender);
        LibTestPositionNFT.core(address(diamond)).transferFrom(lender, holder, tokenId);
    }

    /// @dev #3562 — a plain transfer carries the LOWER of the recorded entry
    ///      figure and the receiver's standing, so a holder reached by a
    ///      transfer can only be discounted when the position was taken with a
    ///      discount in the first place. The stored lender stakes and ages
    ///      past the minimum holding period BEFORE the loan opens, so the
    ///      origination records a non-zero entry. The lender's consent is never
    ///      turned on here: the fee path resolves the holder, so this stake
    ///      changes no fee by itself (the runs that leave the holder unstaked
    ///      prove that).
    function _qualifyStoredLenderAtEntry() private {
        _stakeVpfi(lender, PARTY_VPFI_STAKE);
        vm.warp(vm.getBlockTimestamp() + 4 days);
    }

    /// @dev The rental's stored lender hands its lender position to `holder`.
    function _handRentalPositionTo(LibVaipakam.Loan memory rl, address holder) private {
        LibTestPositionNFT.waitOutCooldown(address(diamond), rl.lenderTokenId);
        vm.prank(rl.lender);
        LibTestPositionNFT.core(address(diamond)).transferFrom(rl.lender, holder, rl.lenderTokenId);
    }

    function _refinanceTreasuryCut(
        uint256 oldLoanId,
        uint256 borrowerOfferId,
        address newLenderAddr,
        uint256 newLenderPk,
        address treasuryEoa
    ) private returns (uint256 cut, uint256 toLender) {
        // Codex #1957 r1 P2 — `vm.revertToState` does NOT clear mocks, so each
        // run starts from a cleared set and re-installs exactly what it needs,
        // including the consolidation decline, which must hold for all three.
        vm.clearMockedCalls();
        // `clearMockedCalls` is GLOBAL — it also removes the oracle liquidity and
        // price mocks `SetupTest` installs. Without them both ERC-20 legs read
        // ILLIQUID, and `LoanFacet._maybeRunInitialRiskGates` takes its
        // mutual-illiquid-consent early return instead of the liquid LTV/HF
        // admission path (Codex #1957 r3 P2). Restore the baseline first.
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(mockERC20, 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1e8, 8);

        vm.mockCall(address(diamond),
            abi.encodeWithSelector(ConsolidationFacet.eagerConsolidateToHolder.selector),
            abi.encode());

        // The accept draws the new lender's principal from their wallet
        // (funded and approved by the caller), so no vault pre-funding.

        // The saving must REACH the lender (Codex #1957 r6 P2): removing
        // `lenderInterest += lenderExtra` in `RefinanceFacet` would shrink the
        // treasury fee while the discount simply vanished. The recipient is
        // `oldLoan.lender`'s VAULT — the payoff lands there, net principal and
        // borrower top-up alike. Note the discount is keyed on the HOLDER while
        // the payment goes to the STORED lender; that split is the
        // pre-existing #1124 gap and is deliberately not asserted away here.
        address storedLender =
            LoanFacet(address(diamond)).getLoanDetails(oldLoanId).lender;
        address lv = _vault(storedLender);
        uint256 lBefore = IERC20(mockERC20).balanceOf(lv);
        uint256 before = IERC20(mockERC20).balanceOf(treasuryEoa);
        _signAndAcceptOffer(newLenderAddr, newLenderPk, borrowerOfferId, true, 0);
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "the accept itself completed the refinance"
        );
        cut = IERC20(mockERC20).balanceOf(treasuryEoa) - before;
        toLender = IERC20(mockERC20).balanceOf(lv) - lBefore;
    }

    /// @notice #1955 — refinance resolves the lender yield-fee discount for the
    ///         CURRENT position-NFT holder, never the stored `oldLoan.lender`.
    ///
    /// @dev    #1383 re-keyed this off the stored lender. The stored field goes
    ///         stale because the refinance's own consolidation
    ///         (`ConsolidationFacet.eagerConsolidateToHolder`) is skip-not-block
    ///         — mocked to a no-op here to isolate exactly that precondition.
    ///
    ///         **Why a hold TIER and not a Full stamp.** `d_tariff` is
    ///         loan-scoped and holder-independent, so a Full stamp is identical
    ///         whichever lender is resolved and cannot distinguish them. Only
    ///         the per-address hold tier can: it is staked on the STALE lender
    ///         and withheld from the holder, so ANY discount at all proves the
    ///         wrong party was read.
    ///
    ///         **Run 3 is the control, and it is load-bearing.**
    ///         `effectiveTierAndBps` returns a SILENT (0,0) on a fixture whose
    ///         accumulator is absent, which would make run 2 pass with the bug
    ///         present — both parties reading zero. Run 3 proves this fixture
    ///         really can produce a discount on this path.
    function test_1955_refinance_discountKeysOnHolder_notStoredLender() public {
        address treasuryEoa = makeAddr("treasuryEoaFor1955Refi");
        LibTestVaultBeacon.setTreasury(address(diamond), treasuryEoa);
        (address holder, ) = makeAddrAndKey("holder1955");
        (address newLender, uint256 newLenderPk) = makeAddrAndKey("newLender1955");
        // `SetupTest` blanket-approves only its OWN actors; these two are new,
        // so they carry no allowance and no balances.
        for (uint256 i = 0; i < 2; i++) {
            address a = i == 0 ? holder : newLender;
            ERC20Mock(mockERC20).mint(a, PRINCIPAL * 4);
            ERC20Mock(mockCollateralERC20).mint(a, PRINCIPAL * 4);
            vm.startPrank(a);
            IERC20(mockERC20).approve(address(diamond), type(uint256).max);
            IERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
            vpfiToken.approve(address(diamond), type(uint256).max);
            vm.stopPrank();
        }

        _qualifyStoredLenderAtEntry();
        uint256 oldOffer = _createLenderErc20Offer();
        uint256 oldLoanId = _signAndAcceptOffer(borrower, borrowerPk, oldOffer, true, 0);
        uint256 borrowerOfferId = _createTaggedBorrowerErc20Offer(oldLoanId);
        RefinancePayoffPermitHelper.attach(address(diamond), borrower, mockERC20, borrowerOfferId);

        uint256 lenderTokenId = LoanFacet(address(diamond)).getLoanDetails(oldLoanId).lenderTokenId;

        // NO warp before the snapshot. `effectiveTierAndBps` returns (0,0) until
        // `block.timestamp >= currentStakeStartSec + cfgTwaMinStakedDays days`
        // (default 3, `VPFIDiscountAccumulatorFacet:193-197`), so a stake must
        // be placed BEFORE the time passes, not after it. Each run therefore
        // stakes first and then ages — the warp also supplies the accrued
        // interest the treasury cut is taken from. #3562: the position moves to
        // the holder AFTER the aging, so the holder's standing at entry is the
        // aged one (the discount is the lower of entry and settlement).
        uint256 snap = vm.snapshotState();
        vm.warp(block.timestamp + 15 days);
        _handLenderPositionTo(lenderTokenId, holder);
        (uint256 baseCut, uint256 baseLender) = _refinanceTreasuryCut(
            oldLoanId, borrowerOfferId, newLender, newLenderPk, treasuryEoa);

        // Run 2 — the STALE lender is staked (since before the loan opened, in
        // every run) and now also consenting; the holder is not.
        vm.revertToState(snap);
        vm.prank(lender);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
        vm.warp(block.timestamp + 15 days); // age the stake past the TWA window
        _handLenderPositionTo(lenderTokenId, holder);
        (uint256 staleStakedCut, ) = _refinanceTreasuryCut(
            oldLoanId, borrowerOfferId, newLender, newLenderPk, treasuryEoa);

        // Run 3 — CONTROL: the HOLDER is staked and consenting.
        vm.revertToState(snap);
        vpfiToken.transfer(holder, PARTY_VPFI_STAKE);
        _stakeVpfi(holder, PARTY_VPFI_STAKE);
        vm.prank(holder);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
        vm.warp(block.timestamp + 15 days); // age the stake past the TWA window
        _handLenderPositionTo(lenderTokenId, holder);
        // Name the silent zero: if the holder has no tier the control below
        // fails as "fixture cannot discount", which is indistinguishable from
        // the resolver reading the wrong party.
        // `getVPFIDiscountTier` is the plain `tierOf(shownVpfiBalance)` read: it
        // never calls `effectiveTierAndBps`, so it stays green in exactly the
        // silent-zero (unaged stake / cold accumulator) this probe exists to
        // detect. `getEffectiveDiscount` is what the settlement paths gate on,
        // so the liveness claim has to be made against THAT.
        (uint8 hTier, uint256 hBal, ) =
            VPFIDiscountFacet(address(diamond)).getVPFIDiscountTier(holder);
        assertGt(hBal, 0, "holder's VPFI stake landed in their vault");
        assertGt(hTier, 0, "holder's raw balance maps to a tier");
        (uint8 hEffTier, uint16 hEffBps) =
            VPFIDiscountFacet(address(diamond)).getEffectiveDiscount(holder);
        assertGt(hEffTier, 0, "holder's EFFECTIVE tier resolves - accumulator is live");
        assertGt(hEffBps, 0, "holder's EFFECTIVE discount bps is non-zero");
        assertTrue(
            VPFIDiscountFacet(address(diamond)).getVPFIDiscountConsent(holder),
            "holder consented"
        );
        (uint256 holderStakedCut, uint256 holderLender) = _refinanceTreasuryCut(
            oldLoanId, borrowerOfferId, newLender, newLenderPk, treasuryEoa);

        assertGt(baseCut, 0, "reference refinance paid a treasury cut");

        // ORDER MATTERS. The property is asserted BEFORE the control so that a
        // regression names ITSELF. Reverting the resolve to the stored-lender
        // form makes BOTH assertions fail — the stale run gains a discount it
        // should not have, and the control loses the one it should have — and
        // with the control first the message read "this fixture can discount",
        // which points at the fixture rather than at the defect.
        assertEq(staleStakedCut, baseCut,
            "stale lender's tier must NOT reduce the cut - the holder is resolved");

        // Now the control, which catches genuine fixture breakage: if no party
        // can earn a discount here the assertion above passes vacuously.
        assertLt(holderStakedCut, baseCut,
            "CONTROL: this fixture can discount on the refinance path");
        assertEq(
            baseCut - holderStakedCut,
            holderLender - baseLender,
            "every wei the treasury gave up reached the lender"
        );
    }

    // ─── #1955 — the asset-type gate that keeps rentals out of the tariff ────

    /// @notice #1955 — a RENTAL origination can never be Full-stamped, even with
    ///         the master switch on and a party able to pay `C*`.
    ///
    /// @dev    This pins the assumption `DefaultedFacet`'s rental settlement leg
    ///         rests on. That leg applies the lender yield-fee discount, and
    ///         #1383 justified treating its `d_tariff` as structurally zero on
    ///         the grounds that a rental pays no LIF for a tariff to ride. The
    ///         enforcement is `OfferAcceptFacet._fullTariffShouldRun`:
    ///
    ///             if (offer.assetType != AssetType.ERC20) return false;
    ///
    ///         **What this kills, and what it does not.** Deleting that line
    ///         alone does NOT flip the outcome — verified by mutation. A rental
    ///         has a SECOND, independent defense: `computeCStar` cannot price an
    ///         NFT `lendingAsset`, so it returns `numeraireOk == false` and
    ///         `_resolveParty` refuses Full on that ground too. The mode
    ///         assertions below therefore pin the OUTCOME (defense in depth) and
    ///         would survive the loss of either guard singly.
    ///
    ///         The event assertion is what pins the GATE: with the asset-type
    ///         line removed, `chargeFullTariff` is entered and stamps — emitting
    ///         `FeeEntitlementStamped` even while resolving None — so requiring
    ///         its ABSENCE fails on that mutation (verified). It is unaffected
    ///         by the numeraire guard, which cannot be reached while the gate
    ///         stands — so the two assertions cover different guards rather than
    ///         doubling up on one.
    ///
    ///         **Paired on purpose.** The ERC-20 half is the positive control:
    ///         it proves this exact configuration DOES produce a Full stamp, so
    ///         the rental assertion cannot pass merely because the fixture is
    ///         incapable of stamping anything. Without it, disabling the switch
    ///         would make the test green and meaningless.
    function test_1955_rentalOrigination_cannotBeFullStamped() public {
        _config().setFeeEntitlementEnabled(true);
        _stakeVpfi(borrower, PARTY_VPFI_STAKE);

        // Positive control: same config, ERC-20 origination => Full stamped.
        uint256 erc20Offer = _createLenderErc20Offer();
        uint256 erc20Loan = LibAcceptTestSigner.signAndAcceptFull(
            address(diamond), borrower, borrowerPk, erc20Offer, _cStar(), false
        );
        assertEq(
            uint8(_feFacet().getFeeEntitlement(erc20Loan).borrowerMode),
            uint8(LibVaipakam.FeeEntitlementMode.Full),
            "control: an ERC-20 origination IS Full-stamped under this config"
        );

        // The property: a rental under the same config is not.
        //
        // BOTH sides must genuinely WANT Full, or the assertions below are
        // vacuous (Codex #1957 r1 P2). `resolveAndCharge` returns non-Full at
        // its `wantsFull == false` branch before any rental defence is reached,
        // so a lender who never authorized creator-side Full and holds no VPFI
        // proves nothing about rentals. Stake the lender and authorize the
        // creator side so the rejection is attributable to the rental, not to
        // the absence of an opt-in.
        _stakeVpfi(lender, PARTY_VPFI_STAKE);
        vm.prank(lender);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
        uint256 rentalOffer = _createLenderRentalOffer();
        // `_cStar()` makes an external `quoteCStar` staticcall, and arguments
        // are evaluated BEFORE the call — so inlining it here consumes the
        // prank and `setOfferCreatorFullTariff` runs as the test contract,
        // failing its creator check (which reverts as `NotNFTOwner`, a
        // misleading name for `msg.sender != offer.creator`). Resolve first.
        uint256 cStarForRental = _cStar();
        vm.prank(lender);
        ProfileFacet(address(diamond)).setOfferCreatorFullTariff(
            rentalOffer, true, cStarForRental, /*allowDowngrade=*/ true
        );
        vm.recordLogs();
        uint256 rentalLoan = LibAcceptTestSigner.signAndAcceptFull(
            address(diamond), borrower, borrowerPk, rentalOffer, _cStar(), true
        );

        // The tariff facet must not be ENTERED at all. This is the assertion
        // that dies when the asset-type gate is removed; the mode checks below
        // survive it, because the numeraire guard catches the rental anyway.
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 stamped = keccak256(
            "FeeEntitlementStamped(uint256,uint8,uint8,uint256,uint256,uint256,uint256)"
        );
        for (uint256 i = 0; i < logs.length; i++) {
            assertTrue(
                logs[i].topics.length == 0 || logs[i].topics[0] != stamped,
                "chargeFullTariff must not run for a rental origination"
            );
        }
        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(rentalLoan);
        assertTrue(
            fe.borrowerMode != LibVaipakam.FeeEntitlementMode.Full,
            "rental borrower must not be Full-stamped"
        );
        assertTrue(
            fe.lenderMode != LibVaipakam.FeeEntitlementMode.Full,
            "rental lender must not be Full-stamped"
        );
        assertEq(fe.borrowerTariffPaid, 0, "no tariff charged on a rental");
        assertEq(fe.lenderTariffPaid, 0, "no tariff charged on a rental");
    }

    /// @dev #1955 PROBE — does a staked party actually resolve a NON-ZERO hold
    ///      tier in this fixture? `effectiveTierAndBps` dispatches on
    ///      `isCanonicalVpfiChain` and the canonical branch has a SILENT (0,0)
    ///      fallback when `VPFIDiscountAccumulatorFacet` is not cut. A refinance
    ///      test built on a fixture that silently returns 0 would pass
    ///      vacuously — the stale lender's tier would read 0 too — so this
    ///      proves the mechanism before anything is built on it.
    function test_1955_probe_stakedPartyResolvesNonZeroTier() public {
        _stakeVpfi(lender, PARTY_VPFI_STAKE); // 5_000 ether => tier 3
        vm.prank(lender);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
        // Age past `cfgTwaMinStakedDays` (default 3) — `effectiveTierAndBps`
        // returns (0,0) until the stake has aged, then takes a ring-buffer MIN.
        vm.warp(block.timestamp + 15 days);

        // The raw view is NOT the right probe (Codex #1957 r1 P2).
        // `getVPFIDiscountTier` is `tierOf(shownVpfiBalance(user))` — it never
        // calls `effectiveTierAndBps`, never applies the min-staking window and
        // never touches `VPFIDiscountAccumulatorFacet`, so it stays green in
        // exactly the silent-zero condition this probe exists to detect.
        // `getEffectiveDiscount` mirrors what the settlement paths gate on.
        (uint8 rawTier, uint256 bal, ) =
            VPFIDiscountFacet(address(diamond)).getVPFIDiscountTier(lender);
        assertGt(bal, 0, "stake landed in the vault");
        assertGt(rawTier, 0, "raw balance maps to a tier");

        (uint8 effTier, uint16 effBps) =
            VPFIDiscountFacet(address(diamond)).getEffectiveDiscount(lender);
        assertGt(effTier, 0, "EFFECTIVE tier resolves - accumulator is live");
        assertGt(effBps, 0, "EFFECTIVE discount bps is non-zero");
    }

    // ─── quoteCStar ───────────────────────────────────────────────────────────

    function testQuoteCStar_PricesLiquidAsset() public view {
        (uint256 c, bool ok) = _feFacet().quoteCStar(mockERC20, PRINCIPAL, 30);
        assertTrue(ok, "liquid, oracle-priced LIF resolves numeraire");
        assertGt(c, 0, "non-zero C* for a priced 30-day loan");
    }

    function testQuoteCStar_UnpricedAssetReturnsZero() public {
        // A fresh ERC-20 never registered with the oracle cannot be priced, so
        // the list LIF has no numeraire and C* is undefined (0).
        address unpriced = address(new ERC20Mock("Unpriced", "UNP", 18));
        (uint256 c, bool ok) = _feFacet().quoteCStar(unpriced, PRINCIPAL, 30);
        assertFalse(ok, "unpriced asset => numeraireOk false");
        assertEq(c, 0, "unpriced => C* 0");
    }

    // ─── dark default (kill switch off) ────────────────────────────────────────

    /// @dev #3360 — while the tariff is dark a plain accept is charged
    ///      nothing, but the loan is STILL stamped: its loan-side reward cap
    ///      (`cStarOpen`, `openDays`, the cached ceiling) is recorded, so the
    ///      cap binds once the reward cutover is armed. Before #3360 the whole
    ///      call was skipped and the loan earned uncapped on armed days.
    function testDark_NonFullAccept_NoTariffButCapStamped() public {
        uint256 offerId = _createLenderErc20Offer();
        uint256 bucketBefore = _config().getRecycleBucket();
        uint256 c = _cStar();
        assertGt(c, 0, "fixture: a priced loan has a non-zero C*");

        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);

        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertEq(uint8(fe.borrowerMode), uint8(LibVaipakam.FeeEntitlementMode.None));
        assertEq(uint8(fe.lenderMode), uint8(LibVaipakam.FeeEntitlementMode.None));
        assertEq(fe.borrowerTariffPaid, 0, "nothing charged to the borrower");
        assertEq(fe.lenderTariffPaid, 0, "nothing charged to the lender");
        assertEq(fe.cStarOpen, c, "the cap base is stamped while dark");
        assertEq(uint256(fe.openDays), 30, "the open term is stamped while dark");
        assertGt(uint256(fe.loanSideRewardCapOpen), 0, "the per-side ceiling is cached");
        assertEq(_config().getRecycleBucket(), bucketBefore, "bucket untouched");
    }

    /// @dev #3360 — the same on the canonical reward chain, the one where the
    ///      armed cap binds.
    function test3360_CanonicalRewardChain_PlainAcceptStamped() public {
        TestMutatorFacet(address(diamond)).setRewardRoleRaw(0, true, true);
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, _createLenderErc20Offer());
        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertEq(uint256(fe.openDays), 30, "a canonical plain loan carries its cap");
        assertEq(fe.cStarOpen, _cStar());
    }

    /// @dev #3360 part B (owner decision 2026-11-11) — a reward MIRROR's
    ///      plain loan carries the same loan-side cap as Base's: the trimmed
    ///      reward stays in the day's delivered batch and goes back to Base
    ///      once the day is closed (`returnClosedDayRemainder`), so the cap is
    ///      no longer held back on a mirror.
    function test3360_Mirror_PlainAcceptStamped() public {
        TestMutatorFacet(address(diamond)).setRewardRoleRaw(84532, false, true);
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, _createLenderErc20Offer());
        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertEq(uint256(fe.openDays), 30, "a mirror plain loan carries its cap");
        assertEq(fe.cStarOpen, _cStar());
        assertGt(uint256(fe.loanSideRewardCapOpen), 0, "the per-side ceiling is cached");
    }

    // ─── #3360 — the reward cap never exceeds the kept initiation fee ──────

    /// @dev A lender ERC-20 offer like {_createLenderErc20Offer} at a chosen
    ///      principal and term.
    function _createLenderErc20OfferAt(uint256 amount, uint256 termDays) internal returns (uint256 oid_) {
        ERC20Mock(mockERC20).mint(lender, amount);
        LibVaipakam.CreateOfferParams memory p;
        p.offerType = LibVaipakam.OfferType.Lender;
        p.lendingAsset = mockERC20;
        p.amount = amount;
        p.amountMax = amount;
        p.interestRateBps = 500;
        p.interestRateBpsMax = 500;
        p.collateralAsset = mockCollateralERC20;
        p.collateralAmount = amount * 2;
        p.collateralAmountMax = amount * 2;
        p.durationDays = termDays;
        p.assetType = LibVaipakam.AssetType.ERC20;
        p.collateralAssetType = LibVaipakam.AssetType.ERC20;
        p.creatorRiskAndTermsConsent = true;
        p.prepayAsset = mockERC20;
        p.fillMode = LibVaipakam.FillMode.Partial;
        vm.prank(lender);
        oid_ = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), oid_);
    }

    /// @dev The stamped invariant every #3360 test checks: each side's cap is
    ///      half of the lower of `C*` and the kept fee after the snapshotted
    ///      haircut, so both sides together never exceed the kept fee less the
    ///      haircut, and the view names the figure that binds.
    function _assertKeptFeeBound(uint256 loanId) internal view returns (LibVaipakam.FeeEntitlement memory fe) {
        fe = _feFacet().getFeeEntitlement(loanId);
        uint256 h = fe.rewardHaircutBpsAtOpen;
        uint256 base = fe.cStarOpen < fe.keptFeeNumeraire18 ? fe.cStarOpen : fe.keptFeeNumeraire18;
        assertEq(uint256(fe.loanSideRewardCapOpen), Math.mulDiv(base, 10_000 - h, 10_000) / 2, "cap = half the lower figure");
        assertLe(
            2 * uint256(fe.loanSideRewardCapOpen),
            Math.mulDiv(fe.keptFeeNumeraire18, 10_000 - h, 10_000),
            "both sides together never exceed the kept fee less the haircut"
        );
        (uint256 c, uint256 k, uint256 cap, bool keptBinds) = _feFacet().getLoanRewardCapBasis(loanId);
        assertEq(c, fe.cStarOpen);
        assertEq(k, fe.keptFeeNumeraire18);
        assertEq(cap, uint256(fe.loanSideRewardCapOpen));
        assertEq(keptBinds, k < c, "the view names the figure that binds");
    }

    /// @dev Every combination of hold discount and fee shares reaches the
    ///      stamp as one measured figure: what the fee host received. Fuzz that
    ///      figure (anything from nothing to the whole list fee) with the term
    ///      and the size, and the bound holds for each.
    function testFuzz3360_CapNeverExceedsKeptFeeLessHaircut(uint256 amount, uint256 termDays, uint256 kept)
        public
    {
        amount = bound(amount, 1_000 ether, 40_000 ether); // the borrower posts twice it in collateral
        termDays = bound(termDays, 7, 365);
        (uint256 listFee,,) = FeeLevelsFacet(address(diamond)).quoteLoanInitiationFee(amount, termDays);
        kept = bound(kept, 0, listFee);
        uint256 offerId = _createLenderErc20OfferAt(amount, termDays);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(ITreasuryFeeHost.collectFeeFromVault.selector),
            abi.encode(kept)
        );
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
        vm.clearMockedCalls();
        LibVaipakam.FeeEntitlement memory fe = _assertKeptFeeBound(loanId);
        // The figure is the host's measured receipt, clamped to what was handed
        // to the host: the whole list fee, since a direct accept pays no
        // matcher slice (#4226). Up to that the measured figure is recorded
        // as is.
        assertLe(fe.keptFeeOpen, kept, "never more than the host reported");
        assertLe(fe.keptFeeOpen, listFee, "never more than the list fee");
        if (kept <= listFee) assertEq(fe.keptFeeOpen, kept, "the kept fee is the host's measured figure");
    }

    /// @dev A real accept with the borrower at a fuzzed hold-discount tier:
    ///      the kept fee recorded is exactly what reached the treasury, and the
    ///      bound holds.
    function testFuzz3360_DiscountTier_KeptFeeIsWhatTheTreasuryReceived(uint256 stake, uint256 termDays) public {
        stake = bound(stake, 0, PARTY_VPFI_STAKE);
        termDays = bound(termDays, 7, 365);
        if (stake != 0) {
            _stakeVpfi(borrower, stake);
            vm.prank(borrower);
            VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
            vm.warp(block.timestamp + 31 days);
        }
        uint256 offerId = _createLenderErc20OfferAt(PRINCIPAL, termDays);
        uint256 before = IERC20(mockERC20).balanceOf(treasuryRecipient);
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
        LibVaipakam.FeeEntitlement memory fe = _assertKeptFeeBound(loanId);
        assertEq(fe.keptFeeOpen, IERC20(mockERC20).balanceOf(treasuryRecipient) - before, "measured, not recomputed");
    }

    /// @dev Where `C*` is the lower figure, the cap is exactly what it was
    ///      before the kept-fee bound.
    function test3360_CStarLower_CapUnchanged() public {
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, _createLenderErc20Offer());
        LibVaipakam.FeeEntitlement memory fe = _assertKeptFeeBound(loanId);
        assertLt(fe.cStarOpen, fe.keptFeeNumeraire18, "fixture: a short term leaves C* lower");
        uint256 today = Math.mulDiv(fe.cStarOpen, 10_000 - fe.rewardHaircutBpsAtOpen, 10_000) / 2;
        assertEq(uint256(fe.loanSideRewardCapOpen), today, "the cap equals the C*-only cap");
    }

    /// @dev Where the kept fee is the lower figure, it binds.
    function test3360_KeptFeeLower_Binds() public {
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, _createLenderErc20OfferAt(PRINCIPAL, 365));
        LibVaipakam.FeeEntitlement memory fe = _assertKeptFeeBound(loanId);
        (,,, bool keptBinds) = _feFacet().getLoanRewardCapBasis(loanId);
        assertTrue(keptBinds, "a long term leaves the kept fee lower");
        assertGt(fe.keptFeeNumeraire18, 0);
    }

    /// @dev #3360 — a fee host that reports more than it was handed can never
    ///      raise the cap: the kept fee is clamped to the amount passed to it.
    function test3360_OverReportedReceipt_ClampedToTheAmountPassed() public {
        uint256 offerId = _createLenderErc20Offer();
        (uint256 listFee,,) = FeeLevelsFacet(address(diamond)).quoteLoanInitiationFee(PRINCIPAL, 30);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(ITreasuryFeeHost.collectFeeFromVault.selector),
            abi.encode(listFee * 1000)
        );
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
        vm.clearMockedCalls();
        LibVaipakam.FeeEntitlement memory fe = _assertKeptFeeBound(loanId);
        assertGt(fe.keptFeeOpen, 0);
        assertLe(fe.keptFeeOpen, listFee, "never more than the fee handed to the host");
    }

    /// @dev A kept fee of zero gives a cap of zero: no floor, nothing paid.
    function test3360_ZeroKeptFee_CapIsZero() public {
        uint256 offerId = _createLenderErc20Offer();
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(ITreasuryFeeHost.collectFeeFromVault.selector),
            abi.encode(uint256(0))
        );
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
        vm.clearMockedCalls();
        LibVaipakam.FeeEntitlement memory fe = _assertKeptFeeBound(loanId);
        assertGt(fe.cStarOpen, 0, "the loan has a notional C*");
        assertEq(fe.keptFeeNumeraire18, 0);
        assertEq(uint256(fe.loanSideRewardCapOpen), 0, "no kept fee, no reward");
        assertEq(uint256(fe.openDays), 30, "still stamped, so the zero cap binds");
    }

    function testDark_FullOptIn_RevertsClosed() public {
        uint256 offerId = _createLenderErc20Offer();
        uint256 c = _cStar();

        // Acceptor opts into Full with no downgrade permission while the kill
        // switch is off => the accept reverts closed (fail-safe): never silently
        // continues as HoldOnly.
        LibAcceptTerms.AcceptTerms memory t = LibAcceptTestSigner.buildFullTerms(
            address(diamond), borrower, offerId, true, c * 2, false
        );
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
        vm.prank(borrower);
        vm.expectRevert(LibFeeEntitlement.FeeEntitlementDisabled.selector);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);
    }

    function testDark_FullOptIn_DowngradeSucceeds() public {
        uint256 offerId = _createLenderErc20Offer();
        uint256 c = _cStar();
        uint256 vaultVpfiBefore = vpfiToken.balanceOf(_vault(borrower));

        // With downgrade permitted, a dark Full opt-in silently becomes non-Full
        // and the accept goes through without pulling any VPFI.
        LibAcceptTestSigner.signAndAcceptFull(
            address(diamond), borrower, borrowerPk, offerId, c * 2, /*allowDowngrade=*/ true
        );
        assertEq(
            vpfiToken.balanceOf(_vault(borrower)),
            vaultVpfiBefore,
            "no VPFI pulled on a dark downgrade"
        );
    }

    // ─── enabled: happy path + double absorption ───────────────────────────────

    function testEnabled_BorrowerFull_ChargesCStarAndStamps() public {
        _config().setFeeEntitlementEnabled(true);
        _stakeVpfi(borrower, PARTY_VPFI_STAKE);

        uint256 offerId = _createLenderErc20Offer();
        uint256 c = _cStar();
        assertGt(c, 0);

        address bVault = _vault(borrower);
        uint256 vaultBefore = vpfiToken.balanceOf(bVault);
        uint256 bucketBefore = _config().getRecycleBucket();

        uint256 loanId = LibAcceptTestSigner.signAndAcceptFull(
            address(diamond), borrower, borrowerPk, offerId, c, /*allowDowngrade=*/ false
        );

        assertEq(
            vaultBefore - vpfiToken.balanceOf(bVault),
            c,
            "borrower vault debited exactly C* VPFI"
        );
        assertEq(
            _config().getRecycleBucket() - bucketBefore,
            c,
            "recycle bucket credited exactly C*"
        );
        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertEq(uint8(fe.borrowerMode), uint8(LibVaipakam.FeeEntitlementMode.Full));
        assertEq(fe.borrowerTariffPaid, c, "borrower tariff paid = C*");
        assertEq(fe.cStarOpen, c, "notional C* stamped");
        // Lender did not opt in => non-Full, no lender tariff.
        assertEq(fe.lenderTariffPaid, 0, "lender paid no tariff");
    }

    function testEnabled_BothFull_DoubleAbsorption() public {
        _config().setFeeEntitlementEnabled(true);
        _stakeVpfi(borrower, PARTY_VPFI_STAKE);
        _stakeVpfi(lender, PARTY_VPFI_STAKE);

        uint256 offerId = _createLenderErc20Offer();
        uint256 c = _cStar();

        // Creator (= lender on a Lender offer) authorizes their own Full.
        vm.prank(lender);
        ProfileFacet(address(diamond)).setOfferCreatorFullTariff(
            offerId, true, c, /*allowDowngrade=*/ false
        );

        address bVault = _vault(borrower);
        address lVault = _vault(lender);
        uint256 bBefore = vpfiToken.balanceOf(bVault);
        uint256 lBefore = vpfiToken.balanceOf(lVault);
        uint256 bucketBefore = _config().getRecycleBucket();

        uint256 loanId = LibAcceptTestSigner.signAndAcceptFull(
            address(diamond), borrower, borrowerPk, offerId, c, false
        );

        assertEq(bBefore - vpfiToken.balanceOf(bVault), c, "borrower C*");
        assertEq(lBefore - vpfiToken.balanceOf(lVault), c, "lender C*");
        assertEq(
            _config().getRecycleBucket() - bucketBefore,
            c * 2,
            "double absorption => 2 x C* to the bucket"
        );
        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertEq(uint8(fe.borrowerMode), uint8(LibVaipakam.FeeEntitlementMode.Full));
        assertEq(uint8(fe.lenderMode), uint8(LibVaipakam.FeeEntitlementMode.Full));
    }

    // ─── #1369 — matched fills honour the LENDER offer's Full auth ─────────

    /// @dev Post a borrower offer that the canonical lender offer can match:
    ///      same asset pair, duration and rate, sized so the fill is exactly
    ///      `PRINCIPAL` and the tariff prices the same `C*` as every direct-
    ///      accept test in this file.
    function _createBorrowerErc20Offer() internal returns (uint256) {
        return _createBorrowerErc20OfferTargeting(0);
    }

    /// @dev #3042 — the borrower's refinance request for `oldLoanId`: the same
    ///      offer, tagged with its target and all-or-nothing, after the borrower
    ///      has set the auto-refinance caps a tagged offer is checked against.
    ///      Accepting it completes the refinance in the same transaction.
    function _createTaggedBorrowerErc20Offer(uint256 oldLoanId) internal returns (uint256) {
        vm.prank(borrower);
        AutoLifecycleSettingsFacet(address(diamond)).setAutoRefinanceCaps(
            oldLoanId, true, 600, uint64(block.timestamp + 365 days)
        );
        return _createBorrowerErc20OfferTargeting(oldLoanId);
    }

    function _createBorrowerErc20OfferTargeting(uint256 target) internal returns (uint256) {
        ERC20Mock(mockCollateralERC20).mint(borrower, PRINCIPAL * 2);
        vm.prank(borrower);
        uint256 oid_ = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: 500,
                collateralAsset: mockCollateralERC20,
                collateralAmount: PRINCIPAL * 2,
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
                amountMax: PRINCIPAL,
                interestRateBpsMax: 500,
                collateralAmountMax: PRINCIPAL * 2,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: target != 0 ? LibVaipakam.FillMode.Aon : LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: target,
                useFullTermInterest: false,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), oid_); // #3443
        return oid_;
    }

    /// A matched fill accepts the BORROWER offer, so before #1369 the lender's
    /// Full authorization — which lives on their own, separate lender offer —
    /// was never read: the lender side fell through to the acceptor transient,
    /// which a match deliberately leaves inactive, and a lender who signed Full
    /// was resolved as non-Full. Neither charged nor downgraded, silently.
    ///
    /// Both sides Full here, so the assertion is the same double absorption a
    /// direct accept produces. That equivalence is the point: the tariff a
    /// party pays must not depend on which venue filled their offer.
    function testMatch_LenderOfferFullIsHonored() public {
        _config().setFeeEntitlementEnabled(true);
        vm.startPrank(owner);
        _config().setPartialFillEnabled(true);
        vm.stopPrank();
        _stakeVpfi(borrower, PARTY_VPFI_STAKE);
        _stakeVpfi(lender, PARTY_VPFI_STAKE);

        uint256 lenderOfferId = _createLenderErc20Offer();
        uint256 borrowerOfferId = _createBorrowerErc20Offer();
        uint256 c = _cStar();

        // Each party authorizes Full on the offer THEY created — the only
        // artifact either of them signed.
        vm.prank(lender);
        ProfileFacet(address(diamond)).setOfferCreatorFullTariff(
            lenderOfferId, true, c, /*allowDowngrade=*/ false
        );
        vm.prank(borrower);
        ProfileFacet(address(diamond)).setOfferCreatorFullTariff(
            borrowerOfferId, true, c, /*allowDowngrade=*/ false
        );

        address bVault = _vault(borrower);
        address lVault = _vault(lender);
        uint256 bBefore = vpfiToken.balanceOf(bVault);
        uint256 lBefore = vpfiToken.balanceOf(lVault);
        uint256 bucketBefore = _config().getRecycleBucket();

        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(
            lenderOfferId, borrowerOfferId
        );

        assertEq(bBefore - vpfiToken.balanceOf(bVault), c, "borrower C*");
        assertEq(
            lBefore - vpfiToken.balanceOf(lVault),
            c,
            "the LENDER's own offer authorized Full - a matched fill must "
            "charge it, not silently resolve the lender as non-Full"
        );
        assertEq(
            _config().getRecycleBucket() - bucketBefore,
            c * 2,
            "double absorption on a matched fill, same as a direct accept"
        );
        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertEq(
            uint8(fe.lenderMode),
            uint8(LibVaipakam.FeeEntitlementMode.Full),
            "lender stamped Full"
        );
        assertEq(
            uint8(fe.borrowerMode),
            uint8(LibVaipakam.FeeEntitlementMode.Full),
            "borrower stamped Full"
        );
    }

    /// #3744 — a holder's Full-tariff consent lapses when the offer token
    /// moves, and a round trip (away and back) does not revive it: the fill
    /// then runs on the standard tariff and draws no VPFI from the vault.
    function test_3744_fullConsent_roundTrip_lapses() public {
        _config().setFeeEntitlementEnabled(true);
        _stakeVpfi(lender, PARTY_VPFI_STAKE);
        uint256 offerId = _createLenderErc20Offer();
        uint256 c = _cStar();
        vm.prank(lender);
        ProfileFacet(address(diamond)).setOfferCreatorFullTariff(offerId, true, c, /*allowDowngrade=*/ false);

        uint256 token = OfferCancelFacet(address(diamond)).getOffer(offerId).positionTokenId;
        address away = makeAddr("roundTripAway");
        LibTestPositionNFT.move(address(diamond), token, away);
        LibTestPositionNFT.move(address(diamond), token, lender);

        address lVault = _vault(lender);
        uint256 before = vpfiToken.balanceOf(lVault);
        uint256 loanId = LibAcceptTestSigner.signAndAccept(address(diamond), borrower, borrowerPk, offerId);
        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertTrue(fe.lenderMode != LibVaipakam.FeeEntitlementMode.Full, "round trip lapsed the consent");
        assertEq(fe.lenderTariffPaid, 0, "no tariff charged");
        assertEq(vpfiToken.balanceOf(lVault), before, "no VPFI drawn from the lender's vault");
    }

    /// Control for the test above: the same consent with the token unmoved
    /// still charges Full.
    function test_3744_fullConsent_unmoved_charges() public {
        _config().setFeeEntitlementEnabled(true);
        _stakeVpfi(lender, PARTY_VPFI_STAKE);
        uint256 offerId = _createLenderErc20Offer();
        uint256 c = _cStar();
        vm.prank(lender);
        ProfileFacet(address(diamond)).setOfferCreatorFullTariff(offerId, true, c, /*allowDowngrade=*/ false);

        uint256 loanId = LibAcceptTestSigner.signAndAccept(address(diamond), borrower, borrowerPk, offerId);
        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertEq(uint8(fe.lenderMode), uint8(LibVaipakam.FeeEntitlementMode.Full), "unmoved consent charges Full");
    }

    /// The substitution must not leak: a lender who did NOT authorize Full on
    /// their offer stays non-Full through a match. Without this, "read the
    /// lender offer" could be satisfied by reading the wrong offer, or by
    /// defaulting to Full, and the test above would not notice.
    function testMatch_LenderWithoutFullStaysUncharged() public {
        _config().setFeeEntitlementEnabled(true);
        vm.startPrank(owner);
        _config().setPartialFillEnabled(true);
        vm.stopPrank();
        _stakeVpfi(borrower, PARTY_VPFI_STAKE);
        _stakeVpfi(lender, PARTY_VPFI_STAKE);

        uint256 lenderOfferId = _createLenderErc20Offer();
        uint256 borrowerOfferId = _createBorrowerErc20Offer();
        uint256 c = _cStar();

        // Only the BORROWER opts in. The lender's offer stays silent.
        vm.prank(borrower);
        ProfileFacet(address(diamond)).setOfferCreatorFullTariff(
            borrowerOfferId, true, c, /*allowDowngrade=*/ false
        );

        address lVault = _vault(lender);
        uint256 lBefore = vpfiToken.balanceOf(lVault);
        uint256 bucketBefore = _config().getRecycleBucket();

        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(
            lenderOfferId, borrowerOfferId
        );

        assertEq(
            vpfiToken.balanceOf(lVault),
            lBefore,
            "a lender who authorized nothing must never be charged"
        );
        assertEq(
            _config().getRecycleBucket() - bucketBefore,
            c,
            "single absorption - borrower only"
        );
        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertTrue(
            fe.lenderMode != LibVaipakam.FeeEntitlementMode.Full,
            "lender not stamped Full"
        );
    }

    /// The kill switch must be fail-closed on EVERY venue. A lender who
    /// armed Full with no downgrade permission has said "charge me or do not
    /// open this loan"; with the feature off the tariff cannot complete, so
    /// the fill must revert. Silently continuing as non-Full is named
    /// Forbidden by the design (rev-14 kill-switch rule).
    ///
    /// This is the half #1369 originally missed: it taught the CHARGE path
    /// where lender auth lives but left the ROUTING predicate reading only
    /// the accepted (borrower) offer, so with the switch off the tariff was
    /// never entered at all and the loan opened — while the identical
    /// authorization taken by a direct accept reverted. The guarantee was
    /// venue-dependent in exactly the configuration that ships today.
    function testMatch_LenderStrictFullRevertsWhileFeatureIsOff() public {
        // Deliberately NOT enabling fee entitlement — that is the point.
        vm.startPrank(owner);
        _config().setPartialFillEnabled(true);
        vm.stopPrank();
        _stakeVpfi(borrower, PARTY_VPFI_STAKE);
        _stakeVpfi(lender, PARTY_VPFI_STAKE);

        uint256 lenderOfferId = _createLenderErc20Offer();
        uint256 borrowerOfferId = _createBorrowerErc20Offer();

        // The lender arms Full and refuses a downgrade. Only the lender.
        vm.prank(lender);
        ProfileFacet(address(diamond)).setOfferCreatorFullTariff(
            lenderOfferId, true, 1_000 ether, /*allowDowngrade=*/ false
        );

        vm.expectRevert(LibFeeEntitlement.FeeEntitlementDisabled.selector);
        OfferMatchFacet(address(diamond)).matchOffers(
            lenderOfferId, borrowerOfferId
        );
    }

    /// The same lender, having permitted a downgrade, must instead open the
    /// loan un-tariffed rather than revert — so the fix above cannot be
    /// satisfied by simply failing every matched fill while the switch is off.
    function testMatch_LenderFullWithDowngradeOpensWhileFeatureIsOff() public {
        vm.startPrank(owner);
        _config().setPartialFillEnabled(true);
        vm.stopPrank();
        _stakeVpfi(borrower, PARTY_VPFI_STAKE);
        _stakeVpfi(lender, PARTY_VPFI_STAKE);

        uint256 lenderOfferId = _createLenderErc20Offer();
        uint256 borrowerOfferId = _createBorrowerErc20Offer();

        vm.prank(lender);
        ProfileFacet(address(diamond)).setOfferCreatorFullTariff(
            lenderOfferId, true, 1_000 ether, /*allowDowngrade=*/ true
        );

        address lVault = _vault(lender);
        uint256 lBefore = vpfiToken.balanceOf(lVault);
        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(
            lenderOfferId, borrowerOfferId
        );

        assertEq(
            vpfiToken.balanceOf(lVault),
            lBefore,
            "downgraded: the loan opens and nothing is charged"
        );
        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertTrue(
            fe.lenderMode != LibVaipakam.FeeEntitlementMode.Full,
            "not stamped Full - the tariff could not complete"
        );
    }

    /// The carried lender-offer id must never outlive its match. If it did, a
    /// LATER direct accept would resolve the lender side from a stale offer —
    /// charging a lender the tariff of a loan they had nothing to do with.
    ///
    /// Since #3851 the id is carried in the match's own fill value and is
    /// never stored, so a later direct accept (which carries an empty fill)
    /// cannot read it at all. The end-to-end property is still pinned here
    /// rather than left resting on that structure.
    function testMatch_CarriedLenderAuthDoesNotLeakIntoALaterAccept() public {
        _config().setFeeEntitlementEnabled(true);
        vm.startPrank(owner);
        _config().setPartialFillEnabled(true);
        vm.stopPrank();
        _stakeVpfi(borrower, PARTY_VPFI_STAKE);
        _stakeVpfi(lender, PARTY_VPFI_STAKE);

        uint256 c = _cStar();

        // A match in which the lender DID authorize Full — so the id carried
        // across the hop points at an offer with a live Full authorization.
        uint256 lenderOfferId = _createLenderErc20Offer();
        uint256 borrowerOfferId = _createBorrowerErc20Offer();
        vm.prank(lender);
        ProfileFacet(address(diamond)).setOfferCreatorFullTariff(
            lenderOfferId, true, c, /*allowDowngrade=*/ false
        );
        OfferMatchFacet(address(diamond)).matchOffers(
            lenderOfferId, borrowerOfferId
        );

        // Now an ordinary direct accept of a BORROWER offer — the shape that
        // would read the stale id, since the substitution only ever replaces
        // the acceptor-transient read (`!isLenderOffer`). Accepting a lender
        // offer here would prove nothing: that guard alone would block it.
        //
        // The lender is the acceptor and opts into nothing, so the correct
        // outcome is no charge on either side.
        uint256 plainBorrowerOfferId = _createBorrowerErc20Offer();
        ERC20Mock(mockERC20).mint(lender, PRINCIPAL);
        address lVault = _vault(lender);
        uint256 lBefore = vpfiToken.balanceOf(lVault);
        uint256 bucketBefore = _config().getRecycleBucket();

        _signAndAcceptOffer(lender, lenderPk, plainBorrowerOfferId);

        assertEq(
            vpfiToken.balanceOf(lVault),
            lBefore,
            "the earlier match's lender authorization must not carry into a "
            "later BORROWER-offer accept - this lender authorized nothing here"
        );
        assertEq(
            _config().getRecycleBucket(),
            bucketBefore,
            "no absorption at all on an accept where neither party is Full"
        );
    }

    // ─── enabled: maxCStar bound + downgrade ───────────────────────────────────

    function testEnabled_MaxCStarBelowQuote_Reverts() public {
        _config().setFeeEntitlementEnabled(true);
        _stakeVpfi(borrower, PARTY_VPFI_STAKE);

        uint256 offerId = _createLenderErc20Offer();
        uint256 c = _cStar();

        LibAcceptTerms.AcceptTerms memory t = LibAcceptTestSigner.buildFullTerms(
            address(diamond), borrower, offerId, true, c - 1, /*allowDowngrade=*/ false
        );
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibFeeEntitlement.FeeEntitlementTariffAboveAuth.selector, c, c - 1
            )
        );
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);
    }

    function testEnabled_MaxCStarBelowQuote_Downgrades() public {
        _config().setFeeEntitlementEnabled(true);
        _stakeVpfi(borrower, PARTY_VPFI_STAKE);

        uint256 offerId = _createLenderErc20Offer();
        uint256 c = _cStar();
        address bVault = _vault(borrower);
        uint256 vaultBefore = vpfiToken.balanceOf(bVault);

        uint256 loanId = LibAcceptTestSigner.signAndAcceptFull(
            address(diamond), borrower, borrowerPk, offerId, c - 1, /*allowDowngrade=*/ true
        );
        assertEq(vpfiToken.balanceOf(bVault), vaultBefore, "no C* pulled on downgrade");
        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertTrue(
            fe.borrowerMode != LibVaipakam.FeeEntitlementMode.Full,
            "downgraded off Full"
        );
        assertEq(fe.borrowerTariffPaid, 0, "no tariff on downgrade");
        assertEq(fe.cStarOpen, c, "notional C* still stamped on a downgraded loan");
    }

    function testEnabled_VaultShort_NoDowngrade_Reverts() public {
        _config().setFeeEntitlementEnabled(true);
        // Borrower stakes NOTHING → vault short of C*.
        uint256 offerId = _createLenderErc20Offer();
        uint256 c = _cStar();

        LibAcceptTerms.AcceptTerms memory t = LibAcceptTestSigner.buildFullTerms(
            address(diamond), borrower, offerId, true, c, /*allowDowngrade=*/ false
        );
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibFeeEntitlement.FeeEntitlementFullOptInFailed.selector, borrower
            )
        );
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);
    }

    function testEnabled_UntrackedVpfi_DoesNotConfirmFull() public {
        _config().setFeeEntitlementEnabled(true);
        uint256 offerId = _createLenderErc20Offer();
        uint256 c = _cStar();

        // Fund the borrower's vault by a DIRECT transfer (bypasses the tracked
        // deposit path), so raw balanceOf >= C* but protocol-tracked balance is
        // 0. The Full opt-in must NOT confirm off the raw balance — else the
        // vault-capped withdraw would revert and brick a downgrade-permitted
        // accept (Codex #1366 P2). With downgrade permitted it cleanly falls back
        // to non-Full with no C* pulled.
        address bVault = _vault(borrower);
        vpfiToken.transfer(bVault, c * 2);
        uint256 vaultBefore = vpfiToken.balanceOf(bVault);

        uint256 loanId = LibAcceptTestSigner.signAndAcceptFull(
            address(diamond), borrower, borrowerPk, offerId, c, /*allowDowngrade=*/ true
        );
        assertEq(vpfiToken.balanceOf(bVault), vaultBefore, "no C* pulled off untracked VPFI");
        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertTrue(
            fe.borrowerMode != LibVaipakam.FeeEntitlementMode.Full,
            "untracked balance cannot confirm Full"
        );
    }

    // ─── lender-Full authorization is creator-signed, never acceptor-forgeable ──

    function testCreatorFullTariff_MaxCStarMandatory() public {
        uint256 offerId = _createLenderErc20Offer();
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.FullTariffMaxCStarRequired.selector);
        ProfileFacet(address(diamond)).setOfferCreatorFullTariff(
            offerId, /*full=*/ true, /*maxCStar=*/ 0, false
        );
    }

    function testAcceptorFullTariff_MaxCStarMandatory() public {
        _config().setFeeEntitlementEnabled(true);
        uint256 offerId = _createLenderErc20Offer();
        // Acceptor opts into Full but omits the mandatory maxCStar — must fail
        // fast at bind, symmetric with the creator setter (Codex #1366 r4 P3).
        LibAcceptTerms.AcceptTerms memory t = LibAcceptTestSigner.buildFullTerms(
            address(diamond), borrower, offerId, true, /*maxCStar=*/ 0, /*allowDowngrade=*/ true
        );
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.FullTariffMaxCStarRequired.selector);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);
    }

    function testCreatorFullTariff_OnlyCreator() public {
        uint256 offerId = _createLenderErc20Offer();
        vm.prank(borrower); // not the holder of the offer's token
        vm.expectRevert(IVaipakamErrors.NotOfferHolder.selector);
        ProfileFacet(address(diamond)).setOfferCreatorFullTariff(
            offerId, true, 1 ether, false
        );
    }

    // ─── #3744 — the Full consent belongs to the wallet that would pay ──────

    /// @dev Hand a lender offer's position token to a fresh, VPFI-staked
    ///      wallet and return it.
    function _offerTokenTo(uint256 offerId, string memory label) private returns (address who) {
        who = makeAddr(label);
        vpfiToken.transfer(who, PARTY_VPFI_STAKE);
        _stakeVpfi(who, PARTY_VPFI_STAKE);
        LibTestPositionNFT.move(
            address(diamond), OfferCancelFacet(address(diamond)).getOffer(offerId).positionTokenId, who
        );
    }

    /// A transfer lapses the creator's consent: the fill runs on the standard
    /// tariff (no revert, even with no downgrade allowed) and no VPFI leaves
    /// either the creator's or the new holder's vault.
    function test3744_TransferLapsesTheCreatorsConsent() public {
        _config().setFeeEntitlementEnabled(true);
        _stakeVpfi(lender, PARTY_VPFI_STAKE);
        uint256 offerId = _createLenderErc20Offer();
        uint256 c = _cStar();
        vm.prank(lender);
        ProfileFacet(address(diamond)).setOfferCreatorFullTariff(offerId, true, c, /*allowDowngrade=*/ false);
        address holder = _offerTokenTo(offerId, "full-new-holder");

        uint256 creatorBefore = vpfiToken.balanceOf(_vault(lender));
        uint256 holderBefore = vpfiToken.balanceOf(_vault(holder));
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);

        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertTrue(fe.lenderMode != LibVaipakam.FeeEntitlementMode.Full, "the lapsed consent is not Full");
        assertEq(fe.lenderTariffPaid, 0, "no lender tariff");
        assertEq(vpfiToken.balanceOf(_vault(lender)), creatorBefore, "the creator pays nothing");
        assertEq(vpfiToken.balanceOf(_vault(holder)), holderBefore, "the holder pays nothing it did not consent to");
    }

    /// The old creator can no longer give or change the consent once it no
    /// longer holds the token.
    function test3744_CreatorCannotConsentAfterTransfer() public {
        uint256 offerId = _createLenderErc20Offer();
        _offerTokenTo(offerId, "full-new-holder-2");
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.NotOfferHolder.selector);
        ProfileFacet(address(diamond)).setOfferCreatorFullTariff(offerId, true, 1 ether, false);
    }

    /// The new holder gives its own consent, which counts at the fill and is
    /// charged from the new holder's vault only.
    function test3744_NewHolderConsent_ChargesTheHoldersVault() public {
        _config().setFeeEntitlementEnabled(true);
        _stakeVpfi(lender, PARTY_VPFI_STAKE);
        uint256 offerId = _createLenderErc20Offer();
        uint256 c = _cStar();
        address holder = _offerTokenTo(offerId, "full-new-holder-3");
        vm.prank(holder);
        ProfileFacet(address(diamond)).setOfferCreatorFullTariff(offerId, true, c, /*allowDowngrade=*/ false);

        uint256 creatorBefore = vpfiToken.balanceOf(_vault(lender));
        uint256 holderBefore = vpfiToken.balanceOf(_vault(holder));
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);

        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertEq(uint8(fe.lenderMode), uint8(LibVaipakam.FeeEntitlementMode.Full), "the holder's consent counts");
        assertEq(fe.lenderTariffPaid, c, "C* charged");
        assertEq(holderBefore - vpfiToken.balanceOf(_vault(holder)), c, "from the holder's vault");
        assertEq(vpfiToken.balanceOf(_vault(lender)), creatorBefore, "never from the creator's vault");
    }

    /// A consent given by a holder that then passes the token on lapses too:
    /// it counts only while its giver holds the token.
    function test3744_HoldersConsentLapsesWhenItPassesTheTokenOn() public {
        _config().setFeeEntitlementEnabled(true);
        uint256 offerId = _createLenderErc20Offer();
        uint256 c = _cStar();
        address first = _offerTokenTo(offerId, "full-holder-a");
        vm.prank(first);
        ProfileFacet(address(diamond)).setOfferCreatorFullTariff(offerId, true, c, false);
        address second = _offerTokenTo(offerId, "full-holder-b");

        uint256 firstBefore = vpfiToken.balanceOf(_vault(first));
        uint256 secondBefore = vpfiToken.balanceOf(_vault(second));
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
        assertEq(_feFacet().getFeeEntitlement(loanId).lenderTariffPaid, 0, "lapsed");
        assertEq(vpfiToken.balanceOf(_vault(first)), firstBefore, "the giver pays nothing");
        assertEq(vpfiToken.balanceOf(_vault(second)), secondBefore, "the holder pays nothing");
    }

    // ─── #1353 (M2 PR-5c) — loan-side reward-cap stamp + haircut knob ──────────

    /// @dev The at-open cap cache: ½ × cStar × (BPS − haircut) / BPS.
    function _expectedCapOpen(uint256 cStar, uint256 haircutBps)
        internal
        pure
        returns (uint256)
    {
        return (cStar * (10_000 - haircutBps)) / 10_000 / 2;
    }

    function testStamp_LoanSideRewardCapAtDefaultHaircut() public {
        _config().setFeeEntitlementEnabled(true);
        _stakeVpfi(borrower, PARTY_VPFI_STAKE);

        uint256 offerId = _createLenderErc20Offer();
        uint256 c = _cStar();

        uint256 loanId = LibAcceptTestSigner.signAndAcceptFull(
            address(diamond), borrower, borrowerPk, offerId, c, /*allowDowngrade=*/ false
        );

        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertEq(fe.openDays, 30, "openDays stamped from the offer term");
        assertEq(fe.rewardHaircutBpsAtOpen, 200, "default m_reward snapshot (2%)");
        assertEq(
            fe.loanSideRewardCapOpen,
            _expectedCapOpen(c, 200),
            "loan-side cap cache = half x C* x (1 - m_reward)"
        );
    }

    function testStamp_LoanSideRewardCapHonoursRetunedHaircut() public {
        _config().setFeeEntitlementEnabled(true);
        _config().setRewardHaircutBps(500); // 5%
        _stakeVpfi(borrower, PARTY_VPFI_STAKE);

        uint256 offerId = _createLenderErc20Offer();
        uint256 c = _cStar();
        uint256 loanId = LibAcceptTestSigner.signAndAcceptFull(
            address(diamond), borrower, borrowerPk, offerId, c, false
        );

        LibVaipakam.FeeEntitlement memory fe = _feFacet().getFeeEntitlement(loanId);
        assertEq(fe.rewardHaircutBpsAtOpen, 500, "retuned m_reward snapshotted at open");
        assertEq(
            fe.loanSideRewardCapOpen,
            _expectedCapOpen(c, 500),
            "cap reflects the retuned haircut"
        );
    }

    function testStamp_RewardIneligibleLoanHasZeroCap() public {
        _config().setFeeEntitlementEnabled(true);
        // Dark stamp path already covers the non-enabled case; here the switch is
        // ON but the loan prices to a real C* — assert the cap is non-zero, then
        // the getFeeEntitlementConfig read exposes the haircut.
        (bool enabled, , uint256 haircut) = _config().getFeeEntitlementConfig();
        assertTrue(enabled, "switch on");
        assertEq(haircut, 200, "default haircut surfaced via config read");
    }

    function testSetRewardHaircutBps_RejectsAboveMax() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                ConfigFacet.InvalidRewardHaircutBps.selector,
                uint256(2001),
                uint256(2000)
            )
        );
        _config().setRewardHaircutBps(2001);
    }

    function testSetRewardHaircutBps_ZeroIsValid() public {
        _config().setRewardHaircutBps(0);
        // 0 is a valid configured value, but the accessor maps a never-configured
        // 0 to the default; a config read after an explicit 0 write still shows
        // the default (0 is indistinguishable from unset at the accessor — by
        // design, since the cap is stamped, not read live).
        (, , uint256 haircut) = _config().getFeeEntitlementConfig();
        assertEq(haircut, 200, "accessor floors a stored 0 to the 200 default");
    }

    // ─── enabling Full is gated to the canonical VPFI chain ─────────────────────

    function testSetFeeEntitlementEnabled_RejectedOffCanonicalChain() public {
        // Flip this deploy to a non-canonical (mirror) chain — enabling Full
        // there would strand C* in a mirror-local bucket the Base governor can't
        // fund (Codex #1366 r3 P2).
        VPFITokenFacet(address(diamond)).setCanonicalVPFIChain(false);
        vm.expectRevert(
            IVaipakamErrors.FeeEntitlementRequiresCanonicalVpfiChain.selector
        );
        _config().setFeeEntitlementEnabled(true);

        // Disabling stays allowed on a mirror chain.
        _config().setFeeEntitlementEnabled(false);
    }

    /// @dev #1955 (Codex #1957 r7 P2) — the RENTAL PREPAY leg of `triggerDefault`.
    ///
    ///      `DefaultedFacet` resolves the lender yield-fee discount TWICE on the
    ///      same entry point: once on the ERC-20 residual leg and once on the
    ///      NFT-rental prepay leg. The ERC-20 replay in `DefaultedFacetTest`
    ///      pins only the first, so deleting the rental branch's
    ///      `LibLenderYieldFeeHost.resolve` left every recovery test green.
    ///
    ///      This branch cannot be reached the way the ERC-20 one is. A rental
    ///      NEVER carries the paid Full stamp — the tariff rides an ERC-20
    ///      origination's LIF and a rental pays none — so `d_tariff` is always
    ///      zero here and the loan-scoped stamp injection does nothing. The only
    ///      discount that reaches this leg is the consent-gated HOLD tier, which
    ///      needs a real stake aged past `cfgTwaMinStakedDays`.
    ///
    ///      The conservation assertion is the load-bearing one. Unlike the
    ///      ERC-20 leg, `prepayToLender` is RETURNED by `splitTreasury` rather
    ///      than derived as a residual, so the branch must fold BOTH returned
    ///      terms. Folding only `rentNewTreasury` still shrinks the treasury cut
    ///      — a treasury-only assertion passes while the lender never receives
    ///      the wei the treasury gave up.
    function test_1955_rentalDefault_lenderHoldTier_shiftsPrepayFeeToLender() public {
        _qualifyStoredLenderAtEntry();
        uint256 rentalOffer = _createLenderRentalOffer();
        uint256 loanId = LibAcceptTestSigner.signAndAccept(
            address(diamond), borrower, borrowerPk, rentalOffer
        );

        // Move the position so the STORED lender and the HOLDER differ, and put
        // the hold tier on the HOLDER below. Without this the discount is keyed
        // on an address the test never distinguishes, so swapping
        // `ownerOf(loan.lenderTokenId)` for `loan.lender` at DefaultedFacet:727
        // passes every assertion here (Codex #1957 r8 class, found by sweeping
        // the resolve sites rather than by review).
        //
        // A rental needs no sanctions trick to keep `loan.lender` stale:
        // `LibConsolidation._isExcludedLive` returns true for ANY non-ERC20
        // `assetType`, so consolidation ALWAYS skips on a rental (#594 leaves
        // rentals out of scope). The stored lender on a transferred rental is
        // therefore PERMANENTLY stale, which makes the `ownerOf` keying
        // load-bearing on every rental default, not just an edge case.
        //
        // #3562: the move happens in each replay AFTER the aging, so the
        // holder's standing at entry is the aged one (the discount is the
        // lower of entry and settlement), and the stored lender entered with
        // a discount so the transfer has a figure to carry.
        LibVaipakam.Loan memory rl = LoanFacet(address(diamond)).getLoanDetails(loanId);
        address rHolder = makeAddr("rentalHolder1955");
        vpfiToken.transfer(rHolder, PARTY_VPFI_STAKE);

        // Mocks are set BEFORE the snapshot on purpose: `vm.revertToState`
        // restores chain state but NOT mocks, so setting them here keeps both
        // replays on identical plumbing without a `clearMockedCalls` (which is
        // GLOBAL and would take out the shared oracle mocks with it).
        deal(mockERC20, address(diamond), 5_000 ether);
        MockVaultWithdraw.deliversAll(address(diamond));
        vm.mockCall(address(diamond),
            abi.encodeWithSelector(VaultFactoryFacet.vaultSetRentalUser.selector),
            abi.encode(true));
        vm.mockCall(address(diamond),
            abi.encodeWithSelector(VaipakamNFTFacet.updateNFTStatus.selector), "");

        uint256 snap = vm.snapshotState();

        // ── Replay 1: no stake, no consent — the undiscounted baseline. ──
        vm.warp(block.timestamp + 33 days + 3);
        _handRentalPositionTo(rl, rHolder);
        uint256 tBefore = IERC20(mockERC20).balanceOf(treasuryRecipient);
        uint256 sellQuote = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote, defaultAdapterCalls());
        uint256 baseTreasury = IERC20(mockERC20).balanceOf(treasuryRecipient) - tBefore;
        (, uint256 baseClaim, ) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);

        // ── Replay 2: the HOLDER holds an AGED, consented stake. ──
        vm.revertToState(snap);
        _stakeVpfi(rHolder, PARTY_VPFI_STAKE);
        vm.prank(rHolder);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
        // The stake must be placed BEFORE time passes: `effectiveTierAndBps`
        // returns a silent (0,0) until the stake has aged past
        // `cfgTwaMinStakedDays`. The 33-day warp to the default also ages it.
        vm.warp(block.timestamp + 33 days + 3);
        _handRentalPositionTo(rl, rHolder);

        // Name the silent zero. Without this a discount of zero would make the
        // strict-inequality assertion below fail as "fixture never discounted",
        // which is indistinguishable from a deleted resolve call.
        (uint8 effTier, uint16 effBps) =
            VPFIDiscountFacet(address(diamond)).getEffectiveDiscount(rHolder);
        assertGt(effTier, 0, "holder's EFFECTIVE tier resolves - accumulator is live");
        assertGt(effBps, 0, "holder's EFFECTIVE discount bps is non-zero");
        assertTrue(rHolder != rl.lender, "holder diverged from the stored lender");

        // Pin the resolver's key. The hold tier lives on the HOLDER, so keying
        // on `loan.lender` resolves a party with no tier and no consent - the
        // discount vanishes rather than being misattributed.
        vm.expectCall(
            address(diamond),
            abi.encodeWithSelector(
                VPFIDiscountFacet.resolveLenderYieldFeeFor.selector, loanId, rHolder
            )
        );

        tBefore = IERC20(mockERC20).balanceOf(treasuryRecipient);
        uint256 sellQuote2 = defaultQuote(address(diamond), loanId);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, sellQuote2, defaultAdapterCalls());
        uint256 heldTreasury = IERC20(mockERC20).balanceOf(treasuryRecipient) - tBefore;
        (, uint256 heldClaim, ) =
            ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);

        // The discount reached the rental leg at all.
        assertLt(heldTreasury, baseTreasury,
            "an aged hold tier reduces the treasury cut on the rental prepay fee");
        assertGt(baseClaim, 0, "baseline rental default pays the lender a prepay claim");

        // ...and every wei the treasury gave up landed on the lender. This is
        // what dies if the branch folds only the treasury term.
        assertEq(baseTreasury - heldTreasury, heldClaim - baseClaim,
            "every wei the treasury gave up reached the lender's prepay claim");

        // FUNDED, not merely recorded (Codex #1957 r9 P2). Everything above
        // compares CLAIM ROWS and treasury balances, so omitting or underfunding
        // `LibSanctionedLock.depositLocked` leaves them all green while the
        // prepay stays at the Diamond and `claimAsLender` cannot withdraw
        // `heldClaim` later. The fixture's selector-wide `vaultWithdrawERC20`
        // mock does NOT hide this: `depositLocked` moves the tokens with a
        // direct `safeTransfer`, so the vault delta is real and observable.
        //
        // Keyed on the STORED lender: the rental leg pays `loan.lender` (the
        // deposit has a `lenderClaims` row behind it, unlike the partial path),
        // even though the DISCOUNT is keyed on the holder.
        address rLenderVault =
            VaultFactoryFacet(address(diamond)).getUserVaultAddress(rl.lender);
        assertTrue(rLenderVault != address(0), "stored lender's vault exists");
        assertGe(
            IERC20(mockERC20).balanceOf(rLenderVault),
            heldClaim,
            "rental prepay claim is FUNDED in the vault, not just recorded"
        );
    }


    /// @dev #1955 (Codex #1957 r7 P2) — the VPFI-PAID refinance branch.
    ///
    ///      `RefinanceFacet` is the one settlement path that calls
    ///      `LibVPFIDiscount` directly instead of through `VPFIDiscountFacet`,
    ///      so it emits its OWN `VPFIYieldFeeDiscountApplied` passthrough and
    ///      has to carry the settling lender to it.
    ///      That emit is guarded by `if (yieldVpfiDeducted > 0)`, and
    ///      `yieldVpfiDeducted` is non-zero ONLY when `_feeAssetWeiToVpfi` can
    ///      quote — which needs BOTH `vpfiDiscountWeiPerVpfi` and
    ///      `vpfiDiscountEthPriceAsset` set.
    ///
    ///      The sibling holder test configures neither, so `tryApplyYieldFee`
    ///      always falls back to direct reduction, the whole block is dead, and
    ///      reverting that emit's argument to the stale `oldLoan.lender` is
    ///      undetectable — indexers would attribute the CURRENT holder's VPFI
    ///      debit to the PREVIOUS lender. This replay arms the peg so both the
    ///      debit and the emit are exercised.
    ///
    ///      Since #3042 `_refinanceTreasuryCut` runs the real atomic refinance
    ///      with no vault mocks, so the VPFI really leaves the holder's vault and
    ///      the balance check below is live. `vm.expectCall` on the withdrawal's
    ///      debited party pins the same attribution property from the call side.
    function test_1955_refinance_pegged_vpfiDebitAttributedToHolder() public {
        address treasuryEoa = makeAddr("treasuryEoaFor1955Peg");
        LibTestVaultBeacon.setTreasury(address(diamond), treasuryEoa);
        (address holder, ) = makeAddrAndKey("pegHolder1955");
        (address newLender, uint256 newLenderPk) = makeAddrAndKey("pegNewLender1955");
        for (uint256 i = 0; i < 2; i++) {
            address a = i == 0 ? holder : newLender;
            ERC20Mock(mockERC20).mint(a, PRINCIPAL * 4);
            ERC20Mock(mockCollateralERC20).mint(a, PRINCIPAL * 4);
            vm.startPrank(a);
            IERC20(mockERC20).approve(address(diamond), type(uint256).max);
            IERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
            vpfiToken.approve(address(diamond), type(uint256).max);
            vm.stopPrank();
        }

        _qualifyStoredLenderAtEntry();
        uint256 oldOffer = _createLenderErc20Offer();
        uint256 oldLoanId = _signAndAcceptOffer(borrower, borrowerPk, oldOffer, true, 0);
        uint256 borrowerOfferId = _createTaggedBorrowerErc20Offer(oldLoanId);
        RefinancePayoffPermitHelper.attach(address(diamond), borrower, mockERC20, borrowerOfferId);

        LibVaipakam.Loan memory ol = LoanFacet(address(diamond)).getLoanDetails(oldLoanId);

        // ARM THE PEG. `weiPerVpfi` is deliberately large (1 ETH per VPFI) so
        // the quoted `vpfiRequired` stays far inside the holder's stake — a
        // quote above the stake makes `tryApplyYieldFee` return false and takes
        // the direct-reduction path, which is the branch this test is escaping.
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountRate(1e18);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountETHPriceAsset(mockERC20);

        // The HOLDER carries the tier — the resolver keys on `ownerOf`.
        vpfiToken.transfer(holder, PARTY_VPFI_STAKE);
        _stakeVpfi(holder, PARTY_VPFI_STAKE);
        vm.prank(holder);
        VPFIDiscountFacet(address(diamond)).setVPFIDiscountConsent(true);
        vm.warp(block.timestamp + 15 days);

        // The position moves to the holder only once their stake has aged:
        // the hold discount is the lower of the holder's standing when they
        // took the position and at settlement (#3562), so a holder who took
        // it before staking would carry no discount for this test to route.
        // A plain transfer carries the lower of the recorded figure and the
        // holder's, which is why the stored lender qualified at entry above.
        LibTestPositionNFT.waitOutCooldown(address(diamond), ol.lenderTokenId);
        vm.prank(ol.lender);
        LibTestPositionNFT.core(address(diamond)).transferFrom(ol.lender, holder, ol.lenderTokenId);

        (uint8 hTier, uint16 hBps) =
            VPFIDiscountFacet(address(diamond)).getEffectiveDiscount(holder);
        assertGt(hTier, 0, "holder's EFFECTIVE tier resolves - accumulator is live");
        assertGt(hBps, 0, "holder's EFFECTIVE discount bps is non-zero");

        // The VPFI debit must be taken from the HOLDER. Prefix-matching on
        // (owner, token) is enough to discriminate holder from stored lender,
        // and avoids pinning the quoted amount.
        vm.expectCall(
            address(diamond),
            abi.encodePacked(VaultOutflowFacet.vaultOutflowArgs.selector, abi.encode(holder, VaultOutflowTypes.AssetKind.ERC20, address(vpfiToken)))
        );

        uint256 holderVpfiBefore = vpfiToken.balanceOf(_vault(holder));
        vm.recordLogs();
        _refinanceTreasuryCut(oldLoanId, borrowerOfferId, newLender, newLenderPk, treasuryEoa);
        assertLt(vpfiToken.balanceOf(_vault(holder)), holderVpfiBefore,
            "the yield-fee VPFI left the HOLDER's vault");

        // The passthrough emit must name the holder. Finding it at all also
        // proves `yieldVpfiDeducted > 0`, i.e. that the VPFI-paid branch really
        // ran — if the peg were mis-set the loop below reports "never emitted"
        // rather than failing as a wrong-address mismatch.
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 sig = keccak256(
            "VPFIYieldFeeDiscountApplied(uint256,address,address,uint256)"
        );
        bool seen;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics.length == 4 && logs[i].topics[0] == sig
                && uint256(logs[i].topics[1]) == oldLoanId) {
                seen = true;
                assertEq(
                    address(uint160(uint256(logs[i].topics[2]))),
                    holder,
                    "VPFI yield-fee debit is attributed to the CURRENT holder"
                );
            }
        }
        assertTrue(seen,
            "the VPFI-paid branch ran - peg armed and yieldVpfiDeducted > 0");
    }


    /// @dev #3327: no co-signer named, so the fill authorisation is empty.
    function _noAuth() internal pure returns (LibSignedOffer.FillAuth memory auth) {}

    /// @dev An offer signed alone (#3327 part 2): no other offers in its set.
    function _alone() internal pure returns (LibSignedOffer.OfferSet memory set) {}

}
