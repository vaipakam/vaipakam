// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {RateLinkFacet} from "./RateLinkFacet.sol";
import {MarketLedgerFacet} from "./MarketLedgerFacet.sol";
import {OfferPriceGuardFacet} from "./OfferPriceGuardFacet.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibPriceGuard} from "../libraries/LibPriceGuard.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibCloseoutFreeze} from "../libraries/LibCloseoutFreeze.sol";
import {LibPriorityRouting} from "../libraries/LibPriorityRouting.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable, LibPausable} from "../libraries/LibPausable.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibVPFIDiscount} from "../libraries/LibVPFIDiscount.sol";
import {LibServiceCapacity} from "../libraries/LibServiceCapacity.sol";
import {LibLifecycle} from "../libraries/LibLifecycle.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibAdvance} from "../libraries/LibAdvance.sol";
import {LibIntentTerms} from "../libraries/LibIntentTerms.sol";
import {LibLendingBalance} from "../libraries/LibLendingBalance.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

/**
 * @title LenderIntentFacet
 * @author Vaipakam Developer Team
 * @notice #393 v1 — the LenderIntentVault standing-terms surface. A lender
 *         registers a set-and-forget lending INTENT for an ERC-20 asset-pair
 *         (bounds: max exposure, min APR, max init-LTV, max term, min slice);
 *         a permissioned solver later materializes concrete offers within those
 *         bounds via `OfferMatchIntentFacet.matchIntent` (v1-b), consuming the
 *         lender's EXISTING per-user vault balance. The lender-of-record stays
 *         the depositing user (`loan.lender` = the intent owner), so the vault
 *         is never the on-chain lender and every downstream claim / VPFI / KYC /
 *         sanctions path is the existing, audited one — unchanged. See
 *         docs/DesignsAndPlans/LenderIntentVaultV1Design.md §1 + §3.1.
 *
 * @dev    Surface: set/cancel the intent terms, and return money that comes
 *         back to the owner's lending balance (the roll of a repaid loan and
 *         the re-commit of held payments). Since #3811 a slot holds terms
 *         only: the money every slot of an owner on a lending asset lends
 *         from is one lending balance (`LibVaipakam.Storage.lendingBalance`),
 *         a lien in the owner's own vault, added and withdrawn on
 *         {LendingBalanceFacet}. A fill draws the balance, never more than
 *         the slot's own unused exposure. Liened money is never free
 *         balance, so no other vault-withdraw door can reach it, and repaid
 *         proceeds (which return as free balance + a Position-NFT claim) can
 *         never be double-spent through the balance's exit. The
 *         lender-of-record stays the depositing user (`loan.lender` = the
 *         intent owner). ERC-20-on-ERC-20 only. One intent per (owner,
 *         lendingAsset, collateralAsset, slot): up to `MAX_INTENT_SLOTS`
 *         intents per pair (#3626), and at most 16 active slots per lending
 *         asset across pairs, closing on at most 4 distinct days (#3811,
 *         both governed).
 *
 *         The reads (an intent, its live principal, its priority
 *         snapshot, and the three paginated feeds) live on
 *         {LenderIntentViewFacet}, split off along the read / write seam
 *         (EIP-170). This facet keeps every mutator and the kill-switch and
 *         fill-floor configuration with their getters.
 */
