// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibBasketSlot} from "../libraries/LibBasketSlot.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibRiskAccess} from "../libraries/LibRiskAccess.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibCarried} from "../libraries/LibCarried.sol";
import {LibDueBy} from "../libraries/LibDueBy.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibIntentFill} from "../libraries/LibIntentFill.sol";
import {LibPausable} from "../libraries/LibPausable.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibOfferMatch} from "../libraries/LibOfferMatch.sol";
import {LibServiceCapacity} from "../libraries/LibServiceCapacity.sol";
import {LibPriorityRouting} from "../libraries/LibPriorityRouting.sol";
import {LibCompliance} from "../libraries/LibCompliance.sol";
import {LibOfferRefund} from "../libraries/LibOfferRefund.sol";
import {OfferAcceptTermsFacet} from "./OfferAcceptTermsFacet.sol";
import {OfferPriceGuardFacet} from "./OfferPriceGuardFacet.sol";

/**
 * @title IntentPreviewFacet
 * @author Vaipakam Developer Team
 * @notice The standing-intent fill preview, `previewIntent`: whether a
 *         `matchIntent` fill would succeed now and, if not, the first reason
 *         it would revert.
 *
 * @dev    The preview runs the fill's own checks, in the fill's own order,
 *         instead of a copy of them: the slot's rules come from
 *         {LibIntentFill}, the lender side from the same offer-building step,
 *         the request's admission, the accept and the origination rules from
 *         the entries the fill calls. A step that refuses is reported with its
 *         own error in `refusal`, so a rule added to a step is reported by the
 *         preview without a change here. A step that fails without naming a
 *         reason is not a refusal: the preview reverts.
 *
 *         Every function here is `external view`: it makes no state write,
 *         emits no event and declares no local error. The match-actor
 *         resolution is `LibRiskAccess.resolveMatchActors`, the one rule
 *         `RiskPreviewFacet`'s match gate (`assertMatchAllowed`) and match
 *         preview (`previewMatchRiskBlock`) also compile. Like the other
 *         match-core hosts, this facet reaches the loan-initiation risk
 *         bounds by self-call to `RiskPreviewFacet.initRiskBounds` (inside
 *         `LibOfferMatch`), so it is refreshed together with RiskPreviewFacet,
 *         the match-core hosts, OfferCreateFacet and OfferAcceptTermsFacet.
 */
