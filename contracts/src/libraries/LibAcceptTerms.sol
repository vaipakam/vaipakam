// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultCommitmentTypes as T} from "../vault/LibVaultCommitmentTypes.sol";
import {SignatureChecker} from
    "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title LibAcceptTerms
 * @author Vaipakam Developer Team
 * @notice EIP-712 typed-data foundation for offer-acceptance term binding
 *         (#662 — see `docs/DesignsAndPlans/OfferAcceptTermBindingDesign.md`).
 *
 * @dev    `acceptOffer` historically bound the acceptor's signature to an
 *         opaque `offerId` + a hardcodable `bool` only. A phishing clone could
 *         therefore have a victim sign a valid acceptance whose wallet prompt
 *         revealed nothing human-readable, draining them via a dummy-asset
 *         offer (the illiquid LTV/HF-bypass vector, scenarios A/B in the
 *         design doc).
 *
 *         The fix: acceptance is an EIP-712-typed `AcceptTerms` message that
 *         binds EVERY loan-affecting field. Wallets render the real terms, so
 *         the acceptor sees what they're agreeing to; the contract then
 *         enforces that the rendered terms equal the stored offer before any
 *         value moves. The calldata-only guard alone is tautological against
 *         an attacker's own offer — the typed prompt is the load-bearing piece
 *         (Codex review #722, L169).
 *
 *         #3379 B3 part 2c-2: the acceptor's VAULT checks the signature, as
 *         a commitment of kind `Accept` in the vault's own domain ("Vaipakam
 *         Vault", the chain, the vault's address), and holds the collateral
 *         the accept pledges for the loan's collateral lien. The typed data
 *         carries every field here but the acceptor (the vault's owner); the
 *         nonce and deadline are its header's. The type's own name keeps an
 *         acceptance apart from every other kind the vault checks, so a
 *         signature for one is never accepted for another.
 *
 *         Library-resident so the encoding is ONE rule shared by every accept
 *         entry point (direct / signed-offer fill / collection fill) and so
 *         tests and signers can hash without a cross-facet call.
 */
library LibAcceptTerms {
    /// @notice The EIP-712 typed-data form of an offer acceptance. Field order
    ///         is load-bearing: it MUST match the `Accept` type in
    ///         `LibVaultCommitmentTypes` (after its header) and the off-chain
    ///         signer's type definition exactly, or signatures will not match. Enum-typed offer fields are carried
    ///         as `uint8` (EIP-712 primitive), mirroring {LibSignedOffer}.
    struct AcceptTerms {
        address acceptor; // MUST equal the funds-mover; its vault checks the signature (not in the typed data)
        address offerCreator; // counterparty (offer.creator → loan.lender/borrower)
        bytes32 offerKey; // direct: keccak256(offerId); signed: the signed-offer digest
        uint8 offerType; // LibVaipakam.OfferType — selects role-aware endpoints
        address lendingAsset;
        address collateralAsset;
        uint256 amount; // EQUALITY vs the role-correct endpoint
        uint256 collateralAmount;
        uint256 interestRateBps; // EQUALITY vs the role-correct rate endpoint
        uint256 durationDays;
        uint256 tokenId;
        uint256 collateralTokenId;
        uint256 quantity;
        uint256 collateralQuantity;
        uint8 assetType; // LibVaipakam.AssetType (lent)
        uint8 collateralAssetType; // LibVaipakam.AssetType (collateral)
        address prepayAsset;
        bool useFullTermInterest;
        bool allowsPartialRepay;
        bool allowsPrepayListing;
        bool allowsParallelSale;
        uint256 refinanceTargetLoanId;
        uint256 linkedLoanId; // saleOfferToLoanId / offsetOfferToLoanId target
        bytes32 parallelSaleOrderHash; // live Seaport order kept across accept (0 if none)
        uint8 periodicInterestCadence; // LibVaipakam.PeriodicInterestCadence
        bool riskAndTermsConsent; // the §233 single mandatory consent (folded in for relay-safety)
        address acknowledgedIlliquidLendingAsset; // == lendingAsset iff illiquid, else 0
        address acknowledgedIlliquidCollateralAsset; // == collateralAsset iff illiquid, else 0
        uint256 nonce; // per-acceptor replay nonce
        uint256 deadline; // signature validity deadline (unix-seconds)
        bytes32 riskTermsHash; // #730 — the live `currentRiskTermsHash` the signer saw. Signed but NOT read on-chain since #3231 removed the illiquid ack-substitution it anchored; kept in the typed data until the signers drop it (follow-up)
        bool acceptorFull; // #1347 — the ACCEPTOR's own opt-in to the Full VPFI fee-entitlement tariff (drains `C*` VPFI from the acceptor's OWN vault). Party-scoped: the acceptor is the borrower on a Lender offer, the lender on a Borrower offer. A borrower/relayer can never set a counterparty's flag — the counterparty's Full lives on the Offer (`creatorFull`). Defaults false ⇒ non-Full (the pre-#1347 behaviour).
        uint256 acceptorMaxCStar; // #1347 — MANDATORY ceiling (VPFI 1e18) on the acceptor's Full tariff (rev-15 §3): a quoted `C* > acceptorMaxCStar` reverts unless `acceptorAllowFullDowngrade`. Only read when `acceptorFull`.
        bool acceptorAllowFullDowngrade; // #1347 — if the acceptor's Full opt-in cannot complete (kill-switch off, over-max, vault-short), true silently downgrades to HoldOnly/None instead of reverting the accept (rev-15 §4/§6). Only read when `acceptorFull`.
        address integrator; // #3682 — the integrator a BORROWER acceptor names (address(0) = none). Read only when the acceptor is the borrower (a lender's offer); a lender acceptor's value is ignored.
        bool rateFarFromAverageAcknowledged; // #3713 §6.4 — the acceptor confirmed taking a rate outside the warning band around the term average. Needed only when the loan's actual rate is outside it; a rate inside when signed and outside when the transaction lands is refused.
        uint16 minLiquidationLtvBps; // #4475 — a BORROWER acceptor's bound on the loan's opening stamp: the lowest liquidation line accepted. Read only when the acceptor is the borrower (a lender's offer); a lender acceptor's value is ignored (the borrower's offer carries it).
        uint16 maxLiqDiscountBps; // #4475 — with the above: the largest liquidation discount accepted (none = 10000).
    }

    /// @notice The acceptor's commitment terms for `a` (#3379 B3 part 2c-2):
    ///         a `LibVaultCommitmentTypes.KIND_ACCEPT`, which the acceptor's
    ///         VAULT checks in its own EIP-712 domain ("Vaipakam Vault"). The
    ///         header is `a.nonce`, `a.deadline` and {stake}; every other
    ///         field of `a` but `acceptor` follows, in struct order.
    /// @dev    Encoded in chunks of at most ten values joined with
    ///         `bytes.concat` (every field is a static word, so the join is
    ///         byte-identical to one encode): one wide encode inlined into
    ///         every consumer trips viaIR's stack ceiling.
    function commitmentTerms(AcceptTerms memory a) internal pure returns (bytes memory) {
        (address asset, uint256 tokenId, uint256 amount) = stake(a);
        return bytes.concat(
            abi.encode(
                a.nonce,
                a.deadline,
                asset,
                tokenId,
                amount,
                a.offerCreator,
                a.offerKey,
                a.offerType,
                a.lendingAsset,
                a.collateralAsset
            ),
            abi.encode(
                a.amount,
                a.collateralAmount,
                a.interestRateBps,
                a.durationDays,
                a.tokenId,
                a.collateralTokenId,
                a.quantity,
                a.collateralQuantity,
                a.assetType,
                a.collateralAssetType
            ),
            abi.encode(
                a.prepayAsset,
                a.useFullTermInterest,
                a.allowsPartialRepay,
                a.allowsPrepayListing,
                a.allowsParallelSale,
                a.refinanceTargetLoanId,
                a.linkedLoanId,
                a.parallelSaleOrderHash,
                a.periodicInterestCadence,
                a.riskAndTermsConsent
            ),
            abi.encode(
                a.acknowledgedIlliquidLendingAsset,
                a.acknowledgedIlliquidCollateralAsset,
                a.riskTermsHash,
                a.acceptorFull,
                a.acceptorMaxCStar,
                a.acceptorAllowFullDowngrade,
                a.integrator,
                a.rateFarFromAverageAcknowledged,
                a.minLiquidationLtvBps,
                a.maxLiqDiscountBps
            )
        );
    }

    /// @notice What accepting on `a` sets aside in the acceptor's vault: the
    ///         collateral a BORROWER acceptor pledges on an ERC-20 loan (the
    ///         asset, its id, and the amount, one for an ERC-721 or the
    ///         quantity for an ERC-1155), which the loan's collateral lien
    ///         then holds; nothing for a lender acceptor (the principal leaves
    ///         the vault for the borrower) or a rental (its prepay is not
    ///         liened). The same rule as `LibEncumbrance.createCollateralLien`.
    function stake(AcceptTerms memory a) internal pure returns (address asset, uint256 tokenId, uint256 amount) {
        // OfferType.Lender = 0 (the acceptor borrows), AssetType.ERC20 = 0.
        if (a.offerType != 0 || a.assetType != 0) return (address(0), 0, 0);
        if (a.collateralAssetType == 0) return (a.collateralAsset, 0, a.collateralAmount);
        if (a.collateralAssetType == 1) return (a.collateralAsset, a.collateralTokenId, 1);
        return (a.collateralAsset, a.collateralTokenId, a.collateralQuantity);
    }

    /// @notice The struct hash of the acceptor's commitment for `a`.
    function commitmentHash(AcceptTerms memory a) internal pure returns (bytes32) {
        return T.structHash(T.KIND_ACCEPT, commitmentTerms(a));
    }

    /// @notice The EIP-712 digest the acceptor signs for `a`, in the domain
    ///         of its vault `vault`. For signers and tests: no facet calls
    ///         it (the vault checks the signature itself).
    function digestFor(AcceptTerms memory a, address vault) internal view returns (bytes32) {
        bytes32 ds = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Vaipakam Vault"),
                keccak256("1"),
                block.chainid,
                vault
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", ds, commitmentHash(a)));
    }

    // ─── #4537 — the basket acceptance's own EIP-712 domain. A single
    //     acceptance is checked by the acceptor's vault (above); a basket
    //     acceptance is checked here, in the Diamond's acceptance domain,
    //     until the basket liens (part B) take it into the vault too.

    /// @dev The canonical type string. It MUST list the fields in EXACTLY the
    ///      {AcceptTerms} struct order, with EIP-712 primitive types (enums ⇒
    ///      uint8). Any drift silently breaks signature verification. Also the
    ///      referenced `AcceptTerms` type of the basket acceptance
    ///      ({LibBasketAcceptTerms}, #4537).
    string internal constant ACCEPT_TERMS_TYPE =
        "AcceptTerms("
        "address acceptor,"
        "address offerCreator,"
        "bytes32 offerKey,"
        "uint8 offerType,"
        "address lendingAsset,"
        "address collateralAsset,"
        "uint256 amount,"
        "uint256 collateralAmount,"
        "uint256 interestRateBps,"
        "uint256 durationDays,"
        "uint256 tokenId,"
        "uint256 collateralTokenId,"
        "uint256 quantity,"
        "uint256 collateralQuantity,"
        "uint8 assetType,"
        "uint8 collateralAssetType,"
        "address prepayAsset,"
        "bool useFullTermInterest,"
        "bool allowsPartialRepay,"
        "bool allowsPrepayListing,"
        "bool allowsParallelSale,"
        "uint256 refinanceTargetLoanId,"
        "uint256 linkedLoanId,"
        "bytes32 parallelSaleOrderHash,"
        "uint8 periodicInterestCadence,"
        "bool riskAndTermsConsent,"
        "address acknowledgedIlliquidLendingAsset,"
        "address acknowledgedIlliquidCollateralAsset,"
        "uint256 nonce,"
        "uint256 deadline,"
        "bytes32 riskTermsHash,"
        "bool acceptorFull,"
        "uint256 acceptorMaxCStar,"
        "bool acceptorAllowFullDowngrade,"
        "address integrator,"
        "bool rateFarFromAverageAcknowledged,"
        "uint16 minLiquidationLtvBps,"
        "uint16 maxLiqDiscountBps"
        ")";

    /// @dev keccak256 of {ACCEPT_TERMS_TYPE}.
    bytes32 internal constant ACCEPT_TERMS_TYPEHASH = keccak256(bytes(ACCEPT_TERMS_TYPE));

    bytes32 private constant EIP712_DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );
    /// @dev Acceptance-specific domain name — distinct from
    ///      `LibSignedOffer`'s `"Vaipakam SignedOffer"` so a signed-offer
    ///      signature cannot be replayed as an acceptance and the wallet
    ///      labels the prompt correctly (Codex #722 r3).
    bytes32 private constant DOMAIN_NAME_HASH = keccak256("Vaipakam AcceptOffer");
    bytes32 private constant DOMAIN_VERSION_HASH = keccak256("1");

    /// @notice EIP-712 domain separator, bound to this chain + the Diamond
    ///         (`address(this)` resolves to the Diamond in the executing
    ///         facet context). Computed fresh each call so a fork / redeploy
    ///         can never share a separator.
    function domainSeparator() internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH,
                DOMAIN_NAME_HASH,
                DOMAIN_VERSION_HASH,
                block.chainid,
                address(this)
            )
        );
    }

    /// @notice The EIP-712 struct hash of an `AcceptTerms`.
    /// @dev    The encode is split into chunks of ≤10 values joined with
    ///         `bytes.concat`, NOT one 31-argument `abi.encode`: this internal
    ///         lib fn inlines into every consumer, and a wide single encode
    ///         trips viaIR's whole-unit stack ceiling (see
    ///         `reference_viair_stack_too_deep_lever` + the same pattern in
    ///         {LibSignedOffer.hashStruct}). Every field is a STATIC EIP-712
    ///         type (uint/address/bool/bytes32), so the chunked concat is
    ///         byte-identical to the single encode. Keep chunk widths ≤10 if
    ///         fields are added.
    function hashStruct(AcceptTerms memory a) internal pure returns (bytes32) {
        return keccak256(
            bytes.concat(
                abi.encode(
                    ACCEPT_TERMS_TYPEHASH,
                    a.acceptor,
                    a.offerCreator,
                    a.offerKey,
                    a.offerType,
                    a.lendingAsset,
                    a.collateralAsset,
                    a.amount,
                    a.collateralAmount
                ),
                abi.encode(
                    a.interestRateBps,
                    a.durationDays,
                    a.tokenId,
                    a.collateralTokenId,
                    a.quantity,
                    a.collateralQuantity,
                    a.assetType,
                    a.collateralAssetType,
                    a.prepayAsset,
                    a.useFullTermInterest
                ),
                abi.encode(
                    a.allowsPartialRepay,
                    a.allowsPrepayListing,
                    a.allowsParallelSale,
                    a.refinanceTargetLoanId,
                    a.linkedLoanId,
                    a.parallelSaleOrderHash,
                    a.periodicInterestCadence,
                    a.riskAndTermsConsent,
                    a.acknowledgedIlliquidLendingAsset,
                    a.acknowledgedIlliquidCollateralAsset
                ),
                abi.encode(
                    a.nonce,
                    a.deadline,
                    a.riskTermsHash,
                    a.acceptorFull,
                    a.acceptorMaxCStar,
                    a.acceptorAllowFullDowngrade,
                    a.integrator,
                    a.rateFarFromAverageAcknowledged,
                    a.minLiquidationLtvBps,
                    a.maxLiqDiscountBps
                )
            )
        );
    }

    /// @notice The full EIP-712 digest a signer signs
    ///         (`\x19\x01` ‖ domainSeparator ‖ hashStruct).
    function digest(AcceptTerms memory a) internal view returns (bytes32) {
        return keccak256(
            abi.encodePacked("\x19\x01", domainSeparator(), hashStruct(a))
        );
    }

    /// @notice The acceptance domain's separator for an explicit
    ///         `verifyingContract` (tests, tooling; the basket acceptance's
    ///         {LibBasketAcceptTerms.digestFor}). Not called by any facet.
    function domainSeparatorFor(address verifyingContract) internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH,
                DOMAIN_NAME_HASH,
                DOMAIN_VERSION_HASH,
                block.chainid,
                verifyingContract
            )
        );
    }

    /// @notice Verify that `a.acceptor` produced `signature` over `a`'s digest.
    /// @dev    OZ {SignatureChecker.isValidSignatureNow} accepts BOTH a 65-byte
    ///         EOA ECDSA signature AND an ERC-1271 contract signature, so a
    ///         smart-contract wallet (Safe, etc.) can accept offers. `acceptor`
    ///         is bound INTO the digest (so the same owner's signature cannot
    ///         validate for a different ERC-1271 account); the caller must
    ///         additionally assert `a.acceptor` is the account whose funds move.
    function verify(AcceptTerms memory a, bytes memory signature)
        internal
        view
        returns (bool ok)
    {
        ok = SignatureChecker.isValidSignatureNow(
            a.acceptor, digest(a), signature
        );
    }

    /// @notice Spend `acceptor`'s acceptance nonce `nonce`, refusing one
    ///         already spent. The one nonce space every acceptance shares,
    ///         single or basket (#4537): a nonce spent by either can never be
    ///         spent by the other.
    function consumeNonce(address acceptor, uint256 nonce) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.acceptNonceUsed[acceptor][nonce]) revert IVaipakamErrors.AcceptNonceUsed();
        s.acceptNonceUsed[acceptor][nonce] = true;
    }
}
