// src/facets/EarlyWithdrawalDirectFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibOfferPriceGuard} from "../libraries/LibOfferPriceGuard.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibCompliance} from "../libraries/LibCompliance.sol";
import {LibRiskAccess} from "../libraries/LibRiskAccess.sol";
import {LibLoan} from "../libraries/LibLoan.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibMetricsHooks} from "../libraries/LibMetricsHooks.sol";
import {InteractionRewardsFacet} from "./InteractionRewardsFacet.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {ProfileFacet} from "./ProfileFacet.sol";
import {LenderIntentFacet} from "./LenderIntentFacet.sol";
import {SaleExitVerdictFacet} from "./SaleExitVerdictFacet.sol";

/**
 * @title EarlyWithdrawalDirectFacet
 * @author Vaipakam Developer Team
 * @notice Lender early-withdrawal by the DIRECT route — selling an active loan
 *         position straight into a standing Lender Offer, in one transaction
 *         (Option 1 per README §9).
 * @dev Part of the Diamond Standard (EIP-2535). Reentrancy-guarded, pausable.
 *      ERC-20 loans only (NFT rental lender-sale requires NFT custody
 *      transfer — not supported in Phase 1).
 *
 *      SPLIT FROM {EarlyWithdrawalFacet} (#1780) for EIP-170 headroom, along
 *      the seam the two routes already had. Both routes move the SAME lender
 *      position and share none of their internals: the direct route's helpers
 *      are private to it, and the listed route's sale-vehicle helpers
 *      (`_submitSaleOffer`, `_buildSaleParams`, `_boundListingExpiry`,
 *      `_completeLoanSaleImpl`) are private to that. The combined facet had
 *      30 bytes of runtime headroom left, which is below the cost of a single
 *      cross-facet call, so the next behavioural fix to either route could not
 *      be deployed at all.
 *
 *      The seam is the one the canonical spec already sanctions for
 *      `OfferMatchFacet` — splitting a facet along a documented functional
 *      boundary "where necessary for deployability", rather than inventing a
 *      new decomposition. It is also the seam the two routes are DOCUMENTED
 *      along: the spec's keeper taxonomy lists `createLoanSaleOffer` as
 *      keeper-initiation and `completeLoanSale` as keeper-optional, which
 *      keeps the listed route's two halves together, while the direct route
 *      carries no keeper affordance at all.
 *
 *      Splitting the OTHER way — by authorisation model, so that listing and
 *      completion lived apart — was rejected: those two halves share the
 *      sale-vehicle invariants (the `loanToSaleOfferId` / `saleOfferToLoanId`
 *      link, the relist cooldown, the one-listing-per-loan rule) and are only
 *      correct when read together.
 *
 *      Storage is unchanged: both facets read the same {LibVaipakam} slot, so
 *      this is a pure relocation of routed selectors, not a migration.
 *
 *      Sanctions/KYC enforced via {LibCompliance}. The borrower and loan terms
 *      are unchanged — only the lender relationship transfers.
 */
