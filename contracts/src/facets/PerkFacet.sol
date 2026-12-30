// src/facets/PerkFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibOwnSpend} from "../libraries/LibOwnSpend.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibPriorityRouting} from "../libraries/LibPriorityRouting.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibVpfiRecycle} from "../libraries/LibVpfiRecycle.sol";
import {LibVPFIDiscount} from "../libraries/LibVPFIDiscount.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable, LibPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";

/**
 * @title  PerkFacet
 * @notice #1204 (E-2, plan §M6) — the SPEND-GATED perk channel: a user buys a
 *         consumable perk entitlement with VPFI from their own vault, and the
 *         spend credits the recycle bucket as genuine absorption.
 *
 * @dev    WHAT THIS FACET DELIBERATELY DOES NOT DO.
 *
 *         It sells entitlements; it does not decide what a perk MEANS. The
 *         design note's open decisions — which perks ship, and at what price
 *         — are the owner's, and this facet is built so that they stay
 *         CONFIGURATION rather than code:
 *
 *         (The listing-visibility boost is no longer among them: it was
 *         DECIDED against, and does not ship. A perk may change what its
 *         buyer gets, never what other participants see — see
 *         `VpfiUsagePerksAndReferralDesign.md`. Nothing here needs to know
 *         that, which is the point of selling entitlements rather than
 *         effects, but a header that still called it open would send the
 *         next implementer to build a perk the ratified design forbids.)
 *
 *          - a perk with no configured price cannot be bought at all, and zero
 *            is the deploy default, so the whole channel ships DARK and each
 *            perk is armed individually;
 *          - the entitlement is a plain per-user record (an expiry, or a
 *            credit count), so a consumer facet reads it when — and only
 *            when — that perk's own behaviour is decided and built.
 *
 *         That split is what lets the absorption channel land now without
 *         pre-empting a product decision. It also matches the plan's framing:
 *         §M6 counts perks complete when the spend "charges VPFI → credit(…)",
 *         which is this file; the per-perk EFFECT rides its own card.
 *
 *         ABSORPTION CLASS. Perk spend is fresh-from-user value that has never
 *         been counted on any chain, so it credits through
 *         {LibVpfiRecycle.credit} with the appended `SpendGatedPerk` source —
 *         NOT `creditCustodyRelocated`, which exists for value already
 *         Ā-counted elsewhere and deliberately skips the day feed.
 *
 *         ORDERING. Pull → rollup → credit, the sequence
 *         `LibNotificationFee.bill` and `LibFeeEntitlement.resolveAndCharge`
 *         both follow: the withdraw must land the tokens on the Diamond
 *         BEFORE `credit()`, whose backing check reverts otherwise, and the
 *         discount accumulator must be re-stamped at the POST-mutation
 *         balance or the payer keeps a stale tier (#973 / L26).
 *
 *         NO REFUNDS, deliberately. A purchase is a consumable fee-for-service
 *         — the legal shape the design note is built around. Refundability is
 *         what makes a deposit, and a deposit is the service-bond shape
 *         (#1219), which is a different instrument on a different card.
 */
