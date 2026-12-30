// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLienTypes as LT} from "./LibVaultLienTypes.sol";

/**
 * @title  LibVaultCommitmentTypes
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B3 part 2 — the one source of what an owner commits to
 *         (VaultOutflowPolicyDesign §3.7.1, §3.7.2 item 2). The vault code,
 *         the Diamond and the apps' signer all read the type hashes here, so
 *         the typed data a wallet shows is exactly what the vault enforces.
 *
 *         Every commitment is EIP-712 typed data in the vault's own domain
 *         ("Vaipakam Vault", "1", the chain, the vault's address). Every kind
 *         starts with the same five fields, the HEADER:
 *           uint256 nonce            a free salt: a commitment is used once
 *                                    by its hash, so nonces have no order;
 *           uint256 deadline         the last second the commitment may be
 *                                    used;
 *           address setAsideAsset    what the commitment sets aside in the
 *                                    vault (the zero address where it sets
 *                                    nothing aside);
 *           uint256 setAsideTokenId  its id (0 for an ERC-20);
 *           uint256 setAsideAmount   how much (0 where nothing is set aside).
 *         A lien the commitment opens takes its asset, id and amount from
 *         these three words and from nowhere else. A Permit2 witness pull
 *         under the commitment moves exactly `setAsideAmount` of
 *         `setAsideAsset`, and its permit's nonce and deadline are the
 *         header's own.
 *         The kind's own fields follow. Every field is a static 32-byte word,
 *         so a commitment's ABI encoding IS its EIP-712 data encoding, and
 *         its struct hash is `keccak256(typeHash ‖ terms)`.
 * @dev    Pure. The kinds are numbered; a number is never reused for another
 *         type. Each kind names the lien classes it may open; an opening of
 *         another class refuses. The opening kinds are added with the
 *         openings that use them: posting an offer (2c-1), accepting (2c-2);
 *         the lending mandate, the reserves, the due-date plan and the refinance
 *         request follow.
 */
