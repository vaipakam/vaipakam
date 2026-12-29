// src/libraries/LibInterestLedger.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibEntitlement} from "./LibEntitlement.sol";
import {LibFacet} from "./LibFacet.sol";
import {LibAdvance} from "./LibAdvance.sol";
import {LibMetricsHooks} from "./LibMetricsHooks.sol";
import {LibMarketLedger} from "./LibMarketLedger.sol";
import {LibLoanLien} from "./LibLoanLien.sol";
import {SellerClaimFacet} from "../facets/SellerClaimFacet.sol";
import {LenderRecoveryFacet} from "../facets/LenderRecoveryFacet.sol";

/**
 * @title LibInterestLedger
 * @author Vaipakam Developer Team
 * @notice #1808 + #1209 — the ONE book of the interest an ERC-20 loan's lender
 *         side has earned and not yet been paid, the ONE writer of the two
 *         fields that price it: `loan.principal` and `loan.interestRateBps`,
 *         and the ONE writer of an interest-accrual restart
 *         ({restartAccrual}, #3779).
 *
 * @dev    Per loan there is one record for the CURRENT lender-position holder
 *         ({LibVaipakam.InterestLedger}) and a short list of seller claims
 *         ({LibVaipakam.SellerInterestClaim}), oldest first. The rules
 *         (docs/DesignsAndPlans/LenderSaleSellerInterestClaimDesign.md):
 *
 *         - **Checkpoint** ({touch}): interest from the last checkpoint to now,
 *           priced seconds-precise at the principal and rate in force over that
 *           segment, is added to the holder's earned figure. It runs before
 *           every principal or rate change ({reducePrincipal}, {setRate},
 *           {writeOffPrincipal}), at every sale ({recordSale}) and at every
 *           interest payout ({paySellersFirst}). Because principal and rate
 *           change only through this library, each segment is priced on the
 *           terms that were actually in force over it.
 *         - **Payout**: interest the borrower pays towards the lender side pays
 *           the open seller claims first, oldest first, each up to what it is
 *           owed, then the holder ({holderPaid}). A share held fail-closed for
 *           a flagged holder is not paid to them in this sense, so the caller
 *           does not report it and the holder's earned figure keeps it.
 *         - **Sale** ({recordSale}): the seller's earned figure becomes a
 *           seller claim and the buyer starts at zero. At most
 *           {MAX_SELLER_CLAIMS} claims are open per loan.
 *
 *         NFT rentals carry no ledger: a rental position cannot be sold
 *         (`SaleExitVerdictFacet` refuses it on both routes), so nothing here
 *         runs for one. The setters still write the field for any loan.
 *
 *         The seller payouts themselves (vault deposits, the reservation, the
 *         terminal split and the claim) live on {SellerClaimFacet}: this
 *         library is inlined into every facet that changes principal or rate
 *         or pays interest, so it carries only the bookkeeping and one
 *         self-call, made only when a seller claim is open.
 */
