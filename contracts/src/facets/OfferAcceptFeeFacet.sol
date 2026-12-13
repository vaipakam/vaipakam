// src/facets/OfferAcceptFeeFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibCarried} from "../libraries/LibCarried.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibFeeEntitlement} from "../libraries/LibFeeEntitlement.sol";
import {LibOfferMatch} from "../libraries/LibOfferMatch.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {LibFeeShares} from "../libraries/LibFeeShares.sol";
import {LibIntegrator} from "../libraries/LibIntegrator.sol";
import {LibReferral} from "../libraries/LibReferral.sol";
import {IntegratorFacet} from "./IntegratorFacet.sol";
import {ReferralFacet} from "./ReferralFacet.sol";
import {ITreasuryFeeHost} from "../interfaces/ITreasuryFeeHost.sol";
import {LibRefinanceNetting} from "../libraries/LibRefinanceNetting.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {LoanFacet} from "./LoanFacet.sol";
import {RateLinkFacet} from "./RateLinkFacet.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";

/**
 * @title OfferAcceptFeeFacet
 * @author Vaipakam Developer Team
 * @notice The borrower's Loan Initiation Fee charge and the net-principal
 *         delivery for a new ERC-20 loan — the last money movement of an
 *         accept.
 * @dev Part of the Diamond Standard (EIP-2535).
 *
 *      SPLIT FROM {OfferAcceptFacet} for EIP-170 headroom, along a seam that
 *      was ALREADY a Diamond boundary. `chargeBorrowerLifAndDeliver` has been
 *      `external` and `msg.sender == address(this)`-gated since it was written,
 *      and `_acceptOffer` reaches it through `LibFacet.crossFacetCall` — not
 *      for modularity but because the charge needs a FRESH STACK FRAME: the
 *      HoldOnly discount staticcall plus three vault withdraws would otherwise
 *      land their depth in `_acceptOffer`, which sits at the viaIR
 *      stack-too-deep budget.
 *
 *      So this facet does not introduce a boundary; it moves an implementation
 *      to the other side of one that already existed. The call site is
 *      unchanged in shape, and — the property that makes the move safe — the
 *      4-byte SELECTOR is unchanged too, because a selector is derived from the
 *      signature and not from the contract that hosts it. The Diamond simply
 *      routes the same selector to a different address.
 *
 *      WHY IT HAD TO MOVE: `OfferAcceptFacet` reached 24,412 bytes, leaving 164
 *      under the 24,576-byte limit. That is less than one cross-facet call, so
 *      the facet could not grow at all — and #1835's pre-mirroring sale-listing
 *      refusal, plus anything else needing to touch the accept path, was
 *      undeployable rather than merely unwritten. The same condition that
 *      forced #1780's `EarlyWithdrawalFacet` split, which was at 30 bytes.
 *
 *      WHAT DID NOT MOVE, and why the seam stops here:
 *        - `_fullTariffShouldRun` is called by `_acceptOffer`, not by this
 *          charge, so moving it would ADD a cross-facet hop to the hot path
 *          rather than remove one.
 *        - `_calculateTransactionValueNumeraire` is likewise consumed directly
 *          by `_acceptOffer`; its public wrapper stays beside it so the private
 *          helper has one home.
 *      Both are on the other side of the boundary from this facet's work, and
 *      moving code across a boundary it does not already sit on is how a split
 *      buys bytes at the cost of gas and a new failure mode.
 *
 *      TRUST MODEL: identical to the `vaultWithdrawERC20` cross-facet calls it
 *      wraps. The `address(this)` gate is the whole of it — this facet moves a
 *      lender's funded principal and must never be reachable from outside the
 *      Diamond.
 */