contract LenderIntentFacet is
    DiamondReentrancyGuard,
    DiamondPausable,
    DiamondAccessControl
{
    /// @notice A lender registered / updated a standing intent for an asset-pair.
    event LenderIntentSet(
        address indexed owner,
        address indexed lendingAsset,
        address indexed collateralAsset,
        uint8 slot,
        uint256 maxExposure,
        uint256 minRateBps,
        uint16 maxInitLtvBps,
        uint32 maxDurationDays,
        uint256 minFillAmount,
        bool requiresKeeperAuth,
        uint64 lendUntil,
        bool acceptsProRata
    );

    /// @notice #3635 A / #3713 — companion to {LenderIntentSet}, emitted by
    ///         the same write: the slot's market link on its rate floor and
    ///         the warnings the floor carries (bit 1 far above the term
    ///         average for `maxDurationDays`, bit 2 far below). The warnings
    ///         are derived by the contract, never a caller input. A separate
    ///         event so {LenderIntentSet}'s emit stays within the stack.
    /// @custom:event-category state-change/offer-mutation
    event LenderIntentRateTermsSet(
        address indexed owner,
        address indexed lendingAsset,
        address indexed collateralAsset,
        uint8 slot,
        uint8 linkKind,
        int16 linkMarginBps,
        uint8 warnings
    );

    /// @notice A lender tore down a standing intent for an asset-pair.
    event LenderIntentCancelled(
        address indexed owner,
        address indexed lendingAsset,
        address indexed collateralAsset,
        uint8 slot
    );

    /// @notice #3934 (K3) — a slot's "lend again what comes back" was set by
    ///         its owner. `enabled` is the owner's choice. The value in effect
    ///         is derived, never stored on its own: the owner's setting where
    ///         one was made, else on exactly when the slot has no end date
    ///         (`lendUntil` 0, carried by `LenderIntentSet`), so a change of
    ///         end date moves the default without an event of this kind. A
    ///         cancel clears the choice, and `LenderIntentCancelled` records
    ///         that return to the default.
    /// @custom:event-category state-change/consent
    event RelendReturnsSet(
        address indexed owner,
        address indexed lendingAsset,
        address indexed collateralAsset,
        uint8 slot,
        bool enabled
    );

    /// @notice The LenderIntentVault fill-path master kill-switch toggled.
    event LenderIntentEnabledSet(bool enabled);

    /// @notice #3629 — held payments of an OPEN intent loan were re-committed
    ///         behind the owner's standing intent ({recommitHeldToIntent}).
    /// @param owner           The intent owner (and lender-position holder).
    /// @param roller          Who ran the step (the owner or its keeper).
    /// @param loanId          The open loan; it keeps running.
    /// @param collateralAsset The intent's collateral asset (the lending asset is the loan's principal asset).
    /// @param slot            The intent's slot on the pair.
    /// @param amount          What was re-committed.
    /// @param newBalance      The owner's lending balance in the asset afterwards (#3811).
    /// @custom:event-category state-change/loan-mutation
    event HeldRecommittedToIntent(
        address indexed owner,
        address indexed roller,
        uint256 indexed loanId,
        address collateralAsset,
        uint8 slot,
        uint256 amount,
        uint256 newBalance
    );

    /// @notice A repaid intent loan was AUTO-ROLLED (#393 v1-d.2): its proceeds
    ///         (principal + interest) were re-liened into the owner's lending
    ///         balance in the asset (#3811) instead of paid to a wallet.
    ///         `roller` is the caller (the owner or an authorized keeper);
    ///         `newBalance` is the lending balance after the roll.
    event IntentLoanRolled(
        address indexed owner,
        address indexed roller,
        uint256 indexed loanId,
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint256 rolledAmount,
        uint256 newBalance
    );

    /// @notice A loan reached the terminal Settled state. Mirrors the canonical
    ///         `ClaimFacet.LoanSettled` (same signature ⇒ same topic) so an
    ///         auto-roll-driven settle is indexed identically to a claim-driven
    ///         one (#393 v1-d.2, Codex #623 P3).
    event LoanSettled(uint256 indexed loanId);

    /// @notice A required address argument was the zero address.
    error LenderIntentZeroAddress();
    /// @notice `lendingAsset == collateralAsset` — a self-collateralized intent
    ///         the fill path's `createOffer` would reject (`SelfCollateralizedOffer`).
    error LenderIntentSelfCollateralized();
    /// @notice `maxExposure`, `minRateBps`, `maxInitLtvBps`, `minFillAmount` or
    ///         `lendUntil` was outside its valid range (see `setLenderIntent`).
    error LenderIntentInvalidBounds();
    /// @notice No active intent exists for the (owner, asset-pair, slot) to cancel.
    error LenderIntentNotActive();
    /// @notice #3934 (K3) — a caller other than the slot owner ran the roll or
    ///         the re-commit for a slot that does not lend again what comes
    ///         back (or whose owner's account is locked or retired).
    error RelendReturnsOff(address owner, address lendingAsset, address collateralAsset, uint8 slot);
    /// @notice #3626 — `slot` is at or above `LibVaipakam.MAX_INTENT_SLOTS`.
    error LenderIntentSlotOutOfRange(uint8 slot);
    /// @notice A diamond-internal-only entry was called externally.
    error OnlyDiamondInternal();
    /// @notice `rollIntentLoan` refuses a loan whose lending asset is VPFI
    ///         (#2860). A VPFI repayment's proceeds are reserved against the
    ///         lender's VPFI withdraw path until the position holder claims
    ///         them (`lenderProceedsEncumbered`), and the roll cannot release
    ///         that reservation, so such a loan settles through the normal
    ///         claim. VPFI is otherwise an ordinary lending asset for an
    ///         intent: it may be registered, funded, filled and withdrawn.
    error LenderIntentVpfiRollUnsupported();
    /// @notice `rollIntentLoan` was called on a loan that didn't originate from
    ///         an intent, or isn't in the clean fully-Repaid state auto-roll
    ///         requires (defaulted / liquidated / fallback loans must use the
    ///         normal claim path — their proceeds may be collateral-denominated
    ///         or partial).
    error LenderIntentLoanNotRollable();
    /// @notice The lender position was SOLD: the current position-NFT holder is
    ///         no longer the originating intent owner, so the repaid proceeds
    ///         are owed to the buyer (who claims them normally) and must NOT be
    ///         redirected into the original owner's lending balance.
    error LenderIntentPositionTransferred();
    /// @notice The loan's lender claim is missing, already consumed, or not the
    ///         intent's plain ERC-20 lending asset — nothing to roll.
    error LenderIntentNothingToRoll();
    /// @notice #3618 — `rollIntentLoan` refuses a loan whose intent's
    ///         lend-until time leaves no room for another loan (less than one
    ///         day left). The proceeds stay on the normal lender-claim route,
    ///         so they return to the lender's vault instead of sitting behind
    ///         an intent that can no longer lend them.
    error LenderIntentEnded();
    /// @notice #2760 — the intent's smallest fill is worth less than the
    ///         governance floor. `value` is `minFillAmount` valued in the active
    ///         numeraire (1e18, rounded down); `minimum` is the floor.
    error LenderIntentFillBelowMinimum(uint256 value, uint256 minimum);

    /// @notice #2760 — governance set the floor on a standing intent's smallest
    ///         fill (1e18 numeraire). `minimum` is the effective floor after the
    ///         write; a write of zero restores the default.
    event MinIntentFillNumeraireSet(uint256 minimum);

    /// @notice #3811 — the effective limits on a lender's active slots per
    ///         lending asset after a change.
    event LendingSlotLimitsSet(uint256 maxSlots, uint256 maxClosingDays);

    /// @notice Register or overwrite one of the caller's standing lending intents
    ///         for an ERC-20 asset-pair (#3626: one per slot, up to
    ///         `MAX_INTENT_SLOTS`, each fully independent).
    /// @dev    Tier-1 sanctions-gated (the intent is a new lending commitment).
    ///         Re-calling with the same pair and slot overwrites the bounds in place
    ///         (live `matchIntent` reads always see the latest terms, so there
    ///         is no stale-terms window to invalidate — no nonce needed). The
    ///         bounds are a HARD band a solver's concrete terms must satisfy;
    ///         the protocol HF/LTV init gate still applies on top at fill.
    /// @param lendingAsset       The ERC-20 the lender supplies.
    /// @param collateralAsset    The ERC-20 collateral the lender will accept.
    /// @param slot               #3626 — which of the caller's intents on the pair
    ///                           (0 … MAX_INTENT_SLOTS − 1). Each slot has its own
    ///                           cap and terms; every slot of the owner on the
    ///                           lending asset lends from one lending balance
    ///                           (#3811), and the first fill is served.
    /// @param maxExposure        Hard cap on aggregate LIVE principal from this
    ///                           intent (> 0).
    /// @param minRateBps         APR floor in basis points; a fill below reverts.
    /// @param maxInitLtvBps      The lender's own init-LTV ceiling in BPS
    ///                           (1..=BPS_DENOMINATOR); the protocol gate is the
    ///                           min of this and the per-asset/tier cap.
    /// @param maxDurationDays    Longest loan term the lender accepts (> 0).
    /// @param minFillAmount      Smallest slice a solver may fill (> 0,
    ///                           <= maxExposure).
    /// @param requiresKeeperAuth When true, only a solver the lender has
    ///                           authorized (v1-c keeper bit) may fill; when
    ///                           false the intent is openly fillable.
    /// @param lendUntil          #3618 — the lend-until time (unix seconds), or
    ///                           0 for none. No loan is agreed whose maturity at
    ///                           origination falls after it, and a repaid loan is
    ///                           rolled back only while a day-long loan still
    ///                           fits. It bounds AGREED maturity only: late
    ///                           repayment in grace, a default and a protocol
    ///                           pause can end a loan after it. Non-zero must be
    ///                           at least one day ahead. Changing it is a re-set
    ///                           of the terms, so the terms-age wait applies.
    /// @param acceptsProRata     #3619 — when true the intent also fills
    ///                           pro-rata requests (interest for the time held
    ///                           only), including ones allowing partial
    ///                           repayment; a partial repayment is paid to the
    ///                           lender position's holder and leaves the intent.
    ///                           When false (the default for every protocol-run
    ///                           intent) it fills full-term, full-repay requests
    ///                           only.
    /// @param riskAndTermsConsent Must be `true`. Mirrors the mandatory
    ///                           `creatorRiskAndTermsConsent` every offer-create
    ///                           path records: a standing intent is a lending
    ///                           commitment, so the lender consents to the
    ///                           risk/terms framework here, once, at registration
    ///                           (the loans it later materializes inherit it).
    /// @param rate       #3635 A / #3713 — the market link on the slot's rate
    ///                   floor (the effective floor is the higher of
    ///                   `minRateBps` and the linked rate) and the
    ///                   acknowledgement of a floor outside the warning band
    ///                   around the term average for `maxDurationDays`. A
    ///                   re-set that keeps the floor asks for no new flag.
    /// @param validUntil The caller's MANDATORY transaction deadline (#3412):
    ///                   a standing intent is a standing offer, so setting or
    ///                   re-pricing one is price-exposed and a transaction that
    ///                   lands after this reverts. A contract registering an
    ///                   intent inside its own transaction (the backstop vault,
    ///                   the aggregator adapter) has no queue to wait in and
    ///                   passes the current block's timestamp.
    function setLenderIntent(
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint256 maxExposure,
        uint256 minRateBps,
        uint16 maxInitLtvBps,
        uint32 maxDurationDays,
        uint256 minFillAmount,
        bool requiresKeeperAuth,
        uint64 lendUntil,
        bool acceptsProRata,
        bool riskAndTermsConsent,
        LibVaipakam.IntentRateTerms calldata rate,
        uint64 validUntil
    ) external nonReentrant whenNotPaused {
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.assertMayOpenScreen(msg.sender);
        LibProtectedAccount.requireCanOpen(msg.sender);
        LibTerms.requireMayOpen(msg.sender); // #3734 / #3864

        // Mandatory risk/terms consent — same gate as every offer-create path
        // (`RiskAndTermsConsentRequired`), captured once for the standing intent.
        if (!riskAndTermsConsent) revert IVaipakamErrors.RiskAndTermsConsentRequired();

        if (lendingAsset == address(0) || collateralAsset == address(0)) {
            revert LenderIntentZeroAddress();
        }
        // A self-collateralized pair is unfillable: the fill path's `createOffer`
        // rejects `lendingAsset == collateralAsset` (`SelfCollateralizedOffer`),
        // so an intent advertised as active could never produce a loan.
        if (lendingAsset == collateralAsset) {
            revert LenderIntentSelfCollateralized();
        }
        // #3667 part A: a position token is never a slot's asset, the same
        // refusal every offer meets.
        LibPositionNFT.requireNotPositionToken(lendingAsset);
        LibPositionNFT.requireNotPositionToken(collateralAsset);
        if (slot >= LibVaipakam.MAX_INTENT_SLOTS) revert LenderIntentSlotOutOfRange(slot);
        // #393 v1-c — `requiresKeeperAuth` is now honoured: a true intent is
        // fillable only by the lender or a solver they've authorized for
        // `KEEPER_ACTION_SIGNED_FILL` (gate enforced in `matchIntent`). No longer
        // rejected here.
        // Bounds sanity: exposure + slice positive, slice within exposure, an
        // LTV ceiling in (0, 100%], a positive term, and a rate floor at or
        // below the protocol interest ceiling so a materialized offer can
        // actually clear `createOffer` (which rejects rates > MAX_INTEREST_BPS).
        // `minRateBps == 0` is permitted (a 0% floor = "any rate"). A
        // lend-until time is none, or leaves a one-day loan once the new terms
        // may be filled (#3618, `LibIntentTerms.validLendUntil`).
        if (
            maxExposure == 0
                || minFillAmount == 0
                || minFillAmount > maxExposure
                || minRateBps > LibVaipakam.MAX_INTEREST_BPS
                || maxInitLtvBps == 0
                || maxInitLtvBps > LibVaipakam.BASIS_POINTS
                || maxDurationDays == 0
                || !LibIntentTerms.validLendUntil(lendUntil)
        ) {
            revert LenderIntentInvalidBounds();
        }
        _assertIntentAdmissible(lendingAsset, collateralAsset, minFillAmount);
        // #3811 — at most 16 active slots per lending asset across pairs, and
        // at most 4 distinct closing days among them (both governed).
        LibLendingBalance.requireRoomForSlot(
            msg.sender, lendingAsset, LibVaipakam.intentKeyHash(msg.sender, lendingAsset, collateralAsset, slot), lendUntil
        );

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint8 warnings = _admitIntentRate(
            s.lenderIntent[msg.sender][lendingAsset][collateralAsset][slot],
            lendingAsset,
            minRateBps,
            maxDurationDays,
            rate
        );
        s.lenderIntent[msg.sender][lendingAsset][collateralAsset][slot] = LibVaipakam
            .LenderIntent({
            active: true,
            maxExposure: maxExposure,
            minRateBps: minRateBps,
            maxInitLtvBps: maxInitLtvBps,
            maxDurationDays: maxDurationDays,
            minFillAmount: minFillAmount,
            requiresKeeperAuth: requiresKeeperAuth,
            // #3443 — a fill waits until these terms have stood the minimum age.
            termsSetAt: uint64(block.timestamp),
            lendUntil: lendUntil,
            acceptsProRata: acceptsProRata,
            linkKind: rate.linkKind,
            linkMarginBps: rate.linkMarginBps
        });

        // #3811 — the owner's slot lists, the balance's floor and the keeper
        // feed of funded balances, then the slot's room on the ledger.
        LibLendingBalance.syncSlot(msg.sender, lendingAsset, collateralAsset, slot);
        _syncSlot(msg.sender, lendingAsset, collateralAsset, slot);
        // #2550 — every (re)write of the intent resets its priority-routing opt-in,
        // so a replacement intent never inherits the old one and never spends the
        // owner's paid credits without a fresh opt-in ({setLenderIntentPriority}).
        LibPriorityRouting.writeFlag(s, msg.sender, lendingAsset, collateralAsset, slot, false);
        // Instant market (#3656) — the slot's instant-market consents were given
        // for its previous terms; new terms need them given again.
        delete s.instantSlot[msg.sender][lendingAsset][collateralAsset][slot];
        // #3760 — so was its consent to advance on loans.
        delete s.advanceSlot[msg.sender][lendingAsset][collateralAsset][slot];
        // #3667 Part B — and its consent to buy existing loans.
        delete s.buyingSlot[msg.sender][lendingAsset][collateralAsset][slot];
        delete s.swapInSlot[msg.sender][lendingAsset][collateralAsset][slot];

        emit LenderIntentSet(
            msg.sender,
            lendingAsset,
            collateralAsset,
            slot,
            maxExposure,
            minRateBps,
            maxInitLtvBps,
            maxDurationDays,
            minFillAmount,
            requiresKeeperAuth,
            lendUntil,
            acceptsProRata
        );
        emit LenderIntentRateTermsSet(
            msg.sender, lendingAsset, collateralAsset, slot, rate.linkKind, rate.linkMarginBps, warnings
        );
    }

    /// @dev #3635 A / #3713 — the slot's rate terms through their one host
    ///      (`RateLinkFacet`): the link is admitted, then the band is checked
    ///      on the floor for the longest term the slot lends at. A re-set of
    ///      a live slot that keeps its floor asks for no new flag. Returns
    ///      the warnings mask.
    function _admitIntentRate(
        LibVaipakam.LenderIntent storage current,
        address lendingAsset,
        uint256 minRateBps,
        uint32 maxDurationDays,
        LibVaipakam.IntentRateTerms calldata rate
    ) private view returns (uint8) {
        RateLinkFacet(address(this)).requireLinkAdmissible(lendingAsset, rate.linkKind, rate.linkMarginBps);
        bool floorKept = current.active && current.minRateBps == minRateBps;
        return RateLinkFacet(address(this)).checkRateWrite(
            lendingAsset, maxDurationDays, minRateBps, rate.rateFarFromAverageAcknowledged || floorKept
        );
    }

    /// @notice Tear down the caller's standing intent for an asset-pair. No new
    ///         fills can materialize against it; loans already open from prior
    ///         fills are unaffected (they settle through the normal path) and
    ///         their live-principal is released at their own terminal close.
    /// @dev    Tier-2-style close-out: NOT sanctions-gated on the canceller, so a
    ///         flagged lender can always WIND DOWN their standing exposure.
    function cancelLenderIntent(address lendingAsset, address collateralAsset, uint8 slot)
        external
        nonReentrant
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.LenderIntent storage intent =
            s.lenderIntent[msg.sender][lendingAsset][collateralAsset][slot];
        if (!intent.active) revert LenderIntentNotActive();
        intent.active = false;
        // #3811 — now inactive: off the owner's slot lists and out of the
        // floor; the money stays in the lending balance for the other slots.
        LibLendingBalance.syncSlot(msg.sender, lendingAsset, collateralAsset, slot);
        _syncSlot(msg.sender, lendingAsset, collateralAsset, slot);
        // #2550 — a cancelled intent carries no priority opt-in.
        LibPriorityRouting.writeFlag(s, msg.sender, lendingAsset, collateralAsset, slot, false);
        // #3760 — a cancelled slot advances nothing.
        delete s.advanceSlot[msg.sender][lendingAsset][collateralAsset][slot];
        // #3934 (K3) — a new intent in the slot starts from the default.
        delete s.relendReturns[msg.sender][lendingAsset][collateralAsset][slot];
        // #3667 Part B — and buys nothing.
        delete s.buyingSlot[msg.sender][lendingAsset][collateralAsset][slot];
        delete s.swapInSlot[msg.sender][lendingAsset][collateralAsset][slot];
        // A new intent in the slot starts with the calm-price check on.
        if (s.intentCalmCheckOff[msg.sender][lendingAsset][collateralAsset][slot]) {
            delete s.intentCalmCheckOff[msg.sender][lendingAsset][collateralAsset][slot];
            emit OfferPriceGuardFacet.IntentCalmCheckSet(msg.sender, lendingAsset, collateralAsset, slot, true);
        }
        emit LenderIntentCancelled(msg.sender, lendingAsset, collateralAsset, slot);
    }

    /// @notice #3934 (K3) — set the caller's live slot's "lend again what comes
    ///         back": on, anyone may run the roll ({rollIntentLoan}) and the
    ///         re-commit ({recommitHeldToIntent}) for the slot's loans; off,
    ///         only the owner may, and what comes back stays free in the
    ///         owner's lending balance. Unset, a slot with no end date lends
    ///         again and one with an end date does not
    ///         ({LibIntentTerms.relendOn}). Kept across {setLenderIntent};
    ///         cleared by {cancelLenderIntent}.
    function setRelendReturns(address lendingAsset, address collateralAsset, uint8 slot, bool enabled)
        external
        nonReentrant
        whenNotPaused
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!s.lenderIntent[msg.sender][lendingAsset][collateralAsset][slot].active) revert LenderIntentNotActive();
        s.relendReturns[msg.sender][lendingAsset][collateralAsset][slot] =
            enabled ? LibIntentTerms.RELEND_ON : LibIntentTerms.RELEND_OFF;
        emit RelendReturnsSet(msg.sender, lendingAsset, collateralAsset, slot, enabled);
    }

    /// @notice #2550 — opt the caller's LIVE intent for the pair into (or out of)
    ///         priority routing. While opted in, a fill that the solver's service
    ///         capacity would refuse spends one of the caller's priority-routing
    ///         perk credits instead; a fill the solver can afford is charged to it
    ///         as usual and spends no credit. The opt-in belongs to THIS intent: any
    ///         later {setLenderIntent} for the pair resets it, and cancellation
    ///         clears it.
    /// @dev    Opting in is Tier-1 sanctions-gated (it authorizes future spends of
    ///         the caller's paid credits); opting OUT is always allowed, so a
    ///         flagged owner can withdraw consent. Opting in is also refused
    ///         while the protocol is paused, like every other consent-creating
    ///         entry point (`setLenderIntent` is `whenNotPaused`); opting OUT
    ///         stays open during a pause, since revoking consent is containment
    ///         (Codex #2563 r3). A protocol-run owner — an
    ///         aggregator adapter or the backstop vault — is refused by name: those
    ///         are not perk buyers, and the flag could never be used.
    function setLenderIntentPriority(address lendingAsset, address collateralAsset, uint8 slot, bool enabled)
        external
        nonReentrant
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (enabled) {
            LibPausable.requireNotPaused();
            LibVaipakam._assertNotSanctioned(msg.sender);
            if (s.isAggregatorAdapter[msg.sender] || msg.sender == s.backstopVault) {
                revert IVaipakamErrors.LenderIntentPriorityProtocolOwner(msg.sender);
            }
            if (!s.lenderIntent[msg.sender][lendingAsset][collateralAsset][slot].active) revert LenderIntentNotActive();
        }
        LibPriorityRouting.writeFlag(s, msg.sender, lendingAsset, collateralAsset, slot, enabled);
    }

    /// @dev #2760 — the admission rule for a standing intent, applied when it is
    ///      set (the only write of its pair and of `minFillAmount`):
    ///      - BOTH legs must be priced by the one shared value rule. Every fill
    ///        is sized from the lender's loan-to-value ceiling, which needs both
    ///        prices, so an intent on an unpriced leg could never fill; it is
    ///        refused here, with the oracle's own reason, instead of sitting in
    ///        the keeper feed. The collateral leg is valued at one base unit
    ///        only to run the rule's refusals (no feed, stale, zero price,
    ///        unreadable decimals); its value is not used.
    ///      - The smallest fill must be worth at least
    ///        {LibVaipakam.cfgMinIntentFillNumeraire}, rounded down. The keeper
    ///        feed lists a lending balance only once it covers the smallest
    ///        fill of its owner's active slots on the asset (#3811), so this
    ///        floor is also the least money each listed balance locks: junk
    ///        slots carrying one unit can no longer enter it.
    ///      Valued at registration. A later price move does not evict an
    ///      admitted intent, and re-setting it re-applies the rule.
    function _assertIntentAdmissible(
        address lendingAsset,
        address collateralAsset,
        uint256 minFillAmount
    ) private view {
        LibPriceGuard.requireNotRatePricedLending(lendingAsset); // #3683
        NumeraireValueFacet values = NumeraireValueFacet(address(this));
        values.getNumeraireValue(collateralAsset, 1, false);
        uint256 value = values.getNumeraireValue(lendingAsset, minFillAmount, false);
        uint256 minimum = LibVaipakam.cfgMinIntentFillNumeraire();
        if (value < minimum) revert LenderIntentFillBelowMinimum(value, minimum);
    }

    /// @notice #2760 — set the floor on a standing intent's smallest fill, in
    ///         the active numeraire (1e18-scaled). Zero restores the default
    ///         ({LibVaipakam.MIN_INTENT_FILL_NUMERAIRE_DEFAULT}).
    /// @dev    ADMIN_ROLE-only (the Timelock after handover). A non-zero value
    ///         must lie in [{LibVaipakam.MIN_INTENT_FILL_NUMERAIRE_FLOOR},
    ///         {LibVaipakam.MIN_INTENT_FILL_NUMERAIRE_CEIL}]. Applies to intents
    ///         set from now on; admitted intents are not re-checked.
    function setMinIntentFillNumeraire(uint256 minimum)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (
            minimum != 0
                && (
                    minimum < LibVaipakam.MIN_INTENT_FILL_NUMERAIRE_FLOOR
                        || minimum > LibVaipakam.MIN_INTENT_FILL_NUMERAIRE_CEIL
                )
        ) {
            revert IVaipakamErrors.ParameterOutOfRange(
                // forge-lint: disable-next-line(unsafe-typecast)
                bytes32("minIntentFillNumeraire"),
                minimum,
                LibVaipakam.MIN_INTENT_FILL_NUMERAIRE_FLOOR,
                LibVaipakam.MIN_INTENT_FILL_NUMERAIRE_CEIL
            );
        }
        LibVaipakam.storageSlot().minIntentFillNumeraire = minimum;
        emit MinIntentFillNumeraireSet(LibVaipakam.cfgMinIntentFillNumeraire());
    }

    /// @notice #2760 — the effective floor on a standing intent's smallest fill
    ///         (1e18 numeraire): the governance value, or the default while
    ///         unset.
    function getMinIntentFillNumeraire() external view returns (uint256) {
        return LibVaipakam.cfgMinIntentFillNumeraire();
    }

    /// @notice #3811 — set the two governed limits on a lender's active slots
    ///         on one lending asset: at most `maxSlots` across all pairs
    ///         (8–32, default 16) and closing on at most `maxClosingDays`
    ///         distinct days (2–4, default 4; every day is paid for by each
    ///         repay, fill and liquidation of the lender's slot loans). 0
    ///         restores a default. A lowered limit binds the next setting of
    ///         a slot; slots already active stay as they are.
    function setLendingSlotLimits(uint8 maxSlots, uint8 maxClosingDays)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (
            maxSlots != 0
                && (maxSlots < LibLendingBalance.MIN_MAX_SLOTS_PER_ASSET
                    || maxSlots > LibLendingBalance.MAX_MAX_SLOTS_PER_ASSET)
        ) {
            revert IVaipakamErrors.ParameterOutOfRange(
                // forge-lint: disable-next-line(unsafe-typecast)
                bytes32("maxSlotsPerAsset"),
                maxSlots,
                LibLendingBalance.MIN_MAX_SLOTS_PER_ASSET,
                LibLendingBalance.MAX_MAX_SLOTS_PER_ASSET
            );
        }
        if (
            maxClosingDays != 0
                && (maxClosingDays < LibLendingBalance.MIN_MAX_CLOSING_DAYS
                    || maxClosingDays > LibLendingBalance.MAX_MAX_CLOSING_DAYS)
        ) {
            revert IVaipakamErrors.ParameterOutOfRange(
                // forge-lint: disable-next-line(unsafe-typecast)
                bytes32("maxClosingDays"),
                maxClosingDays,
                LibLendingBalance.MIN_MAX_CLOSING_DAYS,
                LibLendingBalance.MAX_MAX_CLOSING_DAYS
            );
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.cfgMaxSlotsPerAsset = maxSlots;
        s.cfgMaxClosingDays = maxClosingDays;
        emit LendingSlotLimitsSet(LibLendingBalance.maxSlotsPerAsset(), LibLendingBalance.maxClosingDays());
    }

    /// @notice #3811 — the effective limits of {setLendingSlotLimits}.
    function getLendingSlotLimits() external view returns (uint256 maxSlots, uint256 maxClosingDays) {
        return (LibLendingBalance.maxSlotsPerAsset(), LibLendingBalance.maxClosingDays());
    }

    /// @notice Master kill-switch for the standing-intent fill path
    ///         (`OfferMatchIntentFacet.matchIntent`). Default `false`: lenders can
    ///         register intents but no fill executes until governance flips
    ///         this on post-bake. Same ship-off / governance-on / break-glass-
    ///         off pattern as `partialFillEnabled` / `internalMatchEnabled`.
    /// @dev    ADMIN_ROLE-only (TimelockController post-handover). Lives on this
    ///         facet (not `ConfigFacet`) because `ConfigFacet` is at the EIP-170
    ///         ceiling; the kill-switch sits with its feature.
    function setLenderIntentEnabled(bool enabled)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.storageSlot().protocolCfg.lenderIntentEnabled = enabled;
        emit LenderIntentEnabledSet(enabled);
    }

    /// @notice Whether the standing-intent fill path is currently enabled
    ///         (the `setLenderIntentEnabled` kill-switch state).
    function isLenderIntentEnabled() external view returns (bool) {
        return LibVaipakam.cfgLenderIntentEnabled();
    }

    /// @notice #393 v1-b — release the slot's exposure for a loan it holds:
    ///         at lender-claim time, a lender-position sale, a consolidation or
    ///         a takeover out. Whatever of the loan's principal is still
    ///         outstanding leaves the slot's live principal (#3714: a loan that
    ///         has already left the active set has none left). Self-gated (diamond-internal cross-facet call
    ///         from ClaimFacet). Keyed off the per-loan ORIGINATING intent —
    ///         NOT the current `loan.lender` (a lender-position sale mutates it),
    ///         so a sold position still releases the original owner's counter,
    ///         and a non-intent loan (`owner == address(0)`) is a no-op. Idempotent:
    ///         `delete` makes a second call a no-op.
    /// @dev    Lives here (not in the inlined `onLoanStatusChanged` hook) because
    ///         that hook inlines into every loan-transition facet and RiskFacet
    ///         is at the EIP-170 ceiling. The live-principal and ledger move is
    ///         `MarketLedgerFacet.onSlotReleased`'s.
    function releaseIntentExposure(uint256 loanId) external {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.intentOrigin[loanId].owner == address(0)) return; // not an intent-originated loan
        // #3714 — whatever of the loan's principal is still outstanding leaves
        // the slot's live principal and the lent-from-slots figure, on the
        // ledger's host, before the origin that names the slot is deleted.
        _releaseFromSlot(loanId);
        delete s.intentOrigin[loanId];
        // #625 WI-2c — de-register from the roll-discovery set (the proceeds were
        // claimed/withdrawn through the normal path, not auto-rolled).
        LibVaipakam.removeIntentLoan(loanId);
    }

    /// @notice #393 v1-d.2 — AUTO-ROLL a fully-repaid standing-intent loan:
    ///         re-lien its proceeds (principal + interest) into the originating
    ///         owner's lending balance in the asset (#3811) for zero-gap
    ///         redeployment, instead of paying them to a wallet. The next fill
    ///         of any of the owner's slots on the asset then lends them with no
    ///         manual claim/refund round-trip.
    /// @dev    Callable by the originating intent OWNER always, and by ANYONE
    ///         while the origin slot lends again what comes back
    ///         ({setRelendReturns}, #3934 K3; no service-capacity charge, the
    ///         step being open). It runs once per repaid loan: the claim is
    ///         consumed. Hard guards:
    ///         - The loan must be cleanly **Repaid**. Defaulted / liquidated /
    ///           fallback loans use the normal claim (their proceeds may be
    ///           collateral-denominated or partial, not re-lendable principal).
    ///         - The intent must still be active and, if it carries a
    ///           lend-until time, leave room for another loan
    ///           (`LenderIntentEnded`, #3618).
    ///         - The current lender position-NFT holder must STILL be the
    ///           originating owner. If the position was SOLD, the buyer is owed
    ///           the proceeds (they claim normally); auto-roll must not redirect
    ///           them into the original owner's intent.
    ///         The lender claim is CONSUMED as the proceeds are re-liened,
    ///         preserving the two-bucket invariant (funds are either a claim or
    ///         lending balance, never both ⇒ no double-spend). VPFI can't appear
    ///         (blocked as an intent lending asset). The lender NFT is burned and
    ///         the loan settles exactly as a normal lender claim would
    ///         (coordinating with the borrower's claim).
    /// @param  loanId The repaid intent loan to roll.
    function rollIntentLoan(uint256 loanId) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // #3864 — the roll re-commits the proceeds as the owner's lending
        // balance, a commitment to a new position, so a closing network
        // refuses it (the owner claims normally instead). The closing part
        // only: the roll has never asked the Terms.
        LibTerms.requireNetworkOpen(s);
        LibVaipakam.IntentOrigin memory io = s.intentOrigin[loanId];
        if (io.owner == address(0)) revert LenderIntentLoanNotRollable();

        // Proceeds are re-committed as new lending money for the owner (Tier-1,
        // same posture as `LendingBalanceFacet.addLendingBalance`); the roller
        // acts on funds. Screen both.
        LibVaipakam.assertMayOpenScreen(io.owner);
        LibVaipakam.assertMayOpenScreen(msg.sender);

        LibVaipakam.Loan storage loan = s.loans[loanId];
        // Only a clean full repay rolls.
        if (loan.status != LibVaipakam.LoanStatus.Repaid) {
            revert LenderIntentLoanNotRollable();
        }
        // #623 Codex round-1 P1 — the re-lien targets `io.owner`'s vault, but
        // RepayFacet deposits the proceeds into `loan.lender`'s vault. A loan
        // sale (`sellLoanViaBuyOffer`) migrates `loan.lender` to a buyer WITHOUT
        // clearing `intentOrigin`, and the buyer could transfer the position NFT
        // back to `io.owner` — passing the `ownerOf` guard below while the
        // proceeds sit in the buyer's vault. Require `loan.lender == io.owner`
        // too, so the vault we re-lien from is the one that actually holds the
        // proceeds. (Both guards: `loan.lender` = where the funds are;
        // `ownerOf` = who's entitled to the claim.)
        if (loan.lender != io.owner) revert LenderIntentPositionTransferred();
        // Lender-position-sale guard — roll only if the original owner STILL
        // holds the position NFT (else the buyer is owed the proceeds).
        if (LibPositionNFT.ownerOf(loan.lenderTokenId) != io.owner) {
            revert LenderIntentPositionTransferred();
        }
        // #1209 — a position sold and bought back carries seller claims on this
        // claim row; the normal claim splits it with them first. The roll
        // would compound their interest into the owner's intent, so refuse.
        if (s.sellerInterestClaims[loanId].length != 0) revert LenderIntentLoanNotRollable();
        // #2860 — a VPFI loan's repayment proceeds are RESERVED by RepayFacet
        // (`lenderProceedsEncumbered`) until the position holder claims them;
        // this roll can't release that reservation, and consuming the claim
        // would block the normal claim from releasing it either → vault stuck
        // over-encumbered. Refuse — a VPFI loan settles via the normal claim.
        if (io.lendingAsset == s.vpfiToken) {
            revert LenderIntentVpfiRollUnsupported();
        }
        // #623 Codex round-3 P1 — reject directly on the PER-LOAN lender-proceeds
        // reservation, not just the aggregate free balance. If the asset was VPFI
        // at repay (even if `vpfiToken` has since rotated away, so the live-token
        // check above misses it) AND the owner happens to hold ≥ rolledAmount of
        // OTHER free balance in the same token, the free-balance assert below
        // would pass while THIS loan's reservation stays live — and consuming the
        // claim + burning the NFT here would leave the normal claim unable to
        // ever call `releaseLenderProceeds`, stranding the reservation. Reject to
        // the normal claim path, which releases it.
        if (s.lenderProceedsEncumbered[loanId] != 0) {
            revert LenderIntentLoanNotRollable();
        }
        // #623 Codex round-3 P2 — honour a CANCELLED intent. If the lender wound
        // the intent down (`cancelLenderIntent`) while this loan was outstanding,
        // a globally-authorized keeper must not re-lien the proceeds behind the
        // now inactive intent — that contradicts cancel's promise that open
        // loans settle via the normal path. Reject to the normal claim instead.
        LibVaipakam.LenderIntent storage intent =
            s.lenderIntent[io.owner][io.lendingAsset][io.collateralAsset][io.slot];
        if (!intent.active) revert LenderIntentLoanNotRollable();
        // #3618 — honour the intent's lend-until time: once no further loan
        // could be agreed inside it, the roll is refused and the proceeds take
        // the normal claim back to the lender's vault.
        if (!LibIntentTerms.windowOpen(intent)) revert LenderIntentEnded();
        // #623 Codex round-3 P2 — honour per-asset pauses (block-new / allow-exit),
        // mirroring the balance's add. The roll is a NEW standing-capital
        // commitment, so a paused leg must route the lender to the normal claim
        // exit rather than re-lien into the paused pair.
        LibFacet.requireAssetNotPaused(io.lendingAsset);
        LibFacet.requireAssetNotPaused(io.collateralAsset);
        // #3934 (K3) — the owner, or anyone while the slot lends again what
        // comes back ({_requireRelendRunner}).
        _requireRelendRunner(s, io);
        // #1219 review — an aggregator ADAPTER rolling its own intent acts as the
        // owner; its keeper's action is charged to the operator bound to the
        // adapter (rule 2; rule 4 when unbound).
        if (s.isAggregatorAdapter[msg.sender]) LibServiceCapacity.chargeKeeper();

        // #3669 — a lender leg the token refused at settlement waits, liened,
        // in the payer's vault, and the claim pays nothing until it reaches the
        // lender side's vault. Move it first, as the claim does; while the token
        // still refuses, this reverts and the loan stays rollable later. No-op
        // when nothing is parked.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(SettlementLegFacet.releaseParkedLeg.selector, loanId),
            IVaipakamErrors.InvalidLoanStatus.selector
        );

        // The lender claim (principal + interest) must be present, unconsumed,
        // and the intent's plain ERC-20 lending asset.
        LibVaipakam.ClaimInfo storage claim = s.lenderClaims[loanId];
        if (
            claim.claimed ||
            claim.amount == 0 ||
            claim.assetType != LibVaipakam.AssetType.ERC20 ||
            claim.asset != io.lendingAsset
        ) {
            revert LenderIntentNothingToRoll();
        }
        // Compound: principal + interest, as the repayment recorded it, PLUS
        // everything held for the position while the loan was open (#3629: a
        // partial repayment, #3619, or a preclose top-up is held in the owner's
        // vault for the position, never paid to a wallet). The claim alone is
        // never the original fill: a partial repayment shrank `loan.principal`,
        // so the final repayment's claim carries only the remainder, and the
        // rest is the held part. `LibLenderSide.takeHeld` settles the held
        // records (reservation, parked interest, fail-closed marker) the same
        // way the mid-loan claim does; the free-balance check below confirms
        // the vault still holds both parts.
        // #3760 — never while an advance is open on the position; money
        // already set aside for a closed one moves to its slot owner inside
        // `takeHeld` before the holder's part is counted.
        LibAdvance.requireNoOpenAdvance(s, loanId);
        (uint256 heldAmount, ) = LibLenderSide.takeHeld(s, loanId, loan);
        uint256 rolledAmount = claim.amount + heldAmount;

        // #623 Codex round-2 P2 — assert the proceeds are STILL FREE in the
        // owner's vault before consuming the claim. They normally sit free (the
        // repay deposit), but could be encumbered by a VPFI lender-proceeds
        // RESERVATION (recorded per-loan at repay time if the asset was VPFI
        // then — even if `vpfiToken` has since rotated away, so the live-token
        // check above wouldn't catch it) OR already spent / encumbered via
        // another vault-backed path (e.g. a vault-backed signed offer) before an
        // authorized keeper rolls. If they're not free, reject to the normal
        // claim path rather than mint an UNBACKED lending balance (which could never
        // be matched or withdrawn) and strand the real proceeds.
        uint256 rawBal =
            LibVaipakam.trackedHolding(io.owner, io.lendingAsset, 0);
        if (
            LibEncumbrance.freeBalance(io.owner, io.lendingAsset, 0, rawBal)
                < rolledAmount
        ) {
            revert LenderIntentLoanNotRollable();
        }

        // Consume the claim BEFORE re-liening, so the proceeds can never be both
        // claimable (NFT) and re-liened (capital) — the two-bucket invariant.
        LibLenderSide.markFinalClaimed(s, loanId);

        // Re-lien the proceeds into the owner's lending balance (#3811). They
        // already sit FREE in the owner's vault (the repay deposit; non-VPFI ⇒
        // unencumbered), so the lien just encumbers them and grows the balance
        // every slot of the owner on the asset lends from, with no wallet
        // round-trip.
        LibEncumbrance.lienLendingBalance(io.owner, io.lendingAsset, rolledAmount);

        // The loan leaves its slot (the same release `releaseIntentExposure`
        // performs; a repaid loan has no outstanding principal left) and the
        // ledger takes in the slot's room and the grown balance; then clear
        // the origin.
        _releaseFromSlot(loanId);
        delete s.intentOrigin[loanId];
        // #625 WI-2c — de-register from the roll-discovery set (now rolled).
        LibVaipakam.removeIntentLoan(loanId);

        // Burn the lender position NFT (its claim is consumed) — mirrors the
        // lender-claim close.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                loan.lenderTokenId,
                loanId,
                LibVaipakam.LoanPositionStatus.LoanClosed
            ),
            IVaipakamErrors.NFTStatusUpdateFailed.selector
        );
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.retirePosition.selector, loan.lenderTokenId
            ),
            IVaipakamErrors.NFTBurnFailed.selector
        );

        emit IntentLoanRolled(
            io.owner,
            msg.sender,
            loanId,
            io.lendingAsset,
            io.collateralAsset,
            io.slot,
            rolledAmount,
            s.lendingBalance[io.owner][io.lendingAsset]
        );

        // Settle coordination — identical rule to the lender claim: settle once
        // the borrower has claimed (or has nothing to claim). Otherwise the loan
        // stays Repaid until the borrower runs their own claim.
        // #2795 — the shared per-lane rule (a pending surplus row keeps it open).
        if (!LibCloseoutFreeze.borrowerSideOpen(s, loanId)) {
            LibLifecycle.transitionFromAny(loan, LibVaipakam.LoanStatus.Settled);
            emit LoanSettled(loanId);
        }
    }

    /// @notice #3629 — re-commit what is held for an OPEN intent loan's lender
    ///         position (a partial repayment, a rental day, a periodic sale's
    ///         proceeds) behind the originating owner's standing intent, so it
    ///         can be lent again while the loan runs, the open-loan counterpart
    ///         of {rollIntentLoan}.
    /// @dev    Callable by the originating intent owner always, and by anyone
    ///         while the origin slot lends again what comes back (#3934 K3;
    ///         once per held payment: the held amount is taken). Guards mirror
    ///         the roll:
    ///         the loan is Active, the stored lender AND the position holder are
    ///         still the owner, the intent is active with its window open, no
    ///         seller claims ride the loan, VPFI is not the lending asset, and
    ///         neither asset is paused. The held funds already sit in the
    ///         owner's vault; {LibLenderSide.takeHeld} settles their records and
    ///         the lien re-commits them. The loan's live-principal exposure is
    ///         unchanged: it is released when the loan ends.
    /// @param  loanId The open intent loan whose held payments to re-commit.
    function recommitHeldToIntent(uint256 loanId) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // #3864 — re-committing held payments commits them to the owner's
        // future lending, so a closing network refuses it (the payments stay
        // held for the position holder's claim). The closing part only: the
        // re-commit has never asked the Terms.
        LibTerms.requireNetworkOpen(s);
        LibVaipakam.IntentOrigin memory io = s.intentOrigin[loanId];
        if (io.owner == address(0)) revert LenderIntentLoanNotRollable();
        LibVaipakam.assertMayOpenScreen(io.owner);
        LibVaipakam.assertMayOpenScreen(msg.sender);
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active) revert LenderIntentLoanNotRollable();
        if (loan.lender != io.owner || LibPositionNFT.ownerOf(loan.lenderTokenId) != io.owner) {
            revert LenderIntentPositionTransferred();
        }
        if (s.sellerInterestClaims[loanId].length != 0) revert LenderIntentLoanNotRollable();
        if (io.lendingAsset == s.vpfiToken) revert LenderIntentVpfiRollUnsupported();
        LibVaipakam.LenderIntent storage intent =
            s.lenderIntent[io.owner][io.lendingAsset][io.collateralAsset][io.slot];
        if (!intent.active) revert LenderIntentLoanNotRollable();
        if (!LibIntentTerms.windowOpen(intent)) revert LenderIntentEnded();
        LibFacet.requireAssetNotPaused(io.lendingAsset);
        LibFacet.requireAssetNotPaused(io.collateralAsset);
        _requireRelendRunner(s, io); // #3934 (K3), as the roll
        if (s.isAggregatorAdapter[msg.sender]) LibServiceCapacity.chargeKeeper();

        LibAdvance.requireNoOpenAdvance(s, loanId); // #3760
        (uint256 amount, address asset) = LibLenderSide.takeHeld(s, loanId, loan);
        if (amount == 0 || asset != io.lendingAsset) revert LenderIntentNothingToRoll();
        // The held funds must still be free in the owner's vault once their
        // reservation is released, else the lien would back nothing.
        if (
            LibEncumbrance.freeBalance(
                io.owner, asset, 0, LibVaipakam.trackedHolding(io.owner, asset, 0)
            ) < amount
        ) revert LenderIntentLoanNotRollable();
        LibEncumbrance.lienLendingBalance(io.owner, asset, amount); // #3811
        _syncSlot(io.owner, asset, io.collateralAsset, io.slot); // the ledger
        emit HeldRecommittedToIntent(
            io.owner,
            msg.sender,
            loanId,
            io.collateralAsset,
            io.slot,
            amount,
            s.lendingBalance[io.owner][asset]
        );
    }

    /// @dev Instant market §8 / #3714 / #3811 — reconcile the slot's room and
    ///      its owner's share of Available on their one host,
    ///      `MarketLedgerFacet`. Called by every writer here of a field they
    ///      read: {setLenderIntent} and {cancelLenderIntent} (the terms) and
    ///      {recommitHeldToIntent} (the lending balance). The live principal's
    ///      writers reach the host through {_releaseFromSlot} and
    ///      `LibIntentFill.recordSlotLoan`; the balance's own entries are on
    ///      `LendingBalanceFacet`.
    function _syncSlot(address owner, address lendingAsset, address collateralAsset, uint8 slot) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                MarketLedgerFacet.syncSlot.selector, owner, lendingAsset, collateralAsset, slot
            ),
            IVaipakamErrors.CrossFacetCallFailed.selector
        );
    }

    /// @dev The loan leaves the slot its origin names, on the ledger's host
    ///      (`MarketLedgerFacet.onSlotReleased`). The caller deletes the origin
    ///      afterwards.
    function _releaseFromSlot(uint256 loanId) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(MarketLedgerFacet.onSlotReleased.selector, loanId),
            IVaipakamErrors.CrossFacetCallFailed.selector
        );
    }

    /// @dev #3934 (K3) — who may run the roll and the re-commit for a slot's
    ///      loan: the Diamond itself, the owner's manager (the owner, or its
    ///      controller once a protected replacement retired it), or anyone
    ///      while the slot lends again what comes back and the owner's account
    ///      is neither locked nor retired. Nothing the caller passes changes
    ///      where the money goes: it is re-liened into the owner's lending
    ///      balance either way.
    function _requireRelendRunner(LibVaipakam.Storage storage s, LibVaipakam.IntentOrigin memory io) private view {
        if (msg.sender == address(this) || msg.sender == LibProtectedAccount.manager(io.owner)) return;
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(io.owner);
        if (c.locked || c.retired || !LibIntentTerms.relendOn(s, io.owner, io.lendingAsset, io.collateralAsset, io.slot)) {
            revert RelendReturnsOff(io.owner, io.lendingAsset, io.collateralAsset, io.slot);
        }
    }
}