library LibVaultCommitmentTypes {
    /// @notice Words in the header every kind starts with.
    uint256 internal constant HEADER_WORDS = 5;

    /// @notice How an owner proves a commitment (see `VaultCommitments`):
    ///         its own `authorize` call earlier in the transaction (for an
    ///         acceptance only, a contract wallet's ERC-1271 approval of the
    ///         digest with an empty signature also passes, recorded as a
    ///         signature), its
    ///         EIP-712 signature, its own send of the NFT the commitment sets
    ///         aside, or a Permit2 witness pull with the vault as the spender.
    uint8 internal constant PROOF_CALL = 0;
    uint8 internal constant PROOF_SIG = 1;
    /// @notice The owner's own send of the NFT the commitment sets aside,
    ///         with the commitment named in the send (VLT-182).
    uint8 internal constant PROOF_SEND = 2;
    uint8 internal constant PROOF_PERMIT = 3;

    /// @notice The trailing argument of every opening entry: the proof, the
    ///         commitment's nonce and deadline (the rest of its terms are the
    ///         entry's own arguments, which the Diamond encodes and the vault
    ///         hashes), and the signature for a signature or Permit2 proof.
    struct VaultProof {
        uint8 proof;
        uint256 nonce;
        uint256 deadline;
        bytes sig;
    }

    /// @notice Kind 0 is never valid, so an unset kind refuses.
    uint8 internal constant KIND_NONE = 0;
    /// @notice A header-only commitment: sets aside what the header names and
    ///         nothing else; opens no lien. Used by the mechanics' tests and by nothing in
    ///         production.
    uint8 internal constant KIND_SET_ASIDE = 1;

    /// @notice Posting an offer: the header (what the post sets aside in
    ///         the creator's vault), then every field of the offer as the
    ///         creator posts it, in the order of `CreateOfferParams`, enums as
    ///         `uint8`. Opens the offer's own lien (`OFFER_PRINCIPAL`) or none.
    uint8 internal constant KIND_OFFER_POST = 2;

    /// @notice Posting an offer to take over a named loan's obligation
    ///         (#3844): the header, the loan's id, then every field of the
    ///         offer as for `KIND_OFFER_POST`. Its own kind, so a commitment
    ///         to an ordinary borrow request can never be used to take on an
    ///         existing debt, which pays the creator no principal.
    uint8 internal constant KIND_TAKEOVER_POST = 3;

    /// @notice Accepting an offer (#662 terms, sign then send): the header
    ///         (what the accept sets aside in the acceptor's vault: the
    ///         collateral a borrower pledges on an ERC-20 loan, nothing for
    ///         a lender or a rental), then every field of the acceptor's
    ///         `AcceptTerms` but the acceptor (the vault's owner), its nonce
    ///         and its deadline (the header's), in that struct's order. Opens
    ///         no lien when it is used: it HOLDS the collateral it names for
    ///         the loan's collateral lien, which the vault opens under this
    ///         commitment later in the same transaction, once the loan has an
    ///         id (see `heldClass`).
    uint8 internal constant KIND_ACCEPT = 4;

    /// @notice Adding to the lending balance in one lending asset: the
    ///         header (the asset and the amount added; token id 0), then the
    ///         renewal terms (`LibVaultLienTypes.Standing`): `renewCeiling`,
    ///         the most the amount set aside plus what its loans still owe may
    ///         reach by keeper renewals of what those loans return, the owner
    ///         away (0 = no renewal); whether returned interest may be renewed
    ///         as well as principal; and the end of renewals. Opens or widens
    ///         the `LENDING_MANDATE` row of that asset, and replaces the
    ///         renewal terms it stands under.
    uint8 internal constant KIND_LENDING_BALANCE = 5;

    /// @notice Funding a borrowing's reserve: the header (the asset and the
    ///         amount added; token id 0), then the borrowing as the owner
    ///         names it in the entry (its id, or 0 and a loan whose borrowing
    ///         it is, or which the entry opens one for) and the reserve's kind
    ///         (0 payment, 1 collateral). Opens or widens that `RESERVE` row.
    uint8 internal constant KIND_RESERVE = 6;

    /// @notice Accepting a basket offer (#4537 part B): the header names
    ///         nothing (a basket sets aside two or three assets, which no
    ///         single header can name), then every field of an `Accept` after
    ///         its header, in its order (every single-collateral field zero),
    ///         then the basket's legs as three fixed slots of asset, amount,
    ///         cap and lowest liquidation line (an unused third slot all
    ///         zero). A BORROWER acceptor (a lender's ERC-20 offer) HOLDS its
    ///         legs for the loan's basket collateral lien, which the vault
    ///         opens under this commitment later in the same transaction and
    ///         only as exactly these legs; a lender acceptor holds nothing.
    ///         Proven by a call or a signature only: a Permit2 pull moves one
    ///         asset, and a header of nothing pulls nothing.
    uint8 internal constant KIND_BASKET_ACCEPT = 7;

    /// @notice Agreeing to new terms for an open loan as one of its two sides
    ///         (#4192): the header names nothing, then the loan, the side, the
    ///         new rate, the days added, the loan as it stands, the last
    ///         moment the agreement counts, the most that may leave this vault
    ///         at the change, and the side's confirmation of a rate far from
    ///         the average. Opens no lien and sets nothing aside. Proven by a
    ///         call or a signature only: a header of nothing pulls nothing.
    ///         8 is the refill rule's (#4534).
    uint8 internal constant KIND_LOAN_CHANGE = 9;

    /// @notice The fields of a `LoanChange` after the header.
    uint256 internal constant LOAN_CHANGE_FIELDS = 8;

    /// @notice #4534 — the owner's refill rule on a borrowing's collateral
    ///         reserve (VLT-168): the header sets nothing aside (every field
    ///         after the deadline zero), then the borrowing, the asset, the
    ///         health factor the platform refills at and the one it refills
    ///         towards, the free balance the owner keeps, the most per refill,
    ///         the most per window (PRM-131, counted per asset across every
    ///         row) and the end date. Records the rule on that borrowing's
    ///         collateral `RESERVE` row; opens and widens nothing. The window
    ///         and the spacing (PRM-131, PRM-132) are the vault's constants,
    ///         not signed fields.
    uint8 internal constant KIND_RESERVE_REFILL = 8;

    /// @notice The fields of `CreateOfferParams`, in its order.
    uint256 internal constant OFFER_FIELDS = 34;
    /// @notice The fields of an `Accept` after the header.
    uint256 internal constant ACCEPT_FIELDS = 37;
    /// @notice The fields of a `LendingBalance` after the header.
    uint256 internal constant LENDING_BALANCE_FIELDS = 3;
    /// @notice The fields of a `Reserve` after the header.
    uint256 internal constant RESERVE_FIELDS = 3;
    /// @notice The fields of a `ReserveRefill` after the header.
    uint256 internal constant RESERVE_REFILL_FIELDS = 8;
    /// @notice The leg slots of a `BasketAccept`, and the words of each.
    uint256 internal constant BASKET_LEG_SLOTS = 3;
    uint256 internal constant BASKET_LEG_WORDS = 4;
    /// @notice The word of a `BasketAccept`'s terms where its legs start.
    uint256 internal constant BASKET_LEGS_AT = HEADER_WORDS + ACCEPT_FIELDS;

    /// @notice The EIP-712 type of each kind. Every kind's fields start with
    ///         the five header fields.
    string internal constant SET_ASIDE_TYPE =
        "SetAside(uint256 nonce,uint256 deadline,address setAsideAsset,uint256 setAsideTokenId"
        ",uint256 setAsideAmount)";
    string internal constant OFFER_POST_TYPE =
        "OfferPost(uint256 nonce,uint256 deadline,address setAsideAsset,uint256 setAsideTokenId"
        ",uint256 setAsideAmount,uint8 offerType,address lendingAsset,uint256 amount"
        ",uint256 interestRateBps,address collateralAsset,uint256 collateralAmount"
        ",uint256 durationDays,uint8 assetType,uint256 tokenId,uint256 quantity"
        ",bool creatorRiskAndTermsConsent,address prepayAsset,uint8 collateralAssetType"
        ",uint256 collateralTokenId,uint256 collateralQuantity,bool allowsPartialRepay"
        ",uint256 amountMax,uint256 interestRateBpsMax,uint256 collateralAmountMax"
        ",uint8 periodicInterestCadence,uint64 expiresAt,uint8 fillMode,bool allowsPrepayListing"
        ",bool allowsParallelSale,uint256 refinanceTargetLoanId,bool useFullTermInterest"
        ",uint8 lifecycleFlex,address integrator,uint8 linkKind,int16 linkMarginBps"
        ",bool rateFarFromAverageAcknowledged,uint16 minLiquidationLtvBps,uint16 maxLiqDiscountBps,uint64 dueBy)";

    string internal constant TAKEOVER_POST_TYPE =
        "TakeoverPost(uint256 nonce,uint256 deadline,address setAsideAsset,uint256 setAsideTokenId"
        ",uint256 setAsideAmount,uint256 loanId,uint8 offerType,address lendingAsset,uint256 amount"
        ",uint256 interestRateBps,address collateralAsset,uint256 collateralAmount"
        ",uint256 durationDays,uint8 assetType,uint256 tokenId,uint256 quantity"
        ",bool creatorRiskAndTermsConsent,address prepayAsset,uint8 collateralAssetType"
        ",uint256 collateralTokenId,uint256 collateralQuantity,bool allowsPartialRepay"
        ",uint256 amountMax,uint256 interestRateBpsMax,uint256 collateralAmountMax"
        ",uint8 periodicInterestCadence,uint64 expiresAt,uint8 fillMode,bool allowsPrepayListing"
        ",bool allowsParallelSale,uint256 refinanceTargetLoanId,bool useFullTermInterest"
        ",uint8 lifecycleFlex,address integrator,uint8 linkKind,int16 linkMarginBps"
        ",bool rateFarFromAverageAcknowledged,uint16 minLiquidationLtvBps,uint16 maxLiqDiscountBps,uint64 dueBy)";

    string internal constant ACCEPT_TYPE =
        "Accept(uint256 nonce,uint256 deadline,address setAsideAsset,uint256 setAsideTokenId"
        ",uint256 setAsideAmount,address offerCreator,bytes32 offerKey,uint8 offerType"
        ",address lendingAsset,address collateralAsset,uint256 amount,uint256 collateralAmount"
        ",uint256 interestRateBps,uint256 durationDays,uint256 tokenId,uint256 collateralTokenId"
        ",uint256 quantity,uint256 collateralQuantity,uint8 assetType,uint8 collateralAssetType"
        ",address prepayAsset,bool useFullTermInterest,bool allowsPartialRepay"
        ",bool allowsPrepayListing,bool allowsParallelSale,uint256 refinanceTargetLoanId"
        ",uint256 linkedLoanId,bytes32 parallelSaleOrderHash,uint8 periodicInterestCadence"
        ",bool riskAndTermsConsent,address acknowledgedIlliquidLendingAsset"
        ",address acknowledgedIlliquidCollateralAsset,bytes32 riskTermsHash,bool acceptorFull"
        ",uint256 acceptorMaxCStar,bool acceptorAllowFullDowngrade,address integrator"
        ",bool rateFarFromAverageAcknowledged,uint16 minLiquidationLtvBps"
        ",uint16 maxLiqDiscountBps,uint64 dueBy,uint64 settingsVersion)";

    string internal constant BASKET_ACCEPT_TYPE =
        "BasketAccept(uint256 nonce,uint256 deadline,address setAsideAsset,uint256 setAsideTokenId"
        ",uint256 setAsideAmount,address offerCreator,bytes32 offerKey,uint8 offerType"
        ",address lendingAsset,address collateralAsset,uint256 amount,uint256 collateralAmount"
        ",uint256 interestRateBps,uint256 durationDays,uint256 tokenId,uint256 collateralTokenId"
        ",uint256 quantity,uint256 collateralQuantity,uint8 assetType,uint8 collateralAssetType"
        ",address prepayAsset,bool useFullTermInterest,bool allowsPartialRepay"
        ",bool allowsPrepayListing,bool allowsParallelSale,uint256 refinanceTargetLoanId"
        ",uint256 linkedLoanId,bytes32 parallelSaleOrderHash,uint8 periodicInterestCadence"
        ",bool riskAndTermsConsent,address acknowledgedIlliquidLendingAsset"
        ",address acknowledgedIlliquidCollateralAsset,bytes32 riskTermsHash,bool acceptorFull"
        ",uint256 acceptorMaxCStar,bool acceptorAllowFullDowngrade,address integrator"
        ",bool rateFarFromAverageAcknowledged,uint16 minLiquidationLtvBps"
        ",uint16 maxLiqDiscountBps,uint64 dueBy,uint64 settingsVersion"
        ",address leg1Asset,uint256 leg1Amount,uint16 leg1CapBps"
        ",uint16 leg1MinLineBps,address leg2Asset,uint256 leg2Amount,uint16 leg2CapBps"
        ",uint16 leg2MinLineBps,address leg3Asset,uint256 leg3Amount,uint16 leg3CapBps"
        ",uint16 leg3MinLineBps)";

    string internal constant LENDING_BALANCE_TYPE =
        "LendingBalance(uint256 nonce,uint256 deadline,address setAsideAsset,uint256 setAsideTokenId"
        ",uint256 setAsideAmount,uint256 renewCeiling,bool renewInterest,uint64 renewUntil)";
    string internal constant RESERVE_TYPE =
        "Reserve(uint256 nonce,uint256 deadline,address setAsideAsset,uint256 setAsideTokenId"
        ",uint256 setAsideAmount,uint256 borrowingId,uint256 loanId,uint8 reserveKind)";

    string internal constant LOAN_CHANGE_TYPE =
        "LoanChange(uint256 nonce,uint256 deadline,address setAsideAsset,uint256 setAsideTokenId"
        ",uint256 setAsideAmount,uint256 loanId,bool lenderSide,uint256 rateBps,uint256 addedDays"
        ",bytes32 loanMark,uint64 until,uint256 maxPayment,bool rateFarFromAverageAcknowledged)";

    string internal constant RESERVE_REFILL_TYPE =
        "ReserveRefill(uint256 nonce,uint256 deadline,address setAsideAsset,uint256 setAsideTokenId"
        ",uint256 setAsideAmount,uint256 borrowingId,address asset,uint256 triggerHf,uint256 targetHf"
        ",uint256 floor,uint256 maxPerRefill,uint256 maxPerWindow,uint64 endsAt)";

    bytes32 internal constant SET_ASIDE_TYPEHASH = keccak256(bytes(SET_ASIDE_TYPE));
    bytes32 internal constant OFFER_POST_TYPEHASH = keccak256(bytes(OFFER_POST_TYPE));
    bytes32 internal constant TAKEOVER_POST_TYPEHASH = keccak256(bytes(TAKEOVER_POST_TYPE));
    bytes32 internal constant ACCEPT_TYPEHASH = keccak256(bytes(ACCEPT_TYPE));
    bytes32 internal constant BASKET_ACCEPT_TYPEHASH = keccak256(bytes(BASKET_ACCEPT_TYPE));
    bytes32 internal constant LENDING_BALANCE_TYPEHASH = keccak256(bytes(LENDING_BALANCE_TYPE));
    bytes32 internal constant RESERVE_TYPEHASH = keccak256(bytes(RESERVE_TYPE));
    bytes32 internal constant LOAN_CHANGE_TYPEHASH = keccak256(bytes(LOAN_CHANGE_TYPE));
    bytes32 internal constant RESERVE_REFILL_TYPEHASH = keccak256(bytes(RESERVE_REFILL_TYPE));

    /// @notice The fields of each Permit2 witness type ({witnessOf}), each
    ///         list written once: the header every kind starts with, then what
    ///         the kind adds to it.
    string internal constant HEADER_TEXT =
        "uint256 nonce,uint256 deadline,address setAsideAsset,uint256 setAsideTokenId"
        ",uint256 setAsideAmount";
    string internal constant OFFER_TEXT =
        ",uint8 offerType,address lendingAsset,uint256 amount,uint256 interestRateBps"
        ",address collateralAsset,uint256 collateralAmount,uint256 durationDays"
        ",uint8 assetType,uint256 tokenId,uint256 quantity"
        ",bool creatorRiskAndTermsConsent,address prepayAsset,uint8 collateralAssetType"
        ",uint256 collateralTokenId,uint256 collateralQuantity,bool allowsPartialRepay"
        ",uint256 amountMax,uint256 interestRateBpsMax,uint256 collateralAmountMax"
        ",uint8 periodicInterestCadence,uint64 expiresAt,uint8 fillMode"
        ",bool allowsPrepayListing,bool allowsParallelSale"
        ",uint256 refinanceTargetLoanId,bool useFullTermInterest,uint8 lifecycleFlex"
        ",address integrator,uint8 linkKind,int16 linkMarginBps"
        ",bool rateFarFromAverageAcknowledged,uint16 minLiquidationLtvBps"
        ",uint16 maxLiqDiscountBps,uint64 dueBy";
    string internal constant ACCEPT_TEXT =
        ",address offerCreator,bytes32 offerKey,uint8 offerType,address lendingAsset"
        ",address collateralAsset,uint256 amount,uint256 collateralAmount"
        ",uint256 interestRateBps,uint256 durationDays,uint256 tokenId"
        ",uint256 collateralTokenId,uint256 quantity,uint256 collateralQuantity"
        ",uint8 assetType,uint8 collateralAssetType,address prepayAsset"
        ",bool useFullTermInterest,bool allowsPartialRepay,bool allowsPrepayListing"
        ",bool allowsParallelSale,uint256 refinanceTargetLoanId,uint256 linkedLoanId"
        ",bytes32 parallelSaleOrderHash,uint8 periodicInterestCadence"
        ",bool riskAndTermsConsent,address acknowledgedIlliquidLendingAsset"
        ",address acknowledgedIlliquidCollateralAsset,bytes32 riskTermsHash"
        ",bool acceptorFull,uint256 acceptorMaxCStar,bool acceptorAllowFullDowngrade"
        ",address integrator,bool rateFarFromAverageAcknowledged"
        ",uint16 minLiquidationLtvBps,uint16 maxLiqDiscountBps,uint64 dueBy,uint64 settingsVersion";
    string internal constant LENDING_BALANCE_TEXT =
        ",uint256 renewCeiling,bool renewInterest,uint64 renewUntil";
    string internal constant RESERVE_TEXT = ",uint256 borrowingId,uint256 loanId,uint8 reserveKind";

    /// @notice An unknown kind.
    error CommitmentKindUnknown(uint8 kind);
    /// @notice Terms that are not the header plus the kind's own words.
    error CommitmentTermsMalformed(uint8 kind, uint256 length);

    /// @notice The EIP-712 type hash of `kind`, and how many 32-byte words its
    ///         terms carry.
    function typeOf(uint8 kind) internal pure returns (bytes32 typeHash, uint256 words) {
        if (kind == KIND_SET_ASIDE) return (SET_ASIDE_TYPEHASH, HEADER_WORDS);
        if (kind == KIND_OFFER_POST) return (OFFER_POST_TYPEHASH, HEADER_WORDS + OFFER_FIELDS);
        if (kind == KIND_TAKEOVER_POST) return (TAKEOVER_POST_TYPEHASH, HEADER_WORDS + 1 + OFFER_FIELDS);
        if (kind == KIND_ACCEPT) return (ACCEPT_TYPEHASH, HEADER_WORDS + ACCEPT_FIELDS);
        if (kind == KIND_LENDING_BALANCE) return (LENDING_BALANCE_TYPEHASH, HEADER_WORDS + LENDING_BALANCE_FIELDS);
        if (kind == KIND_RESERVE) return (RESERVE_TYPEHASH, HEADER_WORDS + RESERVE_FIELDS);
        if (kind == KIND_LOAN_CHANGE) return (LOAN_CHANGE_TYPEHASH, HEADER_WORDS + LOAN_CHANGE_FIELDS);
        if (kind == KIND_RESERVE_REFILL) return (RESERVE_REFILL_TYPEHASH, HEADER_WORDS + RESERVE_REFILL_FIELDS);
        if (kind == KIND_BASKET_ACCEPT) {
            return (BASKET_ACCEPT_TYPEHASH, BASKET_LEGS_AT + BASKET_LEG_SLOTS * BASKET_LEG_WORDS);
        }
        revert CommitmentKindUnknown(kind);
    }

    /// @notice Whether a commitment of `kind` may open a lien of `class_`
    ///         (`LibVaultLienTypes.NONE` = record the commitment, open none).
    function allowsClass(uint8 kind, uint8 class_) internal pure returns (bool) {
        if (class_ == LT.NONE) return true;
        if (kind == KIND_OFFER_POST || kind == KIND_TAKEOVER_POST) return class_ == LT.OFFER_PRINCIPAL;
        if (kind == KIND_LENDING_BALANCE) return class_ == LT.LENDING_MANDATE;
        if (kind == KIND_RESERVE || kind == KIND_RESERVE_REFILL) return class_ == LT.RESERVE;
        return false;
    }

    /// @notice Whether a commitment of `kind` may widen a row that already
    ///         stands (an addition to a balance the owner keeps). For every
    ///         other kind an opening is never a top-up.
    function widens(uint8 kind) internal pure returns (bool) {
        return kind == KIND_LENDING_BALANCE || kind == KIND_RESERVE;
    }

    /// @notice The `ref` of the row a commitment of `kind` names in its own
    ///         `terms` (already length-checked), so the Diamond cannot point
    ///         it at another row: the lending asset for a `LendingBalance`,
    ///         the borrowing and kind for a `Reserve` that names its
    ///         borrowing. `named` is false for a kind whose row the Diamond
    ///         numbers (an offer's id); for a `Reserve` named by a loan, `ref`
    ///         is then the reserve's kind, which the row's low byte must
    ///         match.
    function refOf(uint8 kind, bytes memory terms) internal pure returns (bool named, uint256 ref) {
        if (kind == KIND_LENDING_BALANCE) {
            (,, address asset,,) = header(terms);
            return (true, uint256(uint160(asset)));
        }
        if (kind == KIND_RESERVE) {
            (,,,,, uint256 borrowingId,, uint8 reserveKind) =
                abi.decode(terms, (uint256, uint256, address, uint256, uint256, uint256, uint256, uint8));
            // Named by a loan, the borrowing is the Diamond's to resolve
            // (it may open one in the same call); the kind is still the
            // owner's.
            if (borrowingId != 0) return (true, LT.reserveRef(borrowingId, reserveKind));
            return (false, reserveKind);
        }
        if (kind == KIND_RESERVE_REFILL) {
            (,,,,, uint256 borrowingId) =
                abi.decode(terms, (uint256, uint256, address, uint256, uint256, uint256));
            return (true, LT.reserveRef(borrowingId, LT.REFILL_RESERVE_KIND));
        }
        return (false, 0);
    }

    /// @notice The renewal terms a `LendingBalance` commitment names (zeros
    ///         for every other kind); the commitment itself is set by the
    ///         caller.
    function standingOf(uint8 kind, bytes memory terms) internal pure returns (LT.Standing memory st) {
        if (kind != KIND_LENDING_BALANCE) return st;
        (,,,,, st.renewCeiling, st.renewInterest, st.renewUntil) =
            abi.decode(terms, (uint256, uint256, address, uint256, uint256, uint256, bool, uint64));
    }

    /// @notice #4534 — the refill rule a `ReserveRefill` commitment's terms
    ///         (already length-checked) name, with `commitment` set; the
    ///         vault stamps the rest. A header that sets anything aside, or a
    ///         word out of its type's range, is malformed.
    function refillOf(bytes memory terms, bytes32 commitment) internal pure returns (LT.Refill memory r) {
        uint256[13] memory w = abi.decode(terms, (uint256[13]));
        if (w[2] != 0 || w[3] != 0 || w[4] != 0 || w[6] > type(uint160).max || w[12] > type(uint64).max) {
            revert CommitmentTermsMalformed(KIND_RESERVE_REFILL, terms.length);
        }
        r.commitment = commitment;
        r.asset = address(uint160(w[6]));
        r.triggerHf = w[7];
        r.targetHf = w[8];
        r.floor = w[9];
        r.maxPerRefill = w[10];
        r.maxPerWindow = w[11];
        r.endsAt = uint64(w[12]);
    }

    /// @notice The lien class a commitment of `kind` with `terms` holds what it
    ///         sets aside for, when it is used without opening one (`NONE` =
    ///         holds nothing). The vault opens that class's next new row under
    ///         the commitment, in the same transaction, and refuses one that
    ///         differs from what it names. An acceptance holds only for a
    ///         BORROWER acceptor (`offerType` 0, word 7 of the terms): what a
    ///         lender acceptor sets aside is the NFT it rents out, which no
    ///         collateral lien covers.
    function heldClass(uint8 kind, bytes memory terms) internal pure returns (uint8) {
        if (kind == KIND_BASKET_ACCEPT) return LT.COLLATERAL;
        if (kind != KIND_ACCEPT) return LT.NONE;
        uint256 offerType;
        assembly ("memory-safe") {
            offerType := mload(add(add(terms, 0x20), mul(7, 0x20)))
        }
        return offerType == 0 ? LT.COLLATERAL : LT.NONE;
    }

    /// @notice The loan terms an `Accept` signs for the collateral lien it
    ///         backs (#3379 B3 part 2c-3c), read from its `amount` (the most
    ///         principal: the offer's whole amount on a ranged lender offer,
    ///         which a fill may lend less of), `interestRateBps` (the rate, or
    ///         the acceptor's limit on a rate-linked offer), `durationDays`
    ///         and `useFullTermInterest`. Zero for every other kind.
    function obligationOf(uint8 kind, bytes memory terms) internal pure returns (LT.Obligation memory o) {
        if (kind != KIND_ACCEPT && kind != KIND_BASKET_ACCEPT) return o;
        uint256 amount;
        uint256 rate;
        uint256 durationDays;
        uint256 fullTerm;
        // Word i of the terms is field i of the type after its type hash:
        // amount 10, interestRateBps 12, durationDays 13,
        // useFullTermInterest 21 (`ACCEPT_TYPE`, header fields 0 to 4).
        assembly ("memory-safe") {
            let base := add(terms, 0x20)
            amount := mload(add(base, mul(10, 0x20)))
            rate := mload(add(base, mul(12, 0x20)))
            durationDays := mload(add(base, mul(13, 0x20)))
            fullTerm := mload(add(base, mul(21, 0x20)))
        }
        if (rate > type(uint32).max || durationDays > type(uint32).max / 1 days || fullTerm > 1) {
            revert CommitmentTermsMalformed(kind, terms.length);
        }
        o.principal = amount;
        o.rateBps = uint32(rate);
        o.termSecs = uint32(durationDays * 1 days);
        o.fullTermMin = fullTerm == 1;
    }

    /// @notice Whether `kind` is an acceptance (single or basket): the kinds a
    ///         contract wallet may approve in its own state (ERC-1271 with an
    ///         empty signature).
    function isAccept(uint8 kind) internal pure returns (bool) {
        return kind == KIND_ACCEPT || kind == KIND_BASKET_ACCEPT;
    }

    /// @notice The legs a `BasketAccept` holds for the loan's basket
    ///         collateral lien: its used slots (asset and amount; the row's
    ///         loan-to-value limits are the loan's) when the acceptor
    ///         BORROWS on an ERC-20 loan (`offerType` 0 = a lender's offer,
    ///         `assetType` 0 = ERC-20), and none otherwise. Terms already
    ///         length-checked by {structHash}. A used slot after an unused
    ///         one, or an asset with no amount, is malformed.
    function basketStakeOf(bytes memory terms) internal pure returns (LT.Leg[] memory legs) {
        uint256 offerType;
        uint256 assetType;
        // Words 7 and 18 (`BASKET_ACCEPT_TYPE`, header fields 0 to 4).
        assembly ("memory-safe") {
            let base := add(terms, 0x20)
            offerType := mload(add(base, mul(7, 0x20)))
            assetType := mload(add(base, mul(18, 0x20)))
        }
        if (offerType != 0 || assetType != 0) return legs;
        address[BASKET_LEG_SLOTS] memory assets;
        uint256[BASKET_LEG_SLOTS] memory amounts;
        uint256 n;
        for (uint256 i; i < BASKET_LEG_SLOTS; ++i) {
            uint256 at = (BASKET_LEGS_AT + i * BASKET_LEG_WORDS) * 0x20;
            uint256 a;
            uint256 amt;
            assembly ("memory-safe") {
                let w := add(add(terms, 0x20), at)
                a := mload(w)
                amt := mload(add(w, 0x20))
            }
            if (a == 0 && amt == 0) continue;
            if (a == 0 || amt == 0 || a > type(uint160).max || n != i) {
                revert CommitmentTermsMalformed(KIND_BASKET_ACCEPT, terms.length);
            }
            assets[n] = address(uint160(a));
            amounts[n] = amt;
            ++n;
        }
        legs = new LT.Leg[](n);
        for (uint256 i; i < n; ++i) {
            legs[i] = LT.Leg({asset: assets[i], amount: amounts[i], ltvBps: 0});
        }
    }

    /// @notice The Permit2 witness type string of `kind`.
    function witnessOf(uint8 kind) internal pure returns (string memory) {
        string memory name;
        string memory fields;
        if (kind == KIND_SET_ASIDE) name = "SetAside";
        else if (kind == KIND_OFFER_POST) (name, fields) = ("OfferPost", OFFER_TEXT);
        else if (kind == KIND_TAKEOVER_POST) (name, fields) = ("TakeoverPost", string.concat(",uint256 loanId", OFFER_TEXT));
        else if (kind == KIND_ACCEPT) (name, fields) = ("Accept", ACCEPT_TEXT);
        else if (kind == KIND_LENDING_BALANCE) (name, fields) = ("LendingBalance", LENDING_BALANCE_TEXT);
        else if (kind == KIND_RESERVE) (name, fields) = ("Reserve", RESERVE_TEXT);
        else revert CommitmentKindUnknown(kind);
        return string.concat(
            name, " witness)", name, "(", HEADER_TEXT, fields, ")TokenPermissions(address token,uint256 amount)"
        );
    }

    /// @notice The EIP-712 struct hash of a commitment of `kind` with `terms`
    ///         (its ABI encoding), after checking the terms' length.
    function structHash(uint8 kind, bytes memory terms) internal pure returns (bytes32) {
        (bytes32 typeHash, uint256 words) = typeOf(kind);
        if (terms.length != words * 32) revert CommitmentTermsMalformed(kind, terms.length);
        return keccak256(bytes.concat(typeHash, terms));
    }

    /// @notice The header of `terms`, already length-checked by {structHash}.
    function header(bytes memory terms)
        internal
        pure
        returns (uint256 nonce, uint256 deadline, address asset, uint256 tokenId, uint256 amount)
    {
        (nonce, deadline, asset, tokenId, amount) = abi.decode(terms, (uint256, uint256, address, uint256, uint256));
    }
}
