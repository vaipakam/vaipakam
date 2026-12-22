// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTiming} from "../src/libraries/LibTiming.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {VaultCommitments} from "../src/vault/VaultCommitments.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {SignedOfferFacet} from "../src/facets/SignedOfferFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {MockERC1271Wallet} from "./mocks/MockERC1271Wallet.sol";
import {MockApprovingWallet} from "./mocks/MockApprovingWallet.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title AcceptTermBindingTest
 * @notice #662 — the anti-phishing accept-term binding security surface. Every
 *         revert here fires in `OfferAcceptFacet._verifyAndBindAccept`, BEFORE
 *         `_acceptOffer` touches any vault, so these need no collateral funding.
 *
 *         Scenarios A & B (design doc §1): a clone that hardcodes consent on a
 *         dummy-illiquid offer is stopped because the acceptor's signed terms
 *         must (a) equal the stored offer field-for-field and (b) name the exact
 *         illiquid asset. Plus the EIP-712 envelope checks (signature, acceptor
 *         binding, deadline) and a representative per-field-mismatch sweep.
 */
contract AcceptTermBindingTest is SetupTest {
    function setUp() public {
        setupHelper();
    }

    /// @dev A single-value ERC-20 Lender offer (creator consents), parameterised
    ///      on the lend/collateral legs so the illiquid scenarios can swap one in.
    function _lenderOffer(address lendAsset, address collAsset)
        internal
        returns (uint256 offerId)
    {
        vm.prank(lender);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: lendAsset,
                amount: 1000 ether,
                interestRateBps: 500,
                collateralAsset: collAsset,
                // #998 S15 (#900): 2000 clears the create-time collateral floor
                // (~1764 for a 1000 principal at the liquid-both-legs 85% tier
                // LTV / 1.5 HF admission); the old 1500 sat below it. Illiquid-leg
                // scenarios skip the floor and are unaffected by the bump.
                collateralAmount: 2000 ether,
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
                amountMax: 1000 ether,
                interestRateBpsMax: 500,
                collateralAmountMax: 2000 ether,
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
    }

    function _build(uint256 offerId)
        internal
        returns (LibAcceptTerms.AcceptTerms memory)
    {
        return LibAcceptTestSigner.buildTerms(address(diamond), borrower, offerId, true, 0);
    }

    function _sign(LibAcceptTerms.AcceptTerms memory t)
        internal
        view
        returns (bytes memory)
    {
        return LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
    }

    function _accept(uint256 offerId, LibAcceptTerms.AcceptTerms memory t, bytes memory sig)
        internal
    {
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);
    }

    // ── Per-field mismatch (OfferTermsMismatch, indices per the error legend) ──

    function test_Revert_FieldMismatch_amount() public {
        uint256 offerId = _lenderOffer(mockERC20, mockCollateralERC20);
        LibAcceptTerms.AcceptTerms memory t = _build(offerId);
        t.amount = t.amount + 1; // diverge from the role-correct endpoint
        bytes memory sig = _sign(t); // valid sig over the TAMPERED terms
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.OfferTermsMismatch.selector, uint8(6)));
        _accept(offerId, t, sig);
    }

    function test_Revert_FieldMismatch_collateralAsset() public {
        uint256 offerId = _lenderOffer(mockERC20, mockCollateralERC20);
        LibAcceptTerms.AcceptTerms memory t = _build(offerId);
        t.collateralAsset = mockERC20; // swap collateral asset
        bytes memory sig = _sign(t);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.OfferTermsMismatch.selector, uint8(5)));
        _accept(offerId, t, sig);
    }

    function test_Revert_FieldMismatch_interestRate() public {
        uint256 offerId = _lenderOffer(mockERC20, mockCollateralERC20);
        LibAcceptTerms.AcceptTerms memory t = _build(offerId);
        t.interestRateBps = t.interestRateBps + 1;
        bytes memory sig = _sign(t);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.OfferTermsMismatch.selector, uint8(8)));
        _accept(offerId, t, sig);
    }

    // ── Scenario A — dummy ILLIQUID COLLATERAL, ack omitted ───────────────────

    function test_Revert_ScenarioA_illiquidCollateralNotAcknowledged() public {
        uint256 offerId = _lenderOffer(mockERC20, mockIlliquidERC20);
        LibAcceptTerms.AcceptTerms memory t = _build(offerId);
        // buildTerms named the illiquid collateral correctly; a phishing clone
        // hardcodes consent but cannot name it — simulate by zeroing the ack.
        assertEq(t.acknowledgedIlliquidCollateralAsset, mockIlliquidERC20, "ack precondition");
        t.acknowledgedIlliquidCollateralAsset = address(0);
        bytes memory sig = _sign(t);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.IlliquidAssetNotAcknowledged.selector, mockIlliquidERC20
            )
        );
        _accept(offerId, t, sig);
    }

    // ── Scenario B — dummy ILLIQUID PRINCIPAL, ack omitted ────────────────────

    function test_Revert_ScenarioB_illiquidLendingNotAcknowledged() public {
        // Fund the lender with the illiquid asset so createOffer can lien it.
        ERC20Mock(mockIlliquidERC20).mint(lender, 100000 ether);
        vm.prank(lender);
        ERC20(mockIlliquidERC20).approve(address(diamond), type(uint256).max);

        uint256 offerId = _lenderOffer(mockIlliquidERC20, mockCollateralERC20);
        LibAcceptTerms.AcceptTerms memory t = _build(offerId);
        assertEq(t.acknowledgedIlliquidLendingAsset, mockIlliquidERC20, "ack precondition");
        t.acknowledgedIlliquidLendingAsset = address(0);
        bytes memory sig = _sign(t);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.IlliquidAssetNotAcknowledged.selector, mockIlliquidERC20
            )
        );
        _accept(offerId, t, sig);
    }

    // ── EIP-712 envelope checks ───────────────────────────────────────────────

    function test_Revert_SignatureInvalid_wrongSigner() public {
        uint256 offerId = _lenderOffer(mockERC20, mockCollateralERC20);
        LibAcceptTerms.AcceptTerms memory t = _build(offerId);
        (, uint256 wrongPk) = makeAddrAndKey("notTheBorrower");
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, wrongPk);
        // #3379 B3 part 2c-2 — the acceptor's vault checks the signature.
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultCommitments.CommitmentNotProven.selector, LibAcceptTerms.commitmentHash(t), uint8(1)
            )
        );
        _accept(offerId, t, sig);
    }

    function test_Revert_AcceptorMismatch_callerNotSigner() public {
        uint256 offerId = _lenderOffer(mockERC20, mockCollateralERC20);
        LibAcceptTerms.AcceptTerms memory t = _build(offerId); // t.acceptor == borrower
        bytes memory sig = _sign(t);
        // Submit as `lender` — msg.sender != terms.acceptor.
        vm.expectRevert(
            IVaipakamErrors.AcceptorMismatch.selector
        );
        vm.prank(lender);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);
    }

    function test_Revert_DeadlineExpired() public {
        uint256 offerId = _lenderOffer(mockERC20, mockCollateralERC20);
        LibAcceptTerms.AcceptTerms memory t = _build(offerId); // deadline = now + 1h
        bytes memory sig = _sign(t);
        vm.warp(block.timestamp + 2 hours);
        vm.expectRevert(
            abi.encodeWithSelector(LibTiming.DeadlinePassed.selector, t.deadline)
        );
        _accept(offerId, t, sig);
    }

    // ── #3349 — a contract-wallet acceptor (ERC-1271) ─────────────────────────

    /// @dev A contract wallet accepts in its own name: its terms are signed by
    ///      the key it trusts and verified through its ERC-1271 answer. A key
    ///      it does not accept is refused; the right one opens the loan.
    function test_ContractWalletAcceptorSignsThroughErc1271() public {
        (address walletKeyAddr, uint256 walletKey) = makeAddrAndKey("walletOwner");
        address wallet = address(new MockERC1271Wallet(walletKeyAddr));
        ERC20Mock(mockCollateralERC20).mint(wallet, 10000 ether);
        vm.prank(wallet);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);

        uint256 offerId = _lenderOffer(mockERC20, mockCollateralERC20);
        LibAcceptTerms.AcceptTerms memory t =
            LibAcceptTestSigner.buildTerms(address(diamond), wallet, offerId, true, 0);

        bytes memory wrong = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultCommitments.CommitmentNotProven.selector, LibAcceptTerms.commitmentHash(t), uint8(1)
            )
        );
        vm.prank(wallet);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, wrong);

        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, walletKey);
        vm.prank(wallet);
        uint256 loanId = OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);
        assertGt(loanId, 0, "the wallet's accept opens the loan");
    }

    /// @dev Codex #4601 r2/r3: a contract wallet that approves digests in its own
    ///      state accepts with an EMPTY signature. With no authorization in
    ///      the transaction, the vault asks the wallet's ERC-1271 answer for
    ///      the commitment's digest; unapproved, the accept is refused.
    function test_ContractWalletAcceptsByApprovedDigestWithEmptySignature() public {
        MockApprovingWallet wallet = _approvingWallet();
        uint256 offerId = _lenderOffer(mockERC20, mockCollateralERC20);
        LibAcceptTerms.AcceptTerms memory t =
            LibAcceptTestSigner.buildTerms(address(diamond), address(wallet), offerId, true, 0);
        bytes32 digest = LibAcceptTerms.digestFor(t, LibAcceptTestSigner.vaultOf(address(diamond), address(wallet)));

        vm.expectRevert(
            abi.encodeWithSelector(
                VaultCommitments.CommitmentNotProven.selector, LibAcceptTerms.commitmentHash(t), uint8(0)
            )
        );
        vm.prank(address(wallet));
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, "");

        wallet.approveDigest(digest);
        // The proof recorded is the one that proved it: the wallet's signature
        // check, not a call.
        vm.expectEmit(true, false, false, true, LibAcceptTestSigner.vaultOf(address(diamond), address(wallet)));
        emit VaultCommitments.CommitmentUsed(LibAcceptTerms.commitmentHash(t), 4, 1);
        vm.prank(address(wallet));
        uint256 loanId = OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, "");
        assertGt(loanId, 0, "the approved digest opens the loan");
    }

    /// @dev The other empty-signature flow: the wallet authorizes the
    ///      commitment in its vault, then accepts, in one batch. The wallet
    ///      approved no digest, so only the authorization proves it.
    function test_ContractWalletAcceptsByAuthorizeInOneBatch() public {
        MockApprovingWallet wallet = _approvingWallet();
        uint256 offerId = _lenderOffer(mockERC20, mockCollateralERC20);
        LibAcceptTerms.AcceptTerms memory t =
            LibAcceptTestSigner.buildTerms(address(diamond), address(wallet), offerId, true, 0);
        vm.prank(address(wallet));
        address vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(address(wallet));

        address[] memory targets = new address[](2);
        bytes[] memory calls = new bytes[](2);
        targets[0] = vault;
        calls[0] = abi.encodeCall(VaultCommitments.authorize, (LibAcceptTerms.commitmentHash(t)));
        targets[1] = address(diamond);
        calls[1] = abi.encodeCall(OfferAcceptFacet.acceptOffer, (offerId, t, bytes("")));
        bytes[] memory out = wallet.batch(targets, calls);
        assertGt(abi.decode(out[1], (uint256)), 0, "the authorized accept opens the loan");
    }

    function _approvingWallet() private returns (MockApprovingWallet wallet) {
        wallet = new MockApprovingWallet();
        ERC20Mock(mockCollateralERC20).mint(address(wallet), 10000 ether);
        vm.prank(address(wallet));
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
    }

    // ── Nonce single-use (replay) ─────────────────────────────────────────────

    function test_Revert_NonceReplay() public {
        // A reverted accept rolls back its nonce mark, so to consume a nonce we
        // need a successful accept. Drive a normal happy accept of offer 1
        // (nonce = offerId 1), then try to reuse that nonce on offer 2.
        uint256 o1 = _lenderOffer(mockERC20, mockCollateralERC20);
        uint256 o2 = _lenderOffer(mockERC20, mockCollateralERC20);
        LibAcceptTestSigner.signAndAccept(address(diamond), borrower, borrowerPk, o1);

        LibAcceptTerms.AcceptTerms memory t = _build(o2);
        t.nonce = o1; // reuse the already-consumed nonce
        bytes memory sig = _sign(t);
        vm.expectRevert(
            IVaipakamErrors.AcceptNonceUsed.selector
        );
        _accept(o2, t, sig);
    }
    // ── #3973: the signer voids an unused accept signature ───────────────────

    /// @dev Void first: an accept signed with a voided nonce is refused, and the
    ///      void itself is open while the platform is paused.
    function test_3973_voidedAcceptNonceRefusesTheSignature() public {
        uint256 offerId = _lenderOffer(mockERC20, mockCollateralERC20);
        LibAcceptTerms.AcceptTerms memory t = _build(offerId);
        bytes memory sig = _sign(t);

        AdminFacet(address(diamond)).pause();
        vm.expectEmit(true, false, false, true, address(diamond));
        emit SignedOfferFacet.AcceptNonceVoided(borrower, t.nonce);
        vm.prank(borrower);
        SignedOfferFacet(address(diamond)).voidAcceptNonce(t.nonce);
        AdminFacet(address(diamond)).unpause();

        vm.expectRevert(IVaipakamErrors.AcceptNonceUsed.selector);
        _accept(offerId, t, sig);
    }

    /// @dev Use first: the accept stands, and a later void of the same nonce
    ///      changes nothing for it. A void marks only the caller's own nonces.
    function test_3973_acceptThenVoid_andAVoidBindsOnlyItsCaller() public {
        uint256 o1 = _lenderOffer(mockERC20, mockCollateralERC20);
        LibAcceptTestSigner.signAndAccept(address(diamond), borrower, borrowerPk, o1);
        vm.prank(borrower);
        SignedOfferFacet(address(diamond)).voidAcceptNonce(o1);

        // Someone else voiding the borrower's next nonce does not touch it.
        uint256 o2 = _lenderOffer(mockERC20, mockCollateralERC20);
        LibAcceptTerms.AcceptTerms memory t = _build(o2);
        bytes memory sig = _sign(t);
        vm.prank(lender);
        SignedOfferFacet(address(diamond)).voidAcceptNonce(t.nonce);
        _accept(o2, t, sig);
    }
}
