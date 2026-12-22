// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTiming} from "../src/libraries/LibTiming.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";

import {SignedOfferFacet} from "../src/facets/SignedOfferFacet.sol";
import {OfferMaterializeFacet} from "../src/facets/OfferMaterializeFacet.sol";
import {RiskAccessFacet} from "../src/facets/RiskAccessFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {RiskPreviewFacet} from "../src/facets/RiskPreviewFacet.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {LibRiskAccess} from "../src/libraries/LibRiskAccess.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {LibOfferAdmission} from "../src/libraries/LibOfferAdmission.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibDueBy} from "../src/libraries/LibDueBy.sol";
import {LibSignedOffer} from "../src/libraries/LibSignedOffer.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {ISignatureTransfer} from "../src/libraries/LibPermit2.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockPermit2} from "./mocks/MockPermit2.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";

/**
 * @title  SignedOfferBookTest
 * @notice Targeted suite for #396 v0.5 — the gasless signed off-chain offer
 *         book (`SignedOfferFacet` + `LibSignedOffer`).
 *
 * @dev    The signed offer under test is a single-value ERC-20 **Lender**
 *         offer (1000 principal, 2000 collateral, 30 days, 5% rate) — the
 *         LTV-safe shape `LoanFacetTest.testInitiateLoanSuccessful` uses, so
 *         the materialize → accept → loan-init path clears the liquidity / HF
 *         gates. The signer is the lender; a borrower fills it by providing
 *         ERC-20 collateral via the classic accept plumbing.
 *
 *         EIP-712 signing mirrors `VaultRecoveryTest`: hash via the on-chain
 *         `hashSignedOffer` view, `vm.sign(pk, digest)`, pack `(r,s,v)`.
 *
 *         The wallet-backed (Permit2-witness) path reuses the repo's
 *         `MockPermit2` (installed at the canonical address via `vm.etch`),
 *         which skips signature reconstruction and just moves the staked
 *         tokens — so the happy path proves the wiring end-to-end without a
 *         real Permit2 witness-digest recovery. See the NOTE on
 *         {testWalletBackedHappyPathViaPermit2}.
 */