contract IntentPreviewFacet {
    /// @notice #625 WI-2b — non-mutating preview of a `matchIntent` fill. A
    ///         keeper calls this BEFORE submitting `matchIntent` to learn,
    ///         off-chain and gas-free, whether the fill would succeed and — if
    ///         not — the exact first reason it would revert. On success it also
    ///         returns the principal / midpoint rate / required collateral the
    ///         fill would lock, so a solver can size the call from one read.
    /// @dev    That this preview agrees with the live fill is held by the
    ///         agreement tests in `LenderIntentMatch.t.sol`.
    /// @param  solver  Prospective filler — `requiresKeeperAuth` is checked
    ///         against THIS address, not this view's `msg.sender`, so a keeper
    ///         can preview on behalf of the account that would submit.
    /// @param  initiator  The route's OUTER initiator (#2459 r4) — the account the
    ///         fill's capacity charge falls to when `solver` cannot be charged
    ///         itself: the transaction's originator (an aggregator adapter with
    ///         no bound operator). Named, never read from the view's transaction,
    ///         since an `eth_call`'s originator need not be the real one. For a solver that sends its own
    ///         transaction, the solver.
    /// @param  lender  Intent owner (slice creator).
    /// @param  lendingAsset / collateralAsset / slot  Intent key (#3626: the slot
    ///         the fill would draw from).
    /// @param  counterpartyOfferId  The stored borrower offer to fill against.
    /// @param  fillAmount  Principal the solver intends to lend this fill.
    function previewIntent(
        address solver,
        address initiator,
        address lender,
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint256 counterpartyOfferId,
        uint256 fillAmount
    ) external view returns (LibOfferMatch.IntentPreviewResult memory res) {
        LibBasketSlot.requirePairKey(collateralAsset);
        Query memory q = Query(solver, initiator, lender, lendingAsset, collateralAsset, slot, counterpartyOfferId, fillAmount);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        res.lendingBalance = s.lendingBalance[lender][lendingAsset];

        LibVaipakam.LenderIntent memory intent = s.lenderIntent[lender][lendingAsset][collateralAsset][slot];
        if (_refused(res, _route(s, q))) return res;
        (LibOfferMatch.IntentError code, bytes memory refusal) = LibIntentFill.slotLive(intent, lender);
        if (_refused(res, code, refusal)) return res;
        if (
            intent.requiresKeeperAuth
                && !LibAuth.isKeeperForPrincipal(solver, LibVaipakam.KEEPER_ACTION_SIGNED_FILL, lender)
        ) {
            _refused(res, LibOfferMatch.IntentError.KeeperUnauthorized);
            return res;
        }
        // Id zero names no stored offer; refused before its empty row is read.
        if (counterpartyOfferId == 0) {
            _refused(
                res,
                LibOfferMatch.IntentError.RequestNotStored,
                abi.encodeWithSelector(LibCarried.StoredOfferIdZero.selector)
            );
            return res;
        }
        // #4734 — the request as a value, its term taken now ({LibDueBy}): the
        // slot's terms, the lender side and the match core below all read the
        // term `matchIntent` fills at, and it is taken before any of them.
        LibVaipakam.Offer memory request = s.offers[counterpartyOfferId];
        if (!LibDueBy.tryResolve(request)) {
            _refused(res, LibOfferMatch.IntentError.DueByTooClose);
            return res;
        }
        if (!_matched(res, s, q, intent, request)) return res;
        if (!_acceptable(res, s, q, request)) return res;
        if (!_originates(res, q, intent, request)) return res;
        // #1219 review — the fill's capacity charge is its LAST step, so it is
        // this preview's last check, for the actor the fill's route names for
        // `solver` and `initiator` (`LibServiceCapacity.routeActor`).
        // #2559 — the SAME capacity-or-credit rule the fill applies
        // (`LibPriorityRouting.chargeFill`): a capacity refusal on an opted-in
        // intent whose owner holds a priority credit is lifted, and the result
        // says that the fill would spend that credit.
        if (!LibServiceCapacity.fillCovered(s, solver, initiator)) {
            if (!LibPriorityRouting.covers(s, lender, lendingAsset, collateralAsset, slot)) {
                _refused(res, LibOfferMatch.IntentError.CapacityExhausted);
                return res;
            }
            res.spendsPriorityCredit = true;
        }
        res.ok = true;
    }

    /// @dev The preview's inputs, as one value.
    struct Query {
        address solver;
        address initiator;
        address lender;
        address lendingAsset;
        address collateralAsset;
        uint8 slot;
        uint256 requestId;
        uint256 fillAmount;
    }

    /// @dev The route's own opening checks, in `matchIntent`'s order: the
    ///      pause, the opening screens, the matcher switch, the fill switch
    ///      and the aggregator freeze.
    function _route(LibVaipakam.Storage storage s, Query memory q)
        private
        view
        returns (LibOfferMatch.IntentError)
    {
        if (LibPausable.paused()) return LibOfferMatch.IntentError.Paused;
        if (LibVaipakam.openingScreenBlocks(q.solver) || LibVaipakam.openingScreenBlocks(q.lender)) {
            return LibOfferMatch.IntentError.Sanctioned;
        }
        if (!s.protocolCfg.partialFillEnabled) return LibOfferMatch.IntentError.MatcherDisabled;
        if (!s.protocolCfg.lenderIntentEnabled) return LibOfferMatch.IntentError.IntentDisabled;
        if (s.isAggregatorAdapter[q.lender] && LibVaipakam.cfgAggregatorAdaptersPaused()) {
            return LibOfferMatch.IntentError.AggregatorPaused;
        }
        return LibOfferMatch.IntentError.Ok;
    }

    /// @dev From the slot's terms to the draw of the owner's balance: the
    ///      slot's fill rule, its lender side as the fill builds it, the stored
    ///      request's admission, the match core, both sides' risk access and
    ///      the balance the matched amount is drawn from.
    function _matched(
        LibOfferMatch.IntentPreviewResult memory res,
        LibVaipakam.Storage storage s,
        Query memory q,
        LibVaipakam.LenderIntent memory intent,
        LibVaipakam.Offer memory request
    ) private view returns (bool) {
        LibVaipakam.Offer memory lenderSide;
        {
            (LibOfferMatch.IntentError code, uint256 reqColl) = LibIntentFill.fillVerdict(
                s, intent, q.lender, q.lendingAsset, q.collateralAsset, q.slot,
                request.durationDays, request.useFullTermInterest, request.allowsPartialRepay, q.fillAmount
            );
            if (_refused(res, code)) return false;
            bytes memory refusal;
            (lenderSide, refusal) = LibIntentFill.trySlotLenderValue(
                q.lender, q.lendingAsset, q.collateralAsset, q.slot, q.fillAmount, reqColl,
                intent.minRateBps, request.durationDays, request.useFullTermInterest, request.allowsPartialRepay
            );
            if (_refusedBy(res, LibOfferMatch.IntentError.LenderSideRefused, refusal)) return false;
        }
        if (_asked(
            res,
            LibOfferMatch.IntentError.RequestNotMatchable,
            abi.encodeCall(OfferAcceptTermsFacet.requireStoredMatchable, (0, q.requestId))
        )) return false;

        LibOfferMatch.MatchResult memory mr = LibOfferMatch.previewMatchValues(lenderSide, request);
        res.matchError = mr.errorCode;
        res.matchAmount = mr.matchAmount;
        res.matchRateBps = mr.matchRateBps;
        res.reqCollateral = mr.reqCollateral;
        if (mr.errorCode != LibOfferMatch.MatchError.Ok) return false;

        // #671 — the match gate asks both sides against the request's pair.
        // The lender's own standing on the slot's pair was asked as its side
        // was built.
        if (LibVaipakam.cfgRiskAccessGateEnabled()) {
            (address actorA, address actorB, LibRiskAccess.PairId memory pair) =
                LibRiskAccess.resolveMatchActors(s, q.lender, q.requestId);
            res.riskBlock = LibRiskAccess.previewActorBlock(s, actorA, pair);
            if (res.riskBlock == 0 && actorB != address(0)) {
                res.riskBlock = LibRiskAccess.previewActorBlock(s, actorB, pair);
            }
            if (res.riskBlock != 0) return false;
        }
        // #3811 — the fill draws the matched amount from the owner's lending
        // balance (`LibEncumbrance.unlienLendingBalance`).
        if (mr.matchAmount > res.lendingBalance) {
            _refused(res, LibOfferMatch.IntentError.CapitalInsufficient);
            return false;
        }
        return true;
    }

    /// @dev The accept the fill runs on the stored request with the slot's
    ///      owner as acceptor: whether the request can still be accepted, the
    ///      screens on its owner and token holder (#3744), and KYC where
    ///      enforced. The country rule passes everyone on this deploy.
    function _acceptable(
        LibOfferMatch.IntentPreviewResult memory res,
        LibVaipakam.Storage storage s,
        Query memory q,
        LibVaipakam.Offer memory request
    ) private view returns (bool) {
        if (_asked(
            res,
            LibOfferMatch.IntentError.AcceptGateBlocked,
            abi.encodeCall(
                OfferAcceptTermsFacet.requireOfferAcceptable,
                (
                    request.id,
                    request.amountFilled,
                    request.expiresAt,
                    request.termsSetAt,
                    request.refinanceTargetLoanId,
                    request.assetType,
                    request.prepayAsset,
                    true
                )
            )
        )) return false;
        address holder = LibOfferRefund.holder(s.offers[q.requestId]);
        bool blocked = LibVaipakam.openingScreenBlocks(request.creator) || LibVaipakam.openingScreenBlocks(holder);
        if (!blocked && s.kycEnforcementEnabled) {
            blocked = !LibCompliance.offerPartiesMeetKYC(
                request.creator,
                holder,
                q.lender,
                OfferAcceptTermsFacet(address(this)).calculateTransactionValueNumeraire(q.requestId, res.matchAmount)
            );
        }
        if (blocked) {
            _refused(res, LibOfferMatch.IntentError.AcceptGateBlocked);
            return false;
        }
        // Loan creation opens a position for each side; the slot owner's
        // account was asked with the slot.
        if (_refusedBy(
            res, LibOfferMatch.IntentError.BorrowerCannotOpen, LibProtectedAccount.openRefusal(request.creator)
        )) return false;
        return holder == request.creator
            || !_refusedBy(
                res, LibOfferMatch.IntentError.BorrowerCannotOpen, LibProtectedAccount.openRefusal(holder)
            );
    }

    /// @dev #3358 — loan creation's rules on the request, from the entry the
    ///      accept and match previews ask, so the three cannot disagree. The
    ///      slot's side carries no price guard of its own.
    function _originates(
        LibOfferMatch.IntentPreviewResult memory res,
        Query memory q,
        LibVaipakam.LenderIntent memory intent,
        LibVaipakam.Offer memory request
    ) private view returns (bool) {
        OfferPriceGuardFacet.OriginationRefusal r = OfferPriceGuardFacet(address(this)).previewOriginationRefusal(
            q.requestId, res.matchAmount, 0, q.lender, request.creator, res.reqCollateral
        );
        if (r == OfferPriceGuardFacet.OriginationRefusal.None) {
            // The request's record is what the assets are now; the slot's
            // must be the same, or the fill refuses it.
            if (
                intent.lendingLiquidity == request.principalLiquidity
                    && intent.collateralLiquidity == request.collateralLiquidity
            ) return true;
            r = OfferPriceGuardFacet.OriginationRefusal.AssetsNotAsAgreed;
        }
        if (r == OfferPriceGuardFacet.OriginationRefusal.CadenceNotAdmitted) {
            res.matchError = LibOfferMatch.MatchError.CadenceNotAdmitted;
        } else if (r == OfferPriceGuardFacet.OriginationRefusal.TermsNotAccepted) {
            res.matchError = LibOfferMatch.MatchError.TermsNotAccepted;
        } else if (r == OfferPriceGuardFacet.OriginationRefusal.OfferHolderFlagged) {
            res.matchError = LibOfferMatch.MatchError.OfferHolderFlagged;
        } else if (r == OfferPriceGuardFacet.OriginationRefusal.NetworkClosing) {
            res.matchError = LibOfferMatch.MatchError.NetworkClosing;
        } else if (r == OfferPriceGuardFacet.OriginationRefusal.ExposureLimitReached) {
            res.matchError = LibOfferMatch.MatchError.ExposureLimitReached;
        } else if (r == OfferPriceGuardFacet.OriginationRefusal.PledgeRecordShort) {
            res.matchError = LibOfferMatch.MatchError.PledgeRecordShort;
        } else if (r == OfferPriceGuardFacet.OriginationRefusal.OpeningStampOutsideBound) {
            res.matchError = LibOfferMatch.MatchError.OpeningStampOutsideBound; // #4475
        } else if (r == OfferPriceGuardFacet.OriginationRefusal.LendingLimitReached) {
            res.matchError = LibOfferMatch.MatchError.LendingLimitReached;
        } else if (r == OfferPriceGuardFacet.OriginationRefusal.LoanAssetPaused) {
            res.matchError = LibOfferMatch.MatchError.LoanAssetPaused;
        } else if (r == OfferPriceGuardFacet.OriginationRefusal.AssetsNotAsAgreed) {
            res.matchError = LibOfferMatch.MatchError.AssetsNotAsAgreed;
        } else if (r == OfferPriceGuardFacet.OriginationRefusal.PayeeHasNoVault) {
            res.matchError = LibOfferMatch.MatchError.PayeeHasNoVault;
        } else {
            res.matchError = LibOfferMatch.MatchError.PriceGuardRefused;
        }
        return false;
    }

    /// @dev Run a step's own check through the Diamond; true when it refused,
    ///      with `code` and the step's error recorded.
    function _asked(
        LibOfferMatch.IntentPreviewResult memory res,
        LibOfferMatch.IntentError code,
        bytes memory check
    ) private view returns (bool) {
        (bool ok, bytes memory ret) = LibFacet.tryCrossFacetView(check);
        return !ok && _refused(res, code, ret);
    }

    /// @dev Record `code` when `refusal` carries an error; true when it does.
    function _refusedBy(
        LibOfferMatch.IntentPreviewResult memory res,
        LibOfferMatch.IntentError code,
        bytes memory refusal
    ) private pure returns (bool) {
        return refusal.length != 0 && _refused(res, code, refusal);
    }

    /// @dev Record a refusal and its error; false when `code` is `Ok`.
    function _refused(
        LibOfferMatch.IntentPreviewResult memory res,
        LibOfferMatch.IntentError code,
        bytes memory refusal
    ) private pure returns (bool) {
        res.refusal = refusal;
        return _refused(res, code);
    }

    /// @dev Record a refusal the code alone names; false when it is `Ok`.
    function _refused(LibOfferMatch.IntentPreviewResult memory res, LibOfferMatch.IntentError code)
        private
        pure
        returns (bool)
    {
        res.intentError = code;
        return code != LibOfferMatch.IntentError.Ok;
    }
}
