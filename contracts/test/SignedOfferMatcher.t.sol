// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {Vm} from "forge-std/Vm.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {AutoLifecycleSettingsFacet} from "../src/facets/AutoLifecycleSettingsFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibOfferMatchExecute} from "../src/libraries/LibOfferMatchExecute.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {SignedOfferMatchFacet} from "../src/facets/SignedOfferMatchFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {SignedOfferFacet} from "../src/facets/SignedOfferFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {LibCollateralStamp} from "../src/libraries/LibCollateralStamp.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibOpeningAssets} from "../src/libraries/LibOpeningAssets.sol";
import {LibSignedOffer} from "../src/libraries/LibSignedOffer.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestFees} from "./helpers/LibTestFees.sol";

/**
 * @title  SignedOfferMatcherTest
 * @notice Targeted suite for #396 v0.6 — the keeper-matcher for signed
 *         offers (`SignedOfferMatchFacet.matchSignedOffer`).
 *
 * @dev    A keeper (`msg.sender`) fills a vault-backed signed offer against
 *         an on-chain counterparty offer, full or partial, earning the 1%
 *         LIF. Each call materializes EXACTLY the `fillAmount` slice as a
 *         single-value on-chain offer, routes it through the shared
 *         `executeMatch`, and decrements the off-chain
 *         `signedOfferFilled[orderHash]` ledger.
 *
 *         Setup posture mirrors `MatchOffersScaffoldTest` /
 *         `BorrowerPartialFillTest`: `partialFillEnabled` is ON in `setUp`
 *         (matchSignedOffer reverts `FunctionDisabled(3)` otherwise). The
 *         EIP-712 signing mirrors `SignedOfferBookTest`: hash via the
 *         on-chain `hashSignedOffer` view, `vm.sign(pk, digest)`, pack
 *         `(r,s,v)`.
 *
 *         Numbers use the SetupTest oracle convention ($1 per token, 18
 *         decimals on both legs). The signed offer is the LTV-safe
 *         1000-principal / 2000-collateral / 30-day / 5% shape, so the
 *         materialize → match → loan-init path clears the HF (>=1.5e18) /
 *         LTV gates `LibOfferMatch.previewMatch` enforces.
 *
 *         The keeper is a fresh actor with no KYC/country wiring — that is
 *         intentional: KYC enforcement is off on the retail deploy and the
 *         matcher is only sanctions-screened, so a plain EOA is a faithful
 *         keeper. The signer likewise needs no compliance wiring (signing
 *         IS consent; KYC enforcement is off).
 */