contract EarlyWithdrawalDirectFacet is
    DiamondReentrancyGuard,
    DiamondPausable,
    IVaipakamErrors
{
    using SafeERC20 for IERC20;

    /// @param loanId The ID of the sold loan.
    /// @param originalLender The original lender's address.
    /// @param newLender The new lender's address.
    /// @param shortfallPaid Any shortfall amount paid by original lender.
    /// @param newLenderTokenId Position-NFT id minted for the new lender.
    /// @param newInterestRateBps Loan's interest rate AFTER the sale.
    ///        Unchanged in the lender-side sale path (borrower-favourability
    ///        rule per README §9 keeps the rate fixed); included for
    ///        cache-row freshness so consumers can self-update without a
    ///        follow-up read.
    /// @param newDurationDays Loan's duration AFTER the sale (unchanged
    ///        for the same reason).
    /// @param newDueTimestamp Computed maturity timestamp
    ///        (`startTime + durationDays * 1 days`) — also unchanged on
    ///        a sale, but explicit for consumer convenience.
    ///        EventSourcingAudit §3.15.
    /// @custom:event-category state-change/loan-mutation
    event LoanSold(
        uint256 indexed loanId,
        address indexed originalLender,
        address indexed newLender,
        uint256 shortfallPaid,
        uint256 newLenderTokenId,
        uint256 newInterestRateBps,
        uint256 newDurationDays,
        uint64 newDueTimestamp
    );

    /// @notice #2527 — the buy offer this sale consumed. Byte-identical to
    ///         `OfferAcceptFacet.OfferAccepted` (same name and arguments, so
    ///         the same topic hash): every consumer that already retires an
    ///         offer on an accept (the indexer's offer status, the app's
    ///         book catch-up) retires a buy offer consumed here the same way.
    ///         `LoanSold` carries no offer id, so before this the consumed
    ///         offer kept showing as fillable.
    /// @param offerId         The consumed buy offer.
    /// @param acceptor        The selling lender (`msg.sender`).
    /// @param loanId          The loan whose lender position was sold.
    /// @param matchAmount     The principal the buyer took over.
    /// @param newAmountFilled Equal to `matchAmount`: the sale consumes the
    ///        offer in full, as the accept path reports a full accept.
    /// @param newAccepted     Always true: the offer is consumed.
    /// @custom:event-category state-change/offer-mutation
    event OfferAccepted(
        uint256 indexed offerId,
        address indexed acceptor,
        uint256 loanId,
        uint256 matchAmount,
        uint256 newAmountFilled,
        bool newAccepted
    );

    /// @notice The buy offer being consumed as a sale vehicle is past its GTT
    ///         deadline. Mirrors `OfferAcceptFacet.OfferExpired` (same name +
    ///         same args ⇒ same EVM selector), so a caller decodes identical
    ///         revert data whichever path refused the fill.
    error OfferExpired(uint256 offerId, uint64 expiresAt);

    /// @notice The loan being sold has a live Preclose Option-3 offset offer on
    ///         it. Cancel the offset to reopen this route — completing it
    ///         settles the loan instead, leaving no position to sell. Mirrors
    ///         `EarlyWithdrawalFacet.OffsetActiveOnLoan` (same name, no args ⇒
    ///         same EVM selector), declared here rather than shared because the
    ///         #1780 split left the two sale hosts as separate contracts — the
    ///         same reason `OfferExpired` above is declared twice.
    error OffsetActiveOnLoan();

    /// @notice #1912 (#1503 items 7 + 8) — the standing buy offer's authored
    ///         terms disagree with the position it is being spent on, so
    ///         filling it would migrate the buyer into a loan they did not
    ///         author. Named per-field rather than folded into the generic
    ///         `InvalidSaleOffer` because a seller (or an interface quoting
    ///         for one) cannot act on "invalid": which term disagrees decides
    ///         whether they re-list, pick a different offer, or tell the buyer
    ///         to re-author theirs.
    ///
    ///         `which`: 0 useFullTermInterest · 1 allowsPartialRepay ·
    ///         2 allowsPrepayListing · 3 periodicInterestCadence ·
    ///         4 collateralTokenId · 5 collateralQuantity · 6 tokenId ·
    ///         7 quantity. Ordinals are append-only — a frontend maps them to
    ///         copy, so renumbering silently re-labels a live error.
    error SaleOfferTermsDisagree(uint8 which);

    /// @notice #1921 (#1503 item 5) — the standing buy offer's creator is the
    ///         CURRENT holder of the loan's borrower position, so filling it
    ///         would migrate the lender side onto the borrower and leave an
    ///         Active loan with `lender == borrower` — a party owing itself,
    ///         which breaks claim/repay accounting (`RepayFacet` then rejects
    ///         that wallet's ordinary repayment). The listed route already
    ///         refuses this exact case in `LoanFacet.initiateLoan` (resolved via
    ///         `ownerOf(borrowerTokenId)`), and `OfferAcceptFacet` surfaces it
    ///         as the `SaleSelfBuy` preview classifier; this is the same rule on
    ///         the direct route, which had neither the guard nor the live-holder
    ///         resolution. Named rather than folded into the generic
    ///         `InvalidSaleOffer` — the many shape checks above all raise that,
    ///         and self-dealing is a WHO-is-buying refusal, not a malformed
    ///         offer: the seller must pick a different buy offer, not re-list.
    error SaleBuyerIsBorrower(uint256 loanId, address borrower);

    /// @notice #1923 (#1503 item 9) — the position's LIVE remaining exposure
    ///         (to the fixed maturity) is longer than the duration the buy
    ///         offer's author consented to. A sale never moves the loan's
    ///         maturity (ProjectDetailsREADME: maturity is fixed at
    ///         origination), so the buyer inherits the remaining term as-is and
    ///         it must fit WITHIN their authored duration. One-directional, like
    ///         the inherited risk-terms and treasury-fee rules: a SHORTER
    ///         remaining term than authored stays sellable (capital returns
    ///         sooner — the better position), only over-exposure is refused.
    ///         Carries seconds, not days, because the check is measured off the
    ///         maturity timestamp rather than floored whole days.
    error SaleExposureExceedsAuthoredDuration(
        uint256 remainingSecs,
        uint256 authoredSecs
    );

    /// @notice #1923 (#1503 item 15) — the buy offer's amount is not EXACTLY the
    ///         loan's principal. The offer is single-valued (ranged/partial
    ///         rejected upstream) and is consumed whole — marked accepted, its
    ///         position NFT burned — so admitting an over-funded offer would
    ///         place the buyer in a SMALLER position than they authored while
    ///         burning the offer. The listed route builds its sale vehicle at
    ///         exactly `loan.principal`, so anything other than an exact match
    ///         is the door-dependent divergence §9 forbids. An amount BELOW the
    ///         principal cannot fund the sale; one ABOVE it is now refused
    ///         rather than silently refunded.
    error SaleAmountNotExactPrincipal(uint256 authored, uint256 principal);

    /// @notice #1923 (Codex #1929 r1 P1) — the loan is at or past its maturity,
    ///         so its lender side may no longer be sold. Mirrors
    ///         `OfferAcceptFacet.SaleLoanPastMaturity` (same name, no args ⇒ same
    ///         EVM selector), declared here rather than shared because the #1780
    ///         split left the two sale hosts as separate contracts — the same
    ///         reason `OfferExpired` / `OffsetActiveOnLoan` are declared twice.
    error SaleLoanPastMaturity();

    /// @notice #1922 (#1503 item 6) — the seller's reviewed economics, carried by
    ///         the sale entry so the sale can only fill on terms no worse than
    ///         the quote the seller acted on.
    struct SaleBounds {
        uint256 minSellerNet; // seller must net at least this (principal - shortfall)
        uint256 maxHeld; // the held-for-lender balance migrating to the buyer may not exceed this
    }

    // #3412 — the sale's deadline goes through `LibTiming.requireDeadline`:
    // past it reverts `LibTiming.DeadlinePassed`, and a zero reverts
    // `LibTiming.DeadlineRequired`. It is MANDATORY: a sale is price-exposed,
    // and the deadline also bounds the THIRD reviewed cost, reward forfeiture:
    // the sale forfeits the exiting lender's pending reward at the CURRENT day
    // (`_rewardHook`), a loss that grows the longer the fill is delayed and
    // that neither the net floor nor the held ceiling captures (#1922, #1503
    // item 6, Codex r2 P1).

    /// @notice #1922 (#1503 item 6) — the seller's net receipt at execution is
    ///         below the floor they reviewed. Drift between quote and mining
    ///         (a borrower partial-repay, parked interest) can lower it; the
    ///         bound entry refuses rather than settling the worse figure.
    error SaleNetBelowReviewed(uint256 net, uint256 reviewedMin);

    /// @notice #1922 (#1503 item 6) — the held-for-lender balance that migrates
    ///         to the buyer at execution is above the ceiling the seller reviewed.
    ///         Parking additional lender interest between quote and mining grows
    ///         that balance, all of which transfers to the buyer.
    ///         Mirrors the listed route's {SaleAboveHeldCeiling}; the second value
    ///         of `SaleAdmissionFacet.quoteSellerBounds` (`maxHeld`) is this ceiling.
    error SaleHeldAboveReviewed(uint256 held, uint256 reviewedMax);


    /// @dev #671 phase 2 (Codex #729 r4) — the buyer-side progressive-risk gate
    ///      for the direct Option-1 loan sale. Kept in its own frame so the
    ///      PairId locals + classification chain do not add to the already-deep
    ///      `sellLoanViaBuyOffer` stack (viaIR stack ceiling). Standing-consent
    ///      semantics — the buy offer carries no #662 acknowledgement for this
    ///      loan's assets. Behind the off-by-default master switch.
    function _assertBuyerRiskAccess(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        address buyer
    ) private view {
        if (!LibVaipakam.cfgRiskAccessGateEnabled()) return;
        LibRiskAccess.assertActorMayTransact(
            s,
            buyer,
            LibRiskAccess.PairId({
                lendAsset: loan.principalAsset,
                lendType: loan.assetType,
                lendTokenId: loan.tokenId,
                collAsset: loan.collateralAsset,
                collType: loan.collateralAssetType,
                collTokenId: loan.collateralTokenId,
                prepayAsset: loan.prepayAsset
            })
        );
    }

    /**
     * @notice Sell an active loan's lender side into a standing lender ("buy")
     *         offer, in one transaction.
     * @dev Option 1: liam accepts Noah's Lender Offer. Transfers principal, records the
     *      seller's earned-unpaid interest as a seller claim (#1209), and
     *      pays the rate shortfall if rates differ. Updates NFTs, loan lender.
     *      Callable only by original lender. Emits LoanSold.
     *
     *      #1922 (#1503 item 6) — the sale is BOUND to what the seller reviewed:
     *      the seller carries the economics `SaleAdmissionFacet.quoteSellerBounds`
     *      showed them (its `minSellerNet` / `maxHeld` map to the two params
     *      here), and the sale is refused if execution is WORSE — a net below
     *      `reviewedMinSellerNet`, a migrating held balance above
     *      `reviewedMaxHeld`, or a fill past the MANDATORY `validUntil`.
     *      Better-than-reviewed passes. The bound is checked INSIDE the shared
     *      settlement path against the SAME shortfall / net the sale actually
     *      uses — one computation, not a mirror (the #1801 lesson). §9 requires
     *      both sale routes to bind the seller's economics identically; this is
     *      the direct route's half.
     *
     *      This is the ONE direct-sale entry. The unbound variant that kept an
     *      older frontend working was retired with #3412 (prelive: no
     *      compatibility shims): it took no deadline, so a price-exposed sale
     *      could land at any time.
     *
     * @param loanId The active loan ID to sell.
     * @param buyOfferId The new Lender Offer ID from Noah.
     * @param reviewedMinSellerNet The seller's reviewed floor; net must be ≥ this
     *        (the `minSellerNet` output of `quoteSellerBounds`).
     * @param reviewedMaxHeld The seller's reviewed ceiling on the held-for-lender
     *        balance migrating to the buyer; the live balance must be ≤ this (the
     *        `maxHeld` output of `quoteSellerBounds`).
     * @param validUntil The caller's MANDATORY transaction deadline (#3412); a
     *        zero reverts `LibTiming.DeadlineRequired`. It also bounds the
     *        reward forfeiture, the third reviewed cost, to the seller's window.
     */
    function sellLoanViaBuyOffer(
        uint256 loanId,
        uint256 buyOfferId,
        uint256 reviewedMinSellerNet,
        uint256 reviewedMaxHeld,
        uint64 validUntil
    ) external nonReentrant whenNotPaused {
        LibTiming.requireDeadline(validUntil);
        _sellLoanViaBuyOfferImpl(
            msg.sender,
            loanId,
            buyOfferId,
            SaleBounds({minSellerNet: reviewedMinSellerNet, maxHeld: reviewedMaxHeld})
        );
    }

    /**
     * @notice #3760 — the direct sale run by the Diamond for `seller`, as one
     *         source of `LenderCashOutFacet.sellNow` (and its preview).
     * @dev    `address(this)`-gated: only the cash-out door reaches it, and
     *         that door has already taken the Diamond's reentrancy guard and
     *         checked that `seller` is the caller who holds the position. The
     *         body is the one direct-sale settlement, with every check of
     *         {sellLoanViaBuyOffer} (the admission reads `seller`), so a sale
     *         through the door is the same sale as a direct one.
     * @param  seller The position holder selling (the door's caller).
     * @param  loanId The loan whose lender position is sold.
     * @param  buyOfferId The standing buy offer the sale fills.
     * @param  minSellerNet The least the seller must net from this fill.
     * @param  maxHeld The most held balance that may move with the position.
     */
    function sellLoanViaBuyOfferFor(
        address seller,
        uint256 loanId,
        uint256 buyOfferId,
        uint256 minSellerNet,
        uint256 maxHeld
    ) external whenNotPaused {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        _sellLoanViaBuyOfferImpl(
            seller, loanId, buyOfferId, SaleBounds({minSellerNet: minSellerNet, maxHeld: maxHeld})
        );
    }

    /// @notice #3761 — whether {sellLoanViaBuyOffer} would accept `seller`
    ///         selling `loanId` into the standing lender offer `buyOfferId`
    ///         now, and what the seller would come out with.
    /// @dev    Runs the same admission the sale runs before it moves money, so
    ///         the two cannot disagree; a refusal is returned as the custom
    ///         error the sale would raise. It does not cover the transaction
    ///         deadline, the pause, or the seller's reviewed bounds: pass
    ///         `sellerNet` and `heldMoving` back as `reviewedMinSellerNet` and
    ///         `reviewedMaxHeld` to bind the sale to this preview.
    /// @return accepted   Whether the sale would be accepted.
    /// @return refusal    The ABI-encoded error it would revert with, or empty.
    /// @return sellerNet  The principal less the rate shortfall, credited to
    ///                    the seller's own vault. A token that charges on
    ///                    transfer delivers less, and the sale refuses a
    ///                    delivery below the reviewed net. The seller's earned,
    ///                    unpaid interest is not in it: it stays a seller claim
    ///                    on the loan, paid as the borrower pays interest.
    /// @return shortfall  The rate shortfall the seller leaves for the buyer.
    /// @return heldMoving Funds already held for the lender on this loan,
    ///                    which move to the buyer with the position.
    function previewDirectSale(uint256 loanId, uint256 buyOfferId, address seller)
        external
        view
        returns (bool accepted, bytes memory refusal, uint256 sellerNet, uint256 shortfall, uint256 heldMoving)
    {
        try this.requireDirectSaleAdmissible(loanId, buyOfferId, seller) returns (uint256 sf) {
            LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
            return (true, "", s.loans[loanId].principal - sf, sf, s.heldForLender[loanId]);
        } catch (bytes memory reason) {
            return (false, reason, 0, 0, 0);
        }
    }

    /// @notice Reverts with the first reason {sellLoanViaBuyOffer} would refuse
    ///         the sale before it moves money; otherwise returns the rate
    ///         shortfall. The revert form of {previewDirectSale}.
    function requireDirectSaleAdmissible(uint256 loanId, uint256 buyOfferId, address seller)
        external
        view
        returns (uint256 shortfall)
    {
        return _requireSaleAdmissible(loanId, buyOfferId, seller);
    }

    /// @dev The direct sale's settlement body. `seller` is the exiting lender:
    ///      `msg.sender` on the public entry, the door's caller on
    ///      {sellLoanViaBuyOfferFor}. `b` carries the seller's reviewed
    ///      bounds, checked below.
    function _sellLoanViaBuyOfferImpl(
        address seller,
        uint256 loanId,
        uint256 buyOfferId,
        SaleBounds memory b
    ) private {
        // Every refusal before money moves is the one admission rule
        // {previewDirectSale} reports too, so the two cannot disagree.
        uint256 shortfall = _requireSaleAdmissible(loanId, buyOfferId, seller);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibVaipakam.Offer storage buyOffer = s.offers[buyOfferId];

        // Snapshot pre-existing heldForLender before any new shortfall deposits.
        uint256 priorHeld = s.heldForLender[loanId];

        // #1922 (#1503 item 6) — the seller's reviewed-economics bound, checked
        // HERE against the SAME figures the settlement below uses (one
        // computation, not a mirror), and against the SAME two quantities the
        // listed route bounds in `EarlyWithdrawalFacet` (`SaleBelowSellerFloor` +
        // `SaleAboveHeldCeiling`):
        //   * net floor — `principal - shortfall` is the seller's net (the guard
        //     just above pins `shortfall <= principal`, so this cannot
        //     underflow). Since #1923 pins `buyOffer.amount == loan.principal`,
        //     `principal` is the buyer's proceeds, so this equals the listed
        //     route's `proceeds - shortfall`.
        //   * held ceiling — `priorHeld` (snapshotted above, before any shortfall
        //     deposit) is the pre-existing held-for-lender balance that migrates
        //     WHOLLY to the buyer below. Interest parked between the seller's
        //     quote and this mining grows it; the ceiling bounds what moves to
        //     the buyer. (A share parked for a frozen holder was never
        //     delivered in the ledger, so it is inside the seller's claim and
        //     the buyer repays it from the interest that claim takes first.)
        // Placed before any transfer, so an adverse drift reverts cheaply rather
        // than after moving funds. (The deadline, the third reviewed bound, is
        // checked at the entry.)
        if (priorHeld > b.maxHeld)
            revert SaleHeldAboveReviewed(priorHeld, b.maxHeld);
        uint256 projectedNet = loan.principal - shortfall;
        if (projectedNet < b.minSellerNet)
            revert SaleNetBelowReviewed(projectedNet, b.minSellerNet);

        // T-407-C (#566) Codex P1 — release the buy offer's offer-principal
        // lock before consuming its principal. The Lender buy offer
        // pre-vaulted its principal at create, encumbered in the same
        // aggregate the #565 withdraw chokepoint reads. This sale
        // terminally consumes the offer (accepted = true + position-NFT
        // burn below), so release the lock in full BEFORE the principal +
        // excess withdrawals — otherwise the chokepoint sees free balance
        // = 0 and bricks the first withdraw. The NFT-burn at the end of
        // this function is too late to unblock these withdraws.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                EncumbranceMutateFacet.releaseOfferPrincipalLien.selector,
                buyOfferId
            ),
            bytes4(0)
        );

        // #1123 (Codex #1126 r2 P2) — fail-closed movement gate BEFORE the buyer's
        // vault operations. On the DIRECT sale path a flagged BUYER is BLOCKED (user
        // decision 2026-07-09): acquiring a position is a value-receiving action, so
        // BOTH parties are gated here — a clean `SanctionedAddress` revert ahead of
        // the buyer's principal pull below (whose vault resolution would otherwise
        // brick a flagged buyer with an opaque error). `from` is the LIVE seller.
        // (The accepted-sale COMPLETION path uses the seller-block/buyer-register
        // sale gate instead, matching its #831 frozen-buyer-completes semantics.)
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                ProfileFacet.enforcePositionMoveNotSanctioned.selector,
                LibPositionNFT.ownerOf(loan.lenderTokenId),
                buyOffer.creator
            ),
            bytes4(0)
        );

        // Pull Noah's principal into the diamond in a single withdraw,
        // then fan out to liam / treasury / Noah's heldForLender.
        // #2440 — a voluntary sale: refused unless the whole principal
        // arrived, so the fan-out never draws on the Diamond's other balance.
        LibVaultOutflow.toDiamondExact(buyOffer.creator, loan.principalAsset, loan.principal, loanId, OutflowReason.SALE);


        uint256 toLiam = loan.principal - shortfall;
        // #3629 — the seller's net is credited to the seller's OWN vault as
        // free balance, never paid to a wallet. #2440 — measured there: the
        // `minSellerNet` the seller reviewed is checked against what actually
        // arrived, never a figure a token shrank on the way.
        {
            uint256 credited = LibFacet.creditOwnVault(loan.principalAsset, seller, toLiam);
            if (credited < b.minSellerNet) revert SaleNetBelowReviewed(credited, b.minSellerNet);
        }
        LibFacet.depositForNewLender(
            loan.principalAsset,
            buyOffer.creator,
            shortfall,
            loanId
        );

        // #1923 (#1503 item 15) — no excess to refund. The exact-match guard
        // above pins `buyOffer.amount == loan.principal`, so the principal pull
        // is the buyer's ONLY vault debit; the trough checkpoint at that pull
        // (above) is therefore their last debit, and no post-refund re-stamp is
        // needed. The former oversized-offer refund + its #1817 r4 re-stamp are
        // gone with the over-funding path they served.

        // #597 — release the old lender's held-for-lender VPFI reservation
        // BEFORE the physical migration withdraws it from their vault below:
        // the #565 withdraw chokepoint would otherwise see the held as
        // encumbered and brick the withdraw. `loan.lender` is still the old
        // lender here (migrated below). No-op for a non-VPFI / never-reserved
        // loan. The full held is re-reserved on the new lender after the
        // position migrates (see end of this block).
        LibEncumbrance.releaseLenderProceeds(loanId, loan.lender);
        // #1503 design item 17 — release the seller's standing-intent live-
        // principal cap, exactly as the listed route has done since #393 v1-b.
        // The seller EXITS the loan here too: they take the sale proceeds and
        // hand the position to the buyer, so holding their cap until the buyer
        // eventually claims strands it against a claim the buyer might never
        // make. Keyed off the ORIGINATING intent so it frees the original
        // owner's counter and deletes the marker.
        //
        // Gated on the same cheap per-loan origin check, so a loan that came
        // from no intent skips the cross-facet hop entirely — no wasted gas, and
        // no dependency on `LenderIntentFacet` being routed.
        //
        // This is the guard-remembered-twice shape recorded on #1503: the
        // release exists, is correct, and was simply never applied to the direct
        // sibling — like the GTT expiry (#1772) and the offset guard (#1813).
        //
        // ...UNLESS the buyer IS the origin owner (Codex #1818 r1 P1): selling
        // to yourself through your own standing buy offer leaves you the lender
        // of a live intent loan, and releasing here would free its full
        // principal from your `MAX_EXPOSURE` cap while the exposure is still
        // real — a self-trade that mints headroom. The marker and the counter
        // are retained; the loan simply remains what it was, an intent fill
        // held by its origin owner.
        if (
            s.intentOrigin[loanId].owner != address(0) &&
            s.intentOrigin[loanId].owner != buyOffer.creator
        ) {
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    LenderIntentFacet.releaseIntentExposure.selector, loanId
                ),
                bytes4(0)
            );
        }
        // #998 S10 Class B (Codex fresh-round P2) — migrate the dedicated
        // active-held reservation off the OLD lender NOW, BEFORE the `priorHeld`
        // withdrawal below: `vaultWithdrawERC20` subtracts `encumbered[oldLender]`,
        // so a still-locked active-held reservation would revert a clean/de-listed
        // holder's sale. Moves the aggregate old → buyer (reads the old lender from
        // the live loan, still un-migrated here); covers every asset. No-op when
        // nothing was parked.
        LibEncumbrance.migrateActiveHeld(loanId, buyOffer.creator);

        // Migrate only the pre-existing heldForLender from old lender's vault to new lender's.
        // priorHeld was snapshotted before any shortfall deposits in this transaction.
        if (priorHeld > 0) {
            address payAsset = loan.assetType == LibVaipakam.AssetType.ERC20
                ? loan.principalAsset
                : loan.prepayAsset;
            // #597 Codex #672 P1 — withdraw the held from the STORED `loan.lender`,
            // NOT `msg.sender`. The held was deposited into `loan.lender`'s vault
            // at accrual and the #597 reservation (released just above) is keyed
            // there too. After a plain lender-NFT transfer (pre-consolidation),
            // `msg.sender` (the current NFT owner accepted by
            // `requireLenderNftOwner`) ≠ `loan.lender`; sourcing from `msg.sender`
            // would migrate the caller's OWN VPFI and leave the stored lender's
            // released-but-not-moved held unencumbered + drainable. In the common
            // sell-your-own-loan case `msg.sender == loan.lender` so this is
            // unchanged. (`completeLoanSale` already uses `originalLender`.)
            //
            // #597 Codex #672 P2 — the stored `loan.lender` may have been
            // sanctions-flagged after a plain lender-NFT transfer; they are
            // LOSING custody (their held VPFI is pushed OUT to the new lender),
            // so the Tier-1 vault gate must not brick this Tier-2 sale for the
            // unflagged seller. Open the address-scoped exemption around ONLY
            // this from-side withdrawal (same primitive as the #594 consolidation
            // move). The host is `nonReentrant`; cleared immediately after.
            // #2440 — both hops of the held migration are refused unless all
            // of it arrived, so `heldForLender` keeps naming exactly what the
            // buyer's vault holds.
            s.consolidationMoveFromUser = loan.lender;
            LibVaultOutflow.toDiamondExact(loan.lender, payAsset, priorHeld, loanId, OutflowReason.SALE);
            s.consolidationMoveFromUser = address(0);
            address newVault = LibFacet.getOrCreateVault(buyOffer.creator);
            LibDelivery.pushExact(payAsset, newVault, priorHeld);
            // T-051 — Diamond-side transfer to new lender's vault
            // ticks the protocolTrackedVaultBalance counter.
            LibVaipakam.recordVaultDeposit(buyOffer.creator, payAsset, priorHeld);
        }

        // #1123 — fail-closed position-movement gate BEFORE the burn/mint
        // migration: a registered-flagged current lender holder (or buyer) can't
        // move the position via this sale vehicle during an oracle outage. `from`
        // is the LIVE lender-position holder, captured before `migrateLenderPosition`
        // rewrites `loan.lender`/`loan.lenderTokenId`.
        // #1123 — the movement gate for this direct sale ran BEFORE the buyer's
        // vault operations above (block-both; see the comment at the principal
        // pull). No second gate needed here.
        // #1817 (Codex #1819 r1 P1) — snapshot the STORED lender before the
        // migration rewrites `loan.lender`: the held VPFI was withdrawn from
        // THEIR vault above (the #672 P1 rule), so theirs is the accumulator
        // the restamp below must refresh. After a plain lender-NFT transfer
        // (pre-consolidation) `msg.sender` is the current NFT holder, whose
        // vault this sale did not touch.
        address storedLender = loan.lender;
        // Migrate lender position: burn old NFT + mint new LoanInitiated NFT
        // for Noah, update loan.lender and loan.lenderTokenId in one place.
        // (#998 S10 Class B — `migrateLenderPosition` carries the dedicated
        // active-held reservation to the buyer internally.)
        LibLoan.migrateLenderPosition(loanId, buyOffer.creator, seller);

        // #597 — re-reserve the held-for-lender VPFI on the NEW lender, where it
        // now physically lives (pre-existing `priorHeld` migrated above + this tx's
        // `shortfall` deposit). `loan.lender` is now the new lender. Released to the
        // new lender at claim. Gated on VPFI (held is in the principal asset;
        // NFT-rental prepay can't be VPFI — D-2).
        //
        // #998 S10 Class B (Codex fresh-round P2) — re-reserve only the
        // NON-active-held slice: the Class B active-held portion
        // (`heldForLenderEncumbered`) was already migrated to the buyer in its
        // dedicated ledger above, so re-reserving the FULL `heldForLender` here
        // would DOUBLE-count that slice and understate the buyer's VPFI free
        // balance until claim. The active portion is always a subset of the total
        // held (each park ticks both), so the subtraction can't underflow.
        if (loan.principalAsset == s.vpfiToken) {
            uint256 nonActiveHeld = s.heldForLender[loanId] -
                s.heldForLenderEncumbered[loanId];
            LibEncumbrance.encumberLenderProceeds(
                loanId, loan.lender, loan.principalAsset, nonActiveHeld
            );
        }

        // Old lender forfeits interaction rewards to treasury; new lender
        // gets a fresh entry covering the residual loan window. #1067 — routed
        // through the `transferLenderRewardEntry` self-hook so the O(1) transfer
        // body lives on InteractionRewardsFacet, off this EIP-170-tight facet.
        // ATOMIC with the settlement since #1503 item 12 — see `_rewardHook`
        // for why a failure here must not settle silently.
        _rewardHook(
            abi.encodeWithSelector(
                InteractionRewardsFacet.transferLenderRewardEntry.selector,
                loanId,
                buyOffer.creator
            )
        );

        // Mark buyOffer accepted
        buyOffer.accepted = true;
        LibMetricsHooks.onOfferAccepted(buyOffer.id);

        // Burn the consumed offer's position NFT (stale "Offer Created" artifact)
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.retirePosition.selector,
                buyOffer.positionTokenId
            ),
            NFTBurnFailed.selector
        );

        // #2527 — name the consumed offer, the way the accept path does.
        emit OfferAccepted(
            buyOffer.id,
            seller,
            loanId,
            loan.principal,
            loan.principal,
            true
        );
        emit LoanSold(
            loanId,
            seller,
            buyOffer.creator,
            shortfall,
            loan.lenderTokenId,
            loan.interestRateBps,
            loan.durationDays,
            uint64(LibLoanClock.maturity(loan))
        );
    }

    /// @dev The direct sale's admission, read-only: every refusal
    ///      {sellLoanViaBuyOffer} raises before it moves money, for `seller`
    ///      selling `loanId` into `buyOfferId`, except the seller's reviewed
    ///      bounds. Returns the rate shortfall the seller pays the buyer out of
    ///      the principal (the seller nets `principal - shortfall`).
    function _requireSaleAdmissible(uint256 loanId, uint256 buyOfferId, address seller)
        private
        view
        returns (uint256 shortfall)
    {
        // #1841 — every loan- and caller-level refusal of this route is
        // classified ONCE, in `SaleExitVerdictFacet`, which the lender exit
        // chooser reads too: the global and per-asset pauses, the Tier-1
        // screen of the caller and the fail-closed screen of the holder, that
        // the caller holds the lender position (authority binds to the current
        // lender-NFT owner), an Active loan, an ERC-20 principal (an NFT rental
        // needs custody transfer, not supported), no live listing (#951 — a
        // live Option-2 listing has already native-locked the lender NFT, so a
        // swap-in here would double-sell the position), no live borrower offset
        // (#1503 item 21 — a second settlement would race the one in flight),
        // a loan before maturity (#1923), the held-balance vault, and sale
        // admission (#1503 PR-E — the incoming lender never underwrote this
        // loan, so the sale must clear the same solvency floor the loan's own
        // admission did). It reverts with the first refusal, the same error
        // the verdict reports, before any vault work.
        SaleExitVerdictFacet(address(this)).requireSaleExitOpen(
            loanId, seller, SaleExitVerdictFacet.SaleRoute.Direct
        );
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];

        LibVaipakam.Offer storage buyOffer = s.offers[buyOfferId];
        if (
            buyOffer.offerType != LibVaipakam.OfferType.Lender ||
            buyOffer.accepted
        ) revert InvalidSaleOffer();
        // #1503 (design item 10) — GTT expiry. This path checked the offer's
        // TYPE and `accepted` flag but never its deadline, so a lender offer
        // past `expiresAt` and not yet permissionlessly cancelled stayed
        // consumable: the seller could withdraw the creator's still-vaulted
        // principal and mark the offer accepted AFTER the window that creator
        // consented to had closed. Every fill / match path enforces this
        // lazily (the storage row outlives `expiresAt` — there is no keeper
        // sweep), and this one was the gap.
        //
        // NUMBERING — this comment said "item 8" until it was corrected.
        // #1503 renumbered mid-thread on 2026-07-31: two instant-sell items
        // were inserted as 6 and 7, pushing NFT-identity / duration / expiry
        // to 8 / 9 / 10. Expiry is 10. The collateral-identity guard further
        // down is the real item 8, so the stale label had one file using
        // "item 8" for two different consent guards. The issue BODY still
        // carries the pre-renumber numbers; the comments from 2026-07-31
        // 09:44 onward carry these.
        //
        // Placed before the offset-vehicle check and every lien release or
        // vault movement below, so an expired offer costs the caller a cheap
        // revert and moves nothing. Routes through `LibVaipakam.isOfferExpired`
        // so the GTC sentinel (`expiresAt == 0`, never expires) keeps living in
        // one place rather than being re-derived here.
        if (LibVaipakam.isOfferExpired(buyOffer)) {
            revert OfferExpired(buyOfferId, buyOffer.expiresAt);
        }
        // #3443 — the buy offer's terms must have stood the minimum age, so a
        // buyer cannot post or re-price it and have it taken in the same block.
        LibTiming.requireOfferAged(buyOfferId, buyOffer);
        // #3358 — the buyer posted this offer as a maker, so its price-move
        // guard holds here as on every other fill. The sale opens no loan, so
        // loan creation's check never sees it; this is that check. Before any
        // lien release or vault movement below.
        LibOfferPriceGuard.requireClear(s, buyOfferId, 0);
        // #1001 (S3, Codex #1070 r5 P2) — a linked Preclose Option-3 offset offer
        // is a Lender offer, so it would otherwise pass the shape check above and
        // be consumable here. Consuming it via the direct swap-in marks it
        // accepted + burns its position NFT WITHOUT the `acceptOffer` auto-complete
        // hook that fires `completeOffsetInternal` — stranding the offset link +
        // the borrower NFT lock. An offset offer must settle only through the
        // direct `acceptOffer` path; reject it as a sale vehicle here, same as the
        // matcher rejects it (`OffsetVehicleNotMatchable`).
        if (s.offsetOfferToLoanId[buyOfferId] != 0) revert InvalidSaleOffer();
        // #3328 — a collection offer is not a standing buy offer.
        if (s.collectionOffer[buyOfferId].set.kind != LibVaipakam.CollateralSetKind.None) {
            revert IVaipakamErrors.CollectionParentNotFillable(buyOfferId);
        }
        // #1503 design item 21 — and note this is a DIFFERENT question from the
        // line above, which is why the gap survived review: that one asks "is the
        // OFFER I am consuming an offset vehicle" (`offsetOfferToLoanId[offerId]`),
        // this one asks "does the LOAN I am selling have a live offset on it"
        // (`loanToOffsetOfferId[loanId]`). Same mapping family, opposite subject;
        // the first reads like the second at a glance.
        //
        // The listing sibling has refused this since #1001 (S3, Codex #1070) for
        // the same reason, which applies at least as sharply here: a sale is a
        // second SETTLEMENT of a loan that already has one in flight, and the two
        // would race. Note what this is NOT — a bare transfer of the lender NFT
        // stays allowed on purpose, because the offset locks only the borrower
        // position and `_completeOffsetImpl` re-anchors to whoever holds the
        // lender side when it settles. Ownership changing is fine; a second
        // settlement is not.
        //
        // The direct sale is the sharper case because it settles inside a single
        // transaction — there is no listing window during which anyone could
        // notice the offset and cancel.
        //
        // Every other mutator of this class already guards it: `PrecloseFacet`
        // (a second offset), `PrepayListingFacet`, and `createLoanSaleOffer`.
        // #1841 — the loan-side refusal (`loanToOffsetOfferId[loanId]`) is the
        // sale-exit verdict's, checked at the top of this function.
        // T-407-C (#566) Codex P2 — the loan sale consumes the buy offer
        // in full, so it must be a clean SINGLE-VALUE, UNFILLED offer:
        //   • Ranged (effective amountMax > amount): the offer pre-vaults
        //     and liens the ceiling, but the refund below only returns
        //     `amount - principal`, stranding `amountMax - amount` in the
        //     seller's vault with no cancel path (the offer is marked
        //     accepted here).
        //   • Partially filled (amountFilled > 0): only the residual is
        //     vaulted, so the full-amount principal + refund withdrawals
        //     would revert, or over-consume the seller's unrelated free
        //     balance.
        // Both shapes stay usable for ordinary matching — just not as a
        // loan-sale vehicle. With this guard the existing refund
        // (`amount - principal`) is provably exact (vault holds exactly
        // `amount`).
        {
            uint256 effMax = buyOffer.amountMax == 0
                ? buyOffer.amount
                : buyOffer.amountMax;
            if (effMax != buyOffer.amount || buyOffer.amountFilled != 0) {
                revert InvalidSaleOffer();
            }
        }
        // Enforce same asset types as original loan (README General Rules: lending, collateral, prepay)
        if (buyOffer.lendingAsset != loan.principalAsset)
            revert InvalidSaleOffer();
        if (buyOffer.collateralAsset != loan.collateralAsset)
            revert InvalidSaleOffer();
        if (buyOffer.collateralAssetType != loan.collateralAssetType)
            revert InvalidSaleOffer();
        if (buyOffer.prepayAsset != loan.prepayAsset) revert InvalidSaleOffer();

        // #1912 (#1503 items 7 + 8) — BUYER-side term binding. Everything above
        // this point, and the borrower-favourability block below, protects
        // `alice` from Noah's terms. Nothing protected Noah from the LOAN's.
        //
        // The listed route has no such gap, and not because it carries more
        // comparisons: `EarlyWithdrawalFacet._buildSaleParams` MIRRORS these
        // exact fields off the loan onto the sale vehicle, so its buyer reviews
        // and signs the position's real behaviour and cannot be handed
        // anything else. That mirroring is #1503 design item 23, landed in
        // #1779. Items 7 + 8 are the same defect on this route, and it stayed
        // open because this path consumes an offer authored for a HYPOTHETICAL
        // loan — there is nothing to mirror onto, so the terms must be
        // reconciled instead.
        //
        // ProjectDetailsREADME §9 makes closing it mandatory rather than
        // optional: "These rules bind both sale routes identically. A rule that
        // applied to the direct sale and not to the listed sale's completion
        // would let the same position be sold on different economics depending
        // on which door it left by." Leaving this open IS that divergence — the
        // same position sells with the buyer's behavioural terms honoured
        // through one door and discarded through the other.
        //
        // EQUALITY, not a favourability direction. The listed route's buyer
        // receives precisely the loan's values, so a directional rule here
        // would let this door deliver terms the other door structurally never
        // could — parity is the requirement, and parity is exact. That also
        // rules out the "buyer inherits something stricter, so allow it"
        // shortcut: a buyer who authored `allowsPartialRepay = true` and
        // silently receives `false` still holds a position they did not
        // author.
        //
        // Safe as a one-shot comparison because all four behavioural terms are
        // IMMUTABLE for the loan's lifetime — `LoanFacet` writes them once at
        // initiation and nothing in `src/` writes them again (the same
        // reasoning `_buildSaleParams` records for mirroring at listing time
        // rather than binding at acceptance). Principal is the field that
        // genuinely needs a live read; these are not like principal.
        //
        // `creatorFull` / `creatorMaxCStar` are deliberately NOT here.
        // `_buildSaleParams` does not mirror them either, so binding them on
        // this route alone would break the same parity rule in the opposite
        // direction. Full-tariff authorization on a sale is its own question
        // (#1503 item 22), not part of this one.
        //
        // MAINTENANCE, stated plainly because the honest version is weaker
        // than the one a reader will assume. This set is enumerated by hand
        // and there is NO compiler-enforced pin to `_buildSaleParams`. Each
        // field below has an execution test that fails if its check is
        // removed, and a further test asserts a listed-route vehicle passes
        // every check here — but that direction only catches this route
        // binding MORE than the other, not less. A behavioural term added to
        // `_buildSaleParams` and forgotten here fails no test, which is
        // exactly how items 7 + 8 outlived item 23's fix. Adding one there
        // means adding it here in the same diff; a source-text guard was
        // considered and rejected for the reason `CLAUDE.md` records about
        // the withdrawn step-4c parser — a check that cannot actually prove
        // the property reports a green it has not earned, which on a
        // consent boundary is worse than no check.
        if (buyOffer.useFullTermInterest != loan.useFullTermInterest)
            revert SaleOfferTermsDisagree(0);
        if (buyOffer.allowsPartialRepay != loan.allowsPartialRepay)
            revert SaleOfferTermsDisagree(1);
        if (buyOffer.allowsPrepayListing != loan.allowsPrepayListing)
            revert SaleOfferTermsDisagree(2);
        if (buyOffer.periodicInterestCadence != loan.periodicInterestCadence)
            revert SaleOfferTermsDisagree(3);
        // Item 8 — collateral / lending-asset IDENTITY. A no-op on ERC-20 legs
        // (both sides 0) and load-bearing on NFT legs, where a lender offer's
        // `collateralTokenId` is a specific demand rather than a wildcard:
        // `OfferAcceptFacet` pulls the borrower's collateral by exactly that id,
        // and its acceptance binding already enforces it as
        // `OfferTermsMismatch(11)` on the ordinary origination path.
        if (buyOffer.collateralTokenId != loan.collateralTokenId)
            revert SaleOfferTermsDisagree(4);
        if (buyOffer.collateralQuantity != loan.collateralQuantity)
            revert SaleOfferTermsDisagree(5);
        if (buyOffer.tokenId != loan.tokenId)
            revert SaleOfferTermsDisagree(6);
        if (buyOffer.quantity != loan.quantity)
            revert SaleOfferTermsDisagree(7);

        // Borrower-favorability + buyer-exposure: Noah's terms must not worsen
        // alice's position, and the position must fit inside what Noah authored
        // (README Section 9).
        {
            // #1923 (#1503 item 9) — the buyer's authored duration is a CEILING
            // on how long they consent to be locked, NOT the loan's term. A sale
            // never moves the loan's maturity (fixed at origination), so the
            // buyer inherits the remaining exposure as-is; it must fit within
            // their authored duration. This replaces the old
            // `buyOffer.durationDays > remainDays` check, which was inverted —
            // it refused offers LONGER than remaining (harmless: the loan is not
            // re-termed) while admitting a SHORT offer into a long position, the
            // over-exposure this item is about. One-directional like the
            // inherited risk-terms / fee rules: a shorter remaining term than
            // authored is the better position and stays sellable. Measured off
            // the maturity TIMESTAMP, not floored whole days, so a fill cannot
            // slip up to ~24h past the buyer's authored window.
            uint256 maturity = LibLoanClock.maturity(loan);
            // #1923 (Codex #1929 r1 P1) — refuse a sale at or past maturity.
            // The one-directional check below floors remaining exposure at 0, so
            // without this an overdue-but-still-Active loan (throughout grace, or
            // after it until default is triggered) would pass EVERY positive
            // offer and let the seller hand off an already-matured position. The
            // old `durationDays > remainDays` guard caught this incidentally
            // (remainDays hit 0, so any positive offer reverted); the maturity
            // check makes it explicit, matching the listed route's
            // `SaleLoanPastMaturity` refusal at the same boundary.
            // #1841 — the sale-exit verdict refused this first; kept so the
            // subtraction below cannot underflow.
            if (block.timestamp >= maturity) revert SaleLoanPastMaturity();
            uint256 liveRemainingSecs = maturity - block.timestamp;
            uint256 authoredSecs = uint256(buyOffer.durationDays) * 1 days;
            if (liveRemainingSecs > authoredSecs)
                revert SaleExposureExceedsAuthoredDuration(
                    liveRemainingSecs, authoredSecs
                );
            if (buyOffer.collateralAmount > loan.collateralAmount)
                revert InvalidSaleOffer();
        }

        // #1921 (#1503 item 5) — resolve the loan's CURRENT borrower once. The
        // borrower position NFT may have changed hands since origination, so the
        // stored `loan.borrower` is stale; both the self-buy guard and the
        // compliance recheck below key on the live holder. Same resolution the
        // listed route does in `LoanFacet.initiateLoan` (Codex #959 round-8 P1).
        address currentBorrower = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        // Reject the loan's OWN current borrower buying the lender side of their
        // own debt: that migrates the lender onto the borrower, leaving an Active
        // loan with `lender == borrower` (a party owing itself — breaks
        // claim/repay accounting, after which `RepayFacet` rejects that wallet's
        // ordinary repayment). The exit for a borrower is repay / preclose, never
        // buying their own debt's lender side. The listed route enforces this in
        // `LoanFacet.initiateLoan`; this direct route had no equivalent.
        if (buyOffer.creator == currentBorrower)
            revert SaleBuyerIsBorrower(loanId, currentBorrower);

        // ── Sanctions & KYC: new lender (Noah) must pass normal initiation checks ─
        // #1921 — validate the buyer against the loan's LIVE counterparty (the
        // current borrower holder), not the stale `loan.borrower`. The generic
        // offer KYC/country checks cover only lender-vs-buyer, not the borrower
        // whose live loan the buyer is stepping into. No-op on the retail deploy
        // (KYC/country off); load-bearing on the industrial fork where a
        // borrower's tier/country may have degraded since origination. Mirrors
        // the Option-2 (`initiateLoan`) sale-vehicle compliance recheck.
        LibCompliance.enforceCountryAndKyc(
            address(this),
            buyOffer.creator,
            currentBorrower,
            loan.principalAsset,
            loan.principal,
            loan.collateralAsset,
            loan.collateralAmount
        );

        // #671 phase 2 (Codex #729 r4) — re-gate the BUYER against the loan's
        // asset pair. This direct Option-1 sale bypasses acceptOffer /
        // initiateLoan, so the accept-time progressive-risk gate in LoanFacet
        // never runs; without this re-check a buy offer authored before the gate
        // was enabled (or whose creator has since down-tiered, revoked the pair
        // consent, or gone stale after a terms bump) could still step into an
        // illiquid- or mid-tier-backed live loan. Extracted to a helper so the
        // PairId locals do not add to this function's (already deep) stack frame.
        _assertBuyerRiskAccess(s, loan, buyOffer.creator);

        // ── Net settlement (README Section 9, Option 1) ────────────────────
        // Noah's principal is the only inflow. #1209 (owner decision
        // 2026-10-28, "seller keeps a claim") — the seller no longer forfeits
        // the interest they earned and were not yet paid: {LibLoan.
        // migrateLenderPosition} below records it as a seller claim on the
        // loan, paid first from the borrower's later interest
        // ({LibInterestLedger}). The seller's only cost is the RATE SHORTFALL,
        // and the treasury takes nothing at sale (its yield fee is taken once,
        // on each interest slice, when paid):
        //   toNoahHeld = shortfall                 (compensates Noah)
        //   toLiam     = principal - shortfall
        // #641 / #668 / #935 — the remaining term runs from the interest clock
        // to the pause-moved end ({LibLoanClock.interestTermEnd}), as on the
        // listed route.
        uint256 remainingSecs = LibLoanClock.remainingInterestSeconds(loan, block.timestamp);
        uint256 originalRemainingInterest =
            LibEntitlement.proRataInterestSeconds(loan.principal, loan.interestRateBps, remainingSecs);
        uint256 newRemainingInterest =
            LibEntitlement.proRataInterestSeconds(loan.principal, buyOffer.interestRateBps, remainingSecs);

        shortfall = newRemainingInterest > originalRemainingInterest
            ? newRemainingInterest - originalRemainingInterest
            : 0;

        // #1923 (#1503 item 15) — EXACT match, not a floor. The buy offer is
        // single-valued (ranged/partial rejected above) and is consumed WHOLE
        // (marked accepted + position-NFT burned below), so an offer whose
        // amount exceeds the principal would place the buyer in a smaller
        // position than they authored while burning their offer. The listed
        // route builds its vehicle at exactly `loan.principal`, so an
        // over-funded fill here is the door-dependent divergence §9 forbids.
        // `amount < principal` still cannot fund the sale; `amount > principal`
        // is now refused rather than silently refunded — which makes the old
        // excess-refund path below unreachable, so it has been removed.
        if (buyOffer.amount != loan.principal)
            revert SaleAmountNotExactPrincipal(buyOffer.amount, loan.principal);
        // If the shortfall exceeds what Noah brings, net settlement cannot
        // complete — liam would owe tokens we never collected from him.
        if (shortfall > loan.principal) revert RateShortfallTooHigh();
        // #3339 — a seller whose positions are under the holder lock sells
        // only at the loan's own terms: no shortfall out of their principal.
        LibProtectedAccount.requireLockedSaleFloor(seller, shortfall);
        // The buyer's half of the position-move gate, read-only: the sale's
        // own call to the gate refuses exactly this and may also clear a
        // stale registry entry. (The holder's half is in the exit verdict.)
        if (LibVaipakam.positionMovePartyBlocked(buyOffer.creator)) {
            revert LibVaipakam.SanctionedAddress(buyOffer.creator);
        }
    }

    /// @dev #1067 — reward transfer self-call; the O(1) transfer body lives
    ///      on {InteractionRewardsFacet}. #1503 item 12 made it atomic with
    ///      the settlement (a failed call bubbles) — see the body comment.
    function _rewardHook(bytes memory data) private {
        // #1503 item 12 — ATOMIC with settlement, no longer best-effort; see
        // the listed route's twin for the full rationale (the quote's
        // forfeiture disclosure makes this a kept promise, and the transfer
        // body cannot revert on a properly-cut diamond, so what bubbles is
        // deploy drift — the case that must not settle silently).
        (bool ok, bytes memory ret) = address(this).call(data);
        if (!ok) {
            if (ret.length > 0) {
                assembly {
                    revert(add(32, ret), mload(ret))
                }
            }
            revert RewardMigrationFailed();
        }
    }
}