contract OfferAcceptFeeFacet is IVaipakamErrors {
    /// @notice Diamond-internal: emits {LoanFacet.LoanInitiatedDetails} for a
    ///         loan `LoanFacet.initiateLoan` has just opened, and settles the
    ///         acceptance charge's hand-over to it (the charged loan id must be
    ///         this loan; the integrator named on the accept is recorded). Moved
    ///         here whole from LoanFacet for EIP-170 room (W6b), beside the
    ///         charge that returns those two values (#3851); LoanFacet keeps the
    ///         event and payload declarations, so the topic is unchanged.
    ///         Moves no token.
    /// @dev    Kept out of `initiateLoan`'s frame for stack depth too. The 22-field payload travels as a single
    ///      memory-allocated struct, populated field-by-field — the
    ///      `LoanInitDetails({...})` constructor form pushes every
    ///      field onto the stack simultaneously and trips viaIR's
    ///      stack-too-deep at this depth.
    /// @param loanId     The loan just opened.
    /// @param chargedFor The loan id the acceptance charge's settlement events
    ///        named (0 when no charge ran); it must be this loan (#3722).
    /// @param integrator The integrator named on the accept, as the charge
    ///        returned it (0 when none). Both travel as values (#3851).
    function recordOpenedLoan(uint256 loanId, uint256 chargedFor, address integrator) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];

        LoanFacet.LoanInitDetails memory d;
        d.principalAsset = loan.principalAsset;
        d.interestRateBps = loan.interestRateBps;
        d.durationDays = loan.durationDays;
        // At origination there is no pause credit yet, so this is also the
        // effective due date. A later pause moves the effective one only;
        // read it from {getLoanDeadlines} (#668 / #935).
        d.dueTimestamp = uint64(LibLoanClock.originalMaturity(loan));
        d.assetType = loan.assetType;
        d.collateralAssetType = loan.collateralAssetType;
        d.tokenId = loan.tokenId;
        d.quantity = loan.quantity;
        d.collateralAsset = loan.collateralAsset;
        d.collateralAmount = loan.collateralAmount;
        d.collateralTokenId = loan.collateralTokenId;
        d.collateralQuantity = loan.collateralQuantity;
        d.prepayAsset = loan.prepayAsset;
        d.prepayAmount = loan.prepayAmount;
        d.bufferAmount = loan.bufferAmount;
        d.riskAndTermsConsentFromBoth = loan.riskAndTermsConsentFromBoth;
        d.allowsPartialRepay = loan.allowsPartialRepay;
        // T-086 step 4 — surface the lender's prepay-listing consent
        // (snapshotted from Offer) on the companion event so cache-merge
        // consumers don't need a follow-up `getLoanDetails` view-call.
        d.allowsPrepayListing = loan.allowsPrepayListing;
        d.periodicInterestCadence = loan.periodicInterestCadence;
        d.matcher = loan.matcher;
        // Position-NFT ids — set by `_finalizeLoanCreation` (which runs
        // before this emit): the creator's NFT was flipped to
        // LoanInitiated, the acceptor's NFT freshly minted, both ids
        // written onto the loan struct.
        d.lenderTokenId = loan.lenderTokenId;
        d.borrowerTokenId = loan.borrowerTokenId;
        // #957 (#921 item 6) — the frozen fee bps, so log-only consumers get
        // the loan's real economics without a `getLoanDetails` read-back.
        d.treasuryFeeBpsAtInit = loan.treasuryFeeBpsAtInit;
        d.loanInitiationFeeBpsAtInit = loan.loanInitiationFeeBpsAtInit;
        // #3682 / #3719 — the integrator named on this accept, handed over by
        // the acceptance charge as a value: recorded on the loan (a
        // registered entry's public count rises once).
        {
            // #3722 — the charge's settlement events (the integrator's and
            // the referral's) named the next loan id; it must be this loan,
            // whatever the route.
            if (chargedFor != 0 && chargedFor != loanId) {
                revert LoanFacet.AcceptChargeLoanMismatch(chargedFor, loanId);
            }
            // #3719 / #3713 — the warnings the loan opened with, from the
            // rate-link host, before the integrator record so a warned loan
            // counts on the integrator's public record.
            d.warnings = RateLinkFacet(address(this)).loanRateWarnings(loanId);
            d.rateFromLink = loan.rateFromLink;
            if (integrator != address(0)) {
                LibIntegrator.recordLoan(loanId, integrator, d.warnings != 0);
                d.integrator = integrator;
            }
        }

        // Best-effort HF, read only for a loan with both legs liquid (the
        // health factor refuses any other, so 0 stays the illiquid answer
        // without asking). A read that ran short of gas reverts by name
        // instead of reporting 0 (#3504).
        if (
            loan.collateralLiquidity == LibVaipakam.LiquidityStatus.Liquid &&
            loan.principalLiquidity == LibVaipakam.LiquidityStatus.Liquid
        ) {
            (bool ok, bytes memory ret) = LibPriceRead.trySelfRead(
                abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId)
            );
            if (ok && ret.length > 0) {
                d.healthFactorAtInit = abi.decode(ret, (uint256));
            }
        }

        emit LoanFacet.LoanInitiatedDetails(loanId, loan.lender, loan.borrower, d);
    }

    /// @notice Diamond-internal: the full borrower LIF charge + net delivery
    ///         for a NEW (non-sale) ERC-20 loan (#1352).
    /// @dev    Deliberately an EXTERNAL, `msg.sender == address(this)`-gated
    ///         method invoked by {OfferAcceptFacet._acceptOffer} through
    ///         `LibFacet.crossFacetCall` — the `address(this).call` boundary
    ///         runs this entire charge (the HoldOnly discount staticcall + the
    ///         three vault withdraws) in a FRESH stack frame, so none of its
    ///         depth lands in `_acceptOffer` / the permit entry, which sit at
    ///         the viaIR stack-too-deep budget. Same trust model as the
    ///         `vaultWithdrawERC20` cross-facet calls it wraps. Computes the
    ///         HoldOnly-discounted lending-asset LIF (§F3, consent-gated
    ///         hold-tier direct reduction — no VPFI moved), charges it from the
    ///         lender's funded principal in fixed slices of the fee charged
    ///         (matcher, integrator, inviter) and the remainder (#4226), and
    ///         delivers `principal − fee` to the borrower — except on a
    ///         refinance accept, where it parks that amount in the new
    ///         lender's vault for the payoff instead (#3042,
    ///         {LibRefinanceNetting}). The matcher is resolved by the
    ///         accept in the ORIGINAL call's context (a match fill's matcher,
    ///         an injected signed-offer filler, or the accept's caller) and
    ///         passed in, since this method's own `msg.sender` is the Diamond.
    /// @param  t                  The accepted offer's figures the charge reads
    ///                            (#3851: carried, the offer may not be stored).
    /// @param  lendingAsset       The ERC-20 principal asset.
    /// @param  lender             The offer's lender (funds the principal + fee).
    /// @param  borrower           The borrowing party (LIF discount + net recipient).
    /// @param  effectivePrincipal The loan principal in lending-asset wei.
    /// @param  isLiquid           Accept-time liquidity of the principal asset.
    /// @param matcher The match-share recipient the accept resolved: the
    ///        carried fill's matcher on a match (zero for none, #3656), else
    ///        the carried taker of a signed-offer or collection accept, else
    ///        the accept's own caller. Threaded in because this method runs
    ///        behind an `address(this).call`, so its own `msg.sender` is the
    ///        Diamond.
    /// @return charge The loan id the charge named and the integrator it
    ///         settled for (zero when no fee was charged), which the accept
    ///         hands to the loan's creation (#3851).
    function chargeBorrowerLifAndDeliver(
        LibCarried.FeeOfferTerms calldata t,
        address lendingAsset,
        address lender,
        address borrower,
        uint256 effectivePrincipal,
        bool isLiquid,
        address matcher
    ) external returns (LibCarried.Charge memory charge) {
        if (msg.sender != address(this)) {
            revert UnauthorizedCrossFacetCall();
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // #1347 — resolve whether the BORROWER's per-party Full opt-in will
        // confirm at this instant (dark ⇒ always false ⇒ byte-identical to the
        // pre-#1347 charge). Party-scoped auth: on a Lender offer the borrower is
        // the acceptor (transient accept binding, gated on `acceptAckActive` so a
        // matcher fill can't inherit a stale opt-in); on a Borrower offer the
        // borrower is the creator (auth on the offer). A confirmed opt-in bumps
        // the own-side LIF discount `+10%` in lockstep with the post-mint `C*`
        // charge — {LibFeeEntitlement.fullOptInConfirmed} is the shared verdict
        // {FeeEntitlementFacet.chargeFullTariff} re-derives against the same
        // (same-tx, unchanged) storage, so the bump is never granted without the
        // tariff being taken.
        uint256 offerId = t.offerId;
        bool isLenderOffer = t.isLenderOffer;
        bool borrowerFull = LibFeeEntitlement.fullOptInConfirmed(
            borrower,
            isLenderOffer
                ? (s.acceptAckActive && s.acceptAckAcceptorFull)
                : LibFeeEntitlement.offerFullConsented(offerId, borrower),
            isLenderOffer
                ? s.acceptAckAcceptorMaxCStar
                : t.creatorMaxCStar,
            lendingAsset,
            effectivePrincipal,
            t.durationDays,
            // Accept-time liquidity — the same value `holdOnlyBorrowerLif` gates
            // the +10% bump on, so the pre-mint confirm agrees with the post-mint
            // charge (Full requires a liquid principal, not just a priceable one).
            isLiquid
        );
        // #1347 (Codex #1366 r5) — snapshot the borrower's PRE-MINT free VPFI
        // (the same balance `fullOptInConfirmed` just gated the +10% bump on) so
        // the post-mint `chargeFullTariff` charges Full against THIS value, not
        // the post-lien-release balance. Runs before the offer-collateral lien
        // release, so a borrower whose VPFI collateral is freed at accept can't
        // have Full charged post-mint without the paired pre-mint discount.
        s.acceptAckBorrowerPreFreeVpfi = LibFeeEntitlement.freeVpfiBalance(borrower);
        // #3722 — the fee after the hold discount and the borrower's
        // referral, by the one rule every borrow preview reads.
        LibReferral.Quote memory q = LibReferral.quote(
            borrower,
            effectivePrincipal,
            t.durationDays, // #3649 — the accepted offer's term is the loan's
            isLiquid,
            borrowerFull
        );
        uint256 initiationFee = q.fee;

        if (initiationFee > 0) {
            charge = _chargeFee(
                ChargeCtx({
                    offerId: offerId,
                    lendingAsset: lendingAsset,
                    lender: lender,
                    borrower: borrower,
                    lenderParty: t.lenderParty,
                    borrowerFunder: t.borrowerFunder,
                    fee: initiationFee,
                    cut: q.cut,
                    share: q.share,
                    inviter: q.inviter,
                    // #3682 — the integrator the BORROWER named: from its signed
                    // accept terms when it accepts a lender's offer, else from
                    // its own offer. A lender's action never names one.
                    integrator: isLenderOffer
                        ? (s.acceptAckActive ? s.acceptAckIntegrator : address(0))
                        : t.integrator,
                    matcher: matcher
                })
            );
        }

        // #3042 — a refinance accept does not deliver: the net principal stays
        // in the new lender's vault and pays the old loan's payoff directly,
        // in this same transaction (`RefinanceFacet` takes the record parked
        // here). Same predicate as the chain into `RefinanceFacet`, so a park
        // is always consumed or the accept reverts.
        if (t.isRefinanceAccept) {
            LibRefinanceNetting.park(
                offerId,
                lender,
                lendingAsset,
                effectivePrincipal - initiationFee
            );
            return charge;
        }

        // Deliver the net principal (principal − fee) to the borrower. #2440 —
        // the loan records the borrower as owing all of `effectivePrincipal`,
        // so the net principal must arrive in full: a lending asset that
        // delivers less than it sends is refused at acceptance, as the
        // collateral is (the platform does not support such tokens).
        // #3205 part 2 — into the borrower's VAULT (owner decision: protocol
        // payouts go to the payee's vault), from which the borrower withdraws.
        LibDelivery.requireFull(
            lendingAsset,
            effectivePrincipal - initiationFee,
            LibVaultOutflow.toBorrowerAtAccept(lender, lendingAsset, effectivePrincipal - initiationFee, offerId)
        );
    }

    /// @dev The inputs of one initiation-fee charge, in a struct so the split
    ///      runs in its own frame.
    struct ChargeCtx {
        uint256 offerId;
        address lendingAsset;
        /// @dev The wallet whose vault funds the loan (the lender offer's
        ///      creator, or the acceptor); every slice is paid from its vault.
        address lender;
        /// @dev The borrower position's holder.
        address borrower;
        /// @dev The lender position's holder ({LibCarried.FeeOfferTerms}).
        address lenderParty;
        /// @dev The accepted borrower offer's creator, else zero.
        address borrowerFunder;
        uint256 fee;
        uint256 cut;
        uint256 share;
        address inviter;
        address integrator;
        /// @dev Zero only for a match that names no matcher (the instant
        ///      market's own borrow, #3656): no match share is paid.
        address matcher;
    }

    /// @notice #3682 — the integrator named on an accept, and what became of
    ///         its slice of the initiation fee charged. `amount` is the
    ///         slice; `delivered` says whether it reached the
    ///         integrator's vault. A refused integrator (`refusal` other than
    ///         None) is paid nothing, and a slice that could not be delivered
    ///         stayed in the remainder in the same transaction. The loan opened
    ///         either way: `loanId` is the loan this accept of `offerId`
    ///         created, whose `LoanInitiatedDetails` names the same
    ///         integrator (the loan's creation refuses any other id).
    event IntegratorShareSettled(
        uint256 indexed loanId,
        address indexed integrator,
        address indexed asset,
        uint256 offerId,
        uint256 amount,
        bool delivered,
        LibIntegrator.Refusal refusal
    );

    /// @notice #4226 — the matcher of an accept was owed `amount`, its slice
    ///         of the initiation fee charged; `delivered` says whether it
    ///         reached the matcher's wallet (a slice that could not be
    ///         delivered stayed in the remainder in the same transaction).
    ///         `loanId` is the loan this accept of `offerId` created. Not
    ///         emitted when no slice was owed: no matcher, or a matcher that
    ///         is a party to the loan or that the opening screen refuses
    ///         (flagged, or the screen set and unreadable).
    /// @custom:event-category informational/settlement
    event MatcherSliceSettled(
        uint256 indexed loanId,
        address indexed matcher,
        address indexed asset,
        uint256 offerId,
        uint256 amount,
        bool delivered
    );

    /// @notice #3722 — a loan opened by `newUser` inside its referral
    ///         period: `cut` is the part of the initiation fee not charged,
    ///         `share` the inviter's slice of the fee charged, and `outcome`
    ///         where it went (to `inviter`'s wallet, or into the remainder
    ///         and why). The loan opened either way: `loanId` is
    ///         the loan this accept of `offerId` created.
    event ReferralShareSettled(
        uint256 indexed loanId,
        address indexed newUser,
        address indexed inviter,
        address asset,
        uint256 offerId,
        uint256 cut,
        uint256 share,
        LibReferral.Outcome outcome
    );

    /// @dev Codex #4449 r1 — whether `who` is a party to the loan this
    ///      accept opens, by who holds each position now and whose vault
    ///      funds each side: the lender position's holder and the funding
    ///      wallet, the borrower position's holder and, on a borrower offer,
    ///      its creator. A position token that moved before the fill makes
    ///      its new holder a party; the creator whose vault still funds that
    ///      side stays one.
    ///      The ONE party rule every paid slice asks (matcher, integrator,
    ///      inviter), Codex #4409 r7: no slice reaches either side's holder
    ///      or funding wallet.
    function _isParty(ChargeCtx memory c, address who) private pure returns (bool) {
        return _isBorrowerSide(c, who) || _isLenderSide(c, who);
    }

    /// @dev The borrower position's holder, or the wallet funding the
    ///      borrower side (a borrower offer's creator).
    function _isBorrowerSide(ChargeCtx memory c, address who) private pure returns (bool) {
        return who == c.borrower || (c.borrowerFunder != address(0) && who == c.borrowerFunder);
    }

    /// @dev The lender position's holder, or the wallet funding the lender
    ///      side.
    function _isLenderSide(ChargeCtx memory c, address who) private pure returns (bool) {
        return who == c.lender || who == c.lenderParty;
    }

    /// @dev Whether `who` is the integrator `integrator` or one of its
    ///      registered addresses.
    function _ofIntegrator(address who, address integrator) private view returns (bool) {
        return who != address(0)
            && (who == integrator || LibVaipakam.storageSlot().integratorOfAddress[who] == integrator);
    }

    /// @dev #4226 — divide C, the fee charged, into fixed slices: the
    ///      matcher's when a matcher made the fill, the named integrator's,
    ///      and the inviter's during the referral period, each its rate of C
    ///      ({LibFeeShares}). No slice depends on another, and the settings
    ///      keep the three under half of C. What is left is the remainder,
    ///      the treasury leg, which the fee host splits between the treasury
    ///      and the reserve ({LibFeeFloor.initiation}). The integrator's, the
    ///      matcher's and the inviter's slices are each paid as one isolated
    ///      step that may fail alone: a failure or a short delivery is undone
    ///      and the slice stays in the remainder, and the loan opens either
    ///      way.
    function _chargeFee(ChargeCtx memory c) private returns (LibCarried.Charge memory charge) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // The loan this accept creates takes the next id; the loan's creation
        // checks it, so this event joins exactly one loan on every route. The
        // id and the integrator go back to the accept, which hands them to
        // the loan's creation as an argument (#3851).
        uint256 loanId = s.nextLoanId + 1;
        charge.loanId = loanId;
        charge.integrator = c.integrator;
        (uint256 rateBps, LibIntegrator.Refusal refusal) =
            LibIntegrator.rateForLoan(c.integrator, c.borrower, c.lenderParty);
        // Codex #4449 r1, #4409 r7 — the party rule ({_isParty}) refuses the
        // integrator when it, or an address registered to it, holds or funds
        // either side: every one of the four party addresses is asked.
        if (refusal == LibIntegrator.Refusal.None) {
            if (_ofIntegrator(c.borrower, c.integrator) || _ofIntegrator(c.borrowerFunder, c.integrator)) {
                (rateBps, refusal) = (0, LibIntegrator.Refusal.BorrowerIsIntegrator);
            } else if (_ofIntegrator(c.lender, c.integrator) || _ofIntegrator(c.lenderParty, c.integrator)) {
                (rateBps, refusal) = (0, LibIntegrator.Refusal.LenderIsIntegrator);
            }
        }
        // A matcher slice is paid only to a matcher that made the fill: not to
        // a party to the loan ({_isParty}: a direct accept's own caller is
        // one, and so is the holder of either position after its offer token
        // moved), not to a wallet the opening screen refuses (flagged, or the
        // screen is set and cannot be read: PLT-065, a new payment to a third
        // party), and not when no matcher is named (the instant market's own
        // borrow, #3656). Otherwise it stays in the remainder; the loan opens
        // either way.
        uint256 matcherCut = c.matcher == address(0) || _isParty(c, c.matcher)
            || LibVaipakam.openingScreenBlocks(c.matcher) ? 0 : LibOfferMatch.matcherShareOf(c.fee);
        uint256 integratorCut = LibFeeShares.sliceOf(c.fee, rateBps);

        bool delivered;
        if (integratorCut > 0) {
            (delivered,) = address(this).call(
                abi.encodeCall(
                    IntegratorFacet.deliverIntegratorShare,
                    (c.lender, c.lendingAsset, integratorCut, c.integrator, c.offerId)
                )
            );
        }
        if (c.integrator != address(0)) {
            emit IntegratorShareSettled(loanId, c.integrator, c.lendingAsset, c.offerId, integratorCut, delivered, refusal);
        }
        uint256 matcherPaid;
        if (matcherCut > 0) {
            (bool ok,) = address(this).call(
                abi.encodeCall(this.deliverMatcherSlice, (c.lender, c.lendingAsset, matcherCut, c.matcher, c.offerId))
            );
            if (ok) matcherPaid = matcherCut;
            emit MatcherSliceSettled(loanId, c.matcher, c.lendingAsset, c.offerId, matcherCut, ok);
        }

        // #2440 — the treasury accrues what reached it; the host splits the
        // remainder between the treasury and the reserve, an undelivered
        // slice included.
        //
        // #3360 — what the host measured as received IS the fee the platform
        // kept from this loan (treasury and reserve parts alike; every slice
        // paid away is already out of it). Recorded on the loan's fee record
        // for the reward-cap stamp later in this accept, never recomputed.
        // It is clamped to the amount handed to the host, so a host reporting
        // more than it was given can never raise the cap.
        uint256 treasuryLeg = c.fee - matcherPaid - (delivered ? integratorCut : 0) - _settleReferral(c, loanId);
        uint256 kept = LibFacet.vaultFeeToTreasury(c.lender, c.lendingAsset, treasuryLeg, LibFeeFloor.initiation());
        s.feeEntitlementByLoanId[loanId].keptFeeOpen = kept < treasuryLeg ? kept : treasuryLeg;
    }

    /// @notice #4226 — Diamond-internal: pay `amount` of `asset`, the
    ///         matcher's slice of the initiation fee of offer `offerId`'s
    ///         accept, from `lender`'s vault to `matcher`'s wallet. The charge
    ///         runs this as one isolated step that may fail alone, and leaves
    ///         the slice in the remainder when it does.
    /// @dev    Reverts `TokenDeliveryShort` when less than `amount` arrived,
    ///         so a short delivery is undone whole.
    function deliverMatcherSlice(address lender, address asset, uint256 amount, address matcher, uint256 offerId)
        external
    {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        uint256 arrived =
            LibVaultOutflow.toIncentive(lender, asset, amount, matcher, offerId, OutflowReason.INCENTIVE);
        if (arrived != amount) revert TokenDeliveryShort(asset, amount, arrived);
    }

    /// @dev #3722 — pay the inviter's slice as one isolated step, state
    ///      where it went, and count the loan. Returns what reached the
    ///      inviter (0 when the slice stayed in the remainder).
    function _settleReferral(ChargeCtx memory c, uint256 loanId) private returns (uint256 paid) {
        uint256 share = c.share;
        if (c.inviter == address(0) || (c.cut == 0 && share == 0)) return 0;
        LibReferral.Outcome outcome = LibReferral.Outcome.NoShare;
        // #4409 r7 — the same party rule as the other slices: an inviter who
        // holds or funds either side (a borrower offer's creator who moved
        // its token to the wallet it invited, say) is paid nothing.
        if (share > 0 && _isParty(c, c.inviter)) {
            outcome = LibReferral.Outcome.InviterIsParty;
        } else if (share > 0) {
            (bool ok, bytes memory ret) = address(this).call(
                abi.encodeCall(ReferralFacet.payReferralShare, (c.lender, c.lendingAsset, share, c.borrower, c.offerId))
            );
            if (ok) {
                outcome = LibReferral.Outcome.Paid;
                paid = share;
            } else {
                bytes4 sel = ret.length >= 4 ? bytes4(ret) : bytes4(0);
                outcome = sel == LibVaipakam.SanctionedAddress.selector
                    ? LibReferral.Outcome.InviterFlagged
                    : (sel == TokenDeliveryShort.selector
                        ? LibReferral.Outcome.DeliveredShort
                        : LibReferral.Outcome.PaymentFailed);
            }
        }
        LibVaipakam.ReferralTotals storage t = LibVaipakam.storageSlot().referralTotals[c.lendingAsset];
        t.cut += c.cut;
        t.sharePaid += paid;
        t.shareRedirected += share - paid;
        t.loans += 1;
        emit ReferralShareSettled(loanId, c.borrower, c.inviter, c.lendingAsset, c.offerId, c.cut, share, outcome);
    }
}
