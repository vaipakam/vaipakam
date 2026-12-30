// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLegAttempt} from "../libraries/LibLegAttempt.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibCloseoutFreeze} from "../libraries/LibCloseoutFreeze.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibInKindRate} from "../libraries/LibInKindRate.sol";
import {LibFallback} from "../libraries/LibFallback.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SellerClaimFacet} from "./SellerClaimFacet.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";
import {IBasketLienHost} from "../interfaces/IBasketLienHost.sol";

/**
 * @title  LenderRecoveryFacet
 * @author Vaipakam Developer Team
 * @notice Divides what a loan's lender side recovered at its end between the
 *         position's holder and the past sellers still owed interest on it:
 *         the holder's principal first, then the seller claims oldest first,
 *         then the holder takes the rest. It runs when the holder claims or
 *         when a seller claims, whichever is first, so neither waits on the
 *         other.
 *         A part a token would not move yet (the lender claim row, or a
 *         payment made while the loan was open) does not hold the rest: what
 *         has arrived is divided at once, and the part that waits is divided
 *         by the same order when it arrives, against what each party is still
 *         owed then. A claim closes when it is paid, or, with its unpaid rest
 *         stated, when nothing waits any more.
 *
 *         Terminal ranking (owner decision 2026-10-28, "principal first"):
 *         - A claim in the PRINCIPAL asset ranks by amount.
 *         - A claim in another ERC-20 (the collateral, in kind) ranks at the
 *           rate recorded when the loan ended ({LibInKindRate}): the holder's
 *           principal in collateral, rounded up, then each seller's claim at
 *           that rate. No price is read at a claim, so the parts are the same
 *           whoever claims and whenever.
 *         - A loan that ended without a rate, or an NFT, cannot show that the
 *           holder's principal was covered, so the holder keeps all of it and
 *           nothing counts as covered.
 *         - A basket loan's recovery is the cash row and the lender side's
 *           slice of every leg together, valued at the rates recorded with
 *           the split. The order is the same over their sum, and each
 *           seller's part comes out of the row and out of every slice in the
 *           same proportion, so neither side is left with one asset more than
 *           the other. A slice recorded without a rate is the holder's.
 *         {FinalRecoveryDivided} states each division; whatever a claim is
 *         not paid is stated in {SellerInterestClaimClosed}.
 * @dev    `SellerClaimFacet` pays the shares ({SellerClaimFacet.payRecoveryShare});
 *         split off it along the divide / pay seam (EIP-170). What each side is
 *         still owed is `LibInterestLedger`'s; this facet also hosts the one
 *         write that keeps a payment set aside owed to the holder
 *         ({principalSetAside}). Every entry but the reads is
 *         `address(this)`-gated and runs under the caller's guard.
 */