contract PerkFacet is
    DiamondPausable,
    DiamondAccessControl,
    DiamondReentrancyGuard,
    IVaipakamErrors
{
    /// @notice Emitted once per purchase. The recycle credit itself is
    ///         observable on `VpfiRecycled` with the same `perkId` as its
    ///         reference; this event carries what that one cannot — who
    ///         bought, and what they now hold.
    event PerkPurchased(
        address indexed buyer,
        uint256 indexed perkId,
        uint256 units,
        uint256 vpfiSpent,
        uint64 entitledUntil,
        uint256 creditsAfter
    );

    /// @notice Emitted when governance arms, re-prices or disarms a perk.
    ///         `priceVpfi == 0` means the perk is not for sale.
    event PerkConfigured(
        uint256 indexed perkId,
        uint256 priceVpfi,
        uint32 durationSeconds
    );

    /// @notice Emitted when a consumer facet spends one counted unit.
    event PerkCreditConsumed(
        address indexed user,
        uint256 indexed perkId,
        uint256 creditsAfter
    );

    /// @notice The perk has no configured price, so it is not for sale.
    ///         Distinct from a priced perk the buyer cannot afford — this one
    ///         is a governance state, not a user state.
    error PerkNotForSale(uint256 perkId);

    /// @notice `units` was zero. A no-op purchase would emit a receipt for
    ///         nothing and credit nothing; refusing is clearer than silence.
    error PerkUnitsZero();

    /// @notice The caller holds no unspent counted units of this perk.
    error PerkNoCreditsHeld(address user, uint256 perkId);

    /// @notice The perk cost more than the buyer agreed to pay. Governance can
    ///         re-price between a purchase being signed and mined, so the
    ///         buyer states a ceiling and the charge is bound by it.
    error PerkPriceExceedsMax(uint256 spend, uint256 maxTotalVpfi);

    /// @notice The perk no longer grants what the buyer agreed to buy. Bound
    ///         EXACTLY, in both directions: a lengthened entitlement is still
    ///         not the one that was signed for, and refusing is honest where
    ///         silently substituting terms is not.
    error PerkTermsChanged(uint32 expected, uint32 actual);

    /// @notice The perk has sold at least one unit, so its mode is frozen.
    ///         Price may still change; duration may not. See `perkUnitsSold`.
    error PerkModeLocked(uint256 perkId);

    /// @notice Arms, re-prices, or disarms one perk.
    /// @param  perkId          Opaque identifier, agreed with the consumer.
    /// @param  priceVpfi       VPFI wei per unit. ZERO DISARMS the perk —
    ///                         existing entitlements are untouched, but no
    ///                         further units can be bought.
    /// @param  durationSeconds Seconds of entitlement one unit grants. Zero
    ///                         makes the perk a COUNTED consumable instead,
    ///                         redeemed through {consumePerkCredit}. FROZEN
    ///                         once the perk has sold a unit — see
    ///                         {PerkModeLocked}.
    /// @dev    NOT `whenNotPaused`, deliberately. Disarming a perk is a
    ///         containment action, and a pause is when you most need it: the
    ///         purchase path below IS paused, so no purchase can execute
    ///         while the pause holds. Gating this setter behind the pause
    ///         would take the disarm lever away at exactly the moment it is
    ///         wanted.
    ///
    ///         IT CAN ALSO ARM DURING A PAUSE, and an earlier revision of
    ///         this comment wrongly said it could not — that it "cannot arm
    ///         a channel that a pause has closed, only shut one that is
    ///         open" (Codex #2031 r13). A non-zero price written while
    ///         paused persists and is live the instant the pause lifts, so
    ///         such a write is a SCHEDULED ARMING and should be treated as
    ///         one. What the pause guarantees is that nothing can be BOUGHT
    ///         while it holds, not that nothing can be configured.
    function setPerkConfig(
        uint256 perkId,
        uint256 priceVpfi,
        uint32 durationSeconds
    ) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // #2550 — the priority-routing perk is COUNTED only (one credit = one
        // capacity-free fill). A timed configuration of it is refused HERE when it
        // would ARM the perk, before any unit can be sold, so no buyer can pay for
        // a timed unit the effect never reads, and no timed sale can lock the id's
        // mode into the wrong shape. DISARMING (price zero) is accepted at any
        // duration (Codex #2563 r2): a deployment that configured or sold id 1 as
        // a timed perk before #2550 has its mode frozen by {PerkModeLocked}, and
        // must still be able to take a stale price down. Such a timed id can never
        // be bought again either way — `LibPriorityRouting.deliverable` requires
        // the counted shape.
        if (perkId == LibPriorityRouting.PERK_ID && durationSeconds != 0 && priceVpfi != 0) {
            revert IVaipakamErrors.PerkPriorityMustBeCounted(durationSeconds);
        }
        // Codex #2563 r5 — a priced counted write of id 1 by THIS version is the
        // explicit arming of its effect; state inherited from before #2550 (a
        // price, or credits sold for no effect) never activates by itself.
        if (perkId == LibPriorityRouting.PERK_ID && priceVpfi != 0) {
            LibPriorityRouting.armOnPricedWrite(s, priceVpfi);
        }
        // The mode is frozen once anything has been sold. Entitlements are
        // per-user records that no setter can walk, so flipping a timed perk
        // to a counted one would strand every holder on a basis the perk no
        // longer reads — and flipping back would resurrect expiries that were
        // meant to be gone. Re-pricing and disarming stay available.
        if (
            s.perkUnitsSold[perkId] != 0
                && s.perkDurationSeconds[perkId] != durationSeconds
        ) {
            revert PerkModeLocked(perkId);
        }
        s.perkPriceVpfi[perkId] = priceVpfi;
        s.perkDurationSeconds[perkId] = durationSeconds;
        emit PerkConfigured(perkId, priceVpfi, durationSeconds);
    }

    /// @notice Buys `units` of `perkId`, paying from the caller's own vault.
    /// @param  perkId                  Perk to buy.
    /// @param  units                   How many units.
    /// @param  maxTotalVpfi            Ceiling on the TOTAL charge, in VPFI
    ///                                 wei. The buyer's own number, not a
    ///                                 quote read back from the chain.
    /// @param  expectedDurationSeconds The duration the buyer is buying, bound
    ///                                 exactly. Zero means "a counted perk".
    /// @dev    Sanctions-gated as a Tier-1 state-creating entry point: this
    ///         creates an entitlement and moves funds, which is exactly the
    ///         class `_assertNotSanctioned` covers.
    ///
    ///         BOTH TERMS ARE BOUND because governance can re-price and
    ///         re-shape a perk while a purchase sits in the mempool, and the
    ///         two failure modes differ: a price rise over-debits a buyer who
    ///         agreed to less, while a duration change hands them something
    ///         other than what they agreed to buy. Passing the terms in makes
    ///         the transaction self-describing — what the buyer signed is on
    ///         the wire, so neither substitution can pass silently.
    function purchasePerk(
        uint256 perkId,
        uint256 units,
        uint256 maxTotalVpfi,
        uint32 expectedDurationSeconds
    ) external nonReentrant whenNotPaused {
        LibVaipakam.assertMayOpenScreen(msg.sender);
        // Protected account mode: a wallet a replacement retired lost every
        // right over its account, spending its vault included.
        LibProtectedAccount.requireManager(msg.sender);
        if (units == 0) revert PerkUnitsZero();

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 price = s.perkPriceVpfi[perkId];
        if (price == 0) revert PerkNotForSale(perkId);
        // #2550 — never sell the priority-routing perk while it can deliver
        // nothing: one deliverability predicate (Solver capacity lit AND both
        // intent master gates on), read at the purchase itself, so a later curve
        // clear (a VPFI rotation, an admin) or a gate switched off can never leave
        // a stale price buyable.
        if (perkId == LibPriorityRouting.PERK_ID && !LibPriorityRouting.deliverable(s)) {
            revert IVaipakamErrors.PerkNotDeliverable(perkId);
        }

        uint32 dur = s.perkDurationSeconds[perkId];
        if (dur != expectedDurationSeconds) {
            revert PerkTermsChanged(expectedDurationSeconds, dur);
        }

        address vpfi = s.vpfiToken;
        if (vpfi == address(0)) revert PerkVpfiTokenNotSet();

        uint256 spend = price * units;
        if (spend > maxTotalVpfi) {
            revert PerkPriceExceedsMax(spend, maxTotalVpfi);
        }

        // 1. Pull the spend into Diamond custody. Reverts if the buyer has no
        //    vault or too little VPFI — the same failure surface the
        //    notification tariff presents, and for the same reason.
        //    #1566 closure 2 — snapshot first: the bucket credit in step 2
        //    is a delta-checked operation that verifies the balance rose.
        //    Spending VPFI lowers the buyer's hold tier; the withdraw
        //    refreshes their tier record at that moment (#1820).
        //    A purchase is the buyer's own spend of vault balance, not a fee:
        //    their own money only, and a protected account's Ready balance
        //    only (VLT-321). Booked before the VPFI leaves, because Ready is
        //    compared with what is free at that moment.
        LibOwnSpend.spend(msg.sender, vpfi, spend);
        uint256 balanceBefore = IERC20(vpfi).balanceOf(address(this));
        LibVaultOutflow.toDiamondERC20(msg.sender, vpfi, spend, 0, OutflowReason.RECYCLE);

        // 2. Credit the bucket now the tokens are on the Diamond, through the
        //    perk's own delta-checked operation.
        LibVpfiRecycle.creditSpendGatedPerk(perkId, spend, balanceBefore);
        s.perkSpendCumulative += spend;
        // Records the sale, which FREEZES this perk's mode from here on.
        s.perkUnitsSold[perkId] += units;

        // 4. Grant the entitlement. A timed perk EXTENDS from whichever is
        //    later — now, or the buyer's existing expiry — so buying early
        //    stacks rather than burning the unused remainder.
        uint64 until = s.perkEntitlementUntil[msg.sender][perkId];
        uint256 creditsAfter = s.perkCredits[msg.sender][perkId];
        if (dur == 0) {
            creditsAfter += units;
            s.perkCredits[msg.sender][perkId] = creditsAfter;
        } else {
            uint256 from = until > block.timestamp ? until : block.timestamp;
            uint256 end = from + uint256(dur) * units;
            // SATURATE rather than truncate. The arithmetic above is checked,
            // but the cast is not: a large enough `units` would wrap a far
            // future expiry into a near one and silently sell the buyer LESS
            // than they paid for. Saturating is the honest direction — a
            // uint64 second is past the year 500 billion, so the clamp is
            // unreachable in practice and exists so the failure mode is not
            // silent if it ever is reached.
            until = end > type(uint64).max ? type(uint64).max : uint64(end);
            s.perkEntitlementUntil[msg.sender][perkId] = until;
        }

        emit PerkPurchased(msg.sender, perkId, units, spend, until, creditsAfter);
    }

    /// @notice Spends one counted unit of `perkId` held by `user`.
    /// @dev    `address(this)`-gated: a perk is redeemed by the facet that
    ///         DELIVERS it, on the user's behalf, through a cross-facet call.
    ///         Leaving this open would let anyone burn another user's credits.
    function consumePerkCredit(address user, uint256 perkId) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 held = s.perkCredits[user][perkId];
        if (held == 0) revert PerkNoCreditsHeld(user, perkId);
        unchecked {
            held -= 1;
        }
        s.perkCredits[user][perkId] = held;
        emit PerkCreditConsumed(user, perkId, held);
    }

    /// @notice #2559 (Codex #2563 r6) — why perk 1 (priority routing) does or does
    ///         not sell RIGHT NOW, condition by condition, so an operator can tell
    ///         the required arming write from any other refusal without replaying
    ///         event history. `purchasable` is every PROTOCOL-WIDE condition
    ///         `purchasePerk` checks for perk 1 — not paused, a VPFI token set, a
    ///         price, and deliverability; the others are its parts (Codex #2563
    ///         r7/r8: a disarmed or paused perk is never reported as for sale).
    ///         Per-BUYER checks stay outside it by design: sanctions, the buyer's
    ///         vault balance, and the terms the buyer binds.
    /// @return purchasable        No protocol-wide condition would refuse a purchase now.
    /// @return notPaused          No manual pause or active auto-pause is in force.
    /// @return vpfiTokenSet       The VPFI token the purchase pays in is configured.
    /// @return priced             Perk 1 has a non-zero price (zero = disarmed, not for sale).
    /// @return armed              This version's first priced, counted write has
    ///                            armed the effect (`PriorityRoutingPerkArmed`).
    /// @return deliverable        Every condition but the price holds: a priced
    ///                            purchase would not be refused `PerkNotDeliverable`.
    /// @return counted            Perk 1 is configured counted (duration zero).
    /// @return solverCapacityLit  The Solver service-capacity curve is set.
    /// @return intentMatchingLive Both intent master gates are on.
    function getPriorityRoutingStatus()
        external
        view
        returns (
            bool purchasable,
            bool notPaused,
            bool vpfiTokenSet,
            bool priced,
            bool armed,
            bool deliverable,
            bool counted,
            bool solverCapacityLit,
            bool intentMatchingLive
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        priced = s.perkPriceVpfi[LibPriorityRouting.PERK_ID] != 0;
        armed = s.priorityRoutingPerkArmed;
        deliverable = LibPriorityRouting.deliverable(s);
        notPaused = !LibPausable.paused();
        vpfiTokenSet = s.vpfiToken != address(0);
        purchasable = notPaused && vpfiTokenSet && priced && deliverable;
        counted = s.perkDurationSeconds[LibPriorityRouting.PERK_ID] == 0;
        solverCapacityLit = s.capacityCurves[uint8(LibVaipakam.ServiceCapacityRole.Solver)].freeTier != 0;
        intentMatchingLive = s.protocolCfg.partialFillEnabled && s.protocolCfg.lenderIntentEnabled;
    }

    /// @notice Price and duration of one perk. `priceVpfi == 0` ⇒ not for sale.
    /// @return priceVpfi       VPFI wei per unit.
    /// @return durationSeconds Seconds one unit grants; zero ⇒ counted perk.
    /// @return unitsSold       Units ever sold. Non-zero ⇒ the mode is frozen,
    ///                         so an operator can see before calling whether
    ///                         {setPerkConfig} will accept a duration change.
    function getPerkConfig(uint256 perkId)
        external
        view
        returns (uint256 priceVpfi, uint32 durationSeconds, uint256 unitsSold)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return (
            s.perkPriceVpfi[perkId],
            s.perkDurationSeconds[perkId],
            s.perkUnitsSold[perkId]
        );
    }

    /// @notice Whether `user` currently holds `perkId`, and on what basis.
    /// @return active      True if a timed entitlement has not lapsed, or the
    ///                     user holds at least one counted unit.
    /// @return until       Expiry of the timed entitlement (0 if counted).
    /// @return credits     Unspent counted units (0 if timed).
    function getPerkEntitlement(address user, uint256 perkId)
        external
        view
        returns (bool active, uint64 until, uint256 credits)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        until = s.perkEntitlementUntil[user][perkId];
        credits = s.perkCredits[user][perkId];
        active = until > block.timestamp || credits != 0;
    }

    /// @notice Lifetime VPFI absorbed through perk purchases on this chain.
    function getPerkSpendCumulative() external view returns (uint256) {
        return LibVaipakam.storageSlot().perkSpendCumulative;
    }
}
