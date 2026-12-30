// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibCarried} from "../libraries/LibCarried.sol";
import {LibSignedOffer} from "../libraries/LibSignedOffer.sol";
import {LibAcceptTerms} from "../libraries/LibAcceptTerms.sol";
import {LibPermit2, ISignatureTransfer} from "../libraries/LibPermit2.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {OfferMaterializeFacet} from "./OfferMaterializeFacet.sol";
import {OfferAcceptFacet} from "./OfferAcceptFacet.sol";
import {OfferAcceptTermsFacet} from "./OfferAcceptTermsFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title SignedOfferFacet
 * @author Vaipakam Developer Team
 * @notice #396 v0.5 — the gasless signed off-chain offer book. A creator
 *         signs the economically-binding offer terms ONCE off-chain (no tx,
 *         no gas); a counterparty fills it on-chain here. At the instant of
 *         fill the signed offer is materialized into a normal on-chain offer
 *         (`OfferMaterializeFacet`) and immediately accepted
 *         (`OfferAcceptFacet.acceptOfferInternal`), so every downstream
 *         lifecycle (loan init, NFTs, claims, VPFI, sanctions, range
 *         accounting) is the existing, audited path — unchanged.
 *
 * @dev    Two funding modes (see {SignedOfferBookV05Design}):
 *           - **vault-backed** ({acceptSignedOffer}) — the signer pre-funded
 *             their vault; the stake is moved from free vault balance. The
 *             signer's EIP-712 signature over the offer is verified here.
 *           - **wallet-backed** ({acceptSignedOfferWithPermit}) — the stake is
 *             pulled from the signer's wallet via Permit2 `permitWitnessTransfer
 *             From`, the offer hash bound as the witness, so ONE Permit2
 *             signature authorizes the pull AND the terms (AON-only).
 *
 *         **The taker.** Filling routes through the cross-facet
 *         `acceptOfferInternal`, where `msg.sender` is the diamond. The real
 *         counterparty travels in the carried fill's `taker` (#3851,
 *         `LibCarried`), so `_acceptOffer` resolves the acceptor to the real
 *         caller (a match carries its counterparty the same way).
 *
 *         A direct accept here ends the order; a keeper's match
 *         (`SignedOfferMatchFacet`) may fill it in parts. Two records per
 *         order hash: `signedOfferFilled`, the principal lent under it so
 *         far, and `signedOfferEnded`, set by a direct accept or a cancel,
 *         after which every route refuses it.
 */
contract SignedOfferFacet is DiamondReentrancyGuard, DiamondPausable {
    /// @notice A signed offer filled into a loan of `amount` principal. The
    ///         order ends here, also where it asked for more than `amount`.
    event SignedOfferFilled(
        bytes32 indexed orderHash,
        address indexed signer,
        address indexed acceptor,
        uint256 offerId,
        uint256 loanId,
        uint256 amount
    );

    // The fill refusals (consumed, expired, cancelled nonce or floor, fee
    // caps, taker, co-signature, bad signature) are LibSignedOffer's, shared
    // with the match route (#3327).

    /// @notice Wallet-backed (Permit2-witness) signed offers are AON-only — a
    ///         single transfer signature authorizes exactly one pull.
    error WalletBackedMustBeAon();
    /// @notice A cross-facet hop reverted with no return data.
    error SignedOfferCallFailed();

    // ─── Fill entry points ───────────────────────────────────────────────

    /// @notice Fill a **vault-backed** signed offer. `msg.sender` is the
    ///         counterparty providing the other leg.
    /// @param o         The signed offer terms.
    /// @param sig       The signer's EIP-712 signature (EOA or ERC-1271).
    /// @param set       Where `o` sits in the set its maker signed (#3327
    ///                  part 2); no others when the maker signed `o` alone.
    /// @param terms     The acceptor's EIP-712-signed `AcceptTerms` (#662) —
    ///                  carries the acceptor's single fallback-terms consent +
    ///                  every loan-affecting field, bound against the
    ///                  materialized offer before any value moves.
    /// @param acceptSig The acceptor's vault-domain signature of its `Accept`
    ///                  commitment to `terms` (`LibAcceptTerms.digestFor`).
    /// @param auth      The offer's co-signer's authorization of this fill
    ///                  (#3327); ignored when the offer names no co-signer.
    /// @return loanId   The initiated loan id.
    function acceptSignedOffer(
        LibSignedOffer.SignedOffer calldata o,
        bytes calldata sig,
        LibSignedOffer.OfferSet calldata set,
        LibAcceptTerms.AcceptTerms calldata terms,
        bytes calldata acceptSig,
        LibSignedOffer.FillAuth calldata auth
    ) external nonReentrant whenNotPaused returns (uint256 loanId) {
        bytes32 orderHash = _vetSignedOffer(o, auth);
        (bool ok, ) = LibSignedOffer.verify(o, sig, set);
        if (!ok) revert LibSignedOffer.SignedOfferBadSignature();
        // Consume BEFORE any external interaction (CEI).
        uint256 amount = LibSignedOffer.bookDirectFill(o, orderHash);
        uint256 offerId = _materializeVault(o);
        // #662 — bind the acceptor's signed terms against the materialized
        // offer. `offerKey` is the signed-offer order hash (no offerId existed
        // at sign time); the acceptor is `msg.sender`, the filling counterparty.
        OfferAcceptTermsFacet(address(this)).verifyAndBindAccept(
            offerId, orderHash, terms, acceptSig, msg.sender
        );
        loanId = _routeAccept(offerId, terms);
        emit SignedOfferFilled(orderHash, o.signer, msg.sender, offerId, loanId, amount);
    }

    /// @notice Fill a **wallet-backed** signed offer — the stake is pulled
    ///         from the signer's wallet via Permit2, the offer hash bound as
    ///         the witness (one signature binds pull + terms). AON-only.
    /// @param o         The signed offer terms.
    /// @param permit    The Permit2 `PermitTransferFrom` the signer signed.
    /// @param permitSig The Permit2 witness signature.
    /// @param terms     The acceptor's EIP-712-signed `AcceptTerms` (#662) —
    ///                  acceptor consent + every loan-affecting field, bound
    ///                  against the materialized offer before any value moves.
    /// @param acceptSig The acceptor's vault-domain signature of its `Accept`
    ///                  commitment to `terms` (`LibAcceptTerms.digestFor`).
    /// @param auth      The offer's co-signer's authorization of this fill
    ///                  (#3327); ignored when the offer names no co-signer.
    /// @return loanId   The initiated loan id.
    function acceptSignedOfferWithPermit(
        LibSignedOffer.SignedOffer calldata o,
        ISignatureTransfer.PermitTransferFrom calldata permit,
        bytes calldata permitSig,
        LibAcceptTerms.AcceptTerms calldata terms,
        bytes calldata acceptSig,
        LibSignedOffer.FillAuth calldata auth
    ) external nonReentrant whenNotPaused returns (uint256 loanId) {
        if (LibVaipakam.FillMode(o.fillMode) != LibVaipakam.FillMode.Aon) {
            revert WalletBackedMustBeAon();
        }
        // The witness IS the order hash — Permit2 verifies the signer signed
        // over it; that is the terms binding (no separate offer signature).
        bytes32 orderHash = _vetSignedOffer(o, auth);
        uint256 amount = LibSignedOffer.bookDirectFill(o, orderHash);
        uint256 offerId = _materializeWallet(o, permit, orderHash, permitSig);
        // #662 — bind the acceptor's signed terms against the materialized offer.
        OfferAcceptTermsFacet(address(this)).verifyAndBindAccept(
            offerId, orderHash, terms, acceptSig, msg.sender
        );
        loanId = _routeAccept(offerId, terms);
        emit SignedOfferFilled(orderHash, o.signer, msg.sender, offerId, loanId, amount);
    }

    // ─── Cancellation + batch invalidation ───────────────────────────────

    /// @notice A signer cancelled one of their signed offers on-chain.
    event SignedOfferCancelled(bytes32 indexed orderHash, address indexed signer);
    /// @notice #3973 — `account` voided its accept-terms nonce `nonce`.
    event AcceptNonceVoided(address indexed account, uint256 nonce);
    /// @notice #3973 — `account` voided its adoption nonce `nonce`.
    event AdoptionNonceVoided(address indexed account, uint256 nonce);
    /// @notice A signer batch-invalidated a signed-offer nonce.
    event SignedOfferNonceBurned(address indexed signer, uint256 nonce);
    /// @notice #3327 — a signer raised their cancel floor: every signed offer
    ///         of theirs whose nonce is below `floor` is cancelled.
    event SignedOfferCancelFloorRaised(address indexed signer, uint256 floor);
    /// @notice #3327 — the cancel floor only rises.
    error SignedOfferCancelFloorNotRaised(uint256 floor, uint256 current);
    /// @notice Only the offer's signer may cancel it.
    error NotSignedOfferSigner();

    /// @notice Cancel a signed offer on-chain (the secure cancellation — a
    ///         free off-chain delete only hides it). Ends the order hash, so
    ///         no fill can bind it; what was already lent under it stays on
    ///         record. Signer-only. Voiding a
    ///         signature stays open while the platform is paused (#3969,
    ///         VLT-183).
    function cancelSignedOffer(LibSignedOffer.SignedOffer calldata o)
        external
    {
        if (msg.sender != o.signer) revert NotSignedOfferSigner();
        bytes32 orderHash = LibSignedOffer.hashStruct(o);
        LibSignedOffer.end(orderHash);
        emit SignedOfferCancelled(orderHash, o.signer);
    }

    /// @notice Batch-invalidate a signed-offer nonce — cancels EVERY live
    ///         signed offer the caller signed carrying this nonce at once.
    ///         Stays open while the platform is paused (#3969, VLT-183).
    function invalidateSignedOfferNonce(uint256 nonce) external {
        LibVaipakam.storageSlot().signedOfferNonceUsed[msg.sender][nonce] = true;
        emit SignedOfferNonceBurned(msg.sender, nonce);
    }

    /// @notice #3327 — cancel EVERY signed offer the caller signed with a
    ///         nonce below `floor`, in one transaction (the response to a key
    ///         scare or a sharp market move). The floor only rises, so a
    ///         cancelled offer never comes back. Stays open while the
    ///         platform is paused (#3969, VLT-183).
    function cancelSignedOffersBelow(uint256 floor) external {
        uint256 current = LibVaipakam.storageSlot().signedOfferNonceFloor[msg.sender];
        if (floor <= current) revert SignedOfferCancelFloorNotRaised(floor, current);
        LibVaipakam.storageSlot().signedOfferNonceFloor[msg.sender] = floor;
        emit SignedOfferCancelFloorRaised(msg.sender, floor);
    }

    /// @notice #3973 (VLT-183) — void one of the caller's own accept-terms
    ///         nonces, so an AcceptTerms signature carrying it is never
    ///         accepted. Only ever refuses an accept: open while the platform
    ///         is paused, with no screen.
    function voidAcceptNonce(uint256 nonce) external {
        LibVaipakam.storageSlot().acceptNonceUsed[msg.sender][nonce] = true;
        emit AcceptNonceVoided(msg.sender, nonce);
    }

    /// @notice #3973 (VLT-183) — void the caller's next adoption
    ///         acknowledgement nonce by moving it on by one, so an unused
    ///         acknowledgement signed with it is never accepted. Open while
    ///         the platform is paused, with no screen.
    function voidAdoptionNonce() external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 voided = s.recoveryNonce[msg.sender];
        s.recoveryNonce[msg.sender] = voided + 1;
        emit AdoptionNonceVoided(msg.sender, voided);
    }

    // ─── Views ───────────────────────────────────────────────────────────

    /// @notice #3327 — the signer's cancel floor: their signed offers with a
    ///         nonce below it are cancelled (0 = none raised).
    function signedOfferCancelFloor(address signer) external view returns (uint256) {
        return LibVaipakam.storageSlot().signedOfferNonceFloor[signer];
    }

    /// @notice #4810 — the taker rule's one runtime host: whether `taker`
    ///         (with `proof` of list membership) may take a signed offer with
    ///         taker fields `r` now. Every fill route and the preview ask it
    ///         through `LibSignedOffer.takerFailure`. A read; holds nothing.
    function signedTakerVerdict(LibSignedOffer.TakerRule calldata r, address taker, bytes32[] calldata proof)
        external
        view
        returns (LibSignedOffer.VetFailure)
    {
        return LibSignedOffer.takerRule(r, taker, proof);
    }

    /// @notice #4810 — reverts with the named error for the taker refusal
    ///         `f` on taker fields `r`; returns only when `f` is not one.
    ///         `LibSignedOffer.revertFor` asks it, so every route raises the
    ///         same error.
    function revertSignedTakerFailure(LibSignedOffer.TakerRule calldata r, address taker, LibSignedOffer.VetFailure f)
        external
        pure
    {
        LibSignedOffer.revertTakerRule(r, taker, f);
    }

    /// @notice The full EIP-712 digest the signer signs off-chain for `o`.
    function hashSignedOffer(LibSignedOffer.SignedOffer calldata o)
        external
        view
        returns (bytes32)
    {
        return LibSignedOffer.digest(o);
    }

    /// @notice #3327 part 2 — the full EIP-712 digest a maker signs to
    ///         authorize every offer in `offers` with one signature. Each
    ///         offer still fills, and cancels, on its own; sharing one nonce
    ///         lets `invalidateSignedOfferNonce` cancel the whole set.
    /// @dev Reverts {SignedOfferSetSize} for fewer than two or more than
    ///      `LibSignedOffer.MAX_SET_SIZE` offers (a single offer is signed
    ///      with {hashSignedOffer}).
    function hashSignedOfferSet(LibSignedOffer.SignedOffer[] calldata offers)
        external
        view
        returns (bytes32)
    {
        uint256 n = offers.length;
        if (n < 2 || n > LibSignedOffer.MAX_SET_SIZE) revert SignedOfferSetSize(n);
        bytes32[] memory hashes = new bytes32[](n);
        for (uint256 i; i < n; ++i) hashes[i] = LibSignedOffer.hashStruct(offers[i]);
        return keccak256(
            abi.encodePacked("\x19\x01", LibSignedOffer.domainSeparator(), LibSignedOffer.setStructHash(hashes))
        );
    }

    /// @notice #3327 part 2 — a signed set holds two to
    ///         `LibSignedOffer.MAX_SET_SIZE` offers.
    error SignedOfferSetSize(uint256 count);

    /// @notice #3327 — the EIP-712 digest an offer's co-signer signs for one
    ///         fill: the order, the taker, the order's fill ledger before this
    ///         fill (`signedOfferFilledAmount(orderHash)`), the fill amount and
    ///         the latest time the co-signature may be used (at most 15
    ///         minutes ahead). Binding the ledger makes each co-signature good
    ///         for one fill only.
    function hashSignedOfferFill(
        bytes32 orderHash,
        address taker,
        uint256 filledBefore,
        uint256 fillAmount,
        uint64 validUntil
    ) external view returns (bytes32) {
        return LibSignedOffer.fillDigest(orderHash, taker, filledBefore, fillAmount, validUntil);
    }

    /// @notice The order hash (struct hash) — the on-chain ledger key.
    function signedOfferOrderHash(LibSignedOffer.SignedOffer calldata o)
        external
        pure
        returns (bytes32)
    {
        return LibSignedOffer.hashStruct(o);
    }

    /// @notice The principal lent under an order hash so far. Whether the
    ///         order may still be filled is {isSignedOfferEnded}, then what is
    ///         left of its ceiling.
    function signedOfferFilledAmount(bytes32 orderHash)
        external
        view
        returns (uint256)
    {
        return LibVaipakam.storageSlot().signedOfferFilled[orderHash];
    }

    /// @notice Whether an order hash was taken by a direct accept or
    ///         cancelled, so that no route fills it again. An order matched to
    ///         its ceiling is not marked: it has nothing left.
    function isSignedOfferEnded(bytes32 orderHash) external view returns (bool) {
        return LibVaipakam.storageSlot().signedOfferEnded[orderHash];
    }

    /// @notice Whether a signer's batch-cancel nonce has been invalidated.
    function isSignedOfferNonceUsed(address signer, uint256 nonce)
        external
        view
        returns (bool)
    {
        return LibVaipakam.storageSlot().signedOfferNonceUsed[signer][nonce];
    }

    // ─── The match route's signed-offer half ─────────────────────────────

    /**
     * @notice The signed-offer half of `SignedOfferMatchFacet.matchSignedOffer`
     *         (#3443 follow-up): run the fill rule and the slice rules, check
     *         the maker's signature, record the slice in the fill ledger and
     *         materialize it as an on-chain offer funded from the signer's
     *         vault.
     * @dev    `address(this)`-gated: reached only by the match facet's
     *         self-call, which holds the Diamond's reentrancy guard and pause
     *         check, so this carries neither. The ledger is written before
     *         the materialize call and the match that follows (CEI).
     * @param taker The counterparty offer's holder ({LibOfferRefund.holder}),
     *              who takes the slice.
     * @return orderHash    The signed offer's hash.
     * @return sliceOfferId The materialized slice's offer id.
     */
    function takeSignedMatchSlice(
        LibSignedOffer.SignedOffer calldata o,
        bytes calldata sig,
        LibSignedOffer.OfferSet calldata set,
        address taker,
        uint256 fillAmount,
        LibSignedOffer.FillAuth calldata auth
    ) external returns (bytes32 orderHash, uint256 sliceOfferId) {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        orderHash = _vetSignedOfferForMatch(o, fillAmount, taker, auth);
        (bool ok, ) = LibSignedOffer.verify(o, sig, set);
        if (!ok) revert LibSignedOffer.SignedOfferBadSignature();
        // Capture the PRE-fill cumulative so the slice collateral is priced as
        // the cumulative difference (rounding-exact across slices — see
        // LibSignedOffer.toCreateOfferParams).
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 filledBefore = s.signedOfferFilled[orderHash];
        s.signedOfferFilled[orderHash] = filledBefore + fillAmount;
        bytes memory res = _selfCall(
            abi.encodeWithSelector(
                OfferMaterializeFacet.createSignedOfferVault.selector,
                o.signer,
                LibSignedOffer.toCreateOfferParams(o, filledBefore, fillAmount),
                LibSignedOffer.makerSignedFor(o, filledBefore, fillAmount) // #1949 — the slice's cumulative share
            )
        );
        sliceOfferId = abi.decode(res, (uint256));
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev Pre-fill checks for a signed-offer match: the fill rule every
    ///      route shares ({LibSignedOffer.requireFillable}: Full ceiling,
    ///      deadline, expiry, nonce, cancel floor, fee caps, taker,
    ///      co-signature), then this route's own slice checks (remaining, the
    ///      AON-full-fill guard, the minimum slice). `taker` is the
    ///      counterparty offer's holder. Returns the order hash.
    function _vetSignedOfferForMatch(
        LibSignedOffer.SignedOffer calldata o,
        uint256 fillAmount,
        address taker,
        LibSignedOffer.FillAuth calldata auth
    ) private view returns (bytes32 orderHash) {
        orderHash = LibSignedOffer.hashStruct(o);
        LibSignedOffer.requireFillable(o, orderHash, taker, fillAmount, auth, false);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 ceiling = LibSignedOffer.ceilingOf(o);
        uint256 filled = s.signedOfferFilled[orderHash];
        if (filled >= ceiling) revert LibSignedOffer.SignedOfferConsumed(orderHash);
        uint256 remaining = ceiling - filled;
        if (fillAmount == 0 || fillAmount > remaining) {
            revert LibSignedOffer.SignedOfferFillInvalid(fillAmount, remaining);
        }
        // #616 round-3 (Codex P2) — reject a zero signed minimum. With
        // `amount == 0`, any dust `fillAmount` clears the min-slice +
        // dust-remainder guards below, and once `takeSignedMatchSlice` rewrites
        // the slice to `amount = amountMax = fillAmount` the create-time
        // positive-amount invariant never sees the malformed zero — a keeper
        // could drain the signed max in arbitrarily tiny vault-backed loans.
        if (o.amount == 0) revert LibSignedOffer.SignedOfferFillInvalid(fillAmount, remaining);
        // #616 round-3 (Codex P1) — a matched signed offer must carry a CONSTANT
        // collateral:principal ratio (collMin:amount == collMax:amountMax),
        // cross-multiplied to avoid division. Each slice then prices collateral
        // as collMin*fill/amount, which is ADDITIVE: the per-slice locks sum to
        // exactly collMax at full fill, so a keeper cannot split a non-constant
        // range into slices that lock more aggregate collateral than the signer
        // signed (the round-3 over-collection vector). A varying ratio across
        // the fill is not a sliceable order — express it as separate signed
        // offers, or a single AON offer (one ratio, one fill). For AON
        // (amount == ceiling) this same check forces collMin == collMax,
        // matching its single principal value. This mirrors how 0x / Seaport /
        // CoW carry one price per order and partial-fill pro-rata.
        {
            uint256 effCollMax = o.collateralAmountMax == 0
                ? o.collateralAmount
                : o.collateralAmountMax;
            if (o.collateralAmount * ceiling != effCollMax * o.amount) {
                revert LibSignedOffer.SignedOfferRatioNotConstant();
            }
        }
        if (LibVaipakam.FillMode(o.fillMode) == LibVaipakam.FillMode.Aon) {
            // AON structural invariant (mirrors createOffer): an all-or-nothing
            // offer must be a single fixed size — `amount == amountMax`. A
            // ranged AON signature is malformed; reject it before slicing
            // (otherwise `takeSignedMatchSlice` would rewrite it to a single value
            // and the invariant the direct path enforces would be bypassed).
            if (o.amount != ceiling) revert LibSignedOffer.SignedOfferFillInvalid(fillAmount, remaining);
            // AON intent: filled in full, in a single un-pre-filled match.
            if (filled != 0 || fillAmount != ceiling) {
                revert LibSignedOffer.SignedOfferFillInvalid(fillAmount, remaining);
            }
        } else {
            // Partial-fillable: honour the signer's MINIMUM slice size (`amount`)
            // and never strand sub-minimum dust. A keeper may not fill below
            // `amount`, nor leave a remainder that is non-zero but < `amount`
            // (it would be an unfillable off-chain dust remainder). `_materialize
            // Slice` rewrites the slice to a single value, so `previewMatch` can
            // no longer see the signed minimum — it must be enforced HERE.
            if (fillAmount < o.amount) {
                revert LibSignedOffer.SignedOfferFillInvalid(fillAmount, remaining);
            }
            uint256 postRemainder = remaining - fillAmount;
            if (postRemainder != 0 && postRemainder < o.amount) {
                revert LibSignedOffer.SignedOfferFillInvalid(fillAmount, remaining);
            }
        }
    }

    /// @dev The whole-order fill's checks, stated once in
    ///      {LibSignedOffer.vetFailure} so the accept preview reports exactly
    ///      what this refuses (#3552, #3327). The taker is the caller. Returns
    ///      the order hash.
    function _vetSignedOffer(LibSignedOffer.SignedOffer calldata o, LibSignedOffer.FillAuth calldata auth)
        private
        view
        returns (bytes32 orderHash)
    {
        orderHash = LibSignedOffer.hashStruct(o);
        LibSignedOffer.revertFor(o, orderHash, msg.sender, LibSignedOffer.vetFailure(o, orderHash, msg.sender, auth));
    }


    /// @dev Materialize the vault-backed offer via `OfferMaterializeFacet`. Built
    ///      params + low-level `abi.encodeWithSelector` + `.call` (the typed
    ///      cross-facet call's ABI encode of the 26-field struct trips viaIR's
    ///      stack ceiling — see `reference_viair_stack_too_deep_lever`).
    function _materializeVault(LibSignedOffer.SignedOffer calldata o)
        private
        returns (uint256 offerId)
    {
        LibVaipakam.CreateOfferParams memory params = _paramsFromSigned(o);
        bytes memory res = _selfCall(
            abi.encodeWithSelector(
                OfferMaterializeFacet.createSignedOfferVault.selector,
                o.signer,
                params,
                LibSignedOffer.makerSignedFor(o, 0, LibSignedOffer.ceilingOf(o)) // #1949 — the whole order
            )
        );
        offerId = abi.decode(res, (uint256));
    }

    /// @dev Materialize the wallet-backed offer (Permit2-witness) via
    ///      `OfferMaterializeFacet`.
    function _materializeWallet(
        LibSignedOffer.SignedOffer calldata o,
        ISignatureTransfer.PermitTransferFrom calldata permit,
        bytes32 witness,
        bytes calldata permitSig
    ) private returns (uint256 offerId) {
        LibVaipakam.CreateOfferParams memory params = _paramsFromSigned(o);
        bytes memory res = _selfCall(
            abi.encodeWithSelector(
                OfferMaterializeFacet.createSignedOfferWallet.selector,
                o.signer,
                params,
                permit,
                witness,
                permitSig,
                LibSignedOffer.makerSignedFor(o, 0, LibSignedOffer.ceilingOf(o)) // #1949 — the whole order
            )
        );
        offerId = abi.decode(res, (uint256));
    }

    /// @dev Route the fill through the shared `acceptOfferInternal` plumbing
    ///      with the real acceptor carried as the fill's `taker` (#3851).
    ///      `acceptOfferInternal` is gated `msg.sender == address(this)`; the
    ///      self-call satisfies it. `_acceptOffer` resolves the acceptor to
    ///      the taker (the original caller).
    function _routeAccept(uint256 offerId, LibAcceptTerms.AcceptTerms calldata terms)
        private
        returns (uint256 loanId)
    {
        // The caller is the taker: carried to the accept in its fill (#3851).
        bytes memory res = _selfCall(
            abi.encodeWithSelector(
                OfferAcceptFacet.acceptStoredInternal.selector,
                offerId, // #3851 — the slice, read once by the accept
                terms.riskAndTermsConsent,
                LibCarried.acceptedBy(msg.sender, terms.minLiquidationLtvBps, terms.maxLiqDiscountBps)
            )
        );
        loanId = abi.decode(res, (uint256));
    }

    /// @dev Cross-facet self-call that bubbles the inner revert reason (so the
    ///      caller sees the specific materialize / accept error), or a generic
    ///      fallback if the call returned no data.
    function _selfCall(bytes memory cd) private returns (bytes memory) {
        // slither-disable-next-line low-level-calls
        (bool ok, bytes memory res) = address(this).call(cd);
        if (!ok) {
            if (res.length > 0) {
                assembly {
                    revert(add(res, 0x20), mload(res))
                }
            }
            revert SignedOfferCallFailed();
        }
        return res;
    }

    /// @dev Build the on-chain `CreateOfferParams` from a signed offer.
    ///      Delegates to `LibSignedOffer.toCreateOfferParams` — the single
    ///      source of the mapping, shared with the v0.6 matcher.
    function _paramsFromSigned(LibSignedOffer.SignedOffer calldata o)
        private
        pure
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibSignedOffer.toCreateOfferParams(o);
    }
}