contract SignedOfferBookTest is SetupTest {
    address internal signer;
    uint256 internal signerPk;

    address internal constant CANONICAL_PERMIT2 =
        0x000000000022D473030F116dDEE9F6B43aC78BA3;

    // The LTV-safe shape (mirrors LoanFacetTest.testInitiateLoanSuccessful).
    // #998 S15 (#900) — the shared liquid-both-legs collateral FLOOR is
    // `principal × MIN_HF(1.5) / liqLTV(0.85) ≈ 1764` for 1000 principal, so the
    // collateral must clear it or `createOffer` reverts `MinCollateralBelowFloor`.
    // These tests exercise the signed-offer accept plumbing, not the bound, so
    // COLLATERAL sits comfortably above the floor.
    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal constant COLLATERAL = 2000 ether;
    uint256 internal constant DURATION = 30;
    uint256 internal constant RATE_BPS = 500;

    function setUp() public {
        setupHelper();
        (signer, signerPk) = makeAddrAndKey("signer");

        // Install MockPermit2 at the canonical address for the wallet-backed
        // path. Harmless for the vault-backed cases (they never route to it).
        vm.etch(CANONICAL_PERMIT2, address(new MockPermit2()).code);
    }

    // ─── Offer builders ──────────────────────────────────────────────────

    /// @dev A vault-backed-shaped Lender ERC-20 signed offer. `fillMode` is
    ///      Partial here; `amount == amountMax` so it is AON-compatible too.
    function _lenderSignedOffer(uint256 nonce, uint256 deadline)
        internal
        view
        returns (LibSignedOffer.SignedOffer memory o)
    {
        o.offerType = uint8(LibVaipakam.OfferType.Lender);
        o.lendingAsset = mockERC20;
        o.amount = PRINCIPAL;
        o.amountMax = PRINCIPAL;
        o.interestRateBps = RATE_BPS;
        o.interestRateBpsMax = RATE_BPS;
        o.collateralAsset = mockCollateralERC20;
        o.collateralAmount = COLLATERAL;
        o.collateralAmountMax = COLLATERAL;
        o.durationDays = DURATION;
        o.assetType = uint8(LibVaipakam.AssetType.ERC20);
        o.collateralAssetType = uint8(LibVaipakam.AssetType.ERC20);
        // tokenId / quantity / collateralTokenId / collateralQuantity = 0
        o.prepayAsset = mockERC20;
        // allows* flags default false
        o.expiresAt = 0; // GTC offer
        o.fillMode = uint8(LibVaipakam.FillMode.Partial);
        o.periodicInterestCadence =
            uint8(LibVaipakam.PeriodicInterestCadence.None);
        o.refinanceTargetLoanId = 0;
        o.useFullTermInterest = false;
        o.maxTreasuryFeeBps = type(uint16).max; // #3327: no fee cap in these suites
        o.maxLoanInitiationFeeBps = type(uint16).max;
        o.signer = signer;
        o.nonce = nonce;
        o.deadline = deadline; // 0 ⇒ GTC signature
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

    // ─── #662 acceptor-side AcceptTerms (anti-phishing binding) ───────────

    /// @dev Build the EIP-712 `AcceptTerms` the materialized offer will bind
    ///      against (#662). The signed-offer fill MATERIALIZES the on-chain
    ///      offer from `o` inside `acceptSignedOffer`, so there is no offerId
    ///      to read pre-call: every field is mapped DIRECTLY from the signed
    ///      offer exactly as `LibSignedOffer.toCreateOfferParams` sets it on
    ///      the materialized offer, then run through
    ///      `OfferAcceptFacet._bindTermsToOffer`'s role-correct endpoint
    ///      selection. The materialized offer's creator is `o.signer`.
    ///
    ///      `offerKey` is the **signed-offer order hash** (`hashStruct(o)` =
    ///      `signedOfferOrderHash(o)`) — NOT `keccak256(offerId)` — because the
    ///      facet passes `orderHash` from `_vetSignedOffer(o)` as the offerKey
    ///      to `verifyAndBindAccept` (SignedOfferFacet:100/135).
    ///
    ///      All offers built here are single-value ERC-20 **Lender** offers, so
    ///      the role-correct endpoints are `amountMax` / `interestRateBps`
    ///      (`isERC20 && isLender`). The `nonce` is `uint256(orderHash)` —
    ///      collision-free per acceptor per signed offer.
    function _buildAcceptTerms(
        LibSignedOffer.SignedOffer memory o,
        address acceptor,
        bool consent
    ) internal view returns (LibAcceptTerms.AcceptTerms memory t) {
        bytes32 orderHash =
            SignedOfferFacet(address(diamond)).signedOfferOrderHash(o);
        bool isERC20 = LibVaipakam.AssetType(o.assetType) ==
            LibVaipakam.AssetType.ERC20;
        bool isLender = LibVaipakam.OfferType(o.offerType) ==
            LibVaipakam.OfferType.Lender;

        t.acceptor = acceptor;
        t.offerCreator = o.signer; // materialized offer's creator
        t.offerKey = orderHash; // signed-offer order hash (not keccak(offerId))
        t.offerType = o.offerType;
        t.lendingAsset = o.lendingAsset;
        t.collateralAsset = o.collateralAsset;
        // Role-correct endpoint selection — mirrors `_bindTermsToOffer`:
        // ERC-20 lender ⇒ amountMax / interestRateBps.
        t.amount = isERC20 ? (isLender ? o.amountMax : o.amount) : o.amount;
        t.collateralAmount = o.collateralAmount;
        t.interestRateBps = isERC20
            ? (isLender ? o.interestRateBps : o.interestRateBpsMax)
            : o.interestRateBps;
        t.durationDays = LibDueBy.term(o.durationDays, o.dueBy); // #4734 — the term at the fill
        t.dueBy = o.dueBy;
        t.tokenId = o.tokenId;
        t.collateralTokenId = o.collateralTokenId;
        t.quantity = o.quantity;
        t.collateralQuantity = o.collateralQuantity;
        t.assetType = o.assetType;
        t.collateralAssetType = o.collateralAssetType;
        t.prepayAsset = o.prepayAsset;
        t.useFullTermInterest = o.useFullTermInterest;
        t.allowsPartialRepay = o.allowsPartialRepay;
        t.allowsPrepayListing = o.allowsPrepayListing;
        t.allowsParallelSale = o.allowsParallelSale;
        t.refinanceTargetLoanId = o.refinanceTargetLoanId;
        // Materialized offers carry no auto-linked sale/offset and no live
        // parallel-sale order — both 0 on the on-chain offer.
        t.linkedLoanId = 0;
        t.parallelSaleOrderHash = bytes32(0);
        t.periodicInterestCadence = o.periodicInterestCadence;
        t.riskAndTermsConsent = consent;
        t.maxLiqDiscountBps = 10_000; // #4475 — a bound of none
        t.acknowledgedIlliquidLendingAsset = _ack(o.lendingAsset);
        t.acknowledgedIlliquidCollateralAsset = _ack(o.collateralAsset);
        t.nonce = uint256(orderHash); // unique per acceptor per signed offer
        t.deadline = block.timestamp + 1 hours;
        t.riskTermsHash =
            RiskAccessFacet(address(diamond)).getCurrentRiskTermsHash(); // #730
    }

    /// @dev Sign the acceptor's `Accept` commitment to `t` with `pk`, in its
    ///      vault's domain (#3379 B3 part 2c-2).
    function _signAcceptTerms(LibAcceptTerms.AcceptTerms memory t, uint256 pk)
        internal
        view
        returns (bytes memory)
    {
        return LibAcceptTestSigner.sign(address(diamond), t, pk);
    }

    /// @dev Build + sign the acceptor's `AcceptTerms` for a borrower fill of
    ///      `o` (consent=true). Returns both so `expectRevert` sites can do the
    ///      view-calls FIRST, then the typed call. The acceptor is `borrower`.
    function _borrowerAcceptTerms(LibSignedOffer.SignedOffer memory o)
        internal
        view
        returns (LibAcceptTerms.AcceptTerms memory t, bytes memory acceptSig)
    {
        t = _buildAcceptTerms(o, borrower, true);
        acceptSig = _signAcceptTerms(t, borrowerPk);
    }

    /// @dev Mirror `LibAcceptTestSigner._ack`: an illiquid leg names its exact
    ///      asset; a liquid (or zero) leg names `address(0)`.
    function _ack(address leg) internal view returns (address) {
        if (leg == address(0)) return address(0);
        return OracleFacet(address(diamond)).checkLiquidity(leg) ==
            LibVaipakam.LiquidityStatus.Illiquid
            ? leg
            : address(0);
    }

    // ─── 1. Vault-backed happy path ───────────────────────────────────────

    function testVaultBackedHappyPath() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1, 0);
        bytes memory sig = _sign(o);

        // Signer's principal sits free in their vault.
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        bytes32 orderHash =
            SignedOfferFacet(address(diamond)).signedOfferOrderHash(o);

        // SignedOfferFilled emitted (don't pin loanId/offerId in topics —
        // assert by reading state afterwards; just confirm the event fires
        // with the signer + acceptor + non-zero ids).
        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) =
            _borrowerAcceptTerms(o);

        vm.recordLogs();
        vm.prank(borrower);
        uint256 loanId = SignedOfferFacet(address(diamond)).acceptSignedOffer(
            o, sig, _alone(), terms, acceptSig, _noAuth()
        );

        assertGt(loanId, 0, "loan initiated");

        LibVaipakam.Loan memory loan =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.lender, signer, "lender = signer");
        assertEq(loan.borrower, borrower, "borrower = acceptor");
        // #396 v0.5 P1 regression — on a signed fill `msg.sender` inside
        // `_acceptOffer` is the diamond; the matcher/filler attribution MUST
        // resolve to the injected real acceptor, never address(this).
        assertEq(loan.matcher, borrower, "matcher = real filler, not diamond");
        assertTrue(loan.matcher != address(diamond), "matcher not the diamond");
        assertEq(loan.principal, PRINCIPAL, "principal matches offer");
        assertEq(loan.interestRateBps, RATE_BPS, "rate matches offer");
        assertEq(
            uint8(loan.status),
            uint8(LibVaipakam.LoanStatus.Active),
            "loan active"
        );

        // Ledger marks the order consumed (non-zero filled amount).
        assertTrue(
            SignedOfferFacet(address(diamond)).signedOfferFilledAmount(orderHash)
                != 0,
            "order hash consumed"
        );
    }

    /// @dev #1195 B1 (Pass-2, §1083) — a signed offer authored with the
    ///      `amountMax == 0` single-value shorthand fills on the DIRECT path
    ///      (`acceptSignedOffer`) without reverting `AmountMaxMustBePositive`.
    ///      `LibSignedOffer.toCreateOfferParams` now honors the same
    ///      `amountMax==0 ⇒ amount` sentinel the matcher path already applies.
    function testAcceptSignedOffer_amountMaxZeroSentinel() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(77, 0);
        o.amountMax = 0; // single-value shorthand
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        // The materialized offer resolves amountMax→amount, so bind the
        // acceptor's amount to the resolved endpoint (PRINCIPAL), not the raw 0.
        LibAcceptTerms.AcceptTerms memory terms = _buildAcceptTerms(o, borrower, true);
        terms.amount = o.amount;
        bytes memory acceptSig = _signAcceptTerms(terms, borrowerPk);

        vm.prank(borrower);
        uint256 loanId =
            SignedOfferFacet(address(diamond)).acceptSignedOffer(o, sig, _alone(), terms, acceptSig, _noAuth());
        assertGt(loanId, 0, "direct fill with amountMax==0 must not revert AmountMaxMustBePositive");
        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(loanId).principal,
            PRINCIPAL,
            "principal = sentinel-resolved amount"
        );
    }

    // ─── 2. Bad signature ─────────────────────────────────────────────────

    function testBadSignatureReverts() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(2, 0);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        // Tamper a binding field AFTER signing — the digest no longer
        // recovers to `o.signer`.
        o.amount = PRINCIPAL + 1 ether;

        // AcceptTerms are built from the FINAL `o` so they would be VALID
        // against what gets materialized — the OFFER signature is the only thing
        // that fails here. (Only `o.amount` was tampered; the lender role binds
        // the unchanged `amountMax`, so terms.amount is correct either way.)
        // Build the view-call payload before expectRevert so it isn't consumed.
        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) =
            _borrowerAcceptTerms(o);

        vm.prank(borrower);
        vm.expectRevert(LibSignedOffer.SignedOfferBadSignature.selector);
        SignedOfferFacet(address(diamond)).acceptSignedOffer(
            o, sig, _alone(), terms, acceptSig, _noAuth()
        );
    }

    function testWrongKeySignatureReverts() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(3, 0);
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        // Sign with a key that is NOT o.signer.
        (, uint256 wrongPk) = makeAddrAndKey("attacker");
        bytes32 digest = SignedOfferFacet(address(diamond)).hashSignedOffer(o);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(wrongPk, digest);
        bytes memory badSig = abi.encodePacked(r, s, v);

        // Valid acceptor terms so the OFFER signature is the failing check.
        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) =
            _borrowerAcceptTerms(o);

        vm.prank(borrower);
        vm.expectRevert(LibSignedOffer.SignedOfferBadSignature.selector);
        SignedOfferFacet(address(diamond)).acceptSignedOffer(
            o, badSig, _alone(), terms, acceptSig, _noAuth()
        );
    }

    // ─── 3. Replay ────────────────────────────────────────────────────────

    function testReplayReverts() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(4, 0);
        bytes memory sig = _sign(o);
        // Fund enough for two fills — proves the revert is the consume
        // ledger, not a balance shortfall.
        _fundActorVault(signer, mockERC20, PRINCIPAL * 2);

        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) =
            _borrowerAcceptTerms(o);

        vm.prank(borrower);
        SignedOfferFacet(address(diamond)).acceptSignedOffer(
            o, sig, _alone(), terms, acceptSig, _noAuth()
        );

        bytes32 orderHash =
            SignedOfferFacet(address(diamond)).signedOfferOrderHash(o);
        // The replay reverts at `_vetSignedOffer`'s consume-ledger check
        // (SignedOfferConsumed), which runs BEFORE any term binding — so the
        // same `terms`/`acceptSig` can be reused; they're never reached.
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferConsumed.selector,
                orderHash
            )
        );
        SignedOfferFacet(address(diamond)).acceptSignedOffer(
            o, sig, _alone(), terms, acceptSig, _noAuth()
        );
    }

    // ─── 4. Cancel ────────────────────────────────────────────────────────

    function testCancelThenAcceptReverts() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(5, 0);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) =
            _borrowerAcceptTerms(o);

        // Signer cancels on-chain.
        vm.prank(signer);
        SignedOfferFacet(address(diamond)).cancelSignedOffer(o);

        bytes32 orderHash =
            SignedOfferFacet(address(diamond)).signedOfferOrderHash(o);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferConsumed.selector,
                orderHash
            )
        );
        SignedOfferFacet(address(diamond)).acceptSignedOffer(
            o, sig, _alone(), terms, acceptSig, _noAuth()
        );
    }

    function testCancelByNonSignerReverts() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(6, 0);

        vm.prank(borrower); // not the signer
        vm.expectRevert(SignedOfferFacet.NotSignedOfferSigner.selector);
        SignedOfferFacet(address(diamond)).cancelSignedOffer(o);
    }

    // ─── 5. Batch nonce invalidate ────────────────────────────────────────

    function testNonceInvalidateReverts() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(7, 0);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) =
            _borrowerAcceptTerms(o);

        vm.prank(signer);
        SignedOfferFacet(address(diamond)).invalidateSignedOfferNonce(o.nonce);
        assertTrue(
            SignedOfferFacet(address(diamond)).isSignedOfferNonceUsed(
                signer, o.nonce
            ),
            "nonce burned"
        );

        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferNonceInvalidated.selector,
                o.nonce
            )
        );
        SignedOfferFacet(address(diamond)).acceptSignedOffer(
            o, sig, _alone(), terms, acceptSig, _noAuth()
        );
    }

    // ─── 6. Signature deadline expired ────────────────────────────────────

    function testSigDeadlineExpiredReverts() public {
        uint256 deadline = block.timestamp + 100;
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(8, deadline);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        // Build terms BEFORE the warp so their own deadline (now + 1h) stays in
        // the future — the OFFER's `_vetSignedOffer` deadline check fires first
        // regardless, but this keeps the acceptor terms unambiguously valid.
        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) =
            _borrowerAcceptTerms(o);

        vm.warp(deadline + 1);

        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibTiming.DeadlinePassed.selector,
                deadline
            )
        );
        SignedOfferFacet(address(diamond)).acceptSignedOffer(
            o, sig, _alone(), terms, acceptSig, _noAuth()
        );
    }

    // ─── 7. Offer GTT expired ─────────────────────────────────────────────

    function testOfferGttExpiredReverts() public {
        uint64 expiresAt = uint64(block.timestamp + 100);
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(9, 0);
        o.expiresAt = expiresAt;
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        // Build terms before the warp (offer GTT check fires first regardless).
        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) =
            _borrowerAcceptTerms(o);

        vm.warp(uint256(expiresAt) + 1);

        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferExpired.selector,
                expiresAt
            )
        );
        SignedOfferFacet(address(diamond)).acceptSignedOffer(
            o, sig, _alone(), terms, acceptSig, _noAuth()
        );
    }

    // ─── 8. Wrong-chain domain ────────────────────────────────────────────

    function testWrongChainDomainReverts() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(10, 0);
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        // Build the EIP-712 digest under a DIFFERENT chainid by reconstructing
        // the domain separator manually with `block.chainid + 1`. We pin the
        // struct hash via the on-chain (domain-independent) `signedOfferOrderHash`
        // view and fold it into a domain separator the on-chain `verify` will
        // never reproduce — so the recovered signer can't match `o.signer`.
        // Computing it by hand (rather than via `vm.chainId` + the view) keeps
        // the wrong-chain binding deterministic and free of staticcall-context
        // chainid quirks.
        bytes32 structHash =
            SignedOfferFacet(address(diamond)).signedOfferOrderHash(o);
        bytes32 wrongDomainSeparator = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("Vaipakam SignedOffer"),
                keccak256("1"),
                block.chainid + 1, // wrong chain
                address(diamond)
            )
        );
        bytes32 wrongChainDigest = keccak256(
            abi.encodePacked("\x19\x01", wrongDomainSeparator, structHash)
        );

        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, wrongChainDigest);
        bytes memory wrongChainSig = abi.encodePacked(r, s, v);

        // Valid acceptor terms so the OFFER signature is the failing check.
        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) =
            _borrowerAcceptTerms(o);

        vm.prank(borrower);
        vm.expectRevert(LibSignedOffer.SignedOfferBadSignature.selector);
        SignedOfferFacet(address(diamond)).acceptSignedOffer(
            o, wrongChainSig, _alone(), terms, acceptSig, _noAuth()
        );
    }

    // ─── 9. EIP-1271 contract-wallet signer ───────────────────────────────

    function testEip1271SignerAccepted() public {
        // Deploy a 1271 wallet that delegates validity to a held EOA key.
        // The wallet is the on-chain `o.signer`; the EOA produces the
        // signature; the wallet's `isValidSignature` confirms it.
        Mock1271Wallet wallet = new Mock1271Wallet(signer);

        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(11, 0);
        o.signer = address(wallet); // the contract wallet is the signer

        // Sign with the EOA key the wallet trusts (the digest is computed
        // over the offer whose `signer` is the wallet — SignatureChecker
        // routes to the wallet's 1271 check because the code-bearing signer
        // has bytecode).
        bytes memory sig = _sign(o);

        // Fund the WALLET's vault — the materialize step locks the wallet's
        // free balance as the offer principal.
        _fundActorVault(address(wallet), mockERC20, PRINCIPAL);

        // The acceptor (filler) is the EOA borrower; offerCreator binds to the
        // 1271 wallet (`o.signer`), which `_buildAcceptTerms` maps correctly.
        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) =
            _borrowerAcceptTerms(o);

        vm.prank(borrower);
        uint256 loanId = SignedOfferFacet(address(diamond)).acceptSignedOffer(
            o, sig, _alone(), terms, acceptSig, _noAuth()
        );

        assertGt(loanId, 0, "1271-signed loan initiated");
        LibVaipakam.Loan memory loan =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.lender, address(wallet), "lender = 1271 wallet");
        assertEq(loan.borrower, borrower, "borrower = acceptor");
    }

    // ─── 10. Wallet-backed (Permit2-witness) path ─────────────────────────

    /// @dev NOTE — simplification: the repo's `MockPermit2` deliberately
    ///      SKIPS witness-signature reconstruction (it just records the
    ///      witness + type string and moves tokens). So this asserts the
    ///      end-to-end wiring of the wallet-backed fill — the stake is
    ///      pulled from the signer's WALLET (not vault) into their vault and
    ///      a loan initiates — without exercising a real Permit2
    ///      witness-digest recovery (that belongs in a fork test against the
    ///      canonical Permit2, the same split `Permit2IntegrationTest` notes).
    function testWalletBackedHappyPathViaPermit2() public {
        // AON-only for wallet-backed (amount == amountMax already).
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(12, 0);
        o.fillMode = uint8(LibVaipakam.FillMode.Aon);

        // Signer funds + approves Permit2 from their WALLET (no vault balance).
        ERC20Mock(mockERC20).mint(signer, PRINCIPAL);
        vm.prank(signer);
        IERC20(mockERC20).approve(CANONICAL_PERMIT2, type(uint256).max);

        ISignatureTransfer.PermitTransferFrom memory permit =
            ISignatureTransfer.PermitTransferFrom({
                permitted: ISignatureTransfer.TokenPermissions({
                    token: mockERC20,
                    amount: PRINCIPAL
                }),
                nonce: 1,
                deadline: block.timestamp + 1800
            });

        address signerVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(signer);
        uint256 vaultBefore = IERC20(mockERC20).balanceOf(signerVault);

        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) =
            _borrowerAcceptTerms(o);

        vm.prank(borrower);
        uint256 loanId = SignedOfferFacet(address(diamond))
            .acceptSignedOfferWithPermit(o, permit, "", terms, acceptSig, _noAuth());

        assertGt(loanId, 0, "wallet-backed loan initiated");
        LibVaipakam.Loan memory loan =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.lender, signer, "lender = signer");
        assertEq(loan.borrower, borrower, "borrower = acceptor");
        assertEq(loan.principal, PRINCIPAL, "principal matches offer");

        // The mock pulled the stake from the signer's wallet via Permit2.
        MockPermit2 m = MockPermit2(CANONICAL_PERMIT2);
        assertEq(m.callCount(), 1, "permit2 witness pull fired once");
        assertEq(m.lastOwner(), signer, "permit2 owner = signer");
        // Vault net balance unchanged after the immediate accept consumes
        // the principal (pulled in, then lent out to the borrower).
        assertEq(
            IERC20(mockERC20).balanceOf(signerVault),
            vaultBefore,
            "principal pulled then lent out"
        );
    }

    function testWalletBackedNonAonReverts() public {
        // fillMode != Aon must be rejected up front — single Permit2
        // transfer signature authorizes exactly one full pull.
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(13, 0);
        o.fillMode = uint8(LibVaipakam.FillMode.Partial);

        ISignatureTransfer.PermitTransferFrom memory permit =
            ISignatureTransfer.PermitTransferFrom({
                permitted: ISignatureTransfer.TokenPermissions({
                    token: mockERC20,
                    amount: PRINCIPAL
                }),
                nonce: 1,
                deadline: block.timestamp + 1800
            });

        // `WalletBackedMustBeAon` is the first check (before binding), so terms
        // are never reached — but pass well-formed ones for shape correctness.
        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) =
            _borrowerAcceptTerms(o);

        vm.prank(borrower);
        vm.expectRevert(SignedOfferFacet.WalletBackedMustBeAon.selector);
        SignedOfferFacet(address(diamond)).acceptSignedOfferWithPermit(
            o, permit, "", terms, acceptSig, _noAuth()
        );
    }

    // ─── 14. v0.5 shape guard: NFT collateral on a signed lender offer ─────

    function testSignedLenderOfferWithNftCollateralReverts() public {
        // #396 v0.5 P2 — v0.5 is ERC-20-on-ERC-20 only. A signed LENDER offer
        // requiring NFT collateral must be rejected up front
        // (SignedOfferUnsupportedShape, raised in the materialize's shape guard
        // and bubbled out of the cross-facet self-call), never routed through
        // the untested NFT-collateral accept path. Reverts before any state
        // change (the consume-ledger write rolls back with the tx).
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(14, 0);
        o.collateralAssetType = uint8(LibVaipakam.AssetType.ERC721);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        // The materialize shape guard fires before `verifyAndBindAccept`, so
        // these terms are never bound — pass shape-correct ones regardless.
        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) =
            _borrowerAcceptTerms(o);

        vm.prank(borrower);
        vm.expectRevert(OfferMaterializeFacet.SignedOfferUnsupportedShape.selector);
        SignedOfferFacet(address(diamond)).acceptSignedOffer(
            o, sig, _alone(), terms, acceptSig, _noAuth()
        );
    }

    // ─── 15. #3552 signed-order accept preview ────────────────────────────

    function _previewSigned(
        LibSignedOffer.SignedOffer memory o,
        bytes memory sig,
        address acceptor
    ) internal view returns (OfferPreviewFacet.SignedAcceptPreview memory) {
        return OfferPreviewFacet(address(diamond)).previewSignedOfferAccept(o, sig, _alone(), acceptor, _noAuth());
    }

    function _assertCode(
        OfferPreviewFacet.SignedAcceptPreview memory p,
        OfferAcceptFacet.AcceptError want,
        string memory why
    ) internal pure {
        assertEq(uint8(p.accept.errorCode), uint8(want), why);
    }

    /// @dev A clear preview agrees with the fill it predicts: the same
    ///      principal, rate and collateral land on the loan, and the stake the
    ///      preview names is the stake the fill draws from the signer's vault.
    function test_3552_previewClearMatchesTheFill() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1501, 0);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        OfferPreviewFacet.SignedAcceptPreview memory p = _previewSigned(o, sig, borrower);
        _assertCode(p, OfferAcceptFacet.AcceptError.None, "clear");
        assertEq(p.orderHash, SignedOfferFacet(address(diamond)).signedOfferOrderHash(o), "order hash");
        assertEq(p.stakeAsset, mockERC20, "lender stakes the principal");
        assertEq(p.stakeRequired, PRINCIPAL, "stake = amountMax");
        assertEq(p.makerFreeHolding, PRINCIPAL, "free vault holding");

        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) = _borrowerAcceptTerms(o);
        vm.prank(borrower);
        uint256 loanId = SignedOfferFacet(address(diamond)).acceptSignedOffer(o, sig, _alone(), terms, acceptSig, _noAuth());
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.principal, p.accept.effectivePrincipal, "principal as previewed");
        assertEq(loan.interestRateBps, p.accept.interestRateBps, "rate as previewed");
        assertEq(loan.collateralAmount, p.accept.collateralAmount, "collateral as previewed");

        // Consumed now: the same order previews as consumed, as the fill refuses.
        _assertCode(
            _previewSigned(o, sig, borrower), OfferAcceptFacet.AcceptError.SignedOfferConsumed, "consumed after fill"
        );
    }

    /// #3744 — with KYC enforcement on, an unstored signed order's holder is
    /// its signer (the fill materializes it so), so the preview clears when
    /// the signer and the taker clear the tier, and names the signer's tier
    /// when it does not.
    function test_3744_signedPreview_kycReadsTheSigner() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1502, 0);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        AdminFacet(address(diamond)).setKYCEnforcement(true);
        ProfileFacet(address(diamond)).updateKYCTier(borrower, LibVaipakam.KYCTier.Tier2);

        _assertCode(_previewSigned(o, sig, borrower), OfferAcceptFacet.AcceptError.KYCRequired, "signer below the tier");
        ProfileFacet(address(diamond)).updateKYCTier(signer, LibVaipakam.KYCTier.Tier2);
        _assertCode(_previewSigned(o, sig, borrower), OfferAcceptFacet.AcceptError.None, "signer and taker clear");
    }

    function test_3552_previewReportsABadSignature() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1502, 0);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        o.amount = PRINCIPAL + 1 ether;
        _assertCode(_previewSigned(o, sig, borrower), OfferAcceptFacet.AcceptError.SignedOfferBadSignature, "bad sig");
    }

    function test_3552_previewReportsAnInvalidatedNonce() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1503, 0);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        vm.prank(signer);
        SignedOfferFacet(address(diamond)).invalidateSignedOfferNonce(o.nonce);
        _assertCode(_previewSigned(o, sig, borrower), OfferAcceptFacet.AcceptError.SignedOfferNonceUsed, "nonce");
    }

    function test_3552_previewReportsACancelledOrder() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1504, 0);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        vm.prank(signer);
        SignedOfferFacet(address(diamond)).cancelSignedOffer(o);
        _assertCode(_previewSigned(o, sig, borrower), OfferAcceptFacet.AcceptError.SignedOfferConsumed, "cancelled");
    }

    function test_3552_previewReportsAPassedDeadline() public {
        uint256 deadline = block.timestamp + 100;
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1505, deadline);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        _assertCode(_previewSigned(o, sig, borrower), OfferAcceptFacet.AcceptError.None, "clear at the deadline");
        vm.warp(deadline + 1);
        _assertCode(
            _previewSigned(o, sig, borrower), OfferAcceptFacet.AcceptError.SignedOfferDeadlinePassed, "deadline"
        );
    }

    function test_3552_previewReportsAnExpiredOrder() public {
        uint64 expiresAt = uint64(block.timestamp + 100);
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1506, 0);
        o.expiresAt = expiresAt;
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) = _borrowerAcceptTerms(o);
        // Expired AT `expiresAt`, the rule every offer path reads: the fill
        // refuses that exact second at its own check, and the preview agrees.
        vm.warp(uint256(expiresAt));
        _assertCode(_previewSigned(o, sig, borrower), OfferAcceptFacet.AcceptError.OfferExpired, "expired");
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibSignedOffer.SignedOfferExpired.selector, expiresAt));
        SignedOfferFacet(address(diamond)).acceptSignedOffer(o, sig, _alone(), terms, acceptSig, _noAuth());
    }

    function test_3552_previewReportsAnUnsupportedShape() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1507, 0);
        o.collateralAssetType = uint8(LibVaipakam.AssetType.ERC721);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        _assertCode(
            _previewSigned(o, sig, borrower), OfferAcceptFacet.AcceptError.SignedOfferUnsupportedShape, "NFT leg"
        );
    }

    /// @dev #3621 — only a lender order may carry "either" marks, and only
    ///      the defined bits; the fill refuses the rest when the order opens
    ///      on the book, so the preview names them as a shape it cannot take.
    function test_3621_previewRefusesFlexOutsideALenderOrder() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1521, 0);
        o.lifecycleFlex = 8;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        _assertCode(
            _previewSigned(o, _sign(o), borrower), OfferAcceptFacet.AcceptError.SignedOfferUnsupportedShape, "unknown bit"
        );
        // "This term or shorter" on a pro-rata order is a shape the fill refuses.
        o = _lenderSignedOffer(1523, 0);
        o.lifecycleFlex = LibVaipakam.LIFECYCLE_FLEX_SHORTER_TERM;
        _assertCode(
            _previewSigned(o, _sign(o), borrower), OfferAcceptFacet.AcceptError.SignedOfferUnsupportedShape, "pro-rata mark"
        );
        o = _lenderSignedOffer(1522, 0);
        o.lifecycleFlex = LibVaipakam.LIFECYCLE_FLEX_PARTIAL_REPAY | LibVaipakam.LIFECYCLE_FLEX_PREPAY_LISTING;
        assertTrue(
            _previewSigned(o, _sign(o), borrower).accept.errorCode != OfferAcceptFacet.AcceptError.SignedOfferUnsupportedShape,
            "a lender order may carry both marks"
        );
    }

    function test_3552_previewReportsAnUnfundedSigner() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1508, 0);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL - 1);
        OfferPreviewFacet.SignedAcceptPreview memory p = _previewSigned(o, sig, borrower);
        _assertCode(p, OfferAcceptFacet.AcceptError.SignedOfferMakerShort, "short");
        assertEq(p.makerFreeHolding, PRINCIPAL - 1, "names the free holding");
        assertEq(p.stakeRequired, PRINCIPAL, "names the stake");
    }

    /// @dev A vault-backed order spends only what is the signer's own: money
    ///      resting in their vault for somebody else neither funds the fill
    ///      nor counts in the preview.
    function test_vaultBackedOrderSpendsOnlyTheSignersOwn() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1590, 0);
        bytes memory sig = _sign(o);
        _restInVault(signer, mockERC20, PRINCIPAL);
        OfferPreviewFacet.SignedAcceptPreview memory p = _previewSigned(o, sig, borrower);
        _assertCode(p, OfferAcceptFacet.AcceptError.SignedOfferMakerShort, "not the signer's own");
        assertEq(p.makerFreeHolding, 0);
    }

    /// @dev Codex #3564 r2 — the fill screens the signer and the pauses in
    ///      `_createOfferSetup`, before it reads the stake, so an unfunded
    ///      order from a flagged signer is refused as a flagged signer.
    function test_3552_previewReportsAFlaggedSignerBeforeTheStake() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1512, 0);
        bytes memory sig = _sign(o);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(signer, true);
        _assertCode(_previewSigned(o, sig, borrower), OfferAcceptFacet.AcceptError.SanctionedCreator, "flagged");
        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) = _borrowerAcceptTerms(o);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(ProfileFacet.SanctionedAddress.selector, signer));
        SignedOfferFacet(address(diamond)).acceptSignedOffer(o, sig, _alone(), terms, acceptSig, _noAuth());
    }

    function test_3552_previewReportsAPausedAssetBeforeTheStake() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1513, 0);
        bytes memory sig = _sign(o);
        AdminFacet(address(diamond)).pauseAsset(o.collateralAsset);
        _assertCode(_previewSigned(o, sig, borrower), OfferAcceptFacet.AcceptError.AssetPaused, "paused asset");
        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) = _borrowerAcceptTerms(o);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, o.collateralAsset));
        SignedOfferFacet(address(diamond)).acceptSignedOffer(o, sig, _alone(), terms, acceptSig, _noAuth());
    }

    function test_3552_previewReportsTheValueFloor() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1509, 0);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        NumeraireConfigFacet(address(diamond)).setMinOfferValueNumeraire(1e24);
        _assertCode(
            _previewSigned(o, sig, borrower), OfferAcceptFacet.AcceptError.SignedOfferBelowMinimumValue, "floor"
        );
        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) = _borrowerAcceptTerms(o);
        vm.prank(borrower);
        vm.expectPartialRevert(LibOfferAdmission.OfferBelowMinimumValue.selector);
        SignedOfferFacet(address(diamond)).acceptSignedOffer(o, sig, _alone(), terms, acceptSig, _noAuth());
    }

    function test_3552_previewReportsThePauseFirst() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1510, 0);
        bytes memory sig = _sign(o);
        // Unfunded too: the pause outranks the order's own refusal.
        AdminFacet(address(diamond)).pause();
        _assertCode(_previewSigned(o, sig, borrower), OfferAcceptFacet.AcceptError.ProtocolPaused, "paused");
    }

    function test_3552_previewRunsTheSharedAcceptChecks() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1511, 0);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        _assertCode(_previewSigned(o, sig, signer), OfferAcceptFacet.AcceptError.SelfTrade, "signer cannot take");
    }

    // ─── 16. #3577 signed-order risk-gate preview ─────────────────────────

    uint8 internal constant BLUECHIP = uint8(LibVaipakam.RiskAccessLevel.BlueChipOnly);
    uint8 internal constant ILLIQUID = uint8(LibVaipakam.RiskAccessLevel.IlliquidCustom);

    /// @dev Force the liquidity tier the gate classifies `asset` with.
    function _mockTier(address asset, uint8 tier) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, asset),
            abi.encode(tier)
        );
    }

    /// @dev A signed lender order whose collateral leg is illiquid, so the
    ///      gate requires IlliquidCustom plus a standing consent on the pair.
    function _illiquidCollateralOrder(uint256 nonce) internal returns (LibSignedOffer.SignedOffer memory o) {
        _mockTier(mockERC20, 3);
        _mockTier(mockIlliquidERC20, 0);
        o = _lenderSignedOffer(nonce, 0);
        o.collateralAsset = mockIlliquidERC20;
    }

    function _riskBlocks(LibSignedOffer.SignedOffer memory o, address acceptor)
        internal
        view
        returns (uint8 c, uint8 a, LibRiskAccess.PairId memory pair)
    {
        return RiskPreviewFacet(address(diamond)).previewSignedOfferRiskBlocks(o, acceptor);
    }

    function _arm(address who, LibRiskAccess.PairId memory pair) internal {
        vm.startPrank(who);
        RiskAccessFacet(address(diamond)).setVaultRiskTier(ILLIQUID);
        RiskAccessFacet(address(diamond)).setIlliquidPairConsent(pair, true);
        vm.stopPrank();
    }

    /// @dev Gate off: both blocks are 0, and the pair is the order's own legs.
    function test_3577_gateOffReportsNoBlockAndTheOrdersPair() public {
        LibSignedOffer.SignedOffer memory o = _illiquidCollateralOrder(1601);
        (uint8 c, uint8 a, LibRiskAccess.PairId memory pair) = _riskBlocks(o, borrower);
        assertEq(c, 0, "creator: gate off");
        assertEq(a, 0, "acceptor: gate off");
        assertEq(pair.lendAsset, mockERC20, "lend leg");
        assertEq(uint8(pair.lendType), uint8(LibVaipakam.AssetType.ERC20), "lend type");
        assertEq(pair.collAsset, mockIlliquidERC20, "collateral leg");
        assertEq(uint8(pair.collType), uint8(LibVaipakam.AssetType.ERC20), "collateral type");
        assertEq(pair.prepayAsset, o.prepayAsset, "prepay");
    }

    /// @dev Each block the preview reports is the refusal the fill gives, in
    ///      the fill's order (the signer first, then the taker), and a clear
    ///      preview is a fill that goes through on that pair.
    function test_3577_blocksMatchTheFillStepByStep() public {
        LibSignedOffer.SignedOffer memory o = _illiquidCollateralOrder(1602);
        bytes memory sig = _sign(o);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        ConfigFacet(address(diamond)).setRiskAccessGateEnabled(true);

        // Both BlueChipOnly on an IlliquidCustom pair: both under-tiered.
        (uint8 c, uint8 a, LibRiskAccess.PairId memory pair) = _riskBlocks(o, borrower);
        assertEq(c, 1, "signer under-tiered");
        assertEq(a, 1, "taker under-tiered");
        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) = _borrowerAcceptTerms(o);
        vm.expectRevert(abi.encodeWithSelector(LibRiskAccess.RiskTierTooLow.selector, signer, ILLIQUID, BLUECHIP));
        vm.prank(borrower);
        SignedOfferFacet(address(diamond)).acceptSignedOffer(o, sig, _alone(), terms, acceptSig, _noAuth());

        // Signer armed on the reported pair: only the taker's block is left.
        _arm(signer, pair);
        (c, a,) = _riskBlocks(o, borrower);
        assertEq(c, 0, "signer clear once armed");
        assertEq(a, 1, "taker still under-tiered");
        vm.expectRevert(abi.encodeWithSelector(LibRiskAccess.RiskTierTooLow.selector, borrower, ILLIQUID, BLUECHIP));
        vm.prank(borrower);
        SignedOfferFacet(address(diamond)).acceptSignedOffer(o, sig, _alone(), terms, acceptSig, _noAuth());

        // Taker opts up but records no consent: the consent block (2).
        vm.prank(borrower);
        RiskAccessFacet(address(diamond)).setVaultRiskTier(ILLIQUID);
        (, a,) = _riskBlocks(o, borrower);
        assertEq(a, 2, "taker needs the pair consent");
        vm.expectRevert(
            abi.encodeWithSelector(LibRiskAccess.IlliquidPairNotConsented.selector, borrower, LibRiskAccess.pairKey(pair))
        );
        vm.prank(borrower);
        SignedOfferFacet(address(diamond)).acceptSignedOffer(o, sig, _alone(), terms, acceptSig, _noAuth());

        // Consent on the reported pair: both clear, and the fill goes through.
        vm.prank(borrower);
        RiskAccessFacet(address(diamond)).setIlliquidPairConsent(pair, true);
        (c, a,) = _riskBlocks(o, borrower);
        assertEq(c, 0, "signer clear");
        assertEq(a, 0, "taker clear");
        vm.prank(borrower);
        uint256 loanId = SignedOfferFacet(address(diamond)).acceptSignedOffer(o, sig, _alone(), terms, acceptSig, _noAuth());

        // The stored-offer view, keyed on the offer the fill created, names
        // the same pair: the two builders cannot disagree.
        LibRiskAccess.PairId memory stored =
            RiskPreviewFacet(address(diamond)).acceptMidTierAckPair(LoanFacet(address(diamond)).getLoanDetails(loanId).offerId);
        assertEq(LibRiskAccess.pairKey(stored), LibRiskAccess.pairKey(pair), "same pair as the stored-offer view");
    }

    /// @dev #3327: no co-signer named, so the fill authorisation is empty.
    function _noAuth() internal pure returns (LibSignedOffer.FillAuth memory auth) {}

    /// @dev An offer signed alone (#3327 part 2): no other offers in its set.
    function _alone() internal pure returns (LibSignedOffer.OfferSet memory set) {}

    // ─── 17. #3327 part 2: one signature over a set of offers ─────────────

    /// @dev Three lender offers sharing one nonce: the same terms at 30, 60
    ///      and 90 days, rates rising with the term.
    function _ladder(uint256 nonce) internal view returns (LibSignedOffer.SignedOffer[] memory set) {
        set = new LibSignedOffer.SignedOffer[](3);
        for (uint256 i; i < 3; ++i) {
            set[i] = _lenderSignedOffer(nonce, 0);
            set[i].durationDays = DURATION * (i + 1);
            set[i].interestRateBps = RATE_BPS + 100 * i;
            set[i].interestRateBpsMax = RATE_BPS + 100 * i;
        }
    }

    /// @dev The maker's one signature over every offer in `set`.
    function _signSet(LibSignedOffer.SignedOffer[] memory set) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s_) = vm.sign(signerPk, SignedOfferFacet(address(diamond)).hashSignedOfferSet(set));
        return abi.encodePacked(r, s_, v);
    }

    /// @dev Where offer `index` sits in `set`: the other offers' struct hashes.
    function _placeIn(LibSignedOffer.SignedOffer[] memory set, uint256 index)
        internal
        view
        returns (LibSignedOffer.OfferSet memory place)
    {
        place.others = new bytes32[](set.length - 1);
        place.index = index;
        uint256 k;
        for (uint256 i; i < set.length; ++i) {
            if (i == index) continue;
            place.others[k++] = SignedOfferFacet(address(diamond)).signedOfferOrderHash(set[i]);
        }
    }

    /// @dev The set digest is the EIP-712 hash of the typed list: the struct
    ///      hash of `SignedOfferSet(SignedOffer[] offers)` over the offers'
    ///      concatenated struct hashes.
    function test_3327_setDigestIsTheTypedList() public view {
        LibSignedOffer.SignedOffer[] memory set = _ladder(1701);
        bytes32[] memory hashes = new bytes32[](3);
        for (uint256 i; i < 3; ++i) hashes[i] = LibSignedOffer.hashStruct(set[i]);
        bytes32 typeHash = keccak256(
            abi.encodePacked(
                "SignedOfferSet(SignedOffer[] offers)",
                "SignedOffer(uint8 offerType,address lendingAsset,uint256 amount,uint256 amountMax,",
                "uint256 interestRateBps,uint256 interestRateBpsMax,address collateralAsset,",
                "uint256 collateralAmount,uint256 collateralAmountMax,uint256 durationDays,",
                "uint8 assetType,uint8 collateralAssetType,uint256 tokenId,uint256 quantity,",
                "uint256 collateralTokenId,uint256 collateralQuantity,address prepayAsset,",
                "bool allowsPartialRepay,bool allowsPrepayListing,bool allowsParallelSale,",
                "uint64 expiresAt,uint8 fillMode,uint8 periodicInterestCadence,",
                "uint256 refinanceTargetLoanId,bool useFullTermInterest,uint8 lifecycleFlex,address integrator,bool creatorFull,",
                "uint256 creatorMaxCStar,bool creatorAllowFullDowngrade,uint16 maxTreasuryFeeBps,",
                "uint16 maxLoanInitiationFeeBps,address allowedTaker,address coSigner,address signer,",
                "uint256 nonce,uint256 deadline,uint8 setKind,uint256 setLow,uint256 setHigh,",
                "bytes32 setRoot,uint32 setListCount,bytes32 setListHash,bytes32 exclusionsHash,",
                "uint16 loans,uint64 startTime,uint8 linkKind,int16 linkMarginBps,bool rateFarFromAverageAcknowledged,"
        "uint16 minLiquidationLtvBps,uint16 maxLiqDiscountBps,uint64 dueBy,bytes32 takerRoot,uint64 listOpenAt,uint64 openToAllAt)"
            )
        );
        assertEq(typeHash, LibSignedOffer.SIGNED_OFFER_SET_TYPEHASH, "set typehash");
        bytes32 structHash = keccak256(abi.encode(typeHash, keccak256(abi.encodePacked(hashes))));
        assertEq(
            SignedOfferFacet(address(diamond)).hashSignedOfferSet(set),
            keccak256(abi.encodePacked("\x19\x01", _diamondDomain(), structHash)),
            "set digest"
        );
    }

    /// @dev The signed-offer EIP-712 domain of the Diamond under test.
    function _diamondDomain() internal view returns (bytes32) {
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

    /// @dev One signature over the ladder fills any one offer of it, on that
    ///      offer's own terms and ledger; the others stay open.
    function test_3327_setSignatureFillsOneOffer() public {
        LibSignedOffer.SignedOffer[] memory set = _ladder(1702);
        bytes memory sig = _signSet(set);
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        assertEq(
            uint256(OfferPreviewFacet(address(diamond)).previewSignedOfferAccept(set[0], sig, _placeIn(set, 0), borrower, _noAuth()).accept.errorCode),
            uint256(OfferAcceptFacet.AcceptError.None),
            "offer 0 fillable by the set signature"
        );

        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) = _borrowerAcceptTerms(set[1]);
        LibSignedOffer.OfferSet memory place = _placeIn(set, 1);
        vm.prank(borrower);
        uint256 loanId = SignedOfferFacet(address(diamond)).acceptSignedOffer(
            set[1], sig, place, terms, acceptSig, _noAuth()
        );
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.durationDays, DURATION * 2, "the filled offer's own term");
        assertEq(loan.interestRateBps, RATE_BPS + 100, "the filled offer's own rate");

        SignedOfferFacet f = SignedOfferFacet(address(diamond));
        assertEq(f.signedOfferFilledAmount(f.signedOfferOrderHash(set[1])), PRINCIPAL, "offer 1 consumed");
        assertEq(f.signedOfferFilledAmount(f.signedOfferOrderHash(set[0])), 0, "offer 0 untouched");
        assertEq(f.signedOfferFilledAmount(f.signedOfferOrderHash(set[2])), 0, "offer 2 untouched");
    }

    /// @dev A wrong position, a set signature presented as a single one, an
    ///      offer the set does not hold, and a set past the cap are all bad
    ///      signatures.
    function test_3327_setPlacementMustMatchTheSignature() public {
        LibSignedOffer.SignedOffer[] memory set = _ladder(1703);
        bytes memory sig = _signSet(set);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        OfferAcceptFacet.AcceptError bad = OfferAcceptFacet.AcceptError.SignedOfferBadSignature;
        OfferPreviewFacet pv = OfferPreviewFacet(address(diamond));

        assertEq(uint256(pv.previewSignedOfferAccept(set[0], sig, _placeIn(set, 1), borrower, _noAuth()).accept.errorCode), uint256(bad), "wrong index");
        assertEq(uint256(pv.previewSignedOfferAccept(set[0], sig, _alone(), borrower, _noAuth()).accept.errorCode), uint256(bad), "set sig as single");
        LibSignedOffer.SignedOffer memory outsider = _lenderSignedOffer(1703, 0);
        outsider.durationDays = DURATION * 7;
        assertEq(uint256(pv.previewSignedOfferAccept(outsider, sig, _placeIn(set, 0), borrower, _noAuth()).accept.errorCode), uint256(bad), "offer not in the set");

        LibSignedOffer.OfferSet memory huge;
        huge.others = new bytes32[](LibSignedOffer.MAX_SET_SIZE);
        assertEq(uint256(pv.previewSignedOfferAccept(set[0], sig, huge, borrower, _noAuth()).accept.errorCode), uint256(bad), "past the cap");
        LibSignedOffer.OfferSet memory pastEnd = _placeIn(set, 0);
        pastEnd.index = 3;
        assertEq(uint256(pv.previewSignedOfferAccept(set[0], sig, pastEnd, borrower, _noAuth()).accept.errorCode), uint256(bad), "index past the end");

        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) = _borrowerAcceptTerms(set[0]);
        LibSignedOffer.OfferSet memory wrong = _placeIn(set, 1);
        vm.prank(borrower);
        vm.expectRevert(LibSignedOffer.SignedOfferBadSignature.selector);
        SignedOfferFacet(address(diamond)).acceptSignedOffer(set[0], sig, wrong, terms, acceptSig, _noAuth());
    }

    /// @dev The shared nonce cancels the whole set in one transaction.
    function test_3327_sharedNonceCancelsTheSet() public {
        LibSignedOffer.SignedOffer[] memory set = _ladder(1704);
        bytes memory sig = _signSet(set);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        vm.prank(signer);
        SignedOfferFacet(address(diamond)).invalidateSignedOfferNonce(1704);
        for (uint256 i; i < 3; ++i) {
            (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) = _borrowerAcceptTerms(set[i]);
            LibSignedOffer.OfferSet memory place = _placeIn(set, i);
            vm.prank(borrower);
            vm.expectRevert(abi.encodeWithSelector(LibSignedOffer.SignedOfferNonceInvalidated.selector, uint256(1704)));
            SignedOfferFacet(address(diamond)).acceptSignedOffer(set[i], sig, place, terms, acceptSig, _noAuth());
        }
    }

    /// @dev #3969 (VLT-183) — voiding a signature stays open while the
    ///      platform is paused: an on-chain cancel, a nonce and a floor.
    function test_3969_voidingStaysOpenInAPause() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1706, 0);
        AdminFacet(address(diamond)).pause();
        vm.startPrank(signer);
        SignedOfferFacet(address(diamond)).cancelSignedOffer(o);
        SignedOfferFacet(address(diamond)).invalidateSignedOfferNonce(1707);
        SignedOfferFacet(address(diamond)).cancelSignedOffersBelow(1708);
        vm.stopPrank();
        assertTrue(SignedOfferFacet(address(diamond)).isSignedOfferNonceUsed(signer, 1707), "nonce voided");
        assertEq(SignedOfferFacet(address(diamond)).signedOfferCancelFloor(signer), 1708, "floor raised");
    }

    /// @dev The digest view refuses a set of one or past the cap.
    function test_3327_setDigestRefusesBadSizes() public {
        LibSignedOffer.SignedOffer[] memory one = new LibSignedOffer.SignedOffer[](1);
        one[0] = _lenderSignedOffer(1705, 0);
        vm.expectRevert(abi.encodeWithSelector(SignedOfferFacet.SignedOfferSetSize.selector, uint256(1)));
        SignedOfferFacet(address(diamond)).hashSignedOfferSet(one);
        LibSignedOffer.SignedOffer[] memory big = new LibSignedOffer.SignedOffer[](33);
        vm.expectRevert(abi.encodeWithSelector(SignedOfferFacet.SignedOfferSetSize.selector, uint256(33)));
        SignedOfferFacet(address(diamond)).hashSignedOfferSet(big);
    }

    // ─── 16. #3327 maker protections: fee caps, taker, cancel floor, co-signer ──

    uint256 internal constant COSIGNER_PK = 0xC051;

    /// @dev A co-signature from `pk` over one fill of `o` by `taker`.
    function _coSign(
        LibSignedOffer.SignedOffer memory o,
        address taker,
        uint256 fillAmount,
        uint64 validUntil,
        uint256 pk
    ) internal view returns (LibSignedOffer.FillAuth memory auth) {
        bytes32 orderHash = SignedOfferFacet(address(diamond)).signedOfferOrderHash(o);
        bytes32 d = SignedOfferFacet(address(diamond)).hashSignedOfferFill(
            orderHash, taker, SignedOfferFacet(address(diamond)).signedOfferFilledAmount(orderHash), fillAmount, validUntil
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, d);
        auth.validUntil = validUntil;
        auth.coSignature = abi.encodePacked(r, s, v);
    }

    /// @dev Fill `o` (signed, vault funded) as the borrower with `auth`.
    function _fill(LibSignedOffer.SignedOffer memory o, LibSignedOffer.FillAuth memory auth)
        internal
        returns (uint256 loanId)
    {
        bytes memory sig = _sign(o);
        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) = _borrowerAcceptTerms(o);
        vm.prank(borrower);
        loanId = SignedOfferFacet(address(diamond)).acceptSignedOffer(o, sig, _alone(), terms, acceptSig, auth);
    }

    /// @dev Expect the next borrower fill of `o` with `auth` to revert `err`.
    function _expectFillRevert(
        LibSignedOffer.SignedOffer memory o,
        LibSignedOffer.FillAuth memory auth,
        bytes memory err
    ) internal {
        bytes memory sig = _sign(o);
        (LibAcceptTerms.AcceptTerms memory terms, bytes memory acceptSig) = _borrowerAcceptTerms(o);
        vm.prank(borrower);
        vm.expectRevert(err);
        SignedOfferFacet(address(diamond)).acceptSignedOffer(o, sig, _alone(), terms, acceptSig, auth);
    }

    /// @dev A treasury fee raised above the maker's cap refuses the fill, and
    ///      the preview says so; a cap at the live fee fills.
    function test_3327_treasuryFeeAboveCapRefused() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1601, 0);
        o.maxTreasuryFeeBps = 200;
        o.maxLoanInitiationFeeBps = 20;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        ConfigFacet(address(diamond)).setTreasuryFeeBps(250);
        _expectFillRevert(
            o,
            _noAuth(),
            abi.encodeWithSelector(LibSignedOffer.SignedOfferTreasuryFeeAboveCap.selector, uint256(250), uint256(200))
        );
        _assertCode(
            _previewSigned(o, _sign(o), borrower), OfferAcceptFacet.AcceptError.SignedOfferFeeAboveCap, "preview"
        );
        ConfigFacet(address(diamond)).setTreasuryFeeBps(200);
        assertGt(_fill(o, _noAuth()), 0, "cap at the live fee fills");
    }

    /// @dev The same for the loan-initiation fee; a cap of 0 accepts only 0.
    function test_3327_loanInitiationFeeAboveCapRefused() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1602, 0);
        o.maxTreasuryFeeBps = 200;
        o.maxLoanInitiationFeeBps = 0;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        ConfigFacet(address(diamond)).setTreasuryFeeBps(200);
        _expectFillRevert(
            o,
            _noAuth(),
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferLoanInitiationFeeAboveCap.selector, uint256(20), uint256(0)
            )
        );
    }

    /// @dev A borrower's signed request due ten and a half days from now, open
    ///      for nine days.
    function _datedBorrowerRequest(uint256 nonce) internal view returns (LibSignedOffer.SignedOffer memory o) {
        o = _lenderSignedOffer(nonce, 0);
        o.offerType = uint8(LibVaipakam.OfferType.Borrower);
        o.durationDays = 0;
        o.dueBy = uint64(block.timestamp + 10 days + 12 hours);
        o.expiresAt = uint64(block.timestamp + 9 days);
    }

    /// @dev `o` filled by the lender; expects `err` unless it is empty.
    function _lenderFill(LibSignedOffer.SignedOffer memory o, bytes memory err) internal returns (uint256 loanId) {
        bytes memory sig = _sign(o);
        LibAcceptTerms.AcceptTerms memory t = _buildAcceptTerms(o, lender, true);
        bytes memory acceptSig = _signAcceptTerms(t, lenderPk);
        vm.prank(lender);
        if (err.length != 0) vm.expectRevert(err);
        loanId = SignedOfferFacet(address(diamond)).acceptSignedOffer(o, sig, _alone(), t, acceptSig, _noAuth());
    }

    /// @dev #4734 — a dated request's fee cap is checked against the term the
    ///      fill opens with (the whole days left to its date): a zero cap
    ///      refuses it, and a cap at that term's fee is quoted and filled.
    function test_4734_feeCapReadsTheDueByTermAtFill() public {
        LibSignedOffer.SignedOffer memory o = _datedBorrowerRequest(1612);
        o.maxTreasuryFeeBps = 200;
        o.maxLoanInitiationFeeBps = 0;
        _fundActorVault(signer, mockCollateralERC20, COLLATERAL);
        ConfigFacet(address(diamond)).setTreasuryFeeBps(200);
        (,, uint256 rate10) = FeeLevelsFacet(address(diamond)).quoteLoanInitiationFee(PRINCIPAL, 10);
        assertGt(rate10, 0, "a ten-day term carries a fee");
        _lenderFill(
            o, abi.encodeWithSelector(LibSignedOffer.SignedOfferLoanInitiationFeeAboveCap.selector, rate10, uint256(0))
        );
        _assertCode(_previewSigned(o, _sign(o), lender), OfferAcceptFacet.AcceptError.SignedOfferFeeAboveCap, "cap");

        o.maxLoanInitiationFeeBps = uint16(rate10);
        _assertCode(_previewSigned(o, _sign(o), lender), OfferAcceptFacet.AcceptError.None, "clear at the cap");
        uint256 loanId = _lenderFill(o, "");
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).durationDays, 10, "ten whole days left");
    }

    /// @dev #4734 — the preview answers for a term exactly as the fill does.
    function test_4734_previewAndFillAgreeOnTheTermNamed() public {
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        _fundActorVault(signer, mockCollateralERC20, COLLATERAL);

        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1613, 0);
        o.durationDays = 0;
        o.dueBy = uint64(block.timestamp + 10 days);
        o.expiresAt = uint64(block.timestamp + 9 days);
        _assertCode(_previewSigned(o, _sign(o), borrower), _shape(), "a lender names no date");
        _expectFillRevert(o, _noAuth(), abi.encodeWithSelector(LibDueBy.DueByNotBorrowerErc20Request.selector));

        o = _lenderSignedOffer(1614, 0);
        o.durationDays = 366;
        _assertCode(_previewSigned(o, _sign(o), borrower), _shape(), "longer than the longest term");
        _expectFillRevert(
            o, _noAuth(), abi.encodeWithSelector(OfferCreateFacet.OfferDurationExceedsCap.selector, 366, 365)
        );

        o = _lenderSignedOffer(1615, 0);
        o.durationDays = 0;
        _assertCode(_previewSigned(o, _sign(o), borrower), _shape(), "neither term nor date");
        _expectFillRevert(o, _noAuth(), abi.encodeWithSelector(OfferCreateFacet.InvalidOfferType.selector));

        o = _datedBorrowerRequest(1616);
        o.durationDays = DURATION;
        _assertCode(_previewSigned(o, _sign(o), lender), _shape(), "a term and a date");
        _lenderFill(o, abi.encodeWithSelector(LibDueBy.DueByWithTerm.selector, DURATION));

        o = _datedBorrowerRequest(1617);
        uint256 lastFillAt = uint256(o.dueBy) - 1 days;
        o.expiresAt = 0;
        _assertCode(_previewSigned(o, _sign(o), lender), _shape(), "no end");
        _lenderFill(o, abi.encodeWithSelector(LibDueBy.DueByEndTooLate.selector, uint64(0), lastFillAt));

        o.expiresAt = uint64(lastFillAt + 1);
        _assertCode(_previewSigned(o, _sign(o), lender), _shape(), "an end inside the last day");
        _lenderFill(o, abi.encodeWithSelector(LibDueBy.DueByEndTooLate.selector, o.expiresAt, lastFillAt));

        o.expiresAt = uint64(lastFillAt);
        _assertCode(_previewSigned(o, _sign(o), lender), OfferAcceptFacet.AcceptError.None, "the latest end allowed");
        assertGt(_lenderFill(o, ""), 0, "and it fills");
    }

    function _shape() private pure returns (OfferAcceptFacet.AcceptError) {
        return OfferAcceptFacet.AcceptError.SignedOfferUnsupportedShape;
    }

    /// @dev An offer naming a taker fills only for that taker.
    function test_3327_allowedTakerBindsTheCaller() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1603, 0);
        o.allowedTaker = address(0xBEEF);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        _expectFillRevert(
            o,
            _noAuth(),
            abi.encodeWithSelector(LibSignedOffer.SignedOfferTakerNotAllowed.selector, borrower, address(0xBEEF))
        );
        _assertCode(
            _previewSigned(o, _sign(o), borrower), OfferAcceptFacet.AcceptError.SignedOfferTakerNotAllowed, "preview"
        );
        o.allowedTaker = borrower;
        _assertCode(_previewSigned(o, _sign(o), borrower), OfferAcceptFacet.AcceptError.None, "named taker clear");
        assertGt(_fill(o, _noAuth()), 0, "the named taker fills");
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

    function _previewWith(LibSignedOffer.SignedOffer memory o, LibSignedOffer.FillAuth memory auth)
        internal
        view
        returns (OfferPreviewFacet.SignedAcceptPreview memory)
    {
        return OfferPreviewFacet(address(diamond)).previewSignedOfferAccept(o, _sign(o), _alone(), borrower, auth);
    }

    /// @dev A listed wallet takes the offer with its proof; the preview agrees.
    function test_4810_listedTakerFills() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(4810, 0);
        (bytes32 root, bytes32[] memory proof) =
            _takerList([borrower, address(0xA1), address(0xA2), address(0xA3)]);
        o.takerRoot = root;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        _assertCode(_previewWith(o, _withProof(proof)), OfferAcceptFacet.AcceptError.None, "preview clear");
        assertGt(_fill(o, _withProof(proof)), 0, "the listed wallet fills");
    }

    /// @dev A wallet not on the list, a proof for another wallet, an empty
    ///      proof and an over-deep proof are each refused, by name, and the
    ///      preview says so.
    function test_4810_unlistedTakerRefused() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(4811, 0);
        (bytes32 root, bytes32[] memory otherProof) =
            _takerList([address(0xB0), address(0xB1), address(0xB2), address(0xB3)]);
        o.takerRoot = root;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        bytes memory err = abi.encodeWithSelector(LibSignedOffer.SignedOfferTakerNotListed.selector, borrower, root);
        _expectFillRevert(o, _withProof(otherProof), err);
        _expectFillRevert(o, _noAuth(), err);
        bytes32[] memory deep = new bytes32[](21);
        _expectFillRevert(o, _withProof(deep), err);
        _assertCode(
            _previewWith(o, _withProof(otherProof)), OfferAcceptFacet.AcceptError.SignedOfferTakerNotListed, "preview"
        );
    }

    /// @dev An offer naming both one wallet and a list is refused, even for
    ///      that wallet with a valid proof; the preview calls it malformed.
    function test_4810_bothTakerFieldsRefused() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(4812, 0);
        (bytes32 root, bytes32[] memory proof) =
            _takerList([borrower, address(0xA1), address(0xA2), address(0xA3)]);
        o.takerRoot = root;
        o.allowedTaker = borrower;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        _expectFillRevert(
            o,
            _withProof(proof),
            abi.encodeWithSelector(LibSignedOffer.SignedOfferTakerListAndTaker.selector, borrower, root)
        );
        _assertCode(
            _previewWith(o, _withProof(proof)), OfferAcceptFacet.AcceptError.SignedOfferTakerListAndTaker, "preview"
        );
    }

    /// @dev The list changes the signed order: a root added after signing
    ///      fails the maker's signature.
    function test_4810_rootIsSigned() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(4813, 0);
        bytes32 before = SignedOfferFacet(address(diamond)).hashSignedOffer(o);
        o.takerRoot = bytes32(uint256(1));
        assertTrue(SignedOfferFacet(address(diamond)).hashSignedOffer(o) != before, "root is in the signed hash");
    }

    /// @dev #4810 item 7 — before the open time only a listed wallet may
    ///      take; at the open time ("at and after", like the expiry) anyone
    ///      may, with no proof.
    function test_4810_openTimeLiftsTheList() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(4814, 0);
        (bytes32 root,) = _takerList([address(0xB0), address(0xB1), address(0xB2), address(0xB3)]);
        o.takerRoot = root;
        uint64 nowTs = uint64(block.timestamp);
        o.openToAllAt = nowTs + 1;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        _expectFillRevert(
            o, _noAuth(), abi.encodeWithSelector(LibSignedOffer.SignedOfferTakerNotListed.selector, borrower, root)
        );
        o.openToAllAt = nowTs;
        _assertCode(_previewWith(o, _noAuth()), OfferAcceptFacet.AcceptError.None, "preview open");
        assertGt(_fill(o, _noAuth()), 0, "anyone fills at the open time");
    }

    /// @dev #4810 item 7 — the open time lifts the one-wallet rule the same way.
    function test_4810_openTimeLiftsTheOneWallet() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(4815, 0);
        o.allowedTaker = address(0xC0);
        uint64 nowTs = uint64(block.timestamp);
        o.openToAllAt = nowTs + 1 days;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        _expectFillRevert(
            o,
            _noAuth(),
            abi.encodeWithSelector(LibSignedOffer.SignedOfferTakerNotAllowed.selector, borrower, address(0xC0))
        );
        vm.warp(uint256(nowTs) + 1 days + 1);
        assertGt(_fill(o, _noAuth()), 0, "anyone fills after the open time");
    }

    /// @dev #4810 item 7 — an open time with no wallet and no list is
    ///      refused by name on every route; the preview calls it malformed.
    function test_4810_openTimeWithoutTakerRefused() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(4816, 0);
        o.openToAllAt = uint64(block.timestamp);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        _expectFillRevert(
            o,
            _noAuth(),
            abi.encodeWithSelector(LibSignedOffer.SignedOfferOpenTimeWithoutTaker.selector, o.openToAllAt)
        );
        _assertCode(
            _previewWith(o, _noAuth()), OfferAcceptFacet.AcceptError.SignedOfferOpenTimeWithoutTaker, "preview"
        );
    }

    /// @dev #4810 item 7 — an open time at or after the expiry never
    ///      arrives: before the expiry the offer is still for the chosen
    ///      wallet only; the open time is part of the signed order.
    function test_4810_openTimeAfterExpiryStaysChosen() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(4817, 0);
        o.allowedTaker = address(0xC0);
        uint64 nowTs = uint64(block.timestamp);
        o.expiresAt = nowTs + 1 days;
        o.openToAllAt = nowTs + 1 days;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        _expectFillRevert(
            o,
            _noAuth(),
            abi.encodeWithSelector(LibSignedOffer.SignedOfferTakerNotAllowed.selector, borrower, address(0xC0))
        );
        bytes32 before = SignedOfferFacet(address(diamond)).hashSignedOffer(o);
        o.openToAllAt = nowTs + 2 days;
        assertTrue(SignedOfferFacet(address(diamond)).hashSignedOffer(o) != before, "open time is signed");
    }

    /// @dev #4810 item 8 — the three stages. Before the list time a listed
    ///      wallet is refused as not yet open (naming the time) and an
    ///      unlisted one as not the named wallet; at the list time the listed
    ///      wallet fills.
    function test_4810_listStageOpensAtItsTime() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(4818, 0);
        (bytes32 root, bytes32[] memory proof) =
            _takerList([borrower, address(0xA1), address(0xA2), address(0xA3)]);
        uint64 nowTs = uint64(block.timestamp);
        o.allowedTaker = address(0xC0);
        o.takerRoot = root;
        o.listOpenAt = nowTs + 100;
        o.openToAllAt = nowTs + 1 days;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        _expectFillRevert(
            o,
            _withProof(proof),
            abi.encodeWithSelector(LibSignedOffer.SignedOfferListNotYetOpen.selector, borrower, nowTs + 100)
        );
        _assertCode(_previewWith(o, _withProof(proof)), OfferAcceptFacet.AcceptError.SignedOfferListNotYetOpen, "early");
        _expectFillRevert(
            o,
            _noAuth(),
            abi.encodeWithSelector(LibSignedOffer.SignedOfferTakerNotAllowed.selector, borrower, address(0xC0))
        );
        vm.warp(uint256(nowTs) + 100);
        _assertCode(_previewWith(o, _withProof(proof)), OfferAcceptFacet.AcceptError.None, "list stage");
        assertGt(_fill(o, _withProof(proof)), 0, "a listed wallet fills at the list time");
    }

    /// @dev #4810 item 8 — in the list stage an unlisted wallet is still
    ///      refused; at the open time anyone fills with no proof.
    function test_4810_listStageThenEveryone() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(4819, 0);
        (bytes32 root,) = _takerList([address(0xB0), address(0xB1), address(0xB2), address(0xB3)]);
        uint64 nowTs = uint64(block.timestamp);
        o.allowedTaker = address(0xC0);
        o.takerRoot = root;
        o.listOpenAt = nowTs + 100;
        o.openToAllAt = nowTs + 200;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        vm.warp(uint256(nowTs) + 150);
        _expectFillRevert(
            o, _noAuth(), abi.encodeWithSelector(LibSignedOffer.SignedOfferTakerNotListed.selector, borrower, root)
        );
        vm.warp(uint256(nowTs) + 200);
        assertGt(_fill(o, _noAuth()), 0, "anyone fills at the open time");
    }

    /// @dev #4810 item 8 — the named wallet keeps its place before the list
    ///      stage opens.
    function test_4810_namedWalletTakesInTheFirstStage() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(4820, 0);
        (bytes32 root,) = _takerList([address(0xB0), address(0xB1), address(0xB2), address(0xB3)]);
        uint64 nowTs = uint64(block.timestamp);
        o.allowedTaker = borrower;
        o.takerRoot = root;
        o.listOpenAt = nowTs + 100;
        o.openToAllAt = nowTs + 200;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        assertGt(_fill(o, _noAuth()), 0, "the named wallet fills before the list time");
    }

    /// @dev #4810 item 8 — each malformed form is refused by name, and the
    ///      preview reports the same refusal.
    function test_4810_malformedStagesRefused() public {
        (bytes32 root,) = _takerList([address(0xB0), address(0xB1), address(0xB2), address(0xB3)]);
        uint64 nowTs = uint64(block.timestamp);
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(4821, 0);
        o.allowedTaker = address(0xC0);
        o.listOpenAt = nowTs + 100;
        _expectFillRevert(
            o,
            _noAuth(),
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferListTimeWithoutBoth.selector, nowTs + 100, address(0xC0), bytes32(0)
            )
        );
        _assertCode(_previewWith(o, _noAuth()), OfferAcceptFacet.AcceptError.SignedOfferListTimeWithoutBoth, "no list");
        o.allowedTaker = address(0);
        o.takerRoot = root;
        _expectFillRevert(
            o,
            _noAuth(),
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferListTimeWithoutBoth.selector, nowTs + 100, address(0), root
            )
        );

        o.allowedTaker = address(0xC0);
        o.openToAllAt = nowTs + 100;
        _expectFillRevert(
            o,
            _noAuth(),
            abi.encodeWithSelector(
                LibSignedOffer.SignedOfferOpenTimeNotAfterListTime.selector, nowTs + 100, nowTs + 100
            )
        );
        _assertCode(
            _previewWith(o, _noAuth()), OfferAcceptFacet.AcceptError.SignedOfferOpenTimeNotAfterListTime, "equal"
        );
    }

    /// @dev Raising the cancel floor cancels every offer below it in one
    ///      call; offers at or above it still fill; the floor never lowers.
    function test_3327_cancelFloor() public {
        LibSignedOffer.SignedOffer memory below = _lenderSignedOffer(1604, 0);
        LibSignedOffer.SignedOffer memory at = _lenderSignedOffer(2000, 0);
        _fundActorVault(signer, mockERC20, PRINCIPAL);

        vm.expectEmit(true, false, false, true, address(diamond));
        emit SignedOfferFacet.SignedOfferCancelFloorRaised(signer, 2000);
        vm.prank(signer);
        SignedOfferFacet(address(diamond)).cancelSignedOffersBelow(2000);
        assertEq(SignedOfferFacet(address(diamond)).signedOfferCancelFloor(signer), 2000, "floor");

        _expectFillRevert(
            below,
            _noAuth(),
            abi.encodeWithSelector(LibSignedOffer.SignedOfferBelowCancelFloor.selector, uint256(1604), uint256(2000))
        );
        _assertCode(
            _previewSigned(below, _sign(below), borrower),
            OfferAcceptFacet.AcceptError.SignedOfferBelowCancelFloor,
            "preview"
        );

        vm.prank(signer);
        vm.expectRevert(
            abi.encodeWithSelector(SignedOfferFacet.SignedOfferCancelFloorNotRaised.selector, uint256(2000), uint256(2000))
        );
        SignedOfferFacet(address(diamond)).cancelSignedOffersBelow(2000);

        assertGt(_fill(at, _noAuth()), 0, "an offer at the floor still fills");
    }

    /// @dev Another wallet's floor does not touch this signer's offers.
    function test_3327_cancelFloorIsPerSigner() public {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1605, 0);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        vm.prank(borrower);
        SignedOfferFacet(address(diamond)).cancelSignedOffersBelow(type(uint256).max);
        assertGt(_fill(o, _noAuth()), 0, "fills");
    }

    /// @dev A named co-signer: no signature, a wrong signer, an expired one
    ///      and one valid too far ahead are all refused; a fresh one fills.
    function test_3327_coSignerGatesTheFill() public {
        address coSigner = vm.addr(COSIGNER_PK);
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1606, 0);
        o.coSigner = coSigner;
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        bytes memory refused = abi.encodeWithSelector(LibSignedOffer.SignedOfferCoSignatureInvalid.selector);
        uint64 soon = uint64(block.timestamp + 5 minutes);

        _expectFillRevert(o, _noAuth(), refused);
        _expectFillRevert(o, _coSign(o, borrower, PRINCIPAL, soon, signerPk), refused);
        _expectFillRevert(o, _coSign(o, borrower, PRINCIPAL - 1, soon, COSIGNER_PK), refused);
        _expectFillRevert(o, _coSign(o, address(0xBEEF), PRINCIPAL, soon, COSIGNER_PK), refused);
        _expectFillRevert(o, _coSign(o, borrower, PRINCIPAL, uint64(block.timestamp + 16 minutes), COSIGNER_PK), refused);
        LibSignedOffer.FillAuth memory stale = _coSign(o, borrower, PRINCIPAL, soon, COSIGNER_PK);
        vm.warp(block.timestamp + 6 minutes);
        _expectFillRevert(o, stale, refused);

        LibSignedOffer.FillAuth memory fresh =
            _coSign(o, borrower, PRINCIPAL, uint64(block.timestamp + 15 minutes), COSIGNER_PK);
        _assertCode(
            OfferPreviewFacet(address(diamond)).previewSignedOfferAccept(o, _sign(o), _alone(), borrower, _noAuth()),
            OfferAcceptFacet.AcceptError.SignedOfferCoSignatureInvalid,
            "preview without the co-signature"
        );
        _assertCode(
            OfferPreviewFacet(address(diamond)).previewSignedOfferAccept(o, _sign(o), _alone(), borrower, fresh),
            OfferAcceptFacet.AcceptError.None,
            "preview with it"
        );
        assertGt(_fill(o, fresh), 0, "a fresh co-signature fills");
    }

    /// @dev #3349 — a contract-wallet co-signer: the fill authorization
    ///      passes through the wallet's ERC-1271 answer, and a key the wallet
    ///      does not accept is refused.
    function test_3349_contractWalletCoSignerGatesTheFill() public {
        Mock1271Wallet wallet = new Mock1271Wallet(vm.addr(COSIGNER_PK));
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1608, 0);
        o.coSigner = address(wallet);
        _fundActorVault(signer, mockERC20, PRINCIPAL);
        uint64 until = uint64(block.timestamp + 10 minutes);

        _expectFillRevert(
            o,
            _coSign(o, borrower, PRINCIPAL, until, signerPk),
            abi.encodeWithSelector(LibSignedOffer.SignedOfferCoSignatureInvalid.selector)
        );
        assertGt(_fill(o, _coSign(o, borrower, PRINCIPAL, until, COSIGNER_PK)), 0, "the wallet's co-signature fills");
    }

    /// @dev The four new fields are signed: changing any one breaks the
    ///      maker's signature.
    function test_3327_newFieldsAreSigned() public view {
        LibSignedOffer.SignedOffer memory o = _lenderSignedOffer(1607, 0);
        bytes32 h = SignedOfferFacet(address(diamond)).hashSignedOffer(o);
        o.maxTreasuryFeeBps = 1;
        assertTrue(SignedOfferFacet(address(diamond)).hashSignedOffer(o) != h, "treasury cap");
        o = _lenderSignedOffer(1607, 0);
        o.maxLoanInitiationFeeBps = 1;
        assertTrue(SignedOfferFacet(address(diamond)).hashSignedOffer(o) != h, "LIF cap");
        o = _lenderSignedOffer(1607, 0);
        o.allowedTaker = borrower;
        assertTrue(SignedOfferFacet(address(diamond)).hashSignedOffer(o) != h, "taker");
        o = _lenderSignedOffer(1607, 0);
        o.coSigner = borrower;
        assertTrue(SignedOfferFacet(address(diamond)).hashSignedOffer(o) != h, "co-signer");        o = _lenderSignedOffer(1607, 0);
        o.lifecycleFlex = LibVaipakam.LIFECYCLE_FLEX_PARTIAL_REPAY; // #3621
        assertTrue(SignedOfferFacet(address(diamond)).hashSignedOffer(o) != h, "either marks");
    }

}