contract SignedOfferMatcherTest is SetupTest {
    address internal signer;
    uint256 internal signerPk;
    address internal keeper;

    // The LTV-safe shape (mirrors LoanFacetTest.testInitiateLoanSuccessful).
    // COLLATERAL is 2.0x PRINCIPAL to clear the #998 S15 LibOfferBounds floor
    // (collateral >= ~1.765x lending on liquid ERC-20 both-legs offers).
    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal constant COLLATERAL = 2000 ether;
    uint256 internal constant DURATION = 30;
    uint256 internal constant RATE_BPS = 500;

    function setUp() public {
        setupHelper();
        (signer, signerPk) = makeAddrAndKey("signer");
        keeper = makeAddr("keeper");

        // Flip every Range Orders Phase 1 + #102 kill-switch on so the
        // matcher code paths are reachable. The kill-switch case re-disables
        // `partialFillEnabled` in its own scope.
        vm.startPrank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        vm.stopPrank();
    }

    // ─── Signed-offer builders ─────────────────────────────────────────────

    /// @dev A vault-backed ERC-20 **Lender** signed offer. `amount` is the
    ///      MIN / single-value, `amountMax` the range max. `fillMode` is
    ///      Partial by default. Collateral range mirrors the principal range
    ///      pro-rata (2.0x), so every slice the matcher materializes clears
    ///      the LTV gate against an overlapping on-chain borrower offer.
    function _lenderSignedOffer(
        uint256 nonce,
        uint256 amount,
        uint256 amountMax,
        LibVaipakam.FillMode fillMode
    ) internal view returns (LibSignedOffer.SignedOffer memory o) {
        o.offerType = uint8(LibVaipakam.OfferType.Lender);
        o.lendingAsset = mockERC20;
        o.amount = amount;
        o.amountMax = amountMax;
        o.interestRateBps = RATE_BPS;
        o.interestRateBpsMax = RATE_BPS + 100; // [500, 600] band
        o.collateralAsset = mockCollateralERC20;
        // #998 S15 LibOfferBounds floor: collateral >= ~1.765x lending (HF>=1.5
        // at init over the ~85% liq threshold) on liquid ERC-20 both-legs
        // offers. 2.0x clears the lender floor AND the borrower ceiling.
        o.collateralAmount = amount * 2; // 2.0x floor
        o.collateralAmountMax = amountMax * 2; // 2.0x ceiling
        o.durationDays = DURATION;
        o.assetType = uint8(LibVaipakam.AssetType.ERC20);
        o.collateralAssetType = uint8(LibVaipakam.AssetType.ERC20);
        o.prepayAsset = mockERC20;
        o.expiresAt = 0; // GTC
        o.fillMode = uint8(fillMode);
        o.periodicInterestCadence =
            uint8(LibVaipakam.PeriodicInterestCadence.None);
        o.refinanceTargetLoanId = 0;
        o.useFullTermInterest = false;
        o.maxTreasuryFeeBps = type(uint16).max; // #3327: no fee cap in these suites
        o.maxLoanInitiationFeeBps = type(uint16).max;
        o.signer = signer;
        o.nonce = nonce;
        o.deadline = 0; // GTC signature
    }

    /// @dev A vault-backed ERC-20 **Borrower** signed offer (mirror
    ///      direction). The signer pledges collateral; an on-chain lender
    ///      provides the principal.
    function _borrowerSignedOffer(
        uint256 nonce,
        uint256 amount,
        uint256 amountMax,
        LibVaipakam.FillMode fillMode
    ) internal view returns (LibSignedOffer.SignedOffer memory o) {
        o = _lenderSignedOffer(nonce, amount, amountMax, fillMode);
        o.offerType = uint8(LibVaipakam.OfferType.Borrower);
        o.maxLiqDiscountBps = 10_000; // #4475 — a bound of none
    }

    function _sign(LibSignedOffer.SignedOffer memory o)
        internal
        view
        returns (bytes memory sig)
    {
        bytes32 digest = SignedOfferFacet(address(diamond)).hashSignedOffer(o);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, digest);
        sig = abi.encodePacked(r, s, v);
    }

    function _orderHash(LibSignedOffer.SignedOffer memory o)
        internal
        view
        returns (bytes32)
    {
        return SignedOfferFacet(address(diamond)).signedOfferOrderHash(o);
    }

    // ─── On-chain counterparty offer builders ──────────────────────────────

    /// @dev Post an on-chain BORROWER offer (single-value) that overlaps a
    ///      lender slice of `amount`: matching asset legs, [500,600] rate
    ///      band, 30-day duration, 2.0x collateral. `creator` pre-funds the
    ///      collateral from their wallet (the offer-create chokepoint pulls
    ///      `collateralAmountMax` into the creator's vault).
    function _postBorrowerCounterparty(address creator, uint256 amount)
        internal
        returns (uint256 offerId)
    {
        LibVaipakam.CreateOfferParams memory p = _borrowerParams(amount);
        vm.prank(creator);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), offerId); // #3443
    }

    function _borrowerParams(uint256 amount) internal view returns (LibVaipakam.CreateOfferParams memory) {
        uint256 coll = amount * 2; // #998 S15 floor: 2.0x (was 1.5x)
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: LibVaipakam.OfferType.Borrower,
            lendingAsset: mockERC20,
            amount: amount,
            interestRateBps: RATE_BPS,
            collateralAsset: mockCollateralERC20,
            collateralAmount: coll,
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
            amountMax: amount, // single-value borrower counterparty
            interestRateBpsMax: RATE_BPS + 100,
            collateralAmountMax: coll,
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

    /// @dev Post an on-chain LENDER offer (single-value) of `amount` against
    ///      a borrower slice. `creator` pre-funds the principal from their
    ///      wallet (offer-create pulls `amountMax` into the creator's vault).
    function _postLenderCounterparty(address creator, uint256 amount)
        internal
        returns (uint256 offerId)
    {
        // 1.8x — just above the #998 S15 floor (~1.765x) and deliberately BELOW
        // the 2.0x borrower-signed floor, so the slice-floor tests still prove
        // the loan locks the signer's HIGHER collateral, not this lower lender
        // requirement. (A borrower-signed offer provides 2.0x >= this 1.8x, so
        // the match's collateral-required check still passes.)
        uint256 coll = (amount * 18) / 10; // 1.8x (was 1.5x pre-#998-S15)
        vm.prank(creator);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: amount,
                interestRateBps: RATE_BPS,
                collateralAsset: mockCollateralERC20,
                collateralAmount: coll,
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
                amountMax: amount, // single-value lender counterparty
                interestRateBpsMax: RATE_BPS + 100,
                collateralAmountMax: coll,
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
        LibTestTiming.waitOutTermsAge(address(diamond), offerId); // #3443
    }

    /// @dev Provision a fresh actor (KYC + country + diamond approvals + wallet
    ///      balance) so they can create an on-chain counterparty offer that
    ///      clears the compliance + funding chokepoints.
    function _newCounterparty(string memory name)
        internal
        returns (address actor)
    {
        actor = makeAddr(name);
        ERC20Mock(mockERC20).mint(actor, 100_000 ether);
        ERC20Mock(mockCollateralERC20).mint(actor, 100_000 ether);
        vm.prank(actor);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(actor);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(actor);
        ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(
            actor, LibVaipakam.KYCTier.Tier2
        );
    }

    // ─── 0. #3327 part 2: a match fills one offer of a signed set ─────────

    function test_3327_matchFillsOneOfferOfASet() public {
        LibSignedOffer.SignedOffer[] memory set = new LibSignedOffer.SignedOffer[](2);
        set[0] = _lenderSignedOffer(3327, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        set[1] = _lenderSignedOffer(3327, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        set[1].expiresAt = uint64(block.timestamp + 30 days);
        (uint8 v, bytes32 r, bytes32 s_) =
            vm.sign(signerPk, SignedOfferFacet(address(diamond)).hashSignedOfferSet(set));
        bytes memory sig = abi.encodePacked(r, s_, v);
        LibSignedOffer.OfferSet memory place;
        place.others = new bytes32[](1);
        place.others[0] = _orderHash(set[0]);
        place.index = 1;

        _fundActorVault(signer, mockERC20, PRINCIPAL);
        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL);

        LibSignedOffer.OfferSet memory wrong;
        wrong.others = place.others;
        wrong.index = 0;
        vm.prank(keeper);
        vm.expectRevert(LibSignedOffer.SignedOfferBadSignature.selector);
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(set[1], sig, wrong, borrowerOfferId, PRINCIPAL, _noAuth());

        vm.prank(keeper);
        uint256 loanId = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            set[1], sig, place, borrowerOfferId, PRINCIPAL, _noAuth()
        );
        assertGt(loanId, 0, "loan from the set's second offer");
        assertEq(SignedOfferFacet(address(diamond)).signedOfferFilledAmount(_orderHash(set[1])), PRINCIPAL, "its ledger");
        assertEq(SignedOfferFacet(address(diamond)).signedOfferFilledAmount(_orderHash(set[0])), 0, "the other stays open");
    }

    // ─── 1. Full match: signed LENDER × on-chain BORROWER ──────────────────

    function test_fullMatch_signedLender_onchainBorrower() public {
        // Single-value signed lender offer (amount == amountMax == ceiling).
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(1, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        bytes memory sig = _sign(o);
        bytes32 orderHash = _orderHash(o);

        // Signer's principal sits free in their vault.
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        // On-chain borrower counterparty (the real borrower).
        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL);

        // Keeper fills the whole ceiling.
        vm.prank(keeper);
        uint256 loanId = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), borrowerOfferId, PRINCIPAL, _noAuth()
        );

        assertGt(loanId, 0, "loan initiated");
        LibVaipakam.Loan memory loan =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.lender, signer, "lender = signed-offer signer");
        assertEq(loan.borrower, borrower, "borrower = on-chain offer creator");
        // The matcher is the keeper, NOT the diamond (internal-call preservation).
        assertEq(loan.matcher, keeper, "matcher = keeper");
        assertTrue(loan.matcher != address(diamond), "matcher not the diamond");
        assertEq(loan.principal, PRINCIPAL, "principal = full ceiling");
        assertEq(
            uint8(loan.status),
            uint8(LibVaipakam.LoanStatus.Active),
            "loan active"
        );

        // Off-chain ledger marks the full ceiling consumed.
        assertEq(
            SignedOfferFacet(address(diamond)).signedOfferFilledAmount(orderHash),
            PRINCIPAL,
            "ledger filled == ceiling"
        );
    }

    /// @notice PRC-531: a signed offer opens a loan only on the standings its
    ///         signer signed, whichever side signed and whichever way an asset
    ///         changed, though the posted offer agrees to them as they are now.
    function test_match_signersStandingOutOfDateIsRefused() public {
        uint256 start = vm.snapshotState();
        for (uint256 i; i < 4; ++i) {
            bool signedByLender = i % 2 == 0;
            bool nowLiquid = i / 2 == 1;
            LibVaipakam.LiquidityStatus standing =
                nowLiquid ? LibVaipakam.LiquidityStatus.Liquid : LibVaipakam.LiquidityStatus.Illiquid;
            LibSignedOffer.SignedOffer memory o = signedByLender
                ? _lenderSignedOffer(1, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial)
                : _borrowerSignedOffer(1, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
            o.collateralAssetIlliquid = nowLiquid;
            bytes memory sig = _sign(o);
            mockOracleLiquidity(mockCollateralERC20, standing);
            uint256 posted;
            if (signedByLender) {
                _fundActorVault(signer, mockERC20, PRINCIPAL);
                posted = _postBorrowerCounterparty(borrower, PRINCIPAL);
            } else {
                _fundActorVault(signer, mockCollateralERC20, PRINCIPAL * 2);
                posted = _postLenderCounterparty(lender, PRINCIPAL);
            }
            LibSignedOffer.FillAuth memory auth = _noAuth();
            LibSignedOffer.OfferSet memory set = _alone();
            vm.expectRevert(
                abi.encodeWithSelector(
                    LibOpeningAssets.AssetLiquidityNotAsAgreed.selector, mockCollateralERC20, standing
                )
            );
            vm.prank(keeper);
            SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, set, posted, PRINCIPAL, auth);
            vm.revertToState(start);
        }
    }

    /// @notice The SignedOfferMatched event fires with the right indexed
    ///         topics + fill amount. Checked separately so the topic
    ///         assertions don't clutter the state-assertion case above.
    function test_fullMatch_emitsSignedOfferMatched() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(2, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        bytes memory sig = _sign(o);
        bytes32 orderHash = _orderHash(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL);

        // Check indexed topics (orderHash, signer, matcher) + fillAmount in
        // data. sliceOfferId / counterpartyOfferId / loanId are not pinned
        // (don't assert data we can't predict deterministically here), so we
        // only check the topics + the trailing fillAmount via a partial
        // matcher: assert topics, skip exact data equality on the ids.
        vm.recordLogs();
        vm.prank(keeper);
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), borrowerOfferId, PRINCIPAL, _noAuth()
        );

        // Find the SignedOfferMatched log and assert its indexed topics.
        bytes32 sigTopic = keccak256(
            "SignedOfferMatched(bytes32,address,address,uint256,uint256,uint256,uint256)"
        );
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == sigTopic) {
                found = true;
                assertEq(logs[i].topics[1], orderHash, "topic: orderHash");
                assertEq(
                    address(uint160(uint256(logs[i].topics[2]))),
                    signer,
                    "topic: signer"
                );
                assertEq(
                    address(uint160(uint256(logs[i].topics[3]))),
                    keeper,
                    "topic: matcher"
                );
                // Trailing data word is fillAmount.
                (, , , uint256 fillAmount) =
                    abi.decode(logs[i].data, (uint256, uint256, uint256, uint256));
                assertEq(fillAmount, PRINCIPAL, "data: fillAmount");
            }
        }
        assertTrue(found, "SignedOfferMatched emitted");
    }

    // ─── 2. Partial → partial → close ──────────────────────────────────────

    function test_partialFills_thenConsumed() public {
        // Range lender offer: ceiling 3000, min slice 1000.
        uint256 ceiling = 3 * PRINCIPAL; // 3000 ether
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(3, PRINCIPAL, ceiling, LibVaipakam.FillMode.Partial);
        bytes memory sig = _sign(o);
        bytes32 orderHash = _orderHash(o);

        // Fund the signer's vault for the full ceiling (each slice draws a
        // portion of principal out at materialize time).
        _fundActorVault(signer, mockERC20, ceiling);

        // Three independent on-chain borrower counterparties, each sized to a
        // 1000 slice (borrower offers are single-fill, so each match needs its
        // own counterparty).
        address b1 = _newCounterparty("cp1");
        address b2 = _newCounterparty("cp2");
        address b3 = _newCounterparty("cp3");
        uint256 cp1 = _postBorrowerCounterparty(b1, PRINCIPAL);
        uint256 cp2 = _postBorrowerCounterparty(b2, PRINCIPAL);
        uint256 cp3 = _postBorrowerCounterparty(b3, PRINCIPAL);

        // ── Slice 1.
        vm.prank(keeper);
        uint256 loan1 = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), cp1, PRINCIPAL, _noAuth()
        );
        assertGt(loan1, 0, "slice 1 loan");
        assertEq(
            SignedOfferFacet(address(diamond)).signedOfferFilledAmount(orderHash),
            PRINCIPAL,
            "ledger after slice 1"
        );
        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(loan1).matcher,
            keeper,
            "slice 1 matcher = keeper"
        );

        // ── Slice 2.
        vm.prank(keeper);
        uint256 loan2 = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), cp2, PRINCIPAL, _noAuth()
        );
        assertGt(loan2, 0, "slice 2 loan");
        assertTrue(loan2 != loan1, "distinct loan ids");
        assertEq(
            SignedOfferFacet(address(diamond)).signedOfferFilledAmount(orderHash),
            2 * PRINCIPAL,
            "ledger after slice 2"
        );

        // ── Slice 3 consumes the residual ceiling.
        vm.prank(keeper);
        uint256 loan3 = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), cp3, PRINCIPAL, _noAuth()
        );
        assertGt(loan3, 0, "slice 3 loan");
        assertEq(
            SignedOfferFacet(address(diamond)).signedOfferFilledAmount(orderHash),
            ceiling,
            "ledger fully consumed"
        );

        // ── A further fill reverts SignedOfferConsumed.
        address b4 = _newCounterparty("cp4");
        uint256 cp4 = _postBorrowerCounterparty(b4, PRINCIPAL);
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferConsumed.selector, orderHash
            )
        );
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), cp4, PRINCIPAL, _noAuth()
        );
    }

    // ─── 3. Over-fill ──────────────────────────────────────────────────────

    function test_overFill_reverts() public {
        // Range lender offer: ceiling 2000.
        uint256 ceiling = 2 * PRINCIPAL;
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(4, PRINCIPAL, ceiling, LibVaipakam.FillMode.Partial);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, ceiling);

        uint256 borrowerOfferId =
            _postBorrowerCounterparty(borrower, ceiling + PRINCIPAL);

        // fillAmount exceeds the remaining (ceiling) → SignedOfferFillInvalid.
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferFillInvalid.selector,
                ceiling + PRINCIPAL, // fillAmount
                ceiling // remaining
            )
        );
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), borrowerOfferId, ceiling + PRINCIPAL, _noAuth()
        );
    }

    // ─── 4. AON signed offer ───────────────────────────────────────────────

    function test_aon_partialFill_reverts() public {
        // AON requires amount == amountMax (single-value); ceiling = PRINCIPAL.
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(5, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Aon);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        uint256 partialFill = PRINCIPAL / 2;
        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, partialFill);

        // A partial fill (< ceiling) on an AON offer reverts SignedOfferFillInvalid.
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferFillInvalid.selector,
                partialFill, // fillAmount
                PRINCIPAL // remaining (= ceiling, nothing filled yet)
            )
        );
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), borrowerOfferId, partialFill, _noAuth()
        );
    }

    function test_aon_fullFill_succeeds() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(6, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Aon);
        bytes memory sig = _sign(o);
        bytes32 orderHash = _orderHash(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL);

        vm.prank(keeper);
        uint256 loanId = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), borrowerOfferId, PRINCIPAL, _noAuth()
        );
        assertGt(loanId, 0, "AON full fill loan");
        LibVaipakam.Loan memory loan =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.lender, signer, "lender = signer");
        assertEq(loan.borrower, borrower, "borrower = counterparty");
        assertEq(
            SignedOfferFacet(address(diamond)).signedOfferFilledAmount(orderHash),
            PRINCIPAL,
            "AON ledger consumed"
        );
    }

    // ─── 5. Mirror direction: signed BORROWER × on-chain LENDER ────────────

    function test_mirror_signedBorrower_onchainLender() public {
        // Single-value signed borrower offer. The signer pledges collateral.
        LibSignedOffer.SignedOffer memory o =
            _borrowerSignedOffer(7, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        bytes memory sig = _sign(o);
        bytes32 orderHash = _orderHash(o);

        // Signer's COLLATERAL sits free in their vault (2.0x principal).
        _fundActorVault(signer, mockCollateralERC20, COLLATERAL);

        // On-chain lender counterparty (the real lender) provides principal.
        uint256 lenderOfferId = _postLenderCounterparty(lender, PRINCIPAL);

        vm.prank(keeper);
        uint256 loanId = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), lenderOfferId, PRINCIPAL, _noAuth()
        );

        assertGt(loanId, 0, "mirror loan initiated");
        LibVaipakam.Loan memory loan =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.borrower, signer, "borrower = signed-offer signer");
        assertEq(loan.lender, lender, "lender = on-chain offer creator");
        assertEq(loan.matcher, keeper, "matcher = keeper");
        assertEq(loan.principal, PRINCIPAL, "principal matches");
        assertEq(
            SignedOfferFacet(address(diamond)).signedOfferFilledAmount(orderHash),
            PRINCIPAL,
            "mirror ledger consumed"
        );
    }

    // ─── #4475 — the bound a signed borrower offer carries ─────────────────

    /// @dev Signed borrower offer with the opening-stamp bound `minLine` /
    ///      `maxDiscount`, matched by a keeper against an on-chain lender.
    function _signedBorrowerWithBound(uint256 nonce, uint16 minLine, uint16 maxDiscount)
        internal
        returns (LibSignedOffer.SignedOffer memory o, bytes memory sig, uint256 lenderOfferId)
    {
        o = _borrowerSignedOffer(nonce, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        o.minLiquidationLtvBps = minLine;
        o.maxLiqDiscountBps = maxDiscount;
        sig = _sign(o);
        _fundActorVault(signer, mockCollateralERC20, COLLATERAL);
        lenderOfferId = _postLenderCounterparty(lender, PRINCIPAL);
    }

    function test_4475_signedBorrower_atTheBoundOpens() public {
        (uint16 line, uint16 discount) =
            CollateralConcentrationFacet(address(diamond)).getOpeningStamp(mockCollateralERC20, mockERC20);
        (LibSignedOffer.SignedOffer memory o, bytes memory sig, uint256 lenderOfferId) =
            _signedBorrowerWithBound(4475, line, discount);
        vm.prank(keeper);
        uint256 loanId = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), lenderOfferId, PRINCIPAL, _noAuth()
        );
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.liquidationLtvBpsAtInit, line, "line as signed");
        assertEq(loan.liqDiscountBpsAtInit, discount, "discount as signed");
    }

    function test_4475_signedBorrower_lineOneStepBelowIsRefused() public {
        (uint16 line, uint16 discount) =
            CollateralConcentrationFacet(address(diamond)).getOpeningStamp(mockCollateralERC20, mockERC20);
        (LibSignedOffer.SignedOffer memory o, bytes memory sig, uint256 lenderOfferId) =
            _signedBorrowerWithBound(4476, line + 1, discount);
        vm.expectRevert(
            abi.encodeWithSelector(LibCollateralStamp.OpeningStampBelowBound.selector, line, line + 1, discount, discount)
        );
        vm.prank(keeper);
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), lenderOfferId, PRINCIPAL, _noAuth());
    }

    /// @notice The bound is part of the signed order: a keeper cannot loosen it.
    function test_4475_signedBorrower_boundIsSigned() public {
        (uint16 line, uint16 discount) =
            CollateralConcentrationFacet(address(diamond)).getOpeningStamp(mockCollateralERC20, mockERC20);
        (LibSignedOffer.SignedOffer memory o, bytes memory sig, uint256 lenderOfferId) =
            _signedBorrowerWithBound(4477, line + 1, discount);
        o.minLiquidationLtvBps = 0; // loosened after signing
        vm.expectRevert(LibSignedOffer.SignedOfferBadSignature.selector);
        vm.prank(keeper);
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), lenderOfferId, PRINCIPAL, _noAuth());
    }

    /// @notice The signed-order accept preview reads the bound from the
    ///         order's own values (it is not stored), so a fill the bound
    ///         would refuse is reported, and one at the bound is not.
    function test_4475_signedBorrower_acceptPreviewReportsTheBound() public {
        (uint16 line, uint16 discount) =
            CollateralConcentrationFacet(address(diamond)).getOpeningStamp(mockCollateralERC20, mockERC20);
        (LibSignedOffer.SignedOffer memory o, bytes memory sig,) = _signedBorrowerWithBound(4478, line + 1, discount);
        assertEq(
            uint8(OfferPreviewFacet(address(diamond)).previewSignedOfferAccept(o, sig, _alone(), lender, _noAuth()).accept.errorCode),
            uint8(OfferAcceptFacet.AcceptError.OpeningStampOutsideBound),
            "outside the bound"
        );
        (o, sig,) = _signedBorrowerWithBound(4479, line, discount);
        assertTrue(
            OfferPreviewFacet(address(diamond)).previewSignedOfferAccept(o, sig, _alone(), lender, _noAuth()).accept.errorCode
                != OfferAcceptFacet.AcceptError.OpeningStampOutsideBound,
            "at the bound"
        );
    }

    // ─── #3621 — the lender's "either" marks on the signed path ────────────
    //      A signed fill opens its slice on the book through the same
    //      `OfferBookFacet.openOfferOnBook` step every on-chain offer ends
    //      with, so the signed and on-chain forms admit the same marks.

    function test_3621_signedBorrowerWithFlexRefused() public {
        LibSignedOffer.SignedOffer memory o =
            _borrowerSignedOffer(3621, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        o.lifecycleFlex = LibVaipakam.LIFECYCLE_FLEX_PARTIAL_REPAY;
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockCollateralERC20, COLLATERAL);
        uint256 lenderOfferId = _postLenderCounterparty(lender, PRINCIPAL);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSignature("LifecycleFlexNotAllowed()"));
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), lenderOfferId, PRINCIPAL, _noAuth());
    }

    function test_3621_signedLenderUnknownBitsRefused() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(3622, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        o.lifecycleFlex = 8;
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSignature("LifecycleFlexUnknownBits(uint8)", uint8(8)));
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), borrowerOfferId, PRINCIPAL, _noAuth());
    }

    /// @dev A signed lender order's marks reach its slice, and the match
    ///      honours them: the borrower's partial-repay choice is taken.
    function test_3621_signedLenderFlexReachesTheSliceAndTheLoan() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(3623, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        o.lifecycleFlex = LibVaipakam.LIFECYCLE_FLEX_PARTIAL_REPAY;
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL);
        LibVaipakam.Offer memory b = OfferCancelFacet(address(diamond)).getOffer(borrowerOfferId);
        b.allowsPartialRepay = true;
        TestMutatorFacet(address(diamond)).setOffer(borrowerOfferId, b);
        vm.recordLogs();
        vm.prank(keeper);
        uint256 loanId = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), borrowerOfferId, PRINCIPAL, _noAuth()
        );
        assertEq(OfferCancelFacet(address(diamond)).getOffer(_lastSliceOfferId()).lifecycleFlex, 1, "slice carries the marks");
        assertTrue(LoanFacet(address(diamond)).getLoanDetails(loanId).allowsPartialRepay, "loan takes the borrower's choice");
    }

    // ─── 6. Bad signature ──────────────────────────────────────────────────

    function test_badSignature_reverts() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(8, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL);

        // Tamper a binding field AFTER signing — the digest no longer recovers
        // to `o.signer`. (deadline isn't in the vet's pre-hash path the way
        // that would short-circuit, so the bad-sig check fires.)
        o.interestRateBps = RATE_BPS + 1;

        vm.prank(keeper);
        vm.expectRevert(LibSignedOffer.SignedOfferBadSignature.selector);
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), borrowerOfferId, PRINCIPAL, _noAuth()
        );
    }

    // ─── 7. Cancelled / nonce-burned ───────────────────────────────────────

    function test_cancelled_reverts_consumed() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(9, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        bytes memory sig = _sign(o);
        bytes32 orderHash = _orderHash(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL);

        // Signer cancels on-chain — ends the order.
        vm.prank(signer);
        SignedOfferFacet(address(diamond)).cancelSignedOffer(o);

        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferConsumed.selector, orderHash
            )
        );
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), borrowerOfferId, PRINCIPAL, _noAuth()
        );
    }

    /// @dev #1195 B3 (Pass-2, §1075) — the GTT vet now uses `>=`, so a signed
    ///      offer is expired AT its `expiresAt` second (not only strictly after).
    function test_gtt_boundary_atExpiresAt_reverts() public {
        uint64 expiresAt = uint64(block.timestamp + 100);
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(77, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        o.expiresAt = expiresAt;
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL);

        vm.warp(uint256(expiresAt)); // block.timestamp == expiresAt exactly
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(LibSignedOffer.SignedOfferExpired.selector, expiresAt)
        );
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), borrowerOfferId, PRINCIPAL, _noAuth());
    }

    function test_nonceBurned_reverts() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(10, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL);

        // Signer batch-invalidates the nonce.
        vm.prank(signer);
        SignedOfferFacet(address(diamond)).invalidateSignedOfferNonce(o.nonce);

        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferNonceInvalidated.selector, o.nonce
            )
        );
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), borrowerOfferId, PRINCIPAL, _noAuth()
        );
    }

    // ─── 8. Kill-switch ────────────────────────────────────────────────────

    function test_killSwitch_off_reverts() public {
        // Re-disable the master flag within this test's scope.
        vm.prank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(false);

        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(11, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL);

        // FunctionDisabled(3) is the partial-fill master gate.
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSignature("FunctionDisabled(uint8)", uint8(3))
        );
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), borrowerOfferId, PRINCIPAL, _noAuth()
        );
    }

    // ─── 9. Dust floors (Codex #616 P1) ────────────────────────────────────

    /// @notice A keeper may not fill a partial-fillable signed offer BELOW the
    ///         signer's stated minimum slice (`amount`). `SignedOfferFacet.takeSignedMatchSlice`
    ///         rewrites the slice to a single value, so `previewMatch` can no
    ///         longer see the signed minimum — the matcher's vet must enforce
    ///         it. A 500 fill on a [1000, 3000] offer is below the 1000 floor.
    function test_partial_belowMinSlice_reverts() public {
        uint256 ceiling = 3 * PRINCIPAL;
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(12, PRINCIPAL, ceiling, LibVaipakam.FillMode.Partial);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, ceiling);
        uint256 cp = _postBorrowerCounterparty(borrower, PRINCIPAL);

        uint256 belowMin = PRINCIPAL / 2; // 500 < amount (1000)
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferFillInvalid.selector,
                belowMin, // fillAmount
                ceiling // remaining (nothing filled yet)
            )
        );
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), cp, belowMin, _noAuth());
    }

    /// @notice A keeper may not leave a sub-minimum dust REMAINDER. Filling
    ///         2500 of a [1000, 3000] offer would strand 500 (< the 1000
    ///         floor) — an off-chain remainder no further match could ever
    ///         consume. The vet rejects it.
    function test_partial_subMinDustRemainder_reverts() public {
        uint256 ceiling = 3 * PRINCIPAL;
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(13, PRINCIPAL, ceiling, LibVaipakam.FillMode.Partial);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, ceiling);
        uint256 cp = _postBorrowerCounterparty(borrower, 5 * PRINCIPAL / 2);

        uint256 fill = 5 * PRINCIPAL / 2; // 2500 → leaves 500 dust (< 1000)
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferFillInvalid.selector,
                fill, // fillAmount
                ceiling // remaining
            )
        );
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), cp, fill, _noAuth());
    }

    /// @notice A RANGED all-or-nothing signed offer (`amount != amountMax`) is
    ///         structurally malformed — the direct create path forbids it, so
    ///         the matcher must reject it before slicing rewrites it to a
    ///         single value and silently bypasses the invariant.
    function test_rangedAon_reverts() public {
        uint256 ceiling = 2 * PRINCIPAL;
        // amount (1000) != amountMax (2000) while fillMode == Aon → malformed.
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(14, PRINCIPAL, ceiling, LibVaipakam.FillMode.Aon);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, ceiling);
        uint256 cp = _postBorrowerCounterparty(borrower, ceiling);

        // Even a full-ceiling fill reverts: the shape itself is rejected.
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferFillInvalid.selector,
                ceiling, // fillAmount
                ceiling // remaining
            )
        );
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), cp, ceiling, _noAuth());
    }

    /// @notice A matched signed offer with a NON-constant collateral ratio
    ///         (collMin:amount != collMax:amountMax) is rejected before slicing
    ///         — a varying ratio across the fill isn't a sliceable order (it
    ///         would let a keeper split the range into slices that over-collect
    ///         in aggregate). Built 2.0x floor / 1.25x ceiling. Must be AON or
    ///         expressed as separate offers instead.
    function test_nonConstantRatio_partial_reverts() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(15, PRINCIPAL, 2 * PRINCIPAL, LibVaipakam.FillMode.Partial);
        // Non-constant ratio: 2.0x floor (2000 @ 1000), 1.25x ceiling (2500 @ 2000).
        o.collateralAmount = 2 * PRINCIPAL;
        o.collateralAmountMax = 5 * PRINCIPAL / 2;
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, 2 * PRINCIPAL);
        uint256 cp = _postBorrowerCounterparty(borrower, PRINCIPAL);

        vm.prank(keeper);
        vm.expectRevert(LibSignedOffer.SignedOfferRatioNotConstant.selector);
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), cp, PRINCIPAL, _noAuth());
    }

    /// @dev Pull the `sliceOfferId` (first data word) out of the most recent
    ///      `SignedOfferMatched` log. Call right after `matchSignedOffer`
    ///      under `vm.recordLogs()`.
    function _lastSliceOfferId() internal returns (uint256 sliceOfferId) {
        bytes32 sigTopic = keccak256(
            "SignedOfferMatched(bytes32,address,address,uint256,uint256,uint256,uint256)"
        );
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == sigTopic) {
                found = true;
                (sliceOfferId, , , ) =
                    abi.decode(logs[i].data, (uint256, uint256, uint256, uint256));
            }
        }
        assertTrue(found, "SignedOfferMatched emitted");
    }

    /// @dev A vault-backed signed BORROWER offer at a fixed 2.0x collateral
    ///      ratio (constant: collMin:amount == collMax:amountMax). Over-
    ///      collateralized vs the standard 1.8x lender counterparty, so the
    ///      signed floor exceeds the lender's pro-rated requirement.
    function _borrowerSignedOffer2x(uint256 nonce, uint256 amount, uint256 amountMax)
        internal
        view
        returns (LibSignedOffer.SignedOffer memory o)
    {
        o = _borrowerSignedOffer(nonce, amount, amountMax, LibVaipakam.FillMode.Partial);
        o.collateralAmount = 2 * amount; // 2.0x floor
        o.collateralAmountMax = 2 * amountMax; // 2.0x ceiling (constant ratio)
    }

    // ─── 10. Borrower-direction collateral floor (Codex round-2 P1) ────────

    /// @notice A signed BORROWER slice locks the signer's pro-rata collateral,
    ///         not the matched lender's lower requirement. Constant 2.0x ratio
    ///         vs a 1.8x lender counterparty: the loan must lock the borrower's
    ///         2000 (the threaded floor), not the lender's 1800 — otherwise the
    ///         loan opens below the collateral the signer signed.
    function test_borrowerSlice_locksSignedCollateralFloor() public {
        LibSignedOffer.SignedOffer memory o =
            _borrowerSignedOffer2x(16, PRINCIPAL, 2 * PRINCIPAL);
        bytes memory sig = _sign(o);
        // Signer pledges 2000 (2.0x) for this min-slice fill.
        _fundActorVault(signer, mockCollateralERC20, 2 * PRINCIPAL);

        // On-chain lender requires 1.8x (1800) for 1000 principal — below the 2.0x signed floor.
        uint256 lenderOfferId = _postLenderCounterparty(lender, PRINCIPAL);

        vm.prank(keeper);
        uint256 loanId = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), lenderOfferId, PRINCIPAL, _noAuth()
        );

        LibVaipakam.Loan memory loan =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.borrower, signer, "borrower = signer");
        // The loan locks the signed 2000 floor, NOT the lender's 1800 req.
        assertEq(
            loan.collateralAmount,
            2 * PRINCIPAL,
            "loan locks signed collateral floor"
        );
        // Floor == pulled → nothing refunded back to the signer's wallet.
        assertEq(
            ERC20(mockCollateralERC20).balanceOf(signer),
            0,
            "no floor-collateral refunded out"
        );
    }

    /// @notice Aggregate collateral across partial slices is capped at the
    ///         signed ceiling. A constant 2.0x [1000,2000]/[2000,4000] borrower
    ///         offer filled in two 1000 slices locks 2000 each — summing to
    ///         exactly the signed `collateralAmountMax` (4000), never more.
    function test_borrowerSlice_aggregateCollateralCapped() public {
        LibSignedOffer.SignedOffer memory o =
            _borrowerSignedOffer2x(18, PRINCIPAL, 2 * PRINCIPAL);
        bytes memory sig = _sign(o);
        // Signer funds the full signed ceiling (4000); each slice draws its share.
        _fundActorVault(signer, mockCollateralERC20, 4 * PRINCIPAL);

        address l1 = _newCounterparty("lcp1");
        address l2 = _newCounterparty("lcp2");
        uint256 cp1 = _postLenderCounterparty(l1, PRINCIPAL);
        uint256 cp2 = _postLenderCounterparty(l2, PRINCIPAL);

        vm.prank(keeper);
        uint256 loan1 = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), cp1, PRINCIPAL, _noAuth());
        vm.prank(keeper);
        uint256 loan2 = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), cp2, PRINCIPAL, _noAuth());

        uint256 c1 = LoanFacet(address(diamond)).getLoanDetails(loan1).collateralAmount;
        uint256 c2 = LoanFacet(address(diamond)).getLoanDetails(loan2).collateralAmount;
        assertEq(c1, 2 * PRINCIPAL, "slice 1 locks 2.0x");
        assertEq(c2, 2 * PRINCIPAL, "slice 2 locks 2.0x");
        // Sum equals the signed ceiling exactly — no aggregate over-collection.
        assertEq(c1 + c2, 4 * PRINCIPAL, "aggregate == signed collateralAmountMax");
    }

    /// @notice A signed offer with `amount == 0` is rejected before slicing,
    ///         so a keeper can't drain the signed max in dust-sized fills that
    ///         bypass the min-slice + create-time positive-amount invariants.
    function test_zeroMinimum_reverts() public {
        LibSignedOffer.SignedOffer memory o =
            _borrowerSignedOffer2x(19, PRINCIPAL, 2 * PRINCIPAL);
        o.amount = 0; // malformed zero minimum
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockCollateralERC20, 4 * PRINCIPAL);
        uint256 lenderOfferId = _postLenderCounterparty(lender, PRINCIPAL);

        uint256 dust = PRINCIPAL / 4;
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferFillInvalid.selector,
                dust, // fillAmount
                2 * PRINCIPAL // remaining (= ceiling, nothing filled)
            )
        );
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), lenderOfferId, dust, _noAuth());
    }

    /// @notice The borrower's signed collateral floor is threaded into the
    ///         match, so a loan against a LOWER (but still valid) lender
    ///         requirement locks the borrower's higher floor. A 2.0x signed
    ///         borrower matched with a 1.8x lender counterparty locks 2000, NOT
    ///         the lender's 1800 — proving `previewMatch` uses the floored
    ///         borrower collateral, not the lender's bare requirement (a
    ///         post-preview clamp to 1800 would fail the assertion below).
    ///
    ///         Pre-#998-S15 this used a 1.0x HF-UNSAFE lender to make the
    ///         threading observable via a `MatchHFTooLow` revert. #998 S15's
    ///         create-time floor now rejects any sub-~1.765x lender offer at
    ///         `createOffer` (== the HF=1.5 threshold), so an HF-unsafe lender
    ///         offer can no longer EXIST — that scenario is unreachable by
    ///         construction, and the threading is observed here via the
    ///         locked-collateral assertion instead. Dedicated HF-gate coverage
    ///         for the borrower floor (reachable only via interest-accrual
    ///         mechanics post-floor) is tracked in a follow-up issue.
    function test_borrowerFloor_admitsLowLenderRequirement() public {
        LibSignedOffer.SignedOffer memory o =
            _borrowerSignedOffer2x(20, PRINCIPAL, 2 * PRINCIPAL);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockCollateralERC20, 2 * PRINCIPAL);

        // On-chain lender requiring 1.8x (1800 collateral for 1000 principal)
        // — just above the #998 S15 floor (~1.765x), still BELOW the borrower's
        // 2.0x signed floor, so the loan must lock the borrower's higher figure.
        address lowLender = _newCounterparty("lowlender");
        vm.prank(lowLender);
        uint256 cp = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: RATE_BPS,
                collateralAsset: mockCollateralERC20,
                collateralAmount: (PRINCIPAL * 18) / 10, // 1.8x (above #998 S15 floor)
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
                interestRateBpsMax: RATE_BPS + 100,
                collateralAmountMax: (PRINCIPAL * 18) / 10,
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
        LibTestTiming.waitOutTermsAge(address(diamond), cp); // #3443

        vm.prank(keeper);
        uint256 loanId = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), cp, PRINCIPAL, _noAuth()
        );
        assertGt(loanId, 0, "match admitted at the borrower floor");
        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount,
            2 * PRINCIPAL,
            "loan locks 2.0x signed floor, not lender's lower 1.8x"
        );
    }

    /// @notice Per-slice integer flooring must not drop the signed collateral
    ///         total across unevenly-dividing fills. Constant 7/3 ratio
    ///         (amount=3000e18 / collMin=7000e18, amountMax=9000e18 /
    ///         collMax=21000e18), filled 4000e18 + 5000e18: cumulative-
    ///         difference pricing locks 9333.33…e18 + 11666.66…e18 = exactly
    ///         21000e18 (collMax). Independent per-slice flooring would lose
    ///         wei, under-collateralizing what the signer signed.
    function test_borrowerSlice_roundingPreservesSignedTotal() public {
        // Scaled to 1000s of tokens (#998 S15): the create-time ceiling
        // (`maxLendingForCollateral`) rounds DOWN, and at single-digit-wei-ether
        // amounts that flooring is severe enough to fail an otherwise-in-bounds
        // slice. At this scale the rounding is negligible so the 11/6 ratio's
        // ceiling clears, while the fills still divide UNEVENLY.
        uint256 amt = 3_000 ether;
        uint256 amtMax = 9_000 ether;
        LibSignedOffer.SignedOffer memory o =
            _borrowerSignedOffer(21, amt, amtMax, LibVaipakam.FillMode.Partial);
        // Constant 7/3 ratio (≈2.333x) — above BOTH the #998 S15 floor
        // (~1.765x) AND the on-chain lender counterparties' standard 2.0x, so
        // the loan locks the borrower's higher signed slice floor (the point of
        // the test). Still UNEVENLY dividing (7000*9000 vs 21000*3000), so the
        // matcher's remainder-preserving slice math is exercised.
        o.collateralAmount = 7_000 ether;
        o.collateralAmountMax = 21_000 ether;
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockCollateralERC20, 21_000 ether);

        // Two lender counterparties at the standard 2.0x, sized to the two
        // fills so the loan locks the borrower's higher signed slice floor.
        address l1 = _newCounterparty("rlcp1");
        address l2 = _newCounterparty("rlcp2");
        uint256 cp1 = _postLenderCounterparty(l1, 4_000 ether);
        uint256 cp2 = _postLenderCounterparty(l2, 5_000 ether);

        vm.prank(keeper);
        uint256 loan1 = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), cp1, 4_000 ether, _noAuth());
        vm.prank(keeper);
        uint256 loan2 = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), cp2, 5_000 ether, _noAuth());

        uint256 c1 = LoanFacet(address(diamond)).getLoanDetails(loan1).collateralAmount;
        uint256 c2 = LoanFacet(address(diamond)).getLoanDetails(loan2).collateralAmount;
        // The aggregate is the signed collateralAmountMax EXACTLY — no wei lost.
        assertEq(c1 + c2, 21_000 ether, "rounding-exact: aggregate == signed collMax");
    }

    // ─── 11. Transient lender-slice NFT cleanup (Codex round-2 P2) ─────────

    /// @notice After a signed-LENDER match, the consumed one-tx slice must not
    ///         linger as a phantom open offer. Its OfferCreated position NFT is
    ///         burned and its `offerIdByPositionTokenId` reverse-map entry
    ///         cleared, so `getUserPositionOffers` no longer returns it and its
    ///         tokenURI/ownerOf reverts. The signer's REAL lender position is a
    ///         separate, freshly-minted loan NFT.
    function test_lenderSlice_positionNftBurnedAfterMatch() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(17, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL);

        vm.recordLogs();
        vm.prank(keeper);
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), borrowerOfferId, PRINCIPAL, _noAuth()
        );
        uint256 sliceOfferId = _lastSliceOfferId();
        uint256 slicePosToken =
            OfferCancelFacet(address(diamond)).getOffer(sliceOfferId).positionTokenId;

        // The orphan slice position NFT is retired (#3205: the core never
        // burns; the Diamond treats a retired token as gone).
        assertTrue(VaipakamNFTFacet(address(diamond)).isPositionRetired(slicePosToken));

        // getUserPositionOffers no longer surfaces the consumed slice as an
        // open offer (reverse map cleared + NFT gone).
        (uint256[] memory offerIds, ) =
            MetricsFacet(address(diamond)).getUserPositionOffers(signer);
        for (uint256 i = 0; i < offerIds.length; i++) {
            assertTrue(
                offerIds[i] != sliceOfferId,
                "consumed slice must not appear as an open offer"
            );
        }
    }

    /// @dev #3327: no co-signer named, so the fill authorisation is empty.
    function _noAuth() internal pure returns (LibSignedOffer.FillAuth memory auth) {}

    /// @dev An offer signed alone (#3327 part 2): no other offers in its set.
    function _alone() internal pure returns (LibSignedOffer.OfferSet memory set) {}

    // ─── #3327 maker protections on the match route ───────────────────────

    /// @dev On a match the taker is the counterparty offer's holder, not
    ///      the keeper that submits it.
    function test_3327_allowedTakerIsTheCounterpartyHolder() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(3301, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        o.allowedTaker = borrower;
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        address stranger = _newCounterparty("stranger3327");
        uint256 strangerOffer = _postBorrowerCounterparty(stranger, PRINCIPAL);
        bytes memory sig = _sign(o);
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(LibSignedOffer.SignedOfferTakerNotAllowed.selector, stranger, borrower)
        );
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), strangerOffer, PRINCIPAL, _noAuth());

        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL);
        vm.prank(keeper);
        uint256 loanId =
            SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), borrowerOfferId, PRINCIPAL, _noAuth());
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).borrower, borrower, "named taker");
    }


    // ─── #4810 — a signed offer to a list of wallets ──────────────────────

    function _hp(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(abi.encode(a, b)) : keccak256(abi.encode(b, a));
    }

    /// @dev A four-wallet list in the standard tree; returns its root and
    ///      the proof of `members[0]`.
    function _takerList(address[4] memory members) internal pure returns (bytes32 root, bytes32[] memory proof) {
        bytes32[4] memory l;
        for (uint256 i; i < 4; ++i) l[i] = LibSignedOffer.takerLeaf(members[i]);
        bytes32 left = _hp(l[0], l[1]);
        bytes32 right = _hp(l[2], l[3]);
        root = _hp(left, right);
        proof = new bytes32[](2);
        proof[0] = l[1];
        proof[1] = right;
    }

    function _withProof(bytes32[] memory proof) internal pure returns (LibSignedOffer.FillAuth memory auth) {
        auth.takerProof = proof;
    }

    /// @dev On a match the listed taker is the counterparty offer's holder:
    ///      the keeper supplies that wallet's proof. Another holder is refused.
    function test_4810_listedCounterpartyHolderMatches() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(4814, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        (bytes32 root, bytes32[] memory proof) =
            _takerList([borrower, address(0xA1), address(0xA2), address(0xA3)]);
        o.takerRoot = root;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        bytes memory sig = _sign(o);

        address stranger = _newCounterparty("stranger4810");
        uint256 strangerOffer = _postBorrowerCounterparty(stranger, PRINCIPAL);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(LibSignedOffer.SignedOfferTakerNotListed.selector, stranger, root));
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), strangerOffer, PRINCIPAL, _withProof(proof));

        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL);
        vm.prank(keeper);
        uint256 loanId = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), borrowerOfferId, PRINCIPAL, _withProof(proof)
        );
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).borrower, borrower, "listed taker");
    }

    /// @dev #4810 items 7-8 — a match follows the same stages: in the list
    ///      stage a listed counterparty matches with its proof; at the open
    ///      time any counterparty matches with none.
    function test_4810_matchFollowsTheStages() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(4815, PRINCIPAL / 2, PRINCIPAL, LibVaipakam.FillMode.Partial);
        (bytes32 root, bytes32[] memory proof) =
            _takerList([borrower, address(0xA1), address(0xA2), address(0xA3)]);
        uint64 nowTs = uint64(block.timestamp);
        o.allowedTaker = address(0xC0);
        o.takerRoot = root;
        o.listOpenAt = nowTs + 100;
        o.openToAllAt = nowTs + 200;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        bytes memory sig = _sign(o);

        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL / 2);
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(LibSignedOffer.SignedOfferListNotYetOpen.selector, borrower, nowTs + 100)
        );
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), borrowerOfferId, PRINCIPAL / 2, _withProof(proof)
        );
        vm.warp(uint256(nowTs) + 100);
        vm.prank(keeper);
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), borrowerOfferId, PRINCIPAL / 2, _withProof(proof)
        );

        address stranger = _newCounterparty("stranger4815");
        uint256 strangerOffer = _postBorrowerCounterparty(stranger, PRINCIPAL / 2);
        vm.warp(uint256(nowTs) + 200);
        LibSignedOffer.FillAuth memory none;
        vm.prank(keeper);
        uint256 loanId = SignedOfferMatchFacet(address(diamond)).matchSignedOffer(
            o, sig, _alone(), strangerOffer, PRINCIPAL / 2, none
        );
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).borrower, stranger, "anyone at the open time");
    }

    /// @dev A co-signature on a match is for that slice and that taker.
    function test_3327_coSignerGatesTheMatch() public {
        uint256 coSignerPk = 0xC052;
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(3302, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        o.coSigner = vm.addr(coSignerPk);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL);
        bytes memory sig = _sign(o);
        bytes32 orderHash = _orderHash(o);
        uint64 until = uint64(block.timestamp + 10 minutes);

        // Signed for the keeper rather than the counterparty holder.
        LibSignedOffer.FillAuth memory auth;
        auth.validUntil = until;
        (uint8 v, bytes32 r, bytes32 s2) = vm.sign(
            coSignerPk, SignedOfferFacet(address(diamond)).hashSignedOfferFill(orderHash, keeper, 0, PRINCIPAL, until)
        );
        auth.coSignature = abi.encodePacked(r, s2, v);
        vm.prank(keeper);
        vm.expectRevert(LibSignedOffer.SignedOfferCoSignatureInvalid.selector);
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), borrowerOfferId, PRINCIPAL, auth);

        (v, r, s2) = vm.sign(
            coSignerPk, SignedOfferFacet(address(diamond)).hashSignedOfferFill(orderHash, borrower, 0, PRINCIPAL, until)
        );
        auth.coSignature = abi.encodePacked(r, s2, v);
        vm.prank(keeper);
        assertGt(
            SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), borrowerOfferId, PRINCIPAL, auth),
            0,
            "co-signed slice fills"
        );
    }

    /// @dev A co-signature authorizes ONE fill: it is bound to the order's
    ///      fill ledger before that fill, so replaying it for a second slice
    ///      of a partially fillable order (same taker, same amount, still
    ///      inside its window) is refused, and the second slice needs a fresh
    ///      approval over the raised ledger.
    function test_3327_coSignatureIsSpentByItsFill() public {
        uint256 coSignerPk = 0xC053;
        uint256 ceiling = 3 * PRINCIPAL;
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(3304, PRINCIPAL, ceiling, LibVaipakam.FillMode.Partial);
        o.coSigner = vm.addr(coSignerPk);
        _fundActorVault(signer, mockERC20, ceiling);
        uint256 first = _postBorrowerCounterparty(borrower, PRINCIPAL);
        uint256 second = _postBorrowerCounterparty(borrower, PRINCIPAL);
        bytes memory sig = _sign(o);
        bytes32 orderHash = _orderHash(o);
        uint64 until = uint64(block.timestamp + 10 minutes);

        LibSignedOffer.FillAuth memory auth;
        auth.validUntil = until;
        (uint8 v, bytes32 r, bytes32 s2) = vm.sign(
            coSignerPk, SignedOfferFacet(address(diamond)).hashSignedOfferFill(orderHash, borrower, 0, PRINCIPAL, until)
        );
        auth.coSignature = abi.encodePacked(r, s2, v);
        vm.prank(keeper);
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), first, PRINCIPAL, auth);

        vm.prank(keeper);
        vm.expectRevert(LibSignedOffer.SignedOfferCoSignatureInvalid.selector);
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), second, PRINCIPAL, auth);

        (v, r, s2) = vm.sign(
            coSignerPk,
            SignedOfferFacet(address(diamond)).hashSignedOfferFill(orderHash, borrower, PRINCIPAL, PRINCIPAL, until)
        );
        auth.coSignature = abi.encodePacked(r, s2, v);
        vm.prank(keeper);
        assertGt(
            SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), second, PRINCIPAL, auth),
            0,
            "a fresh approval over the raised ledger fills the second slice"
        );
    }

    // ─── The taker rule asks the current holder of the matched offer ──────

    function _moveOffer(uint256 offerId, address to) internal {
        uint256 token = OfferCancelFacet(address(diamond)).getOffer(offerId).positionTokenId;
        LibTestPositionNFT.move(address(diamond), token, to);
    }

    function _match(
        LibSignedOffer.SignedOffer memory o,
        bytes memory sig,
        uint256 offerId,
        LibSignedOffer.FillAuth memory auth
    ) internal returns (uint256) {
        vm.prank(keeper);
        return SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), offerId, PRINCIPAL, auth);
    }

    function _filled(LibSignedOffer.SignedOffer memory o) internal view returns (uint256) {
        return SignedOfferFacet(address(diamond)).signedOfferFilledAmount(_orderHash(o));
    }

    /// @dev A list of wallets: the holder has to be on it, with its own proof.
    ///      A refused match leaves the fill ledger as it was.
    function test_listedTaker_followsTheOfferToken_borrowerSide() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(4820, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        (bytes32 root, bytes32[] memory proof) =
            _takerList([borrower, address(0xA1), address(0xA2), address(0xA3)]);
        o.takerRoot = root;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        bytes memory sig = _sign(o);

        address unlisted = _newCounterparty("unlisted");
        uint256 offerId = _postBorrowerCounterparty(borrower, PRINCIPAL);
        _moveOffer(offerId, unlisted);
        vm.expectRevert(abi.encodeWithSelector(LibSignedOffer.SignedOfferTakerNotListed.selector, unlisted, root));
        this.matchAs(o, sig, offerId, _withProof(proof));
        assertEq(_filled(o), 0, "ledger unchanged");

        // A listed wallet holding an offer another wallet posted fills it.
        address poster = _newCounterparty("poster");
        uint256 second = _postBorrowerCounterparty(poster, PRINCIPAL);
        _moveOffer(second, borrower);
        address vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        address posterVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(poster);
        uint256 before = ERC20(mockERC20).balanceOf(vault);
        uint256 posterBefore = ERC20(mockERC20).balanceOf(posterVault);
        uint256 loanId = _match(o, sig, second, _withProof(proof));
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(
            LibTestPositionNFT.core(address(diamond)).ownerOf(loan.borrowerTokenId), borrower, "listed holder's loan"
        );
        assertGt(ERC20(mockERC20).balanceOf(vault), before, "principal in the holder's vault");
        assertEq(ERC20(mockERC20).balanceOf(posterVault), posterBefore, "none to the poster");
        assertEq(_filled(o), PRINCIPAL, "ledger");
    }

    /// @dev The match through an external call, so `vm.expectRevert` meets the
    ///      refusal and not a helper's own read.
    function matchAs(
        LibSignedOffer.SignedOffer calldata o,
        bytes calldata sig,
        uint256 offerId,
        LibSignedOffer.FillAuth calldata auth
    ) external returns (uint256) {
        return _match(o, sig, offerId, auth);
    }

    /// @dev One named wallet: the holder has to be it.
    function test_namedTaker_followsTheOfferToken() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(4821, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        o.allowedTaker = borrower;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        bytes memory sig = _sign(o);

        address other = _newCounterparty("other");
        uint256 offerId = _postBorrowerCounterparty(borrower, PRINCIPAL);
        _moveOffer(offerId, other);
        vm.expectRevert(
            abi.encodeWithSelector(LibSignedOffer.SignedOfferTakerNotAllowed.selector, other, borrower)
        );
        this.matchAs(o, sig, offerId, _noAuth());
        assertEq(_filled(o), 0, "ledger unchanged");

        _moveOffer(offerId, borrower);
        assertGt(_match(o, sig, offerId, _noAuth()), 0, "the named wallet holds it again");
    }

    /// @dev A co-signature names the holder at the fill.
    function test_coSignature_namesTheOfferTokensHolder() public {
        uint256 coSignerPk = 0xC054;
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(4822, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        o.coSigner = vm.addr(coSignerPk);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        bytes memory sig = _sign(o);

        address holder = _newCounterparty("holder");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(holder); // its principal is paid there
        uint256 offerId = _postBorrowerCounterparty(borrower, PRINCIPAL);
        _moveOffer(offerId, holder);
        LibSignedOffer.FillAuth memory auth = _coSignedFor(o, coSignerPk, borrower);
        vm.expectRevert(LibSignedOffer.SignedOfferCoSignatureInvalid.selector);
        this.matchAs(o, sig, offerId, auth);
        assertEq(_filled(o), 0, "ledger unchanged");

        assertGt(_match(o, sig, offerId, _coSignedFor(o, coSignerPk, holder)), 0, "approved for the holder");
    }

    function _coSignedFor(LibSignedOffer.SignedOffer memory o, uint256 pk, address taker)
        internal
        view
        returns (LibSignedOffer.FillAuth memory auth)
    {
        auth.validUntil = uint64(vm.getBlockTimestamp() + 10 minutes);
        (uint8 v, bytes32 r, bytes32 s_) = vm.sign(
            pk,
            SignedOfferFacet(address(diamond)).hashSignedOfferFill(_orderHash(o), taker, 0, PRINCIPAL, auth.validUntil)
        );
        auth.coSignature = abi.encodePacked(r, s_, v);
    }

    /// @dev The same rule with the maker as borrower and a stored lender offer.
    function test_listedTaker_followsTheOfferToken_lenderSide() public {
        LibSignedOffer.SignedOffer memory o =
            _borrowerSignedOffer(4823, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        (bytes32 root, bytes32[] memory proof) =
            _takerList([lender, address(0xA1), address(0xA2), address(0xA3)]);
        o.takerRoot = root;
        _fundActorVault(signer, mockCollateralERC20, COLLATERAL);
        bytes memory sig = _sign(o);

        address unlisted = _newCounterparty("unlistedLender");
        uint256 offerId = _postLenderCounterparty(lender, PRINCIPAL);
        _moveOffer(offerId, unlisted);
        vm.expectRevert(abi.encodeWithSelector(LibSignedOffer.SignedOfferTakerNotListed.selector, unlisted, root));
        this.matchAs(o, sig, offerId, _withProof(proof));
        assertEq(_filled(o), 0, "ledger unchanged");

        address poster = _newCounterparty("lenderPoster");
        uint256 second = _postLenderCounterparty(poster, PRINCIPAL);
        _moveOffer(second, lender);
        uint256 loanId = _match(o, sig, second, _withProof(proof));
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(
            LibTestPositionNFT.core(address(diamond)).ownerOf(loan.lenderTokenId), lender, "listed holder's position"
        );
        assertEq(_filled(o), PRINCIPAL, "ledger");
    }

    /// @dev A refinance request stays its creator's, wherever its token is: the
    ///      taker rule asks the creator, and the moved request is then refused
    ///      by the match itself.
    function test_refinanceRequest_takerIsItsCreator() public {
        LibSignedOffer.SignedOffer memory first =
            _lenderSignedOffer(4824, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        _fundActorVault(signer, mockERC20, 2 * PRINCIPAL);
        uint256 loanId = _match(first, _sign(first), _postBorrowerCounterparty(borrower, PRINCIPAL), _noAuth());

        vm.prank(borrower);
        AutoLifecycleSettingsFacet(address(diamond)).setAutoRefinanceCaps(
            loanId, true, 600, uint64(vm.getBlockTimestamp() + 365 days)
        );
        uint256 request = _postRefinanceRequest(loanId);
        address other = _newCounterparty("requestHolder");
        _moveOffer(request, other);

        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(4825, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        o.allowedTaker = other;
        bytes memory sig = _sign(o);
        vm.expectRevert(
            abi.encodeWithSelector(LibSignedOffer.SignedOfferTakerNotAllowed.selector, borrower, other)
        );
        this.matchAs(o, sig, request, _noAuth());

        o.allowedTaker = borrower;
        sig = _sign(o);
        vm.expectRevert(LibOfferMatchExecute.RefinanceTaggedOfferNotMatchable.selector);
        this.matchAs(o, sig, request, _noAuth());
        assertEq(_filled(o), 0, "ledger unchanged");
    }

    /// @dev The borrower's all-or-nothing request to refinance `loanId`.
    function _postRefinanceRequest(uint256 loanId) internal returns (uint256 offerId) {
        LibVaipakam.CreateOfferParams memory p = _borrowerParams(PRINCIPAL);
        p.refinanceTargetLoanId = loanId;
        p.fillMode = LibVaipakam.FillMode.Aon;
        vm.prank(borrower);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), offerId);
    }

    /// @dev A fee raised above the maker's cap refuses the match too.
    function test_3327_feeCapOnTheMatch() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(3303, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        o.maxTreasuryFeeBps = 200;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        uint256 borrowerOfferId = _postBorrowerCounterparty(borrower, PRINCIPAL);
        bytes memory sig = _sign(o);
        LibTestFees.setTreasuryFeeBps(address(diamond), 300);
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(LibSignedOffer.SignedOfferTreasuryFeeAboveCap.selector, uint256(300), uint256(200))
        );
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), borrowerOfferId, PRINCIPAL, _noAuth());
    }

    // ─── A partly matched order: cancelled, or taken directly ─────────────

    /// @dev `o` matched for its first slice against a new request.
    function _firstSlice(LibSignedOffer.SignedOffer memory o, bytes memory sig) private {
        _fundActorVault(signer, mockERC20, 2 * PRINCIPAL);
        _match(o, sig, _postBorrowerCounterparty(borrower, PRINCIPAL), _noAuth());
        assertEq(_filled(o), PRINCIPAL, "one slice lent");
    }

    /// @dev A direct take of `o` is refused as used up, before its terms are read.
    function _expectDirectRefused(LibSignedOffer.SignedOffer memory o, bytes memory sig) private {
        LibAcceptTerms.AcceptTerms memory none;
        bytes32 orderHash = _orderHash(o);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibSignedOffer.SignedOfferConsumed.selector, orderHash));
        SignedOfferFacet(address(diamond)).acceptSignedOffer(o, sig, _alone(), none, "", _noAuth());
    }

    /// @notice Cancelling a partly matched order keeps the amount it lent in
    ///         the ledger, and every route refuses the rest.
    function test_cancelAfterASlice_keepsWhatWasLent() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(9601, PRINCIPAL, 2 * PRINCIPAL, LibVaipakam.FillMode.Partial);
        bytes memory sig = _sign(o);
        _firstSlice(o, sig);
        vm.prank(signer);
        SignedOfferFacet(address(diamond)).cancelSignedOffer(o);
        assertEq(_filled(o), PRINCIPAL, "the ledger keeps what was lent");
        assertTrue(SignedOfferFacet(address(diamond)).isSignedOfferEnded(_orderHash(o)), "the order is over");

        uint256 offerId = _postBorrowerCounterparty(_newCounterparty("second"), PRINCIPAL);
        bytes32 orderHash = _orderHash(o);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(LibSignedOffer.SignedOfferConsumed.selector, orderHash));
        SignedOfferMatchFacet(address(diamond)).matchSignedOffer(o, sig, _alone(), offerId, PRINCIPAL, _noAuth());
        _expectDirectRefused(o, sig);
    }

    /// @notice A direct take is of a whole order, so a partly matched one
    ///         refuses it, and its rest can still be matched.
    function test_directTakeAfterASlice_refusedAndTheRestMatches() public {
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(9602, PRINCIPAL, 2 * PRINCIPAL, LibVaipakam.FillMode.Partial);
        bytes memory sig = _sign(o);
        _firstSlice(o, sig);
        _expectDirectRefused(o, sig);
        assertFalse(SignedOfferFacet(address(diamond)).isSignedOfferEnded(_orderHash(o)), "the order stands");
        _match(o, sig, _postBorrowerCounterparty(_newCounterparty("second"), PRINCIPAL), _noAuth());
        assertEq(_filled(o), 2 * PRINCIPAL, "the rest is lent");
    }

    /// @notice No slice is lent from the vault of a signer who locked it or
    ///         whose wallet was replaced.
    function test_match_lockedOrReplacedSignerRefused() public {
        address d = address(diamond);
        LibSignedOffer.SignedOffer memory o =
            _lenderSignedOffer(9603, PRINCIPAL, PRINCIPAL, LibVaipakam.FillMode.Partial);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        LibTestProtection.enable(d, signer, 2 days);
        uint256 offerId = _postBorrowerCounterparty(borrower, PRINCIPAL);
        uint256 snap = vm.snapshotState();
        LibTestProtection.lock(d, signer, signer);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, signer));
        SignedOfferMatchFacet(d).matchSignedOffer(o, sig, _alone(), offerId, PRINCIPAL, _noAuth());
        vm.revertToState(snap);
        LibTestProtection.propose(d, signer, signer, makeAddr("replacement"));
        vm.warp(block.timestamp + 2 days);
        LibTestProtection.completeReplacement(d, signer);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.AccountRetired.selector, signer));
        SignedOfferMatchFacet(d).matchSignedOffer(o, sig, _alone(), offerId, PRINCIPAL, _noAuth());
    }
}
