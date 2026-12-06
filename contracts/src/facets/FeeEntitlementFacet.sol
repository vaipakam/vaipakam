// src/facets/FeeEntitlementFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibOfferRefund} from "../libraries/LibOfferRefund.sol";
import {LibCarried} from "../libraries/LibCarried.sol";
import {LibFeeEntitlement} from "../libraries/LibFeeEntitlement.sol";
import {LibVPFIDiscount} from "../libraries/LibVPFIDiscount.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title  FeeEntitlementFacet
 * @notice #1347 (M2 PR-5a/5b) — the Full VPFI tariff surface: prices the
 *         per-loan `C*` (LIF·year), charges each opting-in party's `C*` from
 *         their own vault into the recycle bucket, and stamps the per-loan
 *         fee-entitlement record the settlement sweep (PR-6) and loan-side
 *         reward cap (PR-5c) read.
 *
 * @dev    Lives in its own facet on purpose:
 *          - it gives the tariff charge a FRESH stack frame, off the
 *            at-budget `OfferAcceptFacet._acceptOffer` viaIR path (the charge
 *            is a `msg.sender == address(this)` cross-facet call, the same
 *            trust model as `chargeBorrowerLifAndDeliver`);
 *          - it keeps the Full-tariff bytecode off the already-large accept
 *            facet (EIP-170); and
 *          - it is the single place PR-5c / PR-6 extend for cap reads + lender
 *            Full honoring.
 *
 *         Ships DARK: while `cfgFeeEntitlementEnabled()` is false every Full
 *         opt-in fails closed (revert unless the party permitted a downgrade),
 *         so {chargeFullTariff} only ever stamps `None`/`HoldOnly` and the
 *         notional `cStarOpen`.
 */