/**
 * @title  Mock1271Wallet
 * @notice Minimal ERC-1271 contract wallet for the signed-offer 1271 test.
 *         Validity is delegated to a trusted EOA: a signature is valid iff
 *         it ECDSA-recovers to `owner`. Returns the ERC-1271 magic value on
 *         a match, so OZ `SignatureChecker.isValidSignatureNow` accepts it
 *         when the wallet is the `o.signer`.
 */
contract Mock1271Wallet is IERC1271, IERC721Receiver {
    address public immutable owner;

    constructor(address _owner) {
        owner = _owner;
    }

    /// @dev The wallet is the lender, so it receives the lender position
    ///      ERC-721 minted at loan init — accept it.
    function onERC721Received(address, address, uint256, bytes calldata)
        external
        pure
        override
        returns (bytes4)
    {
        return IERC721Receiver.onERC721Received.selector;
    }

    function isValidSignature(bytes32 hash, bytes calldata signature)
        external
        view
        override
        returns (bytes4)
    {
        if (signature.length == 65) {
            bytes32 r;
            bytes32 s;
            uint8 v;
            // solhint-disable-next-line no-inline-assembly
            assembly {
                r := calldataload(signature.offset)
                s := calldataload(add(signature.offset, 0x20))
                v := byte(0, calldataload(add(signature.offset, 0x40)))
            }
            if (ecrecover(hash, v, r, s) == owner) {
                return IERC1271.isValidSignature.selector;
            }
        }
        return 0xffffffff;
    }

}