contract LenderRecoveryFacet {
    error OnlyDiamondInternal();
    /// @notice The loan has not reached a terminal whose lender claim is final
    ///         (it is open, or its fallback is still pending).
    error SellerClaimsNotFinal(uint256 loanId);

    /// @dev One division between the holder and the open seller claims: what
    ///      has arrived and was not divided yet, and what each side gets of it.
    /// @param from    Whose vault `cash` is in: the stored lender's.
    /// @param fromRow Whether `cash` is the claim row (recorded and reserved
    ///                already) and not a late payment.
    /// @param asset   What `cash` is in: the lending asset, or the collateral
    ///                of a loan that ended in kind.
    /// @param cash    The undivided lender claim row, or what a late payment
    ///                brought.
    /// @param slices  A basket's undivided lender slices, in leg order, in the
    ///                leg's own units; 0 for one recorded without a rate.
    /// @param legs    The basket's legs; empty for a loan with one collateral.
    /// @param total   `cash` and every slice's value, in `asset`.
    /// @param covered The holder's principal it covers, in the lending asset.
    /// @param rest    What it leaves the holder beyond that, in `asset`.
    /// @param values  What it pays off each claim, as net interest in the
    ///                lending asset.
    /// @param pays    What each seller gets of `cash`, in `asset`.
    struct Division {
        address from;
        bool fromRow;
        address asset;
        uint256 cash;
        uint256[] slices;
        LibVaipakam.BasketLeg[] legs;
        uint256 total;
        uint256 covered;
        uint256 rest;
        uint256[] values;
        uint256[] pays;
    }

    /// @notice Part of `loanId`'s final recovery reached the lender side and
    ///         was divided between the position's holder and the open seller
    ///         claims. A basket's cash and slices are stated together, in the
    ///         lending asset, at the rates recorded with its split.
    /// @param asset            What the amounts are in, `principalCovered`
    ///                         aside.
    /// @param arrived          What was divided.
    /// @param principalCovered How much of the holder's principal it covers,
    ///                         in the lending asset (0 where the loan ended
    ///                         without a rate: it cannot be shown).
    /// @param toSellers        What the seller claims took.
    /// @param holderRest       What the holder keeps beyond that principal.
    /// @custom:event-category state-change/claim-mutation
    event FinalRecoveryDivided(
        uint256 indexed loanId,
        address indexed asset,
        uint256 arrived,
        uint256 principalCovered,
        uint256 toSellers,
        uint256 holderRest
    );

    /// @notice A seller claim closed after the loan's end: it was paid, or
    ///         nothing more can arrive for it.
    /// @param grossOwed What the claim was still owed, gross of the fee.
    /// @param netOwed   What it was owed after the fee, in the principal asset.
    /// @param asset     The asset the recovery was paid in.
    /// @param paid      What left the recovery for this seller in this step,
    ///                  in `asset`.
    /// @param credited  What was set aside for them (less than `paid` for a
    ///                  token that charges on transfer): in their own vault, or
    ///                  waiting in the vault a {SellerClaimFacet.SellerInterestParked} emitted
    ///                  with it names.
    /// @param fullyPaid Whether `credited` covered `netOwed`. When false the
    ///                  shortfall is unpaid and nothing on the loan owes it.
    /// @custom:event-category state-change/claim-mutation
    event SellerInterestClaimClosed(
        uint256 indexed loanId,
        address indexed seller,
        uint256 grossOwed,
        uint256 netOwed,
        address asset,
        uint256 paid,
        uint256 credited,
        bool fullyPaid
    );

    /// @notice A seller's part of one leg's slice at a basket loan's in-kind
    ///         end. {SellerInterestClaimClosed} (or `SellerInterestPaid` for a
    ///         claim that stays open), emitted after a seller's slices, states
    ///         their part of the cash row.
    /// @param asset    The leg's asset.
    /// @param paid     What left the slice for this seller.
    /// @param credited What was set aside for them, as in
    ///                 {SellerInterestClaimClosed}.
    /// @custom:event-category state-change/claim-mutation
    event SellerSlicePaid(
        uint256 indexed loanId,
        address indexed seller,
        address indexed asset,
        uint256 paid,
        uint256 credited
    );

    modifier onlyDiamondInternal() {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        _;
    }

    // ─── Dividing ──────────────────────────────────────────────────────────

    /// @notice Divides what `loanId`'s lender side recovered between the
    ///         holder and the open seller claims: every part that has arrived
    ///         and was not divided yet, each once. The lender's claim calls it
    ///         before paying the holder; {SellerClaimFacet.claimAsSeller} calls it for a seller
    ///         who claims first.
    /// @dev    No-op when no claim is open. Reverts {SellerClaimsNotFinal}
    ///         while the lender claim can still change.
    function resolveSellerClaims(uint256 loanId) external onlyDiamondInternal {
        _resolve(LibVaipakam.storageSlot(), loanId);
    }

    /// @notice A payment made while `loanId` was open, and kept waiting in its
    ///         payer's vault, reached the stored lender's vault while seller
    ///         claims are open. Its interest has paid them already; this
    ///         divides the rest, `beyond`. Reached only through
    ///         `LenderSideFacet.bookHeldRelease`, before the holder's part is
    ///         booked.
    /// @dev    While the loan is open (or its claim can still change) the rest
    ///         is the holder's whole, and `principalArrived` of it is no
    ///         longer owed. After its end the order of the final recovery
    ///         holds: the holder's principal, the claims, the holder. The last
    ///         payment closes the claims once everything else was divided.
    /// @return toSellers What left the stored lender's vault for the sellers.
    function takeFromLatePayment(uint256 loanId, uint256 principalArrived, uint256 beyond)
        external
        onlyDiamondInternal
        returns (uint256 toSellers)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (!LibCloseoutFreeze.lenderClaimFinal(loan.status)) {
            LibInterestLedger.principalReached(s, loan, principalArrived);
            return 0;
        }
        LibVaipakam.FinalDivision memory f = s.finalDivision[loanId];
        Division memory d;
        d.from = loan.lender;
        d.asset = loan.principalAsset;
        d.cash = beyond;
        d.total = beyond;
        bool rowsDivided = f.row && (f.slices || !LibLoanCollateral.isBasket(loan));
        return _divide(s, loan, d, rowsDivided && s.parkedHeldCount[loanId] == 0);
    }

    /// @notice `principal` of a payment on open loan `loanId` is set aside in
    ///         its payer's vault: the holder is still owed it. Reached only
    ///         through `SettlementLegFacet`, in the step that lowers the debt
    ///         by it ({LibInterestLedger.principalSetAside}).
    function principalSetAside(uint256 loanId, uint256 principal) external onlyDiamondInternal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibInterestLedger.principalSetAside(s, s.loans[loanId], principal);
    }

    // ─── Views ─────────────────────────────────────────────────────────────

    /// @notice The part of `loanId`'s lender claim row that the next division
    ///         moves to the open seller claims, as things stand now. The
    ///         holder's claim pays the row less this, so every surface that
    ///         shows the holder what they will receive subtracts it
    ///         ({LibInterestLedger.holderClaimAmount}). 0 when no seller claim
    ///         is open, when the row was divided already, and while it still
    ///         waits in its payer's vault (`getParkedLenderLeg`): it is divided
    ///         when it arrives.
    /// @dev    The same ranking the division itself runs ({_rank}). On a
    ///         FallbackPending loan the row can still change at the claim-time
    ///         retry, so the figure is for the row as it stands.
    function getSellersShareOfLenderClaim(uint256 loanId) external view returns (uint256 share) {
        Division memory d = _nextDivision(loanId);
        for (uint256 i; i < d.pays.length; ++i) share += d.pays[i];
    }

    /// @notice The part of each leg's slice on basket loan `loanId` that the
    ///         next division moves to the open seller claims, in leg order, in
    ///         each leg's own units: the same reading as
    ///         {getSellersShareOfLenderClaim} for the cash row. The holder
    ///         receives each slice less this. Empty for a loan that is no
    ///         basket; all 0 when no seller claim is open or the slices were
    ///         divided already.
    function getSellersShareOfBasketSlices(uint256 loanId) external view returns (uint256[] memory shares) {
        Division memory d = _nextDivision(loanId);
        shares = new uint256[](d.slices.length);
        for (uint256 i; i < d.values.length; ++i) {
            if (d.values[i] == 0) continue;
            for (uint256 k; k < shares.length; ++k) shares[k] += Math.mulDiv(d.slices[k], d.values[i], d.total);
        }
    }

    /// @dev The division a claim would run now, ranked.
    function _nextDivision(uint256 loanId) private view returns (Division memory d) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        (d,,) = _arrived(s, loan);
        _rank(s, loan, s.sellerInterestClaims[loanId], d);
    }

    // ─── Internal ──────────────────────────────────────────────────────────

    /// @dev One division over every part of the recovery that has arrived and
    ///      was not divided yet. A part a token would not move waits, and is
    ///      divided when it arrives: by the next claim for the row, by its own
    ///      release for a payment made while the loan was open
    ///      ({takeFromLatePayment}). What the borrower's or another party's
    ///      vault still holds is never paid out of the stored lender's
    ///      unrelated balance.
    function _resolve(LibVaipakam.Storage storage s, uint256 loanId) private {
        if (s.sellerInterestClaims[loanId].length == 0) return;
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (!LibCloseoutFreeze.lenderClaimFinal(loan.status)) revert SellerClaimsNotFinal(loanId);
        // #3669 — a row the token refused at settlement waits in the payer's
        // vault. One attempt to bring it, as the lender's own claim makes, on
        // the terms every such attempt has: only the token's refusal leaves
        // it there, so the gas a caller sends never decides what is divided.
        LibVaipakam.ParkedLeg memory leg = s.parkedLenderLeg[loanId];
        if (leg.payer != address(0)) {
            (bool ok, bytes memory ret) =
                LibLegAttempt.attempt(abi.encodeCall(SettlementLegFacet.releaseParkedLeg, (loanId)));
            if (!ok) {
                LibLegAttempt.requireRefused(
                    LibLegAttempt.vaultHolds(leg.payer, uint8(leg.assetType), leg.asset, leg.tokenId, leg.amount, false, loanId),
                    ret
                );
            }
        }
        (Division memory d, bool row, bool slices) = _arrived(s, loan);
        if (!row && !slices) return;
        LibVaipakam.FinalDivision storage f = s.finalDivision[loanId];
        if (row) f.row = true;
        if (slices) f.slices = true;
        _divide(s, loan, d, f.row && s.parkedHeldCount[loanId] == 0);
    }

    /// @dev What has reached `loan`'s lender side and was not divided yet: the
    ///      claim row once it is no longer parked, and a basket's slices at the
    ///      rates recorded with its split. A leg closed out by sale left no
    ///      slice; a slice recorded without a rate is left out, and so stays
    ///      whole for the holder.
    /// @return d      The recovery, not ranked yet.
    /// @return row    Whether the row is part of it.
    /// @return slices Whether a basket's slices are.
    function _arrived(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan)
        private
        view
        returns (Division memory d, bool row, bool slices)
    {
        uint256 loanId = loan.id;
        LibVaipakam.FinalDivision memory f = s.finalDivision[loanId];
        row = !f.row && s.parkedLenderLeg[loanId].payer == address(0);
        d.from = loan.lender;
        d.fromRow = true;
        d.asset = s.lenderClaims[loanId].asset;
        if (row) d.cash = _rowRecovery(s, loanId);
        d.total = d.cash;
        if (!LibLoanCollateral.isBasket(loan)) return (d, row, false);
        d.asset = loan.principalAsset;
        d.legs = LibLoanCollateral.legs(loan);
        d.slices = new uint256[](d.legs.length);
        slices = !f.slices;
        LibVaipakam.BasketLien storage lien = s.loanBasketLien[loanId];
        if (!slices || !lien.split || lien.released) return (d, row, slices);
        for (uint256 i; i < d.legs.length; ++i) {
            // A held borrower rest shares the leg record; only the rest of it
            // is the lender side's slice.
            uint256 slice = d.legs[i].amount - s.basketRestHeld[loanId][i];
            (bool priced, LibFallback.Rate memory r) = LibInKindRate.read(s, loanId, d.legs[i].asset);
            if (slice == 0 || !priced) continue;
            d.slices[i] = slice;
            d.total += LibFallback.toPrincipal(r, slice);
        }
    }

    /// @dev What a lender claim row offers the split. A row already paid, not
    ///      in an ERC-20, or never written has nothing to split: the seller
    ///      claims get nothing of it. For a basket this is the cash
    ///      row alone; its slices are read with it ({_arrived}).
    function _rowRecovery(LibVaipakam.Storage storage s, uint256 loanId) private view returns (uint256) {
        LibVaipakam.ClaimInfo storage claim = s.lenderClaims[loanId];
        return claim.claimed || claim.asset == address(0) ||
            claim.assetType != LibVaipakam.AssetType.ERC20 ? 0 : claim.amount;
    }

    /// @dev Runs one division: ranks it, writes what each side is still owed,
    ///      takes the sellers' part of the claim row off the row and its
    ///      reservation, and only then moves money. `last` closes every claim,
    ///      with what it stays unpaid stated.
    /// @return paid What left `d.from`'s vault for the sellers, in `d.asset`.
    function _divide(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan, Division memory d, bool last)
        private
        returns (uint256 paid)
    {
        uint256 loanId = loan.id;
        uint256 feeBps = loan.treasuryFeeBps;
        _rank(s, loan, s.sellerInterestClaims[loanId], d);
        LibInterestLedger.principalReached(s, loan, d.covered);
        (LibVaipakam.SellerInterestClaim[] memory claims, uint256[] memory stillOwed) =
            LibInterestLedger.settleClaims(s, loanId, d.values, feeBps, last);
        uint256 toSellers;
        for (uint256 i; i < claims.length; ++i) {
            paid += d.pays[i];
            toSellers += d.slices.length == 0 ? d.pays[i] : d.values[i];
        }
        if (d.total != 0) {
            emit FinalRecoveryDivided(loanId, d.asset, d.total, d.covered, toSellers, d.rest);
        }
        // A late payment is not in the row, nor reserved yet: its caller books
        // only what is left of it.
        if (d.fromRow && paid != 0) {
            LibEncumbrance.reduceLenderProceeds(loanId, d.from, d.asset, paid);
            LibLenderSide.subFinal(s, loanId, paid);
        }
        for (uint256 i; i < claims.length; ++i) {
            _payOne(s, loan, d, i, claims[i], stillOwed[i], feeBps);
        }
    }

    /// @dev Pays one seller their part of a division: each slice's piece out of
    ///      the stored borrower's vault, the cash out of `d.from`'s, each set
    ///      aside for {SellerClaimFacet.claimAsSeller}, or parked where it is when the token
    ///      refuses the seller's vault. A part `p` of a basket's total `T` is
    ///      `p / T` of the cash and of every slice, rounded down, so what the
    ///      rounding leaves is the holder's.
    function _payOne(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        Division memory d,
        uint256 i,
        LibVaipakam.SellerInterestClaim memory claim,
        uint256 stillOwed,
        uint256 feeBps
    ) private {
        uint256 value = d.values[i];
        uint256 netOwed = LibInterestLedger.claimNet(claim.grossOwed, feeBps);
        // Judged on what was set aside for the seller, not on what left the
        // recovery: a token that charges on transfer pays the seller less.
        bool whole = value == netOwed;
        for (uint256 k; value != 0 && k < d.slices.length; ++k) {
            uint256 piece = Math.mulDiv(d.slices[k], value, d.total);
            if (piece != 0 && _paySlicePiece(s, loan, k, d.legs[k].asset, claim.seller, piece) < piece) whole = false;
        }
        uint256 pay = d.pays[i];
        uint256 credited;
        if (pay != 0) {
            credited = SellerClaimFacet(address(this)).payRecoveryShare(loan.id, claim.seller, d.asset, pay, d.from);
            if (credited < pay) whole = false;
        }
        if (stillOwed == 0) {
            emit SellerInterestClaimClosed(
                loan.id, claim.seller, claim.grossOwed, netOwed, d.asset, pay, credited, whole
            );
        } else if (value != 0) {
            emit SellerClaimFacet.SellerInterestPaid(loan.id, claim.seller, d.asset, claim.grossOwed - stillOwed, pay, credited);
        }
    }

    /// @dev One leg's piece for one seller: off the leg's lien and record,
    ///      then out of the stored borrower's vault. Its own frame.
    function _paySlicePiece(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        uint256 legIndex,
        address asset,
        address seller,
        uint256 piece
    ) private returns (uint256 credited) {
        LibFacet.crossFacetCall(
            abi.encodeCall(IBasketLienHost.decrementBasketLegLien, (loan.id, legIndex, piece)), bytes4(0)
        );
        LibLoanCollateral.reduceLeg(loan, legIndex, piece);
        credited = SellerClaimFacet(address(this)).payRecoveryShare(loan.id, seller, asset, piece, loan.borrower);
        emit SellerSlicePaid(loan.id, seller, asset, piece, credited);
    }

    /// @dev The terminal order over `d`: the holder's principal still owed
    ///      first, then each claim net of the fee, oldest first, then the
    ///      holder. See the contract notes.
    function _rank(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        LibVaipakam.SellerInterestClaim[] memory claims,
        Division memory d
    ) private view {
        d.values = new uint256[](claims.length);
        d.pays = new uint256[](claims.length);
        d.rest = d.total;
        if (d.total == 0) return;
        uint256 owed = LibInterestLedger.principalOwed(s, loan);
        uint256 feeBps = loan.treasuryFeeBps;
        if (d.asset == loan.principalAsset) {
            d.covered = d.total < owed ? d.total : owed;
            d.rest -= d.covered;
            for (uint256 i; i < claims.length && d.rest != 0; ++i) {
                uint256 value = LibInterestLedger.claimNet(claims[i].grossOwed, feeBps);
                if (value > d.rest) value = d.rest;
                d.values[i] = value;
                d.pays[i] = Math.mulDiv(d.cash, value, d.total);
                d.rest -= value;
            }
            return;
        }
        // In kind: the same order, each figure turned into collateral at the
        // rate this end of the loan was recorded at. With no rate, the
        // principal cannot be shown covered and the holder keeps it all.
        (bool priced, LibFallback.Rate memory r) = LibInKindRate.read(s, loan.id, d.asset);
        if (!priced) return;
        uint256 forPrincipal = LibFallback.toCollateral(r, owed, Math.Rounding.Ceil);
        if (d.total < forPrincipal) {
            d.covered = LibFallback.toPrincipal(r, d.total);
            d.rest = 0;
            return;
        }
        d.covered = owed;
        d.rest -= forPrincipal;
        for (uint256 i; i < claims.length && d.rest != 0; ++i) {
            uint256 value = LibInterestLedger.claimNet(claims[i].grossOwed, feeBps);
            uint256 pay = LibFallback.toCollateral(r, value, Math.Rounding.Floor);
            if (pay > d.rest) {
                pay = d.rest;
                value = Math.mulDiv(pay, r.den, r.num, Math.Rounding.Ceil);
            }
            if (pay == 0) continue;
            d.values[i] = value;
            d.pays[i] = pay;
            d.rest -= pay;
        }
    }
}
