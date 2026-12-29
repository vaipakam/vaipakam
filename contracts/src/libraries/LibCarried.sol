// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibCarried
 * @notice Every value that crosses a self-call while a loan is being agreed
 *         (#3851, same-call loan creation). One file on purpose: the
 *         pre-deploy check that every entry taking one of these types is
 *         callable only by the Diamond itself keys on this file, so a carried
 *         type declared anywhere else would escape it.
 * @dev    The rules the design review set (#3851, ruling on stage 1):
 *         - the whole offer value ({LibVaipakam.Offer}) crosses only where
 *           the callee runs a rule on the whole offer (a builder to the
 *           match core or the accept, the accept to loan creation); a stored
 *           offer is loaded once, at the entry;
 *         - every other callee takes only a named struct of the figures it
 *           reads, declared here;
 *         - the fill's agreed figures are one struct ({Fill}), and whether
 *           the fill is a match is a field of it, never stored state;
 *         - no party, amount, rate or term crosses as a loose argument on an
 *           entry open to any caller.
 */
library LibCarried {
    /// @notice A reader keyed by a stored offer's id was asked about id zero.
    ///         Id zero names no stored offer: it is a value built in the call
    ///         (#3851), whose figures travel in the value or the fill. A
    ///         reader keyed by id refuses it rather than read an empty row.
    error StoredOfferIdZero();

    /// @notice Refuse id zero where a stored offer's id is required.
    function requireStored(uint256 offerId) internal pure {
        if (offerId == 0) revert StoredOfferIdZero();
    }

    /// @notice What the accept's initiation-fee charge settled, handed to the
    ///         loan's creation in the same call (#3851: an argument, never
    ///         stored). Zero for a rental and a sale vehicle. When the fee is
    ///         zero, only the integrator is set: no settlement event named a
    ///         loan.
    /// @dev    Built only by `OfferAcceptFeeFacet.chargeBorrowerLifAndDeliver`
    ///         and carried to loan creation in the fill's `chargeLoanId` and
    ///         `integrator`.
    ///         Replaces the stored charge loan id and the stored pending
    ///         integrator.
    struct Charge {
        /// The loan id the charge's settlement events named (the next loan
        /// id when the fee was charged). Loan creation refuses any other id.
        uint256 loanId;
        /// The integrator named on the accept being charged, or zero.
        address integrator;
    }

    /// @notice The agreed figures of one fill, from the step that agreed it
    ///         to the steps that open the loan. Replaces the stored match
    ///         figures and the stored lender-offer id a match used to write
    ///         and delete inside its own call.
    /// @dev    A direct accept carries `isMatch == false` and the match
    ///         fields zero: the accepted offer's own terms apply. A match
    ///         carries the match core's verdict. Built only by the match
    ///         execution (`LibOfferMatchExecute`), by an accept reached
    ///         through a self-call ({taken}), or as the empty direct value,
    ///         never from a caller's input. Replaces the stored match figures,
    ///         the stored lender-offer id and the stored signed-offer acceptor.
    struct Fill {
        /// True for a match of two offers (a keeper match, an Auto-lend
        /// slot fill, an instant-market fill, a signed or collection match).
        bool isMatch;
        /// The principal the match agreed.
        uint256 amount;
        /// The interest rate the match agreed, before any link is applied.
        uint256 rateBps;
        /// Whether `rateBps` was taken from a maker's rate link (#3635 A).
        bool rateFromLink;
        /// The collateral the match locks for this loan.
        uint256 collateralAmount;
        /// The lender offer's creator: the party on the accepted borrower
        /// offer's other side.
        address counterparty;
        /// The match-share recipient, or zero when none is paid.
        address matcher;
        /// The matched lender offer: its creator's tariff authority and its
        /// position token's holder belong to the loan's lender side.
        uint256 lenderOfferId;
        /// The real taker of a direct accept reached through a self-call (a
        /// signed-offer or collection-offer accept), whose `msg.sender` is
        /// the Diamond; zero when the accept's own caller is the taker, and
        /// on a match.
        address taker;
        /// The loan id the accept's initiation-fee charge named ({Charge}),
        /// zero when no fee was charged. Written only by the accept, after
        /// its charge; the accept clears it (and `integrator`) on entry, so
        /// no builder can supply either.
        uint256 chargeLoanId;
        /// The integrator the accept's charge settled for ({Charge}), or zero.
        address integrator;
        /// Where the loan came from ({LibVaipakam.LoanSource}). Set by the
        /// step that built the fill; a direct accept leaves it Accept and
        /// loan creation names the accepted offer.
        LibVaipakam.LoanSource sourceKind;
        /// The reference the kind gives meaning to; zero on a direct accept
        /// (loan creation fills in the accepted offer's id).
        bytes32 sourceRef;
        /// #4475 — a BORROWER acceptor's bound on the loan's opening stamp,
        /// from the acceptance terms they signed ({acceptedBy}). Read only
        /// when the accepted offer is a lender's; a borrower's offer carries
        /// its own bound. Zero (no discount accepted) unless an accept set it.
        uint16 boundMinLiquidationLtvBps;
        uint16 boundMaxLiqDiscountBps;
        /// What the lender side of a match agreed to for each asset, liquid
        /// or not, from its own offer value; loan creation compares both
        /// sides ({LibOpeningAssets}). Not read on a direct accept.
        LibVaipakam.LiquidityStatus lenderLendingLiquidity;
        LibVaipakam.LiquidityStatus lenderCollateralLiquidity;
    }

    /// @notice The figures the origination rate reads
    ///         (`RateLinkFacet.originationRate`): the accepted offer's rate
    ///         terms and the fill's two rate facts. Built only by loan
    ///         creation, from the offer value and the fill it was handed.
    struct RateTerms {
        /// The fill is a match, so its rate was agreed by the match core.
        bool isMatch;
        /// That match took its rate from a maker's link.
        bool rateFromLink;
        /// The offer opens a lender-sale vehicle (no rate rule applies).
        bool isSaleVehicle;
        /// The offer's lending asset type (only ERC-20 lending has a rate rule).
        LibVaipakam.AssetType assetType;
        /// The offer is a lender offer.
        bool isLender;
        /// The offer's lending asset.
        address lendingAsset;
        /// The offer's term.
        uint256 durationDays;
        /// The offer's rate link kind (0 = none) and margin.
        uint8 linkKind;
        int16 linkMarginBps;
        /// The offer's typed rate and its upper end (0 = a single rate).
        uint256 interestRateBps;
        uint256 interestRateBpsMax;
    }

    /// @notice The accepted offer's figures the initiation-fee charge reads
    ///         (`OfferAcceptFeeFacet.chargeBorrowerLifAndDeliver`). Built
    ///         only by the accept, from the offer value it read.
    struct FeeOfferTerms {
        /// The accepted offer's id: the key of its stored Full-tariff consent
        /// and the reference its settlement events and payouts name.
        uint256 offerId;
        /// The accepted offer is a lender offer (the borrower is the acceptor).
        bool isLenderOffer;
        /// The offer creator's most VPFI for the Full tariff.
        uint256 creatorMaxCStar;
        /// The offer's term, which is the loan's.
        uint256 durationDays;
        /// The integrator the offer names.
        address integrator;
        /// The accept completes a refinance: the net principal is parked for
        /// the payoff instead of delivered.
        bool isRefinanceAccept;
        /// The creator's Full opt-in as the value carries it. Read only for a
        /// value built in the call (`offerId == 0`), whose consent has no
        /// stored record; a stored offer's consent is its stored record.
        bool creatorFull;
        /// Who takes the loan's lender position: the holder of the lender
        /// offer's position token, which may differ from the wallet whose
        /// vault funds the loan once that token has moved (#3744). The fee's
        /// slices treat it as a party (Codex #4449 r1).
        address lenderParty;
        /// The creator of an accepted BORROWER offer, whose vault holds the
        /// collateral even after the offer's token moved; zero for a lender
        /// offer, whose borrower is the acceptor itself. A party to the fee's
        /// slices beside the borrower position's holder.
        address borrowerFunder;
    }

    /// @notice The accepted offer's figures the Full tariff reads
    ///         (`FeeEntitlementFacet.chargeFullTariff`). Built only by the
    ///         accept, from the offer value it read.
    struct TariffTerms {
        /// The accepted offer's id, the key of its stored Full-tariff
        /// consent; zero for a value built in the call, whose consent is
        /// `creatorFull` below.
        uint256 offerId;
        /// The accepted offer is a lender offer (the borrower is the acceptor).
        bool isLenderOffer;
        /// The loan's lending asset and term, which price the tariff.
        address lendingAsset;
        uint256 durationDays;
        /// The party who takes the creator's side: the holder of the offer's
        /// position token, or the creator when it carries none.
        address creatorHolder;
        /// The creator's Full opt-in, its most VPFI and whether it may fall
        /// back to the hold-only tier, as the value carries them.
        bool creatorFull;
        uint256 creatorMaxCStar;
        bool creatorAllowDowngrade;
        /// The matched lender offer on the book in a match (#1369), else zero.
        uint256 matchLenderOfferId;
    }

    /// @notice The figures the cadence rule reads at origination
    ///         (`CadenceAdmissionFacet.requireOriginationCadenceAdmitted`).
    struct CadenceTerms {
        address lendingAsset;
        LibVaipakam.AssetType assetType;
        address collateralAsset;
        LibVaipakam.AssetType collateralAssetType;
        uint256 durationDays;
        LibVaipakam.PeriodicInterestCadence cadence;
        /// The principal the loan opens with.
        uint256 principal;
    }

    /// @notice What loan creation hands to the loan's opening record
    ///         (`LoanOpenRecordFacet.recordLoanOpened`). Built only by
    ///         `LoanFacet.initiateLoan`, from the fill it was handed and the
    ///         figure its opening gate computed.
    struct OpenRecord {
        /// The loan id the accept's initiation-fee charge named ({Charge}),
        /// zero when no fee was charged.
        uint256 chargeLoanId;
        /// The integrator the accept's charge settled for, or zero.
        address integrator;
        /// The health factor the opening gate computed, zero when the gate
        /// does not apply (a leg is not liquid).
        uint256 healthFactorAtInit;
        /// Where the loan came from, and its reference ({Fill.sourceKind}).
        LibVaipakam.LoanSource sourceKind;
        bytes32 sourceRef;
    }

    /// @notice The empty fill a direct accept carries.
    function direct() internal pure returns (Fill memory f) {}

    /// @notice The fill of a direct accept made on behalf of `taker` through
    ///         a self-call: `taker` is the accept's real caller.
    function taken(address taker) internal pure returns (Fill memory f) {
        f.taker = taker;
    }

    /// @notice #4475 — the fill of a direct accept whose acceptor signed
    ///         acceptance terms: `taker` as in {taken} (zero when the
    ///         accept's own caller is the taker), and the bound the acceptor
    ///         signed, which loan creation applies when the acceptor is the
    ///         borrower (the accepted offer is a lender's).
    function acceptedBy(address taker, uint16 minLiquidationLtvBps, uint16 maxLiqDiscountBps)
        internal
        pure
        returns (Fill memory f)
    {
        f.taker = taker;
        f.boundMinLiquidationLtvBps = minLiquidationLtvBps;
        f.boundMaxLiqDiscountBps = maxLiqDiscountBps;
    }
}
