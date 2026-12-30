// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibFeeLevels} from "./LibFeeLevels.sol";
import {SignatureChecker} from
    "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibInitiationFee} from "./LibInitiationFee.sol";
import {LibDueBy} from "./LibDueBy.sol";
import {LibTiming} from "./LibTiming.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {LibCollateralSet} from "./LibCollateralSet.sol";
import {LibRevert} from "./LibRevert.sol";

/// @notice #4810 — the taker rule's one runtime host ({SignedOfferFacet}).
///         Every route that fills a signed offer, and the preview, asks it
///         through {LibSignedOffer.takerFailure} / {LibSignedOffer.revertFor},
///         so the rule and its named refusals are compiled once.
interface ISignedTakerHost {
    function signedTakerVerdict(LibSignedOffer.TakerRule calldata r, address taker, bytes32[] calldata proof)
        external
        view
        returns (LibSignedOffer.VetFailure);

    function revertSignedTakerFailure(LibSignedOffer.TakerRule calldata r, address taker, LibSignedOffer.VetFailure f)
        external
        view;
}

/**
 * @title LibSignedOffer
 * @author Vaipakam Developer Team
 * @notice EIP-712 typed-data foundation for the v0.5 signed off-chain
 *         offer book (#396 — see
 *         `docs/DesignsAndPlans/SignedOfferBookV05Design.md`).
 *
 * @dev    A `SignedOffer` is the gasless, off-chain form of an offer: the
 *         creator signs the economically-binding terms once (no tx); a
 *         counterparty fills it on-chain via `SignedOfferFacet`, where the
 *         signature is verified and the offer is materialized into a normal
 *         on-chain offer at the instant of fill.
 *
 *         The digest binds EVERY term, so neither the matcher nor the
 *         acceptor can alter a signed offer. `signer` is bound into the
 *         struct so the recovered / ERC-1271-validated signer must equal it.
 *
 *         Library-resident (not facet-resident) so the EIP-712 hashing is
 *         ONE bytecode blob shared by `SignedOfferFacet` + any future
 *         consumer (the v1 LenderIntentVault), and so tests can hash without
 *         a cross-facet call.
 *
 *         `creatorRiskAndTermsConsent` is intentionally NOT a field: the act
 *         of signing IS the creator's consent (documented in the user-facing
 *         copy). The materialize step sets it true on the on-chain offer.
 */