library LibInterestLedger {
    /// @notice The most seller claims a loan may carry open at once. Every
    ///         interest payout walks them, so the bound is a gas bound; a
    ///         seller who resold the position to themselves cannot grow it.
    uint256 internal constant MAX_SELLER_CLAIMS = 4;

    /// @notice A sale would open more seller claims than {MAX_SELLER_CLAIMS}.
    ///         It lifts as older claims are paid.
    error SellerClaimsFull(uint256 loanId, uint256 openClaims);

    /// @notice A sale turned the seller's earned interest into a claim.
    /// @param grossAdded The interest this sale moved into the claim.
    /// @param grossOwed  What the claim is owed after this sale (a seller who
    ///                   sells the position again while their own claim is the
    ///                   newest has the two merged).
    /// @param openClaims The number of open claims after this sale.
    /// @custom:event-category state-change/claim-mutation
    event SellerInterestClaimRecorded(
        uint256 indexed loanId,
        address indexed seller,
        uint256 grossAdded,
        uint256 grossOwed,
        uint256 openClaims
    );

    /// @notice One seller's share of an interest payout or a terminal split.
    /// @param seller The seller.
    /// @param gross  The gross interest taken off their claim.
    /// @param net    What they are paid for it, net of the fee.
    struct SellerShare {
        address seller;
        uint256 gross;
        uint256 net;
    }

    // ─── Reads ─────────────────────────────────────────────────────────────

    /// @notice Interest earned on `loan` between its last checkpoint and now,
    ///         at its current principal and rate.
    function accruedSinceTouch(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan
    ) internal view returns (uint256) {
        if (!_accrues(loan)) return 0;
        uint256 from = _touchedAt(s.interestLedger[loan.id], loan);
        if (block.timestamp <= from) return 0;
        return LibEntitlement.proRataInterestSeconds(loan.principal, loan.interestRateBps, block.timestamp - from);
    }

    /// @notice What the current holder has earned and not been paid, as of now.
    function holderEarnedNow(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan
    ) internal view returns (uint256) {
        if (loan.assetType != LibVaipakam.AssetType.ERC20) return 0;
        return s.interestLedger[loan.id].holderEarnedGross + accruedSinceTouch(s, loan);
    }

    /// @notice The principal the lender side is owed, which a terminal split
    ///         ranks first. Follows every repayment but not a write-off.
    function principalOwed(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan
    ) internal view returns (uint256) {
        LibVaipakam.InterestLedger storage l = s.interestLedger[loan.id];
        return l.touchedAt == 0 ? loan.principal : l.principalOwed;
    }

    /// @notice The principal `loan` opened with, whatever was repaid since.
    function openedPrincipal(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan)
        internal
        view
        returns (uint256 opened)
    {
        opened = s.openedPrincipal[loan.id];
        if (opened == 0) opened = loan.principal;
    }

    /// @notice Whether a sale by `seller` would find room for its claim: the
    ///         list is below {MAX_SELLER_CLAIMS}, or `seller` holds the newest
    ///         claim (the two merge). The sale verdict reads this.
    function saleClaimRoom(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        address seller
    ) internal view returns (bool) {
        LibVaipakam.SellerInterestClaim[] storage claims = s.sellerInterestClaims[loanId];
        uint256 n = claims.length;
        return n < MAX_SELLER_CLAIMS || claims[n - 1].seller == seller;
    }

    /// @notice The gross interest the open seller claims on `loanId` are owed,
    ///         at most `cap`: the part of an interest slice of `cap` that goes
    ///         to past sellers before the holder. The yield-fee discount reads
    ///         it, so a holder's discount never prices a seller's interest.
    function sellersPart(LibVaipakam.Storage storage s, uint256 loanId, uint256 cap)
        internal
        view
        returns (uint256 owed)
    {
        LibVaipakam.SellerInterestClaim[] storage claims = s.sellerInterestClaims[loanId];
        for (uint256 i; i < claims.length && owed < cap; ++i) owed += claims[i].grossOwed;
        if (owed > cap) owed = cap;
    }

    /// @notice Who, if anyone, stops a sale by `seller` from paying out the
    ///         interest parked for a frozen holder: the loan's recorded frozen
    ///         lender-side claimant when that is a different address and the
    ///         position-move gate still blocks it (flagged, or unverifiable
    ///         after a confirmed flag). Parked funds wait on that recorded
    ///         address whoever holds the position, so the sale is refused
    ///         rather than paying them to another wallet. A frozen `seller`
    ///         is not a blocker: the share lands locked in their own vault and
    ///         `claimAsSeller` screens them fail-closed. The sale and the sale
    ///         verdict both read this.
    function parkedSaleBlocker(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        address seller
    ) internal view returns (address) {
        if (s.interestLedger[loanId].parkedInterestNet == 0) return address(0);
        address frozen = s.sanctionsLockedLenderClaimant[loanId];
        if (frozen == address(0) || frozen == seller) return address(0);
        return LibVaipakam.positionMovePartyBlocked(frozen) ? frozen : address(0);
    }

    /// @notice The part of what `loanId`'s holder earned that the borrower has
    ///         paid already and that waits in the held balance: gross, and as
    ///         held (after the platform's fee). Never more than the held
    ///         balance carries; what is past it stays earned and unpaid. The
    ///         sale's payment to the seller and the public read both ask it.
    function heldInterest(LibVaipakam.Storage storage s, uint256 loanId)
        internal
        view
        returns (uint256 gross, uint256 net)
    {
        LibVaipakam.InterestLedger storage l = s.interestLedger[loanId];
        (gross, net) = (l.parkedInterestGross, l.parkedInterestNet);
        uint256 held = s.heldForLender[loanId];
        if (net > held) (gross, net) = ((gross * held) / net, held);
    }

    /// @notice Whether `loanId`'s lender claim row still waits in its payer's
    ///         vault while someone else is owed a part of it when it arrives:
    ///         a past seller, or the slot owner of an advance. Until then the
    ///         holder's part of it is not known, and a view must say so.
    function rowWaitsToBeShared(LibVaipakam.Storage storage s, uint256 loanId) internal view returns (bool) {
        return s.parkedLenderLeg[loanId].payer != address(0)
            && (s.sellerInterestClaims[loanId].length != 0 || LibAdvance.owed(s, loanId));
    }

    /// @notice What the holder's claim on `loanId`'s lender claim row pays
    ///         them: the row less the part the terminal split moves to the
    ///         open seller claims. Every view that shows the holder their
    ///         claim reads this, so no surface shows the sellers' share as the
    ///         holder's. A row that still waits is stated whole: see
    ///         {rowWaitsToBeShared}.
    function holderClaimAmount(LibVaipakam.Storage storage s, uint256 loanId)
        internal
        view
        returns (uint256)
    {
        uint256 amount = s.lenderClaims[loanId].amount;
        if (s.sellerInterestClaims[loanId].length == 0) return amount;
        return amount - LenderRecoveryFacet(address(this)).getSellersShareOfLenderClaim(loanId);
    }

    // ─── Checkpoint and the single writer ──────────────────────────────────

    /// @notice Opens the ledger of a loan being originated, at its start time,
    ///         principal and rate. Origination is the one place `loan.principal`
    ///         and `loan.interestRateBps` are written outside this library.
    function open(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan) internal {
        LibVaipakam.InterestLedger storage l = s.interestLedger[loan.id];
        l.touchedAt = loan.startTime;
        l.holderEarnedGross = 0;
        l.principalOwed = loan.principal;
    }

    /// @notice Folds the interest earned since the last checkpoint into the
    ///         holder's earned figure. No-op for a non-ERC-20 loan.
    /// @dev    A ledger that was never opened opens here at the loan's start
    ///         time and current principal. That is exact, not a guess: neither
    ///         field can have changed since origination without passing through
    ///         this library, which checkpoints first.
    function touch(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan) internal {
        if (loan.assetType != LibVaipakam.AssetType.ERC20) return;
        LibVaipakam.InterestLedger storage l = s.interestLedger[loan.id];
        if (l.touchedAt == 0) {
            l.touchedAt = loan.startTime;
            l.principalOwed = loan.principal;
        }
        // Only an open loan accrues ({_accrues}). A terminal loan keeps its
        // checkpoint and earns nothing more.
        if (_accrues(loan) && block.timestamp > l.touchedAt) {
            l.holderEarnedGross += LibEntitlement.proRataInterestSeconds(
                loan.principal, loan.interestRateBps, block.timestamp - l.touchedAt
            );
            l.touchedAt = uint64(block.timestamp);
        }
    }

    /// @notice Lowers `loan.principal` by `cleared`, checkpointing the old
    ///         principal first, and lowers the owed principal by `delivered`:
    ///         the part of the repaid principal that reached the lender side
    ///         now (the holder, or the held balance the holder's claim pays).
    /// @dev    The two differ on purpose. The borrower's debt falls by what the
    ///         step cleared; the holder is owed principal until it is paid to
    ///         them. Principal a step leaves in the terminal lender claim row
    ///         (a full internal match) is NOT delivered: the terminal split
    ///         ranks the holder's principal first out of that row, so it must
    ///         still count as owed there. A cost the step took out of the
    ///         repaid principal (a matcher's incentive) is not delivered
    ///         either, so the holder's principal still ranks ahead of the
    ///         seller claims for it. The caller pins `cleared <= loan.principal`.
    function reducePrincipal(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        uint256 cleared,
        uint256 delivered
    ) internal {
        touch(s, loan);
        if (cleared != 0 && s.openedPrincipal[loan.id] == 0) s.openedPrincipal[loan.id] = loan.principal;
        loan.principal -= cleared;
        LibMarketLedger.syncLoan(s, loan); // Lent follows the open principal.
        // #3710 — a step that cleared more than it delivered lowered what the
        // lender is owed: value left the lender position. A fully delivered
        // reduction only changes a rendered figure.
        if (delivered < cleared) LibPositionNFT.markLoanValueOut(loan.id);
        else LibPositionNFT.refreshLoan(loan.id);
        if (loan.assetType != LibVaipakam.AssetType.ERC20) return;
        LibVaipakam.InterestLedger storage l = s.interestLedger[loan.id];
        l.principalOwed = l.principalOwed > delivered ? l.principalOwed - delivered : 0;
        if (cleared != 0) LibLoanLien.follow(loan.id); // The vault's lien record too.
    }

    /// @notice `principal` of a repayment is set aside in its payer's vault
    ///         because the token refused the lender's: the borrower's debt
    ///         falls by it ({reducePrincipal}, which every such step runs
    ///         too), and the holder is still owed it until it reaches them.
    /// @dev    The two may run in either order in one step: the checkpoint is
    ///         taken first in both, so the owed figure ends where it started.
    function principalSetAside(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan, uint256 principal)
        internal
    {
        if (principal == 0 || loan.assetType != LibVaipakam.AssetType.ERC20) return;
        touch(s, loan);
        s.interestLedger[loan.id].principalOwed += principal;
    }

    /// @notice `principal` reached the lender side: principal set aside
    ///         earlier ({principalSetAside}), or the holder's part of what the
    ///         loan's end recovered. The holder is owed that much less.
    function principalReached(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan, uint256 principal)
        internal
    {
        if (principal == 0 || loan.assetType != LibVaipakam.AssetType.ERC20) return;
        touch(s, loan);
        LibVaipakam.InterestLedger storage l = s.interestLedger[loan.id];
        l.principalOwed = l.principalOwed > principal ? l.principalOwed - principal : 0;
    }

    /// @notice Zeroes `loan.principal` for a shortfall written off at a
    ///         terminal. The owed principal is KEPT: it was not repaid, and the
    ///         holder's claim on what the loan recovers ranks it first.
    function writeOffPrincipal(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan) internal {
        touch(s, loan);
        loan.principal = 0;
        LibMarketLedger.syncLoan(s, loan); // Lent follows the open principal.
        // #3710 — a write-off lowers what the lender is owed.
        LibPositionNFT.markLoanValueOut(loan.id);
        LibLoanLien.follow(loan.id); // The vault's lien record too.
    }

    /// @notice Sets `loan.interestRateBps`, checkpointing the old rate first.
    function setRate(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        uint256 newRateBps
    ) internal {
        touch(s, loan);
        loan.interestRateBps = newRateBps;
        // #3710 — a terms change (a rate, and the term that comes with it at
        // an extension or a handover) can raise what the borrower owes or
        // lower what the lender is owed: marked whatever its direction.
        LibPositionNFT.markLoanValueOut(loan.id);
    }

    // ─── Accrual restart ───────────────────────────────────────────────────

    /// @notice #3779 — the ONE writer of a loan's interest-accrual restart:
    ///         close the segment whose gross interest is `grossInterest`,
    ///         return what of it is still due, and start a new segment now.
    /// @dev    The segment's settled interest (`interestSettled`) is netted
    ///         against the gross ({LibEntitlement.splitSettledInterest}): what
    ///         the gross exceeds it by is `due`, which the caller charges; what
    ///         it exceeds the gross by was paid ahead and is carried into the
    ///         new segment as its settled interest. The new segment's accrual
    ///         starts at `block.timestamp`. The term (`startTime`,
    ///         `durationDays`) is not touched here.
    ///
    ///         Every path that restarts the accrual goes through here: a part
    ///         repayment, a part swap-to-repay, a part liquidation, an
    ///         obligation handover, an in-place extension and origination
    ///         (gross zero). A restart written anywhere else would let the
    ///         period close rule ({LibPeriodicInterest.periodShortfall}) read a
    ///         segment that was never charged, so the writer guard
    ///         (`check-loan-accrual-writer.mjs`) refuses one. The caller passes
    ///         the gross computed on the principal and rate the segment ran at,
    ///         so it calls here before it changes either, or passes the gross
    ///         it computed before; the ledger checkpoint ({touch}) keeps its own
    ///         clock and is not affected by the order.
    /// @return due The gross less the settled interest, saturating at zero.
    function restartAccrual(LibVaipakam.Loan storage loan, uint256 grossInterest)
        internal
        returns (uint256 due)
    {
        uint256 carried;
        (due, carried) = LibEntitlement.splitSettledInterest(loan, grossInterest);
        loan.interestAccrualStart = uint64(block.timestamp);
        loan.interestSettled = carried;
    }

    // ─── Sale ──────────────────────────────────────────────────────────────

    /// @notice Turns `seller`'s earned interest into a seller claim as the
    ///         lender position is sold, and starts the buyer at zero.
    /// @dev    Called from {LibLoan.migrateLenderPosition}, the one place a
    ///         lender position changes hands by sale, so both sale routes record
    ///         the claim the same way. Reverts {SellerClaimsFull} when the list
    ///         has no room; the sale verdict refuses that case earlier.
    function recordSale(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        address seller,
        address heldAt
    ) internal {
        if (loan.assetType != LibVaipakam.AssetType.ERC20) return;
        touch(s, loan);
        LibVaipakam.InterestLedger storage l = s.interestLedger[loan.id];
        // Interest the borrower already paid but that was parked for a frozen
        // holder is in the held balance, not owed by the loan: the seller is
        // paid it now, out of that balance, instead of carrying it as a claim
        // the buyer's held tokens would otherwise leave unbacked.
        if (l.parkedInterestNet != 0) {
            LibFacet.crossFacetCall(
                abi.encodeCall(SellerClaimFacet.settleParkedInterestAtSale, (loan.id, seller, heldAt)),
                bytes4(0)
            );
        }
        uint256 earned = l.holderEarnedGross;
        if (earned == 0) return;
        l.holderEarnedGross = 0;
        LibVaipakam.SellerInterestClaim[] storage claims = s.sellerInterestClaims[loan.id];
        uint256 n = claims.length;
        uint256 owed;
        if (n > 0 && claims[n - 1].seller == seller) {
            owed = claims[n - 1].grossOwed + earned;
            claims[n - 1].grossOwed = owed;
        } else {
            if (n >= MAX_SELLER_CLAIMS) revert SellerClaimsFull(loan.id, n);
            claims.push(LibVaipakam.SellerInterestClaim({seller: seller, grossOwed: earned}));
            owed = earned;
            ++n;
        }
        // Every later payout to this seller is a deposit into their own vault,
        // made inside someone else's transaction (a repayment, a settlement, the
        // buyer's claim). Open the vault now, while the sale has screened the
        // seller clean: a vault cannot be created for a wallet flagged later,
        // so without it a later flag would block those transactions instead of
        // parking the seller's share.
        if (s.userVaipakamVaults[seller] == address(0)) LibFacet.vaultOf(seller);
        emit SellerInterestClaimRecorded(loan.id, seller, earned, owed, n);
    }

    // ─── Payout ────────────────────────────────────────────────────────────

    /// @notice The first step of every interest payout to the lender side of an
    ///         OPEN loan: checkpoints, then pays the open seller claims out of
    ///         the slice before the holder sees any of it.
    /// @param fromDiamond Whether the slice already sits in the Diamond;
    ///                 otherwise `payer`'s wallet, which approved the Diamond,
    ///                 funds it (a partial repayment).
    /// @param payer    The party the money comes from. A seller's share the
    ///                 token refuses waits in their vault.
    /// @param asset    The asset the slice is paid in (the principal asset).
    /// @param interestGross The slice's gross interest, before the fee.
    /// @param interestNet   What the lender side receives of it, after the fee.
    /// @return sellersGross The gross interest the sellers' claims took.
    /// @return sellersNet   What left the slice for the sellers; the caller
    ///                      pays the holder that much less.
    /// @return sellersCredited What arrived for them, the figure a caller
    ///                      states or checks as delivered.
    function paySellersFirst(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        bool fromDiamond,
        address payer,
        address asset,
        uint256 interestGross,
        uint256 interestNet
    ) internal returns (uint256 sellersGross, uint256 sellersNet, uint256 sellersCredited) {
        touch(s, loan);
        // #1832 — every interest payout on an open loan passes here once, so
        // this is the lifetime interest counter's mid-life seam.
        LibMetricsHooks.onInterestPaid(loan, interestGross);
        if (interestGross == 0 || s.sellerInterestClaims[loan.id].length == 0) return (0, 0, 0);
        (sellersGross, sellersNet, sellersCredited) = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(
                    SellerClaimFacet.paySellersFirst,
                    (loan.id, fromDiamond, payer, asset, interestGross, interestNet)
                ),
                bytes4(0)
            ),
            (uint256, uint256, uint256)
        );
    }

    /// @notice Records that the current holder was PAID `holderGross` of gross
    ///         interest (the slice less the sellers' part). Call it only when
    ///         the holder actually received it: a share held fail-closed for a
    ///         flagged holder is not reported, so their earned figure keeps it.
    ///         Saturates at zero (a full-term floor can pay more than accrued).
    function holderPaid(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        uint256 holderGross
    ) internal {
        if (holderGross == 0 || loan.assetType != LibVaipakam.AssetType.ERC20) return;
        LibVaipakam.InterestLedger storage l = s.interestLedger[loan.id];
        l.holderEarnedGross = l.holderEarnedGross > holderGross ? l.holderEarnedGross - holderGross : 0;
    }

    /// @notice Records that the current holder's part of an interest slice was
    ///         paid into `heldForLender` rather than to the holder: parked
    ///         because the holder is sanctions-frozen, or credited there by an
    ///         obligation handover. The earned figure keeps it; a sale settles
    ///         it to the seller from the held balance.
    /// @param holderGross The holder's gross part of the slice.
    /// @param holderNet   The holder's net part of the slice.
    /// @param parked      What the held balance received for the holder's part
    ///                    (principal included, so it may exceed `holderNet`).
    /// @param kept        What the held store kept of `parked`: less where an
    ///                    open advance on the position took its part first
    ///                    (#3760). That part paid the holder's own advance, so
    ///                    its share of the interest, in proportion, is the
    ///                    holder's PAID, not parked: a later sale cannot turn
    ///                    it into a seller claim.
    function holderParked(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        uint256 holderGross,
        uint256 holderNet,
        uint256 parked,
        uint256 kept
    ) internal {
        if (holderNet == 0 || loan.assetType != LibVaipakam.AssetType.ERC20) return;
        // A short arrival (a token that charges on transfer) parks less; the
        // interest counts first, at the slice's own net-to-gross proportion.
        uint256 net = holderNet < parked ? holderNet : parked;
        uint256 arrivedGross = (holderGross * net) / holderNet;
        // #1832 — this is the one place a payout to the lender side can arrive
        // short and leave interest OWED (a wallet payout refuses a short
        // arrival; a seller's short arrival is the seller's, and settles). The
        // caller credits the loan only with what arrived, so the lifetime
        // counter, which {paySellersFirst} charged with the whole slice, gives
        // back the part that did not: it is counted when a later payment
        // actually settles it.
        if (arrivedGross < holderGross) {
            LibMetricsHooks.onInterestUndelivered(loan, holderGross - arrivedGross);
        }
        if (net == 0) return;
        if (kept < parked) {
            uint256 paidGross = (arrivedGross * (parked - kept)) / parked;
            holderPaid(s, loan, paidGross);
            arrivedGross -= paidGross;
            net -= (net * (parked - kept)) / parked;
            if (net == 0) return;
        }
        LibVaipakam.InterestLedger storage l = s.interestLedger[loan.id];
        l.parkedInterestNet += net;
        l.parkedInterestGross += arrivedGross;
    }

    /// @notice Takes an interest slice off the open seller claims, oldest
    ///         first, each up to what it is owed, and returns each seller's
    ///         share. Each net is the gross taken less the loan's own yield fee
    ///         (`treasuryFeeBps`, the rate the terminal split nets a
    ///         claim at), never more than the slice still has: the holder's
    ///         yield-fee discount is the holder's, so it neither lowers nor
    ///         raises a seller's fee ({LibVPFIDiscount.resolveLenderYieldFeeFor}
    ///         prices it on the holder's part only). A slice that charged no
    ///         yield fee pays the sellers gross. When the claims take all of
    ///         the slice's gross, they take all of its net. Fully paid claims
    ///         leave the list.
    /// @dev    Bookkeeping only; {SellerClaimFacet} moves the funds. `shares`
    ///         has one entry per claim that was open; an entry the slice did
    ///         not reach is left empty (zero seller and amounts).
    function takeForSellers(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        uint256 interestGross,
        uint256 interestNet
    ) internal returns (SellerShare[] memory shares, uint256 sellersGross, uint256 sellersNet) {
        LibVaipakam.SellerInterestClaim[] storage claims = s.sellerInterestClaims[loanId];
        uint256 n = claims.length;
        shares = new SellerShare[](n);
        uint256 remaining = interestGross;
        uint256 netLeft = interestNet;
        // A seller pays the yield fee the slice charged, at the loan's own
        // rate (never the holder's discount, which prices the holder's part
        // only). A slice that charged no fee (its net is its gross: the
        // periodic forced sale) pays the sellers gross, so no withheld fee is
        // left over for the holder.
        uint256 keepBps = interestNet >= interestGross
            ? LibVaipakam.BASIS_POINTS
            : LibVaipakam.BASIS_POINTS - s.loans[loanId].treasuryFeeBps;
        uint256 paidOff;
        for (uint256 i; i < n && remaining > 0; ++i) {
            uint256 owed = claims[i].grossOwed;
            uint256 take = owed < remaining ? owed : remaining;
            remaining -= take;
            uint256 net = (take * keepBps) / LibVaipakam.BASIS_POINTS;
            if (net > netLeft) net = netLeft;
            netLeft -= net;
            shares[i] = SellerShare({seller: claims[i].seller, gross: take, net: net});
            sellersGross += take;
            sellersNet += net;
            if (take == owed) {
                ++paidOff;
            } else {
                claims[i].grossOwed = owed - take;
            }
        }
        // The claims took all of the interest, so the whole net is theirs, in
        // proportion: more than their usual net only when the payment was
        // short and the platform's fee gave way, and nothing of it is the
        // holder's, who took no part of this interest.
        if (remaining == 0 && netLeft != 0 && sellersGross != 0) {
            uint256 extra = netLeft;
            uint256 last;
            for (uint256 i; i < n; ++i) {
                if (shares[i].gross == 0) continue;
                uint256 more = (extra * shares[i].gross) / sellersGross;
                shares[i].net += more;
                netLeft -= more;
                last = i;
            }
            shares[last].net += netLeft;
            sellersNet = interestNet;
        }
        _dropPaid(claims, paidOff);
    }

    /// @notice Takes what one division of a loan's final recovery pays off the
    ///         open seller claims, and returns the claims as they stood and
    ///         what each is still owed after it (gross; 0 = closed).
    /// @dev    A claim is kept gross of the yield fee and a final recovery
    ///         pays it net, so what stays open is the smallest gross whose net
    ///         is the net still owed: a claim paid in several steps gets
    ///         exactly what one step would have paid it, never more.
    /// @param values What each claim is paid, as net interest in the lending
    ///               asset, oldest claim first.
    /// @param feeBps The loan's own yield fee.
    /// @param last   Whether nothing more can arrive for the claims: every one
    ///               closes, whatever is left of it unpaid.
    function settleClaims(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        uint256[] memory values,
        uint256 feeBps,
        bool last
    ) internal returns (LibVaipakam.SellerInterestClaim[] memory claims, uint256[] memory stillOwed) {
        claims = s.sellerInterestClaims[loanId];
        uint256 n = claims.length;
        stillOwed = new uint256[](n);
        delete s.sellerInterestClaims[loanId];
        if (last) return (claims, stillOwed);
        for (uint256 i; i < n; ++i) {
            uint256 netOwed = claimNet(claims[i].grossOwed, feeBps);
            if (values[i] >= netOwed) continue;
            uint256 gross = values[i] == 0
                ? claims[i].grossOwed
                : Math.mulDiv(
                    netOwed - values[i],
                    LibVaipakam.BASIS_POINTS,
                    LibVaipakam.BASIS_POINTS - feeBps,
                    Math.Rounding.Ceil
                );
            stillOwed[i] = gross;
            s.sellerInterestClaims[loanId].push(
                LibVaipakam.SellerInterestClaim({seller: claims[i].seller, grossOwed: gross})
            );
        }
    }

    /// @notice A seller claim net of the loan's own yield fee.
    function claimNet(uint256 grossOwed, uint256 feeBps) internal pure returns (uint256) {
        return (grossOwed * (LibVaipakam.BASIS_POINTS - feeBps)) / LibVaipakam.BASIS_POINTS;
    }

    // ─── Internal ──────────────────────────────────────────────────────────

    /// @dev Whether `loan` accrues interest to the lender side: while it is
    ///      Active, and while it is FallbackPending. A fallback a borrower cures
    ///      returns to Active owing interest for the whole stretch (the cure
    ///      leaves the accrual clock where it was), so the stretch is the
    ///      lender side's, and a principal change during the fallback (a
    ///      partial internal match) must checkpoint it at the old principal
    ///      first. A fallback that ends instead goes terminal, where the
    ///      holder's earned figure is no longer read: what the lender side is
    ///      owed is its claim row.
    function _accrues(LibVaipakam.Loan storage loan) private view returns (bool) {
        return loan.status == LibVaipakam.LoanStatus.Active ||
            loan.status == LibVaipakam.LoanStatus.FallbackPending;
    }

    function _touchedAt(LibVaipakam.InterestLedger storage l, LibVaipakam.Loan storage loan)
        private
        view
        returns (uint256)
    {
        return l.touchedAt == 0 ? uint256(loan.startTime) : uint256(l.touchedAt);
    }

    /// @dev Removes the first `k` claims (the fully paid prefix), keeping order.
    function _dropPaid(LibVaipakam.SellerInterestClaim[] storage claims, uint256 k) private {
        if (k == 0) return;
        uint256 n = claims.length;
        for (uint256 i = k; i < n; ++i) {
            claims[i - k] = claims[i];
        }
        for (uint256 i; i < k; ++i) {
            claims.pop();
        }
    }
}
