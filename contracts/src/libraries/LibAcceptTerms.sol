// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultCommitmentTypes as T} from "../vault/LibVaultCommitmentTypes.sol";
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
        uint64 dueBy; // For a listed loan, the loan's due date by its clock. Else #4734 — the offer's due-by date (unix seconds, 0 = none): a borrower request's latest due date, each fill's term the whole days left to it. EQUALITY vs the offer.
        uint64 settingsVersion; // VLT-752 — the version of the ACCEPTOR's own vault settings it was shown; an acceptance is refused once something has loosened the vault since, whoever sends it.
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
            ),
            abi.encode(a.dueBy, a.settingsVersion)
        );
    }

    /// @notice What accepting on `a` sets aside in the acceptor's vault: the
    ///         collateral a BORROWER acceptor pledges on an ERC-20 loan (the
    ///         asset, its id, and the amount, one for an ERC-721 or the
    ///         quantity for an ERC-1155), which the loan's collateral lien
    ///         then holds (the same rule as
    ///         `LibEncumbrance.createCollateralLien`); the NFT a LENDER
    ///         acceptor rents out, which stays in its vault for the rental;
    ///         nothing for a lender acceptor of an ERC-20 loan (the principal
    ///         leaves the vault for the borrower) or a renter (its prepay is
    ///         not liened).
    function stake(AcceptTerms memory a) internal pure returns (address asset, uint256 tokenId, uint256 amount) {
        // OfferType.Lender = 0 (the acceptor borrows), AssetType.ERC20 = 0.
        if (a.offerType != 0) {
            if (a.assetType == 0) return (address(0), 0, 0);
            return (a.lendingAsset, a.tokenId, a.assetType == 1 ? 1 : a.quantity);
        }
        if (a.assetType != 0) return (address(0), 0, 0);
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