library LibSignedOffer {
    /// @notice The EIP-712 typed-data form of an offer. Field order is
    ///         load-bearing: it MUST match {SIGNED_OFFER_TYPEHASH} and the
    ///         off-chain signer's type definition exactly, or recovered
    ///         signatures will not match.
    struct SignedOffer {
        uint8 offerType; // LibVaipakam.OfferType
        address lendingAsset;
        uint256 amount; // min / single-value
        uint256 amountMax; // range max (0 ⇒ collapse to `amount`)
        uint256 interestRateBps; // min / single-value
        uint256 interestRateBpsMax; // range max
        address collateralAsset;
        uint256 collateralAmount; // min / single-value
        uint256 collateralAmountMax; // range max (borrower only)
        uint256 durationDays;
        uint8 assetType; // LibVaipakam.AssetType (lent asset)
        uint8 collateralAssetType; // LibVaipakam.AssetType (collateral)
        uint256 tokenId;
        uint256 quantity;
        uint256 collateralTokenId;
        uint256 collateralQuantity;
        address prepayAsset; // NFT-rental prepay asset (else address(0))
        bool allowsPartialRepay;
        bool allowsPrepayListing;
        bool allowsParallelSale;
        uint64 expiresAt; // GTT offer-expiry (0 ⇒ GTC)
        uint8 fillMode; // LibVaipakam.FillMode (Partial/Aon/Ioc)
        uint8 periodicInterestCadence; // LibVaipakam.PeriodicInterestCadence
        uint256 refinanceTargetLoanId;
        bool useFullTermInterest;
        // #3621 — the lender's "either" marks ({LibVaipakam.Offer.lifecycleFlex}),
        // signed so a match cannot widen what the maker agreed to take.
        uint8 lifecycleFlex;
        // #3682 — the integrator a BORROWER's signed offer names (address(0) =
        // none), signed so neither a matcher nor a taker can set or change it.
        address integrator;
        // #1949 — the MAKER's Full tariff opt-in, carried on the artifact they
        // sign: a signed offer is materialized and accepted in one transaction,
        // so the post-create setter (`ProfileFacet.setOfferCreatorFullTariff`)
        // never has a moment to run. The same three fields the setter writes.
        // `creatorMaxCStar` bounds the WHOLE order; a slice takes its pro-rata
        // share ({makerSignedFor}).
        bool creatorFull;
        uint256 creatorMaxCStar;
        bool creatorAllowFullDowngrade;
        // #3327 — the highest protocol fees the maker accepts, in bps. A fill
        // while governance has either fee above its cap is refused, so a
        // resting offer is never re-priced by a later fee change. Stated by
        // the maker, never implied: a cap of 0 accepts only a zero fee.
        uint16 maxTreasuryFeeBps;
        uint16 maxLoanInitiationFeeBps;
        // #3327 — the one account that may take this offer (address(0) =
        // anyone). On a direct fill that is the caller; on a match, the
        // counterparty offer's current holder (its creator for a refinance
        // request).
        address allowedTaker;
        // #3327 — an optional co-signer (address(0) = none) whose fresh
        // signature over each fill ({FILL_TYPEHASH}) the fill must carry. Its
        // only power is to refuse a fill by not signing: it can neither change
        // the terms nor fill alone. The maker cancels instantly, off-chain, by
        // telling it to stop signing; the on-chain cancels stay the hard stop.
        address coSigner;
        address signer; // MUST equal the recovered / 1271 signer
        uint256 nonce; // per-signer batch-cancel nonce
        uint256 deadline; // signature validity deadline (unix-seconds)
        // #3328 — a collection offer: a lender offer against a SET of NFT
        // tokens for several loans, one token per loan. `setKind` 0 (None)
        // is an ordinary offer and every field below is then zero; any other
        // kind is filled only through `CollectionOfferFacet`
        // ({fillFailure}'s route rule). `exclusionsHash` is
        // keccak256(abi.encodePacked(ids)) of the excluded ids (zero when
        // none); the fill presents the ids. `loans` bounds how many fills the
        // order's ledger admits; `startTime` is when the maker signed it, and
        // the order's expiry and deadline may be no later than it plus the
        // governed maximum, so an order withheld for months is expired.
        uint8 setKind; // LibVaipakam.CollateralSetKind
        uint256 setLow;
        uint256 setHigh;
        bytes32 setRoot;
        uint32 setListCount;
        bytes32 setListHash;
        bytes32 exclusionsHash;
        uint16 loans;
        uint64 startTime;
        // #3635 A / #3713 — the market link on the offer's rate limit
        // (`IRateReference.LinkKind`, 0 none; signed margin in basis points)
        // and the maker's acknowledgement of a checked rate (a lender's floor,
        // a borrower's ceiling) outside the warning band. The band is checked
        // where the signed offer becomes an on-chain offer, at its fill.
        uint8 linkKind;
        int16 linkMarginBps;
        bool rateFarFromAverageAcknowledged;
        // #4475 — a BORROWER's bound on the loan's opening stamp (the lowest
        // liquidation line and the largest liquidation discount accepted;
        // none = 0 / 10000). Signed; zero on a lender's order.
        uint16 minLiquidationLtvBps;
        uint16 maxLiqDiscountBps;
        // #4734 — a BORROWER's date its loans must be repaid by (0 = none, the
        // offer names a term instead). Each fill's term is the whole days left
        // to it at that fill ({LibDueBy}). Signed; zero on a lender's order.
        uint64 dueBy;
        // #4810 — the root of a list of wallets that may take this offer
        // (zero = no list). A taker shows that it is on the list with a proof
        // in its fill's {FillAuth.takerProof}; leaf {takerLeaf}. Never set
        // together with `allowedTaker` (refused, {VetFailure.TakerListAndTaker}).
        bytes32 takerRoot;
        // #4810 item 8 — when the list stage opens (0 = no list stage). Needs
        // both `allowedTaker` and `takerRoot`: before it only the named
        // wallet may take; at and after it the named wallet or a wallet
        // proven on the list. Both taker fields without it are refused.
        uint64 listOpenAt;
        // #4810 item 7 — when the offer opens to any wallet (0 = never). The
        // taker rule holds only before it; at and after it anyone may take,
        // read like the expiry ("at and after", #3552). Non-zero with no
        // taker rule is refused, and with a list time it must be after it. A
        // time at or after `expiresAt` never arrives.
        uint64 openToAllAt;
        // #3358 — the maker's price-move limit, as a posted offer's guard has
        // it (`LibOfferPriceGuard`): the most the rate between the collateral
        // and the lent asset may move, in basis points (0 = no limit), and
        // the two prices it is measured from, which are the ones the maker saw
        // when it signed. A signed offer reaches the chain only at its fill,
        // so prices read then would measure nothing. All three or none; both
        // assets ERC-20.
        uint16 maxPriceMoveBps;
        uint256 refCollateralPrice1e18;
        uint256 refPrincipalPrice1e18;
        // VLT-752 — the version of the maker's settings it was shown when it
        // signed (0 for a vault that was never loosened). A fill is refused
        // once anything that loosens the maker's vault has applied since.
        uint64 settingsVersion;
        // Whether the maker agrees to a lent asset, and to a collateral, that
        // is not liquid (its price or its market does not carry a loan). A
        // fill is refused unless each asset's standing then is the one signed
        // here, both ways ({LibOpeningAssets}).
        bool lendingAssetIlliquid;
        bool collateralAssetIlliquid;
    }

    /// @dev keccak256 of the canonical type string. The string MUST list the
    ///      fields in EXACTLY the {SignedOffer} struct order, with EIP-712
    ///      primitive types (enums ⇒ uint8, GTT ⇒ uint64, the rest as
    ///      declared). Any drift here silently breaks signature verification.
    bytes32 internal constant SIGNED_OFFER_TYPEHASH = keccak256(
        "SignedOffer("
        "uint8 offerType,"
        "address lendingAsset,"
        "uint256 amount,"
        "uint256 amountMax,"
        "uint256 interestRateBps,"
        "uint256 interestRateBpsMax,"
        "address collateralAsset,"
        "uint256 collateralAmount,"
        "uint256 collateralAmountMax,"
        "uint256 durationDays,"
        "uint8 assetType,"
        "uint8 collateralAssetType,"
        "uint256 tokenId,"
        "uint256 quantity,"
        "uint256 collateralTokenId,"
        "uint256 collateralQuantity,"
        "address prepayAsset,"
        "bool allowsPartialRepay,"
        "bool allowsPrepayListing,"
        "bool allowsParallelSale,"
        "uint64 expiresAt,"
        "uint8 fillMode,"
        "uint8 periodicInterestCadence,"
        "uint256 refinanceTargetLoanId,"
        "bool useFullTermInterest,"
        "uint8 lifecycleFlex,"
        "address integrator,"
        "bool creatorFull,"
        "uint256 creatorMaxCStar,"
        "bool creatorAllowFullDowngrade,"
        "uint16 maxTreasuryFeeBps,"
        "uint16 maxLoanInitiationFeeBps,"
        "address allowedTaker,"
        "address coSigner,"
        "address signer,"
        "uint256 nonce,"
        "uint256 deadline,"
        "uint8 setKind,"
        "uint256 setLow,"
        "uint256 setHigh,"
        "bytes32 setRoot,"
        "uint32 setListCount,"
        "bytes32 setListHash,"
        "bytes32 exclusionsHash,"
        "uint16 loans,"
        "uint64 startTime,"
        "uint8 linkKind,"
        "int16 linkMarginBps,"
        "bool rateFarFromAverageAcknowledged,"
        "uint16 minLiquidationLtvBps,"
        "uint16 maxLiqDiscountBps,"
        "uint64 dueBy,"
        "bytes32 takerRoot,"
        "uint64 listOpenAt,"
        "uint64 openToAllAt,"
        "uint16 maxPriceMoveBps,"
        "uint256 refCollateralPrice1e18,"
        "uint256 refPrincipalPrice1e18,"
        "uint64 settingsVersion,"
        "bool lendingAssetIlliquid,"
        "bool collateralAssetIlliquid"
        ")"
    );

    /// @notice #3327 part 2 — the EIP-712 type a maker signs to authorize a
    ///         SET of offers with one signature. The offers are a typed
    ///         array, so the wallet shows every offer's terms before signing:
    ///         nothing is signed blind. A fill presents one offer plus the
    ///         struct hashes of the others ({OfferSet}).
    ///         Written as one literal so the compiler folds it to a word (a
    ///         hash composed from a string constant is computed at run time
    ///         and carries the whole string in the bytecode). The test suite
    ///         pins it to `"SignedOfferSet(SignedOffer[] offers)"` followed
    ///         by the {SIGNED_OFFER_TYPEHASH} type string.
    bytes32 internal constant SIGNED_OFFER_SET_TYPEHASH = keccak256(
        "SignedOfferSet(SignedOffer[] offers)"
        "SignedOffer("
        "uint8 offerType,"
        "address lendingAsset,"
        "uint256 amount,"
        "uint256 amountMax,"
        "uint256 interestRateBps,"
        "uint256 interestRateBpsMax,"
        "address collateralAsset,"
        "uint256 collateralAmount,"
        "uint256 collateralAmountMax,"
        "uint256 durationDays,"
        "uint8 assetType,"
        "uint8 collateralAssetType,"
        "uint256 tokenId,"
        "uint256 quantity,"
        "uint256 collateralTokenId,"
        "uint256 collateralQuantity,"
        "address prepayAsset,"
        "bool allowsPartialRepay,"
        "bool allowsPrepayListing,"
        "bool allowsParallelSale,"
        "uint64 expiresAt,"
        "uint8 fillMode,"
        "uint8 periodicInterestCadence,"
        "uint256 refinanceTargetLoanId,"
        "bool useFullTermInterest,"
        "uint8 lifecycleFlex,"
        "address integrator,"
        "bool creatorFull,"
        "uint256 creatorMaxCStar,"
        "bool creatorAllowFullDowngrade,"
        "uint16 maxTreasuryFeeBps,"
        "uint16 maxLoanInitiationFeeBps,"
        "address allowedTaker,"
        "address coSigner,"
        "address signer,"
        "uint256 nonce,"
        "uint256 deadline,"
        "uint8 setKind,"
        "uint256 setLow,"
        "uint256 setHigh,"
        "bytes32 setRoot,"
        "uint32 setListCount,"
        "bytes32 setListHash,"
        "bytes32 exclusionsHash,"
        "uint16 loans,"
        "uint64 startTime,"
        "uint8 linkKind,"
        "int16 linkMarginBps,"
        "bool rateFarFromAverageAcknowledged,"
        "uint16 minLiquidationLtvBps,"
        "uint16 maxLiqDiscountBps,"
        "uint64 dueBy,"
        "bytes32 takerRoot,"
        "uint64 listOpenAt,"
        "uint64 openToAllAt,"
        "uint16 maxPriceMoveBps,"
        "uint256 refCollateralPrice1e18,"
        "uint256 refPrincipalPrice1e18,"
        "uint64 settingsVersion,"
        "bool lendingAssetIlliquid,"
        "bool collateralAssetIlliquid"
        ")"
    );

    /// @notice #3327 part 2 — the most offers one set signature may cover.
    ///         It bounds the calldata a fill carries (one word per other
    ///         offer) and keeps the wallet's review readable.
    uint256 internal constant MAX_SET_SIZE = 32;

    /// @notice #3327 part 2 — where a filled offer sits in the set its
    ///         maker signed: the struct hashes of the set's OTHER offers in
    ///         signing order, and this offer's position among them. No
    ///         others means the maker signed this offer alone.
    struct OfferSet {
        bytes32[] others;
        uint256 index;
    }

    /// @notice Permit2 witness type declaration for the wallet-backed fill
    ///         path. Permit2 prepends its own
    ///         `PermitWitnessTransferFrom(TokenPermissions permitted,address
    ///         spender,uint256 nonce,uint256 deadline,` stub, then this
    ///         string. Per EIP-712 `encodeType`, the witness member name
    ///         comes first (`SignedOffer witness)`), then the referenced
    ///         struct type definitions in ALPHABETICAL order — `SignedOffer`
    ///         before `TokenPermissions`. The inner `SignedOffer(...)` body
    ///         MUST be byte-identical to the body inside
    ///         {SIGNED_OFFER_TYPEHASH}, or Permit2's reconstructed digest
    ///         won't match the signer's.
    string internal constant WITNESS_TYPE_STRING =
        "SignedOffer witness)"
        "SignedOffer("
        "uint8 offerType,address lendingAsset,uint256 amount,uint256 amountMax,"
        "uint256 interestRateBps,uint256 interestRateBpsMax,address collateralAsset,"
        "uint256 collateralAmount,uint256 collateralAmountMax,uint256 durationDays,"
        "uint8 assetType,uint8 collateralAssetType,uint256 tokenId,uint256 quantity,"
        "uint256 collateralTokenId,uint256 collateralQuantity,address prepayAsset,"
        "bool allowsPartialRepay,bool allowsPrepayListing,bool allowsParallelSale,"
        "uint64 expiresAt,uint8 fillMode,uint8 periodicInterestCadence,"
        "uint256 refinanceTargetLoanId,bool useFullTermInterest,uint8 lifecycleFlex,address integrator,bool creatorFull,"
        "uint256 creatorMaxCStar,bool creatorAllowFullDowngrade,uint16 maxTreasuryFeeBps,"
        "uint16 maxLoanInitiationFeeBps,address allowedTaker,address coSigner,address signer,"
        "uint256 nonce,uint256 deadline,uint8 setKind,uint256 setLow,uint256 setHigh,"
        "bytes32 setRoot,uint32 setListCount,bytes32 setListHash,bytes32 exclusionsHash,"
        "uint16 loans,uint64 startTime,uint8 linkKind,int16 linkMarginBps,"
        "bool rateFarFromAverageAcknowledged,uint16 minLiquidationLtvBps,uint16 maxLiqDiscountBps,uint64 dueBy,bytes32 takerRoot,uint64 listOpenAt,uint64 openToAllAt,"
        "uint16 maxPriceMoveBps,uint256 refCollateralPrice1e18,uint256 refPrincipalPrice1e18,uint64 settingsVersion,"
        "bool lendingAssetIlliquid,bool collateralAssetIlliquid)"
        "TokenPermissions(address token,uint256 amount)";

    bytes32 private constant EIP712_DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );
    bytes32 private constant DOMAIN_NAME_HASH = keccak256("Vaipakam SignedOffer");

    /// @notice #1949 — a signed Full opt-in must carry a positive ceiling, exactly as
    ///         `ProfileFacet.setOfferCreatorFullTariff` requires of a standing offer.
    error SignedOfferFullNeedsMaxCStar();

    /// @notice What the maker signed beside the offer's own terms, as the
    ///         materialize entries take it: its Full opt-in (#1949) and its
    ///         {MakerLimits}.
    struct MakerSigned {
        bool full;
        uint256 maxCStar;
        bool allowDowngrade;
        MakerLimits limits;
    }

    /// @notice What must still hold at the fill for the maker's signature to
    ///         count: its settings' version (VLT-752), its price-move limit
    ///         (#3358, `maxPriceMoveBps` 0 = none) and the standing of each
    ///         asset it agreed to ({LibOpeningAssets}). See {SignedOffer}.
    struct MakerLimits {
        uint64 settingsVersion;
        uint16 maxPriceMoveBps;
        uint256 refCollateralPrice1e18;
        uint256 refPrincipalPrice1e18;
        LibVaipakam.LiquidityStatus lendingAgreed;
        LibVaipakam.LiquidityStatus collateralAgreed;
    }

    /// @notice The standing a signed "not liquid" flag states.
    function standing(bool illiquid) internal pure returns (LibVaipakam.LiquidityStatus) {
        return illiquid ? LibVaipakam.LiquidityStatus.Illiquid : LibVaipakam.LiquidityStatus.Liquid;
    }

    /// @notice {MakerLimits} of `o`.
    function limitsOf(SignedOffer memory o) internal pure returns (MakerLimits memory) {
        return MakerLimits(
            o.settingsVersion,
            o.maxPriceMoveBps,
            o.refCollateralPrice1e18,
            o.refPrincipalPrice1e18,
            standing(o.lendingAssetIlliquid),
            standing(o.collateralAssetIlliquid)
        );
    }

    /// @notice #1949 — whether `o`'s maker Full opt-in carries a ceiling. A Full
    ///         opt-in without one can never materialize (the standing-offer setter
    ///         refuses the same shape), so {fillFailure} refuses it first, before
    ///         any value moves.
    function fullWellFormed(SignedOffer calldata o) internal pure returns (bool) {
        return !(o.creatorFull && o.creatorMaxCStar == 0);
    }

    /// @notice #3327 — the co-signer's authorization of one fill: a short-lived
    ///         EIP-712 signature by `o.coSigner` over {FILL_TYPEHASH}. Ignored
    ///         (and may be empty) when the offer names no co-signer.
    struct FillAuth {
        uint64 validUntil;
        bytes coSignature;
        /// #4810 — the taker's proof that it is on the offer's list
        /// ({SignedOffer.takerRoot}); empty when the offer names no list. Not
        /// signed: whoever sends the fill supplies it.
        bytes32[] takerProof;
    }

    /// @notice #3327 — what a co-signer signs for one fill, in the offer's own
    ///         EIP-712 domain: the order, who takes it, how much of the order
    ///         was already filled, how much this fill takes, and until when.
    ///         `filledBefore` is the order's fill ledger
    ///         (`signedOfferFilled[orderHash]`) before this fill. Every fill
    ///         raises that ledger, so a co-signature authorizes exactly one
    ///         fill: a second slice of a partially fillable order sees a higher
    ///         ledger and needs a fresh approval.
    bytes32 internal constant FILL_TYPEHASH = keccak256(
        "SignedOfferFill(bytes32 orderHash,address taker,uint256 filledBefore,uint256 fillAmount,uint64 validUntil)"
    );

    /// @notice #3327 — the longest a co-signature may stay usable. A short
    ///         bound is what makes "stop signing" an effective cancel: once the
    ///         co-signer stops, every signature it already gave dies within it.
    uint64 internal constant MAX_COSIGN_WINDOW = 15 minutes;

    // #3327 — the refusals of the one fill rule below, shared by every fill
    // route (direct, wallet-backed, match) so each refuses the same offer with
    // the same error.
    error SignedOfferExpired(uint64 expiresAt);
    error SignedOfferNonceInvalidated(uint256 nonce);
    error SignedOfferBelowCancelFloor(uint256 nonce, uint256 floor);
    error SignedOfferTreasuryFeeAboveCap(uint256 liveBps, uint256 capBps);
    error SignedOfferLoanInitiationFeeAboveCap(uint256 liveBps, uint256 capBps);
    error SignedOfferTakerNotAllowed(address taker, address allowedTaker);
    /// @notice #4810 — the taker showed no valid proof that it is on the
    ///         offer's list `takerRoot` (a proof longer than
    ///         {LibCollateralSet.MAX_PROOF_DEPTH} is never accepted).
    error SignedOfferTakerNotListed(address taker, bytes32 takerRoot);
    /// @notice #4810 — the offer names both one allowed wallet and a list;
    ///         it can be taken by neither rule, so it is refused on every route.
    error SignedOfferTakerListAndTaker(address allowedTaker, bytes32 takerRoot);
    /// @notice #4810 item 7 — the offer sets a time it opens to everyone but
    ///         names no wallet and no list, so the time would mean nothing;
    ///         refused on every route so the field has one meaning.
    error SignedOfferOpenTimeWithoutTaker(uint64 openToAllAt);
    /// @notice #4810 item 8 — a list time needs both the named wallet and the
    ///         list; this offer lacks one, so it is refused on every route.
    error SignedOfferListTimeWithoutBoth(uint64 listOpenAt, address allowedTaker, bytes32 takerRoot);
    /// @notice #4810 item 8 — the open time is not after the list time, so the
    ///         list stage would never run; refused on every route.
    error SignedOfferOpenTimeNotAfterListTime(uint64 listOpenAt, uint64 openToAllAt);
    /// @notice #4810 item 8 — `taker` is on the list, but the list stage opens
    ///         only at `listOpenAt`; until then only the named wallet may take.
    error SignedOfferListNotYetOpen(address taker, uint64 listOpenAt);
    error SignedOfferCoSignatureInvalid();
    error SignedOfferConsumed(bytes32 orderHash);
    /// @notice #3328 — the order is a collection offer and this route is not
    ///         `CollectionOfferFacet`'s, or it is an ordinary offer presented
    ///         to the collection route.
    error SignedOfferWrongRoute(uint8 setKind);
    /// @notice The maker's signature did not recover to / 1271-validate
    ///         against `o.signer`.
    error SignedOfferBadSignature();
    /// @notice The match route's slice: `fillAmount` is zero, exceeds the
    ///         remaining, is below the signed minimum or leaves a remainder
    ///         below it, or breaks the signer's AON intent (an AON offer must
    ///         be filled in full).
    error SignedOfferFillInvalid(uint256 fillAmount, uint256 remaining);
    /// @notice A matched signed offer's collateral:principal ratio is not
    ///         constant across its range (collMin:amount != collMax:amountMax).
    ///         A non-constant ratio is not sliceable; use separate offers or AON.
    error SignedOfferRatioNotConstant();

    /// @notice Why a fill of `o` would be refused before the maker's own
    ///         signature is checked, or `None`. One statement of those checks:
    ///         every fill route reverts on the answer ({requireFillable}), and
    ///         `OfferPreviewFacet.previewSignedOfferAccept` reports it.
    ///         APPENDED members only — off-chain decoders read the values.
    enum VetFailure {
        None,
        FullNeedsMaxCStar,
        DeadlinePassed,
        Expired,
        NonceInvalidated,
        Consumed,
        BelowCancelFloor,
        TreasuryFeeAboveCap,
        LoanInitiationFeeAboveCap,
        TakerNotAllowed,
        CoSignatureInvalid,
        // #3328 — a collection offer outside the collection route, or an
        // ordinary offer inside it. Checked first.
        WrongRoute,
        // #4810 — the taker is not proven on the offer's list.
        TakerNotListed,
        // #4810 — the offer names both one wallet and a list.
        TakerListAndTaker,
        // #4810 item 7 — an open-to-all time with no taker rule.
        OpenTimeWithoutTaker,
        // #4810 item 8 — a list time without both the named wallet and the list.
        ListTimeWithoutBoth,
        // #4810 item 8 — an open time not after the list time.
        OpenTimeNotAfterListTime,
        // #4810 item 8 — a listed wallet before the list time.
        ListNotYetOpen
    }

    /// @notice The first refusal of a fill of `fillAmount` of `o` (order hash
    ///         `orderHash`) taken by `taker` with the co-signer's `auth`, in
    ///         this order: a Full opt-in without a ceiling, the signature's
    ///         deadline (0 = none set), the order's expiry (0 = good till
    ///         cancelled), the signer's cancelled nonce, an order already taken
    ///         whole or cancelled, the signer's cancel floor, either protocol fee above the maker's cap, a taker the
    ///         offer does not allow, then a missing, expired or wrong
    ///         co-signature. How much of the order is left is each route's own
    ///         check: the direct fill needs an order nothing was matched of
    ///         ({vetFailure}), a match a slice that fits.
    function fillFailure(
        SignedOffer calldata o,
        bytes32 orderHash,
        address taker,
        uint256 fillAmount,
        FillAuth calldata auth,
        bool collectionRoute
    ) internal view returns (VetFailure) {
        // #3328 — a collection offer fills only through the collection route,
        // one token per loan; every other route would read it as one loan of
        // its whole ceiling.
        if ((o.setKind != 0) != collectionRoute) return VetFailure.WrongRoute;
        if (!fullWellFormed(o)) return VetFailure.FullNeedsMaxCStar;
        if (LibTiming.deadlinePassed(o.deadline)) return VetFailure.DeadlinePassed;
        // The offer-expiry rule every other offer path reads ("expired AT and
        // after `expiresAt`", #3552).
        if (LibVaipakam.offerExpiryPassed(o.expiresAt)) return VetFailure.Expired;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.signedOfferNonceUsed[o.signer][o.nonce]) return VetFailure.NonceInvalidated;
        // Asked here, once, for every route: an order taken whole or cancelled
        // takes no further fill, whatever its fill ledger reads.
        if (s.signedOfferEnded[orderHash]) return VetFailure.Consumed;
        if (o.nonce < s.signedOfferNonceFloor[o.signer]) return VetFailure.BelowCancelFloor;
        if (LibFeeLevels.interestShareBps() > o.maxTreasuryFeeBps) return VetFailure.TreasuryFeeAboveCap;
        // #3649 — the rate for the term the loan opens with: the order's own,
        // or on a due-by request the whole days left at this fill (#4734).
        if (LibInitiationFee.rateBpsUp(termAtFill(o)) > o.maxLoanInitiationFeeBps) {
            return VetFailure.LoanInitiationFeeAboveCap;
        }
        VetFailure t = takerFailure(o, taker, auth.takerProof);
        if (t != VetFailure.None) return t;
        if (o.coSigner != address(0) && !coSignatureValid(o, orderHash, taker, fillAmount, auth)) {
            return VetFailure.CoSignatureInvalid;
        }
        return VetFailure.None;
    }

    /// @notice #4810 — the taker fields of a signed offer, as the taker
    ///         rule's host reads them.
    struct TakerRule {
        address allowedTaker;
        bytes32 takerRoot;
        uint64 listOpenAt;
        uint64 openToAllAt;
    }

    function takerRuleOf(SignedOffer calldata o) internal pure returns (TakerRule memory r) {
        r = TakerRule(o.allowedTaker, o.takerRoot, o.listOpenAt, o.openToAllAt);
    }

    /// @notice The term a fill of `o` opens a loan with, now (#4734): the
    ///         order's own term, or on a due-by request the whole days left to
    ///         its date ({LibDueBy.term}). Where no whole day is left the fill
    ///         itself refuses with `DueByTooClose`, so the fee check here reads
    ///         the shortest term ({LibDueBy.MIN_TERM_DAYS}) and never passes a
    ///         cap on a figure of zero.
    function termAtFill(SignedOffer calldata o) internal view returns (uint256) {
        (uint256 d, bool ok) = LibDueBy.tryTerm(o.durationDays, o.dueBy);
        return ok ? d : LibDueBy.MIN_TERM_DAYS;
    }

    /// @notice #4810 — the taker rule's verdict on `taker`, asked of its one
    ///         host. An offer with no taker field set needs no call: anyone.
    function takerFailure(SignedOffer calldata o, address taker, bytes32[] calldata proof)
        internal
        view
        returns (VetFailure)
    {
        if (o.allowedTaker == address(0) && o.takerRoot == bytes32(0) && o.listOpenAt == 0 && o.openToAllAt == 0) {
            return VetFailure.None;
        }
        (bool ok, bytes memory ret) = address(this).staticcall(
            abi.encodeCall(ISignedTakerHost.signedTakerVerdict, (takerRuleOf(o), taker, proof))
        );
        LibRevert.bubbleOnFailureTyped(ok, ret, ISignedTakerHost.signedTakerVerdict.selector);
        return abi.decode(ret, (VetFailure));
    }

    /// @notice #4810 — the one taker rule, as stages that only widen. Run only
    ///         by its host ({ISignedTakerHost}); routes reach it through
    ///         {takerFailure}.
    ///         Form first (every route refuses a malformed order the same
    ///         way): both taker fields need a list time and a list time needs
    ///         both; an open time needs a taker rule and comes after the list
    ///         time. Then, at the fill's time: at and after `openToAllAt`, any
    ///         wallet; the named wallet, always; a wallet proven on the list
    ///         by `proof` (at most {LibCollateralSet.MAX_PROOF_DEPTH} deep),
    ///         at and after `listOpenAt` when one is set; no rule, anyone.
    function takerRule(TakerRule calldata o, address taker, bytes32[] calldata proof)
        internal
        view
        returns (VetFailure)
    {
        bool named = o.allowedTaker != address(0);
        bool listed = o.takerRoot != bytes32(0);
        if (o.listOpenAt != 0) {
            if (!(named && listed)) return VetFailure.ListTimeWithoutBoth;
        } else if (named && listed) {
            return VetFailure.TakerListAndTaker;
        }
        if (o.openToAllAt != 0) {
            if (!named && !listed) return VetFailure.OpenTimeWithoutTaker;
            if (o.listOpenAt != 0 && o.openToAllAt <= o.listOpenAt) return VetFailure.OpenTimeNotAfterListTime;
            // The expiry's reading of a time: reached at and after it.
            if (LibVaipakam.offerExpiryPassed(o.openToAllAt)) return VetFailure.None;
        }
        if (named && taker == o.allowedTaker) return VetFailure.None;
        if (!listed) return named ? VetFailure.TakerNotAllowed : VetFailure.None;
        bool onList = proof.length <= LibCollateralSet.MAX_PROOF_DEPTH
            && MerkleProof.verifyCalldata(proof, o.takerRoot, takerLeaf(taker));
        if (o.listOpenAt != 0 && !LibVaipakam.offerExpiryPassed(o.listOpenAt)) {
            return onList ? VetFailure.ListNotYetOpen : VetFailure.TakerNotAllowed;
        }
        return onList ? VetFailure.None : VetFailure.TakerNotListed;
    }

    /// @notice #4810 — revert with the named error for the taker refusal
    ///         `f` ({takerRule}'s answer). Run only by the host.
    function revertTakerRule(TakerRule calldata o, address taker, VetFailure f) internal pure {
        if (f == VetFailure.TakerNotAllowed) revert SignedOfferTakerNotAllowed(taker, o.allowedTaker);
        if (f == VetFailure.TakerNotListed) revert SignedOfferTakerNotListed(taker, o.takerRoot);
        if (f == VetFailure.TakerListAndTaker) revert SignedOfferTakerListAndTaker(o.allowedTaker, o.takerRoot);
        if (f == VetFailure.OpenTimeWithoutTaker) revert SignedOfferOpenTimeWithoutTaker(o.openToAllAt);
        if (f == VetFailure.ListTimeWithoutBoth) {
            revert SignedOfferListTimeWithoutBoth(o.listOpenAt, o.allowedTaker, o.takerRoot);
        }
        if (f == VetFailure.OpenTimeNotAfterListTime) {
            revert SignedOfferOpenTimeNotAfterListTime(o.listOpenAt, o.openToAllAt);
        }
        if (f == VetFailure.ListNotYetOpen) revert SignedOfferListNotYetOpen(taker, o.listOpenAt);
    }

    /// @notice Whether `f` is one of the taker rule's refusals.
    function isTakerFailure(VetFailure f) internal pure returns (bool) {
        return f == VetFailure.TakerNotAllowed || uint8(f) >= uint8(VetFailure.TakerNotListed);
    }

    /// @notice #4810 — the list leaf of wallet `taker`: the standard tree's
    ///         double-hashed leaf, the same shape as a collection offer's
    ///         listed token ({LibCollateralSet.leaf}).
    function takerLeaf(address taker) internal pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(taker))));
    }

    /// @notice The principal a direct fill of `o` opens: a lender's ERC-20
    ///         order lends its whole ceiling, every other order its stated
    ///         amount, which for a borrower's range is the smallest it asked
    ///         for (the accept's own rule, `OfferAcceptFacet`). The one figure
    ///         for the fill ledger, the co-signature and `SignedOfferFilled`.
    function directFillAmount(SignedOffer calldata o) internal pure returns (uint256) {
        return LibVaipakam.AssetType(o.assetType) == LibVaipakam.AssetType.ERC20
            && LibVaipakam.OfferType(o.offerType) == LibVaipakam.OfferType.Lender ? ceilingOf(o) : o.amount;
    }

    /// @notice Book a direct fill of `o` before any value moves: the ledger
    ///         takes the principal the loan opens with, and the order ends,
    ///         also where the order asked for more.
    /// @return amount The principal booked.
    function bookDirectFill(SignedOffer calldata o, bytes32 orderHash) internal returns (uint256 amount) {
        amount = directFillAmount(o);
        LibVaipakam.storageSlot().signedOfferFilled[orderHash] = amount;
        end(orderHash);
    }

    /// @notice End the order: no route fills it again ({fillFailure}). A cancel
    ///         does only this, so the fill ledger keeps what was really lent.
    function end(bytes32 orderHash) internal {
        LibVaipakam.storageSlot().signedOfferEnded[orderHash] = true;
    }

    /// @notice The direct fill's refusal: {fillFailure} for the principal it
    ///         opens, then an order already matched in part, since a direct
    ///         fill is of the whole order only.
    function vetFailure(SignedOffer calldata o, bytes32 orderHash, address taker, FillAuth calldata auth)
        internal
        view
        returns (VetFailure f)
    {
        f = fillFailure(o, orderHash, taker, directFillAmount(o), auth, false);
        if (f == VetFailure.None && LibVaipakam.storageSlot().signedOfferFilled[orderHash] != 0) {
            f = VetFailure.Consumed;
        }
    }

    /// @notice Revert with the refusal {fillFailure} names, if any.
    function requireFillable(
        SignedOffer calldata o,
        bytes32 orderHash,
        address taker,
        uint256 fillAmount,
        FillAuth calldata auth,
        bool collectionRoute
    ) internal view {
        revertFor(o, orderHash, taker, fillFailure(o, orderHash, taker, fillAmount, auth, collectionRoute));
    }

    /// @notice Revert with the error that states refusal `f` of `o` taken by
    ///         `taker`; return when `f` is `None`.
    function revertFor(SignedOffer calldata o, bytes32 orderHash, address taker, VetFailure f) internal view {
        if (f == VetFailure.None) return;
        if (f == VetFailure.WrongRoute) revert SignedOfferWrongRoute(o.setKind);
        if (f == VetFailure.FullNeedsMaxCStar) revert SignedOfferFullNeedsMaxCStar();
        if (f == VetFailure.DeadlinePassed) revert LibTiming.DeadlinePassed(o.deadline);
        if (f == VetFailure.Expired) revert SignedOfferExpired(o.expiresAt);
        if (f == VetFailure.NonceInvalidated) revert SignedOfferNonceInvalidated(o.nonce);
        if (f == VetFailure.BelowCancelFloor) {
            revert SignedOfferBelowCancelFloor(o.nonce, LibVaipakam.storageSlot().signedOfferNonceFloor[o.signer]);
        }
        if (f == VetFailure.TreasuryFeeAboveCap) {
            revert SignedOfferTreasuryFeeAboveCap(LibFeeLevels.interestShareBps(), o.maxTreasuryFeeBps);
        }
        if (f == VetFailure.LoanInitiationFeeAboveCap) {
            revert SignedOfferLoanInitiationFeeAboveCap(LibInitiationFee.rateBpsUp(termAtFill(o)), o.maxLoanInitiationFeeBps);
        }
        if (isTakerFailure(f)) {
            // The named refusal comes from the rule's one host.
            (bool ok, bytes memory ret) = address(this).staticcall(
                abi.encodeCall(ISignedTakerHost.revertSignedTakerFailure, (takerRuleOf(o), taker, f))
            );
            LibRevert.bubbleOnFailureTyped(ok, ret, ISignedTakerHost.revertSignedTakerFailure.selector);
        }
        if (f == VetFailure.CoSignatureInvalid) revert SignedOfferCoSignatureInvalid();
        revert SignedOfferConsumed(orderHash);
    }

    /// @notice #3327 — whether `auth` is `o.coSigner`'s live signature over
    ///         this fill: unexpired, valid for at most {MAX_COSIGN_WINDOW} from
    ///         now, and signed (EOA or ERC-1271) over {fillDigest} for the
    ///         order's fill ledger as it stands before this fill, so it can
    ///         be spent once.
    function coSignatureValid(
        SignedOffer calldata o,
        bytes32 orderHash,
        address taker,
        uint256 fillAmount,
        FillAuth calldata auth
    ) internal view returns (bool) {
        if (auth.validUntil < block.timestamp) return false;
        if (auth.validUntil > block.timestamp + MAX_COSIGN_WINDOW) return false;
        return SignatureChecker.isValidSignatureNow(
            o.coSigner,
            fillDigest(
                orderHash, taker, LibVaipakam.storageSlot().signedOfferFilled[orderHash], fillAmount, auth.validUntil
            ),
            auth.coSignature
        );
    }

    /// @notice #3327 — the EIP-712 digest a co-signer signs for one fill.
    function fillDigest(
        bytes32 orderHash,
        address taker,
        uint256 filledBefore,
        uint256 fillAmount,
        uint64 validUntil
    ) internal view returns (bytes32) {
        return keccak256(
            abi.encodePacked(
                "\x19\x01",
                domainSeparator(),
                keccak256(abi.encode(FILL_TYPEHASH, orderHash, taker, filledBefore, fillAmount, validUntil))
            )
        );
    }

    /// @notice The offer's principal ceiling (`amountMax`, or `amount` for a
    ///         single-value offer).
    function ceilingOf(SignedOffer calldata o) internal pure returns (uint256) {
        return ceiling(o.amount, o.amountMax, o.setKind, o.loans);
    }

    /// @notice The order's principal ceiling from its fields: `amountMax`
    ///         (or `amount` for a single-value offer), and for a collection
    ///         offer (#3328) the per-loan `amount` times `loans`.
    function ceiling(uint256 amount, uint256 amountMax, uint8 setKind, uint16 loans)
        internal
        pure
        returns (uint256)
    {
        if (setKind != 0) return amount * loans;
        return amountMax == 0 ? amount : amountMax;
    }

    /// @notice What the maker signed for the part of `o` a fill materializes:
    ///         its {MakerLimits} whole, and its Full opt-in for the part.
    ///         #1949 — the maker Full intent for the part of `o` a fill materializes:
    ///         the principal from `filledBefore` to `filledBefore + fillAmount`. The
    ///         slice's ceiling is the DIFFERENCE of the cumulative pro-rata ceiling
    ///         `cum(P) = ceil(creatorMaxCStar * P / ceiling)` at its two ends — the
    ///         same telescoping form the slice collateral uses (`toCreateOfferParams`).
    ///         Summed over every slice the inner terms cancel, so the slices' ceilings
    ///         total `cum(filled)`, which is at most the signed ceiling and equals it
    ///         once the order is fully filled (Codex #2489 r2). Rounding each slice up
    ///         on its own instead let the slices sum past the signed ceiling, one wei
    ///         per slice, so a keeper splitting an order into minimum fills obtained
    ///         Full authorization the maker never signed. The whole order (from 0 to
    ///         the ceiling) takes the signed ceiling exactly. A slice can come out zero
    ///         only when the signed ceiling is below one wei per slice, where any real
    ///         tariff exceeds the share anyway; such a slice is refused (or downgraded,
    ///         if the maker allowed it), never charged above the signed total. A
    ///         non-Full order carries zeros. Each `cum` is a full-width `mulDiv`: the
    ///         ceiling is signer-chosen, and a plain product would overflow on a large
    ///         one and refuse every slice fill.
    function makerSignedFor(SignedOffer memory o, uint256 filledBefore, uint256 fillAmount)
        internal
        pure
        returns (MakerSigned memory f)
    {
        f.limits = limitsOf(o);
        if (!o.creatorFull) return f;
        uint256 whole = ceiling(o.amount, o.amountMax, o.setKind, o.loans);
        f.full = true;
        f.allowDowngrade = o.creatorAllowFullDowngrade;
        f.maxCStar = _cumCeiling(o.creatorMaxCStar, filledBefore + fillAmount, whole)
            - _cumCeiling(o.creatorMaxCStar, filledBefore, whole);
    }

    /// @dev The cumulative pro-rata ceiling at principal `filled` of an order of size
    ///      `size`: the whole signed ceiling at (or past) the order's size, else its
    ///      share rounded up. Monotone in `filled`, so the slice difference above can
    ///      never underflow.
    function _cumCeiling(uint256 maxCStar, uint256 filled, uint256 size) private pure returns (uint256) {
        return filled >= size ? maxCStar : Math.mulDiv(maxCStar, filled, size, Math.Rounding.Ceil);
    }
    bytes32 private constant DOMAIN_VERSION_HASH = keccak256("1");

    /// @notice The EIP-712 domain separator, bound to this chain + the
    ///         Diamond (`address(this)` inside the executing library/facet
    ///         context resolves to the Diamond). Computed fresh each call so
    ///         a fork / redeploy can never share a separator (no cached
    ///         stale chainId), which is the cheap defence the `Permit2`-style
    ///         constant-address constant cannot give us here.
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

    /// @notice The EIP-712 struct hash of a `SignedOffer` (the `hashStruct`,
    ///         NOT the full digest — see {digest}).
    /// @dev    The encode is split into `abi.encode` chunks of ≤10
    ///         values joined with `bytes.concat`, rather than one wide
    ///         `abi.encode`. This library function INLINES into every consumer
    ///         (internal lib funcs always inline), so a wide single `abi.encode`
    ///         pushes the consumer over viaIR's whole-unit stack ceiling
    ///         (observed: "Variable ... too deep by 1 slot" once OfferAcceptFacet
    ///         inlined it — see `reference_viair_stack_too_deep_lever`). EVERY
    ///         `SignedOffer` field is a STATIC EIP-712 type (uint/address/bool/
    ///         bytes32), so `abi.encode` is plain 32-byte-word concatenation and
    ///         the chunks concatenated are byte-identical to the single
    ///         wide encode. Keep chunk widths ≤10 if fields are added.
    function hashStruct(SignedOffer memory o) internal pure returns (bytes32) {
        return keccak256(
            bytes.concat(
                abi.encode(
                    SIGNED_OFFER_TYPEHASH,
                    o.offerType,
                    o.lendingAsset,
                    o.amount,
                    o.amountMax,
                    o.interestRateBps,
                    o.interestRateBpsMax,
                    o.collateralAsset,
                    o.collateralAmount
                ),
                abi.encode(
                    o.collateralAmountMax,
                    o.durationDays,
                    o.assetType,
                    o.collateralAssetType,
                    o.tokenId,
                    o.quantity,
                    o.collateralTokenId,
                    o.collateralQuantity,
                    o.prepayAsset,
                    o.allowsPartialRepay
                ),
                abi.encode(
                    o.allowsPrepayListing,
                    o.allowsParallelSale,
                    o.expiresAt,
                    o.fillMode,
                    o.periodicInterestCadence,
                    o.refinanceTargetLoanId,
                    o.useFullTermInterest,
                    o.lifecycleFlex,
                    o.integrator,
                    o.creatorFull
                ),
                abi.encode(
                    o.creatorMaxCStar,
                    o.creatorAllowFullDowngrade,
                    o.maxTreasuryFeeBps,
                    o.maxLoanInitiationFeeBps,
                    o.allowedTaker,
                    o.coSigner,
                    o.signer,
                    o.nonce,
                    o.deadline
                ),
                abi.encode(
                    o.setKind,
                    o.setLow,
                    o.setHigh,
                    o.setRoot,
                    o.setListCount,
                    o.setListHash,
                    o.exclusionsHash,
                    o.loans,
                    o.startTime
                ),
                abi.encode(
                    o.linkKind, o.linkMarginBps, o.rateFarFromAverageAcknowledged, o.minLiquidationLtvBps, o.maxLiqDiscountBps, o.dueBy, o.takerRoot,
                    o.listOpenAt
                ),
                abi.encode(
                    o.openToAllAt, o.maxPriceMoveBps, o.refCollateralPrice1e18, o.refPrincipalPrice1e18, o.settingsVersion,
                    o.lendingAssetIlliquid, o.collateralAssetIlliquid
                )
            )
        );
    }

    /// @notice The full EIP-712 digest a signer signs (`\x19\x01` ‖
    ///         domainSeparator ‖ hashStruct). NOT the order hash: the
    ///         fill records are keyed by {hashStruct}.
    function digest(SignedOffer memory o) internal view returns (bytes32) {
        return keccak256(
            abi.encodePacked("\x19\x01", domainSeparator(), hashStruct(o))
        );
    }

    /// @notice Verify that `o.signer` produced `signature` over `o`'s digest,
    ///         and return the **struct hash** as the canonical order hash.
    /// @dev    Uses OZ {SignatureChecker.isValidSignatureNow}, which accepts
    ///         BOTH a 65-byte EOA ECDSA signature AND an ERC-1271 contract
    ///         signature — so a smart-contract wallet (Safe, or a future
    ///         LenderIntentVault / aggregator adapter) can sign offers from
    ///         day one.
    ///
    ///         `orderHash` is the **`hashStruct`** (domain-independent), NOT
    ///         the full digest, so the v0.5 remaining/replay ledger keys on
    ///         the same value in BOTH funding modes: vault-backed verifies the
    ///         full digest here, while wallet-backed binds this same
    ///         `hashStruct` as the Permit2 witness. Chain/domain binding still
    ///         lives in the signature check (the digest folds in the
    ///         chain-bound domain separator), so a cross-chain replay fails at
    ///         signature verification regardless of the ledger key.
    function verify(SignedOffer memory o, bytes memory signature, OfferSet calldata set)
        internal
        view
        returns (bool ok, bytes32 orderHash)
    {
        orderHash = hashStruct(o);
        (bool formed, bytes32 signedHash) = signedStructHash(orderHash, set);
        if (!formed) return (false, orderHash);
        bytes32 fullDigest = keccak256(
            abi.encodePacked("\x19\x01", domainSeparator(), signedHash)
        );
        ok = SignatureChecker.isValidSignatureNow(o.signer, fullDigest, signature);
    }

    /// @notice #3327 part 2 — the struct hash the maker signed for the offer
    ///         whose struct hash is `orderHash`: the offer itself when `set`
    ///         names no others, else the {SIGNED_OFFER_SET_TYPEHASH} struct
    ///         with the offer at `set.index` among `set.others`. `formed` is
    ///         false for a set larger than {MAX_SET_SIZE} or an index past
    ///         its end. The fill ledger stays keyed by `orderHash`, so each
    ///         offer of a set fills and cancels on its own.
    function signedStructHash(bytes32 orderHash, OfferSet calldata set)
        internal
        pure
        returns (bool formed, bytes32 h)
    {
        uint256 others = set.others.length;
        if (others == 0) return (true, orderHash);
        if (others >= MAX_SET_SIZE || set.index > others) return (false, bytes32(0));
        bytes32[] memory hashes = new bytes32[](others + 1);
        for (uint256 i; i <= others; ++i) {
            hashes[i] = i < set.index ? set.others[i] : (i == set.index ? orderHash : set.others[i - 1]);
        }
        return (true, setStructHash(hashes));
    }

    /// @notice #3327 part 2 — the {SIGNED_OFFER_SET_TYPEHASH} struct hash of
    ///         a set whose offers have struct hashes `hashes`, in signing
    ///         order (EIP-712 hashes an array of structs as the hash of their
    ///         concatenated struct hashes).
    function setStructHash(bytes32[] memory hashes) internal pure returns (bytes32) {
        return keccak256(abi.encode(SIGNED_OFFER_SET_TYPEHASH, keccak256(abi.encodePacked(hashes))));
    }

    /// @notice Map a `SignedOffer` to the on-chain `CreateOfferParams` used to
    ///         materialize it (full size — the offer's own `amount`/range).
    /// @dev    Shared by `SignedOfferFacet` (the v0.5 fill path) and the v0.6
    ///         `OfferMatchFacet` matcher so the mapping lives in ONE place.
    ///         Populated field-by-field on a memory struct (a 26-field literal
    ///         trips viaIR's stack ceiling). `creatorRiskAndTermsConsent` is
    ///         set true — the signature IS the creator's consent.
    function toCreateOfferParams(SignedOffer memory o)
        internal
        pure
        returns (LibVaipakam.CreateOfferParams memory p)
    {
        p.offerType = LibVaipakam.OfferType(o.offerType);
        p.lendingAsset = o.lendingAsset;
        p.amount = o.amount;
        p.interestRateBps = o.interestRateBps;
        p.collateralAsset = o.collateralAsset;
        p.collateralAmount = o.collateralAmount;
        p.durationDays = o.durationDays;
        p.assetType = LibVaipakam.AssetType(o.assetType);
        p.tokenId = o.tokenId;
        p.quantity = o.quantity;
        p.creatorRiskAndTermsConsent = true;
        p.prepayAsset = o.prepayAsset;
        p.collateralAssetType = LibVaipakam.AssetType(o.collateralAssetType);
        p.collateralTokenId = o.collateralTokenId;
        p.collateralQuantity = o.collateralQuantity;
        p.allowsPartialRepay = o.allowsPartialRepay;
        // #1195 B1 (Pass-2, §1083) — honor the `amountMax == 0 ⇒ amount`
        // sentinel on the DIRECT fill path too, matching the matcher path
        // (OfferMatchFacet) and this offer's own `_ceiling` consume-ledger
        // helper. Without this, a signed offer authored with `amountMax == 0`
        // (single-value shorthand) reverts `AmountMaxMustBePositive` at
        // create-time on a direct fill while filling fine via the matcher —
        // a fail-loud path inconsistency.
        p.amountMax = o.amountMax == 0 ? o.amount : o.amountMax;
        p.interestRateBpsMax = o.interestRateBpsMax;
        p.collateralAmountMax = o.collateralAmountMax;
        p.periodicInterestCadence =
            LibVaipakam.PeriodicInterestCadence(o.periodicInterestCadence);
        p.expiresAt = o.expiresAt;
        p.fillMode = LibVaipakam.FillMode(o.fillMode);
        p.allowsPrepayListing = o.allowsPrepayListing;
        p.allowsParallelSale = o.allowsParallelSale;
        p.refinanceTargetLoanId = o.refinanceTargetLoanId;
        p.useFullTermInterest = o.useFullTermInterest;
        p.lifecycleFlex = o.lifecycleFlex;
        p.integrator = o.integrator;
        p.linkKind = o.linkKind;
        p.linkMarginBps = o.linkMarginBps;
        p.rateFarFromAverageAcknowledged = o.rateFarFromAverageAcknowledged;
        p.minLiquidationLtvBps = o.minLiquidationLtvBps;
        p.maxLiqDiscountBps = o.maxLiqDiscountBps;
        p.dueBy = o.dueBy;
    }

    /// @notice Map a `SignedOffer` to a SLICE of it sized `fillAmount` — used
    ///         by the v0.6 matcher to materialize exactly the portion a single
    ///         match fills. The principal collapses to `fillAmount`
    ///         (single-value, so the materialized slice is fully consumed by
    ///         one match — no dangling on-chain remainder); the collateral
    ///         scales **pro-rata, rounded DOWN on the running total**; the rate band is kept so the
    ///         match midpoint with the counterparty still resolves.
    /// @dev    Correctness does NOT depend on the precise slice collateral: `LibOfferMatch.previewMatch`
    ///         independently computes the real required collateral and enforces
    ///         `CollateralBelowRequired` + the synthetic HF / LtvAboveTier gates,
    ///         so a too-low slice collateral reverts the match — it can never
    ///         mint an under-collateralized loan. The off-chain offer's
    ///         remaining is tracked by `signedOfferFilled[orderHash]`.
    /// @param  o            The signed offer.
    /// @param  filledBefore Cumulative principal already filled by prior slices
    ///                      of THIS order (the `signedOfferFilled` ledger value
    ///                      BEFORE this fill). Used to price collateral as the
    ///                      cumulative DIFFERENCE so per-slice rounding can't
    ///                      drop the signed total — see below.
    /// @param  fillAmount   The principal this slice fills (≤ the remaining).
    function toCreateOfferParams(
        SignedOffer memory o,
        uint256 filledBefore,
        uint256 fillAmount
    )
        internal
        pure
        returns (LibVaipakam.CreateOfferParams memory p)
    {
        p = toCreateOfferParams(o);
        // Principal collapses to the slice (single-value).
        p.amount = fillAmount;
        p.amountMax = fillAmount;
        // Collateral scales pro-rata at the offer's CONSTANT ratio
        // (`collMin:amount == collMax:amountMax`, guaranteed by the matcher's
        // `_vetSignedOfferForMatch`). Price it as the cumulative DIFFERENCE of
        // the pro-rata curve `cumColl(P) = collateralAmount * P / amount`:
        //
        //   sliceColl = cumColl(filledBefore + fillAmount) − cumColl(filledBefore)
        //
        // This TELESCOPES — summed over all slices the intermediate terms cancel
        // and the total is `cumColl(amountMax) = collateralAmountMax` EXACTLY
        // (constant ratio makes that division exact). Pricing each slice
        // independently as `collMin*fill/amount` instead would floor each slice
        // separately, so a keeper could pick fills whose dropped remainders sum
        // to less than the signed total (e.g. amount=3/collMin=2 filled 4+5
        // locks 2+3=5, not 6) — under-collateralizing a signed-LENDER full fill.
        // The cumulative form assigns each rounding remainder to the slice that
        // crosses the next integer, so the signed pro-rata total is preserved.
        uint256 sliceColl =
            (o.collateralAmount * (filledBefore + fillAmount)) / o.amount
                - (o.collateralAmount * filledBefore) / o.amount;
        p.collateralAmount = sliceColl;
        p.collateralAmountMax = sliceColl;
    }
}
