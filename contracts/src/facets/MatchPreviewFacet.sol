// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibOfferMatch} from "../libraries/LibOfferMatch.sol";
import {LibServiceCapacity} from "../libraries/LibServiceCapacity.sol";
import {LibPausable} from "../libraries/LibPausable.sol";
import {OfferPriceGuardFacet} from "./OfferPriceGuardFacet.sol";

/**
 * @title MatchPreviewFacet
 * @author Vaipakam Developer Team
 * @notice The offer-to-offer match preview, `previewMatch`: whether
 *         `OfferMatchFacet.matchOffers` would succeed now for a (lender,
 *         borrower) pair and, if not, the first reason it would revert.
 *
 * @dev    Split off `OfferMatchFacet` in #4734, a pure move: the selector
 *         (`0x1f13f8f9`), arguments, return shape and behaviour are
 *         unchanged, and only the runtime bytecode is separate.
 *         `OfferMatchFacet` had passed the EIP-170 ceiling, and the preview
 *         inlines the whole shared match core's preview (`LibOfferMatch`),
 *         so moving it frees more room than its own wrapper. **`previewMatch`
 *         is NOT on OfferMatchFacet any more.** It is not beside
 *         `IntentPreviewFacet.previewIntent` because that facet has no room
 *         for it either.
 *
 *         Every function here is `external view`: no state write, no event,
 *         no local error. Like the other match-core hosts it reaches the
 *         loan-initiation risk bounds by self-call to
 *         `RiskPreviewFacet.initRiskBounds` (inside `LibOfferMatch`) and the
 *         origination refusals through
 *         `OfferPriceGuardFacet.previewOriginationRefusal`, so it is
 *         refreshed together with OfferMatchFacet, RiskPreviewFacet and
 *         OfferPriceGuardFacet.
 */
contract MatchPreviewFacet {
    /// @notice Range Orders Phase 1 — bot-facing preview of a candidate
    ///         (lender, borrower) match. Pure view; runs the validity
    ///         matrix (§4.1) + computes the match terms (§4.2: largest acceptable amount, midpoint rate) + the
    ///         synthetic HF check via `LibRiskMath`. Bots filter
    ///         candidate pairs against this before submitting
    ///         `matchOffers` to avoid paying for reverting txs.
    /// @return result Structured outcome — see `LibOfferMatch.MatchResult`.
    ///         `errorCode == Ok` means `matchOffers(lenderOfferId,
    ///         borrowerOfferId)` would succeed at this block; the
    ///         struct also carries the concrete (matchAmount,
    ///         matchRateBps, reqCollateral, lenderRemainingPostMatch)
    ///         values so the bot can estimate gain pre-submission.
    /// @param  matcher The account that would call `matchOffers`. Named, never
    ///         read from `msg.sender` (#2459 r2): an off-chain `eth_call` carries no
    ///         sender unless set, and the zero address's never-seen bucket always
    ///         reads covered, so a sender-keyed preview told an exhausted keeper
    ///         (and the app's matcher) that a doomed match would succeed.
    /// @param  initiator The transaction's originator — the account the charge
    ///         falls to when `matcher` is an aggregator adapter with no bound
    ///         operator (#2459 r4: the route's other input, named for the same
    ///         reason). For a matcher that sends its own transaction, the matcher.
    /// @dev    Moved off `OfferMatchFacet` (#4734), selector unchanged.
    function previewMatch(uint256 lenderOfferId, uint256 borrowerOfferId, address matcher, address initiator)
        external
        view
        returns (LibOfferMatch.MatchResult memory result)
    {
        // #2812 — `matchOffers`'s entry guards first, in its order (the pause
        // modifier, the matcher's sanctions screen, the matching kill-switch),
        // so a match that would revert on one of them never previews `Ok`.
        if (LibPausable.paused()) {
            result.errorCode = LibOfferMatch.MatchError.Paused;
            return result;
        }
        if (LibVaipakam.openingScreenBlocks(matcher)) {
            result.errorCode = LibOfferMatch.MatchError.Sanctioned;
            return result;
        }
        if (!LibVaipakam.storageSlot().protocolCfg.partialFillEnabled) {
            result.errorCode = LibOfferMatch.MatchError.MatcherDisabled;
            return result;
        }
        result = LibOfferMatch.previewMatch(lenderOfferId, borrowerOfferId);
        // #1219 review — the match's capacity charge is its last step, so it is
        // this preview's last check, for the actor `matchOffers` would charge.
        if (
            result.errorCode == LibOfferMatch.MatchError.Ok
                && !LibServiceCapacity.fillCovered(LibVaipakam.storageSlot(), matcher, initiator)
        ) result.errorCode = LibOfferMatch.MatchError.CapacityExhausted;
        // #3025 / #3358 — the loan the match opens is created from the
        // borrower offer at the matched amount, and creation then re-admits
        // its cadence and asks both makers' price-move guards, after every
        // check above. Asked of the preview entry that runs those same checks.
        if (result.errorCode == LibOfferMatch.MatchError.Ok) {
            LibVaipakam.Storage storage st = LibVaipakam.storageSlot();
            OfferPriceGuardFacet.OriginationRefusal r = OfferPriceGuardFacet(address(this)).previewOriginationRefusal(
                borrowerOfferId,
                result.matchAmount,
                lenderOfferId,
                st.offers[lenderOfferId].creator,
                st.offers[borrowerOfferId].creator,
                result.reqCollateral
            );
            // Each refusal by its match-error name, indexed by the refusal
            // (None stays Ok). One table instead of a branch per refusal.
            LibOfferMatch.MatchError[13] memory byRefusal = [
                LibOfferMatch.MatchError.Ok, // None
                LibOfferMatch.MatchError.CadenceNotAdmitted,
                LibOfferMatch.MatchError.PriceGuardRefused,
                LibOfferMatch.MatchError.TermsNotAccepted,
                LibOfferMatch.MatchError.NetworkClosing,
                LibOfferMatch.MatchError.OfferHolderFlagged,
                LibOfferMatch.MatchError.ExposureLimitReached,
                LibOfferMatch.MatchError.PledgeRecordShort,
                LibOfferMatch.MatchError.OpeningStampOutsideBound, // #4475
                LibOfferMatch.MatchError.LendingLimitReached, // PRC-663
                LibOfferMatch.MatchError.LoanAssetPaused,
                LibOfferMatch.MatchError.AssetsNotAsAgreed,
                LibOfferMatch.MatchError.PayeeHasNoVault // VLT-034
            ];
            result.errorCode = byRefusal[uint8(r)];
        }
    }
}