contract FeeEntitlementFacet is IVaipakamErrors {
    /// @notice #1347 — emitted once per loan at initiation with the resolved
    ///         per-party modes, each Full party's absorbed tariff, the
    ///         notional `C*` and the kept initiation fee the reward cap is
    ///         bounded by (#3360). Auxiliary fee-accounting log — the recycle credit
    ///         itself is observable via `VpfiRecycled`, and the loan lifecycle
    ///         via `LoanInitiated`.
    /// @custom:event-category informational/fee-entitlement
    event FeeEntitlementStamped(
        uint256 indexed loanId,
        uint8 borrowerMode,
        uint8 lenderMode,
        uint256 borrowerTariffPaid,
        uint256 lenderTariffPaid,
        uint256 cStarOpen,
        uint256 keptFeeNumeraire18
    );

    /// @notice #1384 — emitted when a loan's fee entitlement is repriced on an
    ///         in-place extension: the lender Full stamp is downgraded so the
    ///         un-tariffed added term earns no `+10%`. Auxiliary fee-accounting
    ///         log, mirroring {FeeEntitlementStamped}.
    /// @custom:event-category informational/fee-entitlement
    event FeeEntitlementRepriced(
        uint256 indexed loanId,
        uint8 borrowerMode,
        uint8 lenderMode
    );

    /**
     * @notice Charge the Full VPFI tariff for a freshly-initiated loan and stamp
     *         its fee-entitlement record.
     * @dev    Internal cross-facet entry — `msg.sender` MUST be the Diamond, so
     *         only `OfferAcceptFacet` (behind the accept flow, post-mint) can
     *         reach it. It resolves every Full authorization from the durable,
     *         party-signed artifacts — the CREATOR's from the accepted offer's
     *         figures the accept carries (`creatorFull` / `creatorMaxCStar` /
     *         `creatorAllowFullDowngrade`, with the stored consent record for
     *         an offer on the book, #3851),
     *         the ACCEPTOR's from the `_verifyAndBindAccept` transient injection
     *         (`s.acceptAckAcceptor*`, gated on `acceptAckActive` so a matcher
     *         fill can never inherit a stale direct-accept opt-in) — then maps
     *         creator↔acceptor to borrower↔lender by `offerType`. This keeps the
     *         at-EIP-170 / at-viaIR-budget `_acceptOffer` caller down to five
     *         scalar arguments. It prices one shared notional `C*`, resolves and
     *         charges each party independently (double absorption — both Full ⇒
     *         `2 × C*` to the bucket), then writes `feeEntitlementByLoanId`. The
     *         notional `cStarOpen` is stamped for EVERY loan (even None/HoldOnly)
     *         because the loan-side reward cap (PR-5c) is defined from it. Only
     *         ever invoked on the ERC-20 origination path (never a rental / a
     *         sale-vehicle accept, which pay no LIF and so bear no tariff). Since
     *         #3360 the accept invokes it for EVERY ERC-20 origination off a
     *         reward mirror, whatever the tariff switch says, so every such loan
     *         carries its reward cap; on a mirror only a Full opt-in reaches it
     *         (see `OfferAcceptFacet._fullTariffShouldRun`).
     * @param  t                  The accepted offer's figures (#3851): its id
     *                            (zero for a value built in the call), side,
     *                            asset, term, the creator side's holder and
     *                            Full authorization, and the matched lender
     *                            offer on the book in a match (#1369), else 0.
     * @param  loanId             The freshly-minted loan.
     * @param  borrower           The loan's borrowing party.
     * @param  lender             The loan's lending party.
     * @param  effectivePrincipal The filled principal in lending-asset wei.
     */
    function chargeFullTariff(
        LibCarried.TariffTerms calldata t,
        uint256 loanId,
        address borrower,
        address lender,
        uint256 effectivePrincipal
    ) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // Accept-time liquidity, NOT the offer-creation snapshot: `LoanFacet`
        // re-checks liquidity at accept and snapshots it onto the loan, and the
        // borrower LIF discount is charged against that same accept-time value.
        // Reading `offer.principalLiquidity` here could stamp HoldOnly/None (or
        // gate Full) against a stale classification if the asset's liquidity
        // flipped between create and accept (Codex #1366 P2).
        bool principalLiquid = s.loans[loanId].principalLiquidity ==
            LibVaipakam.LiquidityStatus.Liquid;

        // Party-scoped authorization → borrower/lender by offer side. The
        // creator's is carried from the accepted offer's value (its stored
        // consent record for an offer on the book); the acceptor signed
        // the accept terms (auth in the transient injection). On a Lender offer
        // the acceptor is the borrower; on a Borrower offer the acceptor is the
        // lender. A matcher fill leaves `acceptAckActive == false`, so the
        // acceptor side reads as non-Full — the borrower can never have their
        // vault drained by a keeper they didn't sign for.
        bool acceptorFull = s.acceptAckActive && s.acceptAckAcceptorFull;
        bool isLenderOffer = t.isLenderOffer;
        // #3744 — the creator's side of this loan is taken by the holder of
        // the accepted offer's position token, so that holder is the party
        // whose consent counts and whose vault pays (never another wallet).
        if (isLenderOffer) lender = t.creatorHolder;
        else borrower = t.creatorHolder;
        Auth memory creatorAuth = Auth({
            offerId: t.offerId,
            full: t.creatorFull,
            maxCStar: t.creatorMaxCStar,
            allowDowngrade: t.creatorAllowDowngrade
        });

        // #1369 — MATCHED fills. A match accepts the BORROWER offer, so the
        // lender's own Full authorization lives on a SEPARATE lender offer.
        // Left unresolved, the lender side falls through to the acceptor
        // transient — which a match deliberately leaves inactive — and a
        // lender who signed Full is resolved as non-Full: neither charged nor
        // downgraded, silently. The match carries the lender offer's id
        // (#3851) when that offer rests on the book, and the lender side
        // reads its authorization from it: a durable, party-signed artifact.
        // A lender side built in the call (an Auto-lend slot) carries no
        // offer and no maker Full, so it keeps the acceptor-transient read,
        // which a match leaves non-Full. Guarded on `!isLenderOffer` as well,
        // so the substitution can only ever REPLACE the acceptor-transient
        // read.
        Auth memory lenderAuth = creatorAuth;
        bool lenderAuthFromMatch;
        if (t.matchLenderOfferId != 0 && !isLenderOffer) {
            LibVaipakam.Offer storage lo = s.offers[t.matchLenderOfferId];
            lenderAuth = Auth({
                offerId: t.matchLenderOfferId,
                full: lo.creatorFull,
                maxCStar: lo.creatorMaxCStar,
                allowDowngrade: lo.creatorAllowFullDowngrade
            });
            lenderAuthFromMatch = true;
            // #3744 — the lender side of a match belongs to the holder of
            // the lender offer's token, so its consent and vault are read.
            lender = LibOfferRefund.holder(lo);
        }

        (uint256 cStar, bool numeraireOk) = LibFeeEntitlement.computeCStar(
            t.lendingAsset,
            effectivePrincipal,
            t.durationDays
        );

        // Borrower gates on its PRE-MINT free VPFI (snapshotted by
        // chargeBorrowerLifAndDeliver before the lien release), so the `C*`
        // charge matches the pre-mint `+10%` verdict exactly and
        // `resolveAndCharge` keeps its full revert/downgrade semantics (Codex
        // #1366 r5 P2). The auth-side selection + hold-eligibility are pushed
        // into `_resolveParty` so their ternary temporaries leave this
        // at-viaIR-budget frame (#1353 PR-5c added the reward-cap stamp below).
        (LibVaipakam.FeeEntitlementMode bMode, uint256 bPaid) = _resolveParty(
            s,
            /*auth=*/ creatorAuth,
            loanId,
            borrower,
            /*useAcceptorAuth=*/ isLenderOffer,
            acceptorFull,
            /*isBorrowerSide=*/ true,
            principalLiquid,
            s.acceptAckBorrowerPreFreeVpfi,
            cStar,
            numeraireOk
        );
        // Lender gates on its LIVE free VPFI — it has no pre-mint +10% to stay in
        // sync with (its yield-fee discount is a settlement / PR-6 concern), and
        // the loan lien is on the borrower's collateral, not the lender's vault.
        (LibVaipakam.FeeEntitlementMode lMode, uint256 lPaid) = _resolveParty(
            s,
            /*auth=*/ lenderAuth,
            loanId,
            lender,
            /*useAcceptorAuth=*/ !isLenderOffer && !lenderAuthFromMatch,
            acceptorFull,
            /*isBorrowerSide=*/ false,
            principalLiquid,
            LibFeeEntitlement.freeVpfiBalance(lender),
            cStar,
            numeraireOk
        );

        // Stamp the fee-entitlement record (incl. the PR-5c reward-cap fields) in
        // a FRESH frame — the accept path is at the viaIR stack budget, so the
        // 8-field struct write + cap compute + emit are extracted here (Codex
        // #1366 pattern) to keep `chargeFullTariff`'s frame in bounds.
        _stampEntitlement(
            s,
            loanId,
            bMode,
            lMode,
            uint32(t.durationDays == 0 ? 1 : t.durationDays),
            bPaid,
            lPaid,
            cStar,
            t.lendingAsset
        );
    }

    /// @dev Resolve + charge ONE party's Full tariff in its own frame. Selects
    ///      the party's signed authorization by side — the ACCEPTOR's from the
    ///      transient `s.acceptAck*` injection when `useAcceptorAuth`, else the
    ///      CREATOR's from `auth`. `auth` is the offer that party
    ///      SIGNED, which on a matched fill is not the offer being accepted
    ///      (#1369) — then resolves hold-eligibility and calls
    ///      {LibFeeEntitlement.resolveAndCharge}. `acceptorFull` is the
    ///      already-gated (`acceptAckActive && …`) acceptor opt-in; the raw
    ///      transient `maxCStar` / `allowDowngrade` are safe to read unguarded
    ///      because `resolveAndCharge` ignores them when `full == false`.
    ///      Extracted so the caller's at-viaIR-budget frame doesn't carry the
    ///      per-side ternary temporaries.
    /// @dev One side's Full authorization (#3851): the offer it comes from
    ///      (zero for a value built in the call) and the figures that offer
    ///      carries.
    struct Auth {
        uint256 offerId;
        bool full;
        uint256 maxCStar;
        bool allowDowngrade;
    }

    /// @dev Whether `party` gave this side's Full consent: an offer on the
    ///      book by its stored consent record (#3744); a value built in the
    ///      call by the opt-in it carries, which its builder checked.
    function _consented(Auth memory auth, address party) private view returns (bool) {
        if (auth.offerId != 0) return LibFeeEntitlement.offerFullConsented(auth.offerId, party);
        return auth.full;
    }

    function _resolveParty(
        LibVaipakam.Storage storage s,
        Auth memory auth,
        uint256 loanId,
        address party,
        bool useAcceptorAuth,
        bool acceptorFull,
        bool isBorrowerSide,
        bool principalLiquid,
        uint256 partyFreeVpfi,
        uint256 cStar,
        bool numeraireOk
    ) private returns (LibVaipakam.FeeEntitlementMode mode, uint256 paid) {
        return
            LibFeeEntitlement.resolveAndCharge(
                loanId,
                party,
                // #3744 — a creator-side consent counts only for the wallet
                // that gave it, while it holds the offer's token, and only when
                // that wallet is the party this fill charges.
                useAcceptorAuth ? acceptorFull : _consented(auth, party),
                useAcceptorAuth
                    ? s.acceptAckAcceptorMaxCStar
                    : auth.maxCStar,
                useAcceptorAuth
                    ? s.acceptAckAcceptorAllowFullDowngrade
                    : auth.allowDowngrade,
                _holdEligible(s, party, principalLiquid, isBorrowerSide),
                principalLiquid,
                partyFreeVpfi,
                cStar,
                numeraireOk
            );
    }

    /// @dev #1353 (M2 PR-5c) — write `feeEntitlementByLoanId[loanId]` and emit
    ///      {FeeEntitlementStamped}. Snapshots the reward-cap haircut and caches
    ///      the per-side lifetime reward ceiling AT OPEN, priced off the LOWER
    ///      of the notional `cStar` and the kept initiation fee (#3360; either
    ///      0 ⇒ 0 cap). Stamping from
    ///      the snapshot (not the live cfg) freezes an open loan's reward ceiling
    ///      against a later governance retune. Own frame: keeps the at-budget
    ///      `chargeFullTariff` viaIR path in bounds. Ships DARK — the cap is
    ///      enforced only on post-cutover reward days (`_isArmedDay`), unarmed on
    ///      every deploy.
    function _stampEntitlement(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.FeeEntitlementMode bMode,
        LibVaipakam.FeeEntitlementMode lMode,
        uint32 openDays,
        uint256 bPaid,
        uint256 lPaid,
        uint256 cStar,
        address lendingAsset
    ) private {
        uint16 haircutAtOpen = uint16(LibVaipakam.cfgRewardHaircutBps());
        // #3360 — the cap never exceeds what the platform kept from this loan.
        // The kept fee is the figure the charge recorded earlier in this same
        // accept (the fee host's measured receipt), priced by the same
        // conversion as the list fee behind `C*`. An unpriced or zero kept fee
        // gives a zero cap: there is no floor.
        uint256 keptFee = s.feeEntitlementByLoanId[loanId].keptFeeOpen;
        (uint256 keptN18, bool keptOk) = LibFeeEntitlement.lifToNumeraire18(lendingAsset, keptFee);
        if (!keptOk) keptN18 = 0;
        // #1353 (M2 PR-5c) — cache the per-side ceiling ½ × C* × (1 − m). Use
        // `Math.mulDiv` so an extreme `C*` (where `C* × (BPS − m)` would exceed
        // `uint256`) computes via the 512-bit intermediate instead of REVERTING
        // and bricking origination before the saturation check (Codex #1371 r10),
        // then SATURATE at `type(uint128).max` rather than truncating a wider
        // value: such a loan's ceiling reads as "effectively unbounded"
        // (max ≫ the whole 69M pool ⇒ never binds), not a wrapped small
        // low-128-bit value that would UNDER-pay it (Codex #1371 r9).
        // `_loanSideRewardCapEff` trusts the cache, so a truncation would bind.
        uint256 capOpen256 = Math.mulDiv(
            cStar < keptN18 ? cStar : keptN18,
            LibVaipakam.BASIS_POINTS - haircutAtOpen,
            LibVaipakam.BASIS_POINTS
        ) / 2;
        s.feeEntitlementByLoanId[loanId] = LibVaipakam.FeeEntitlement({
            borrowerMode: bMode,
            lenderMode: lMode,
            openDays: openDays,
            rewardHaircutBpsAtOpen: haircutAtOpen,
            borrowerTariffPaid: bPaid,
            lenderTariffPaid: lPaid,
            cStarOpen: cStar,
            loanSideRewardCapOpen: capOpen256 > type(uint128).max
                ? type(uint128).max
                : uint128(capOpen256),
            keptFeeOpen: keptFee,
            keptFeeNumeraire18: keptN18
        });

        emit FeeEntitlementStamped(
            loanId,
            uint8(bMode),
            uint8(lMode),
            bPaid,
            lPaid,
            cStar,
            keptN18
        );
    }

    /// @dev Hold-discount eligibility for the non-Full mode stamp (HoldOnly vs
    ///      None) that the settlement sweep (PR-6) reads. Mirrors what the actual
    ///      fee paths apply so the durable stamp never records an entitlement a
    ///      party never authorized:
    ///       - BOTH sides require the shared `vpfiDiscountConsent` — settlement
    ///         only applies either discount when that consent is on, so a
    ///         tier-holding but non-consenting party is stamped `None` (Codex
    ///         #1366 r2 P2).
    ///       - the borrower's HoldOnly LIF discount is additionally LIQUID-only
    ///         (matching {LibVPFIDiscount.holdOnlyBorrowerLif}); the lender's
    ///         yield-fee discount is tier-based and not liquidity-gated.
    function _holdEligible(
        LibVaipakam.Storage storage s,
        address party,
        bool principalLiquid,
        bool isBorrowerSide
    ) private view returns (bool) {
        if (!s.vpfiDiscountConsent[party]) return false;
        if (isBorrowerSide && !principalLiquid) return false;
        (, uint16 effBps) = LibVPFIDiscount.effectiveTierAndBps(party);
        return effBps > 0;
    }

    /**
     * @notice Quote the notional Full tariff `C*` for a prospective loan.
     * @dev    View surface for the frontend Full-tariff quote (PR-8 #1355) and
     *         off-chain callers. `numeraireOk` is false when the list LIF can't
     *         be priced — a reward-eligible origination requires it.
     * @param  lendingAsset  Prospective loan's ERC-20 principal asset.
     * @param  principal     Prospective filled principal in lending-asset wei.
     * @param  durationDays  Prospective term in days.
     * @return cStar         Notional tariff per Full party in VPFI wei (1e18).
     * @return numeraireOk   True iff the list LIF resolved a numeraire price.
     */
    function quoteCStar(
        address lendingAsset,
        uint256 principal,
        uint256 durationDays
    ) external view returns (uint256 cStar, bool numeraireOk) {
        return
            LibFeeEntitlement.computeCStar(
                lendingAsset,
                principal,
                durationDays
            );
    }

    /**
     * @notice Read a loan's fee-entitlement record (per-party modes, absorbed
     *         tariffs, notional `C*`, open term).
     * @param  loanId The loan to read.
     * @return The stored {LibVaipakam.FeeEntitlement} (zero-default when the
     *         loan never touched the VPFI discount/tariff path).
     */
    function getFeeEntitlement(
        uint256 loanId
    ) external view returns (LibVaipakam.FeeEntitlement memory) {
        return LibVaipakam.storageSlot().feeEntitlementByLoanId[loanId];
    }

    /**
     * @notice #3360 — the two figures a loan's reward cap was stamped from,
     *         and which one binds. Each side's lifetime cap is half of the
     *         lower of `C*` and the kept initiation fee (both in the numeraire,
     *         1e18), after the haircut snapshotted at open.
     * @param  loanId The loan to read.
     * @return cStarOpen          The notional tariff `C*` at open.
     * @return keptFeeNumeraire18 The initiation fee the platform kept from
     *                            this loan, priced at open.
     * @return capPerSideOpen     Each side's lifetime reward cap at open.
     * @return keptFeeBinds       True when the kept fee is the lower figure
     *                            (on a tie the two caps are equal).
     */
    function getLoanRewardCapBasis(uint256 loanId)
        external
        view
        returns (
            uint256 cStarOpen,
            uint256 keptFeeNumeraire18,
            uint256 capPerSideOpen,
            bool keptFeeBinds
        )
    {
        LibVaipakam.FeeEntitlement storage fe =
            LibVaipakam.storageSlot().feeEntitlementByLoanId[loanId];
        cStarOpen = fe.cStarOpen;
        keptFeeNumeraire18 = fe.keptFeeNumeraire18;
        capPerSideOpen = fe.loanSideRewardCapOpen;
        keptFeeBinds = keptFeeNumeraire18 < cStarOpen;
    }

    /**
     * @notice #1384 — reprice a loan's fee entitlement when it is extended in
     *         place, so the un-tariffed added term carries no unpriced lender
     *         Full benefit. Internal cross-facet entry (`msg.sender` MUST be the
     *         Diamond) — only `AutoLifecycleFacet.extendLoanInPlace` reaches it.
     *
     * @dev    An in-place extension settles the current term's interest (the
     *         lender Full `+10%` yield-fee bump is delivered per-term at that
     *         boundary, #1354) and rolls the loan onto a NEW term — but pays NO
     *         new Full `C*` tariff for the added term (the keeper-driven extend
     *         path carries no fresh per-party Full authorization). Leaving the
     *         origination stamp intact would let a lender who paid ONE
     *         original-term `C*` keep earning the `+10%` on later extended-term
     *         interest.
     *
     *         The single repricing action is therefore to **downgrade a lender
     *         Full stamp to None** (and zero `lenderTariffPaid` to preserve the
     *         struct invariant `tariffPaid == 0 unless mode == Full`). Because
     *         the `+10%` is settled per-term, the original term's bump is already
     *         paid out at the extension boundary; the downgrade only stops it on
     *         the term no `C*` was paid for. The lender's consent-gated hold
     *         discount is untouched — it flows from `vpfiDiscountConsent[lender]`,
     *         independent of `lenderMode`.
     *
     *         Everything ELSE is deliberately left untouched:
     *
     *           - **The loan-side reward-cap fields** (`cStarOpen`, `openDays`,
     *             `loanSideRewardCapOpen`, `rewardHaircutBpsAtOpen`). The cap is
     *             a per-`loanId` LIFETIME budget consumed lazily when rewards are
     *             counted (`_loanSideRewardCapEff` reads the live `fe`), so
     *             resetting it here would retroactively cap an UNCLAIMED
     *             original-term reward budget to 0 (Codex #1386 P1). The single
     *             `C*` funds the whole loan's reward budget across all terms; the
     *             per-day proration already clamps at `openDays`, so an extension
     *             can never over-credit. Refining the proration base across the
     *             extension boundary is tracked separately as #1372.
     *           - **The borrower stamp** (`borrowerMode`, `borrowerTariffPaid`).
     *             No settlement path reads `borrowerMode` — it is an
     *             informational record — so there is no per-term borrower benefit
     *             to reprice. (A #1347 Full borrower's `C*` was routed to the
     *             recycle bucket at origination, not held per-loan.)
     *
     *         No-op on an unstamped loan (`openDays == 0`) — a plain loan that
     *         never touched the tariff/discount path stays unstamped. Ships DARK
     *         with the rest of the M2 fee package: while no loan carries a Full
     *         stamp, this only ever reads zero-default fields and returns.
     *
     * @param  loanId The loan being extended in place.
     */
    function repriceFeeEntitlementOnExtension(uint256 loanId) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.FeeEntitlement storage fe = s.feeEntitlementByLoanId[loanId];
        // Unstamped loan — nothing to reprice (`_stampEntitlement` always writes
        // `openDays >= 1`, so `openDays == 0` uniquely identifies "never stamped").
        // Also skip when the lender did not absorb Full (nothing to downgrade).
        if (fe.lenderMode != LibVaipakam.FeeEntitlementMode.Full) return;

        // Downgrade the lender Full stamp: the added term paid no `C*`, so it
        // earns no `+10%`. Zero the paid-tariff record so the struct invariant
        // (`tariffPaid == 0 unless mode == Full`) holds.
        fe.lenderMode = LibVaipakam.FeeEntitlementMode.None;
        fe.lenderTariffPaid = 0;

        emit FeeEntitlementRepriced(
            loanId,
            uint8(fe.borrowerMode),
            uint8(fe.lenderMode)
        );
    }
}
