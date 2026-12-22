// src/facets/FallbackMatchLegFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibFallbackCustody} from "../libraries/LibFallbackCustody.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibOwedAtInternalMatch} from "../libraries/LibOwedAtInternalMatch.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {InteractionRewardsFacet} from "./InteractionRewardsFacet.sol";

/**
 * @title  FallbackMatchLegFacet
 * @notice The fallback record's side of an internal match leg on a
 *         FallbackPending loan. A full leg ends the fallback as a cure ends
 *         it; a leg that leaves the row unusable (or only a top-up) closes
 *         the loan in kind; a part leg rescales the record to the row and the
 *         due left.
 * @dev    Split out of RiskMatchLiquidationFacet along its seam between the
 *         match (sizing, paying and applying the legs) and the fallback
 *         record each leg leaves behind, because the match facet had passed
 *         the EIP-170 limit. Reached only through the match facet's
 *         self-call. Refreshed together with RiskMatchLiquidationFacet and
 *         the rest of the fallback custody family: a match facet refreshed
 *         without this one reverts `FunctionDoesNotExist` on every leg on a
 *         FallbackPending loan (a hard revert, never a record left
 *         unwritten).
 */
contract FallbackMatchLegFacet {
    /// @notice A Diamond-internal entry was called from outside the Diamond.
    /// @dev    Same name and signature as the other facets' `onlyDiamondInternal`
    ///         error, so the selector is shared and decoders already know it.
    error OnlyDiamondInternal();

    /// @notice What a match leg did to a FallbackPending loan, as
    ///         {settleMatchLeg} needs it. Read after the leg is applied.
    /// @param principal    The principal the leg cleared; it reached the
    ///                     stored lender's vault in the principal asset.
    /// @param interestPaid The interest the leg paid (its charge less the
    ///                     late fee), booked through the one interest booking.
    /// @param owedLeft     What the loan still owes after the leg. Read only
    ///                     when the leg closes the loan short.
    /// @param full         The leg cleared the interest, late fee and principal.
    /// @param exhausted    The match leaves this loan's row worth nothing a
    ///                     later match could size.
    struct MatchLeg {
        uint256 principal;
        uint256 interestPaid;
        uint256 owedLeft;
        bool full;
        bool exhausted;
    }

    /**
     * @notice The fallback record's side of an internal match leg on a
     *         FallbackPending loan: end the fallback as a cure does (a full
     *         leg), close the loan in kind (a leg that leaves the row
     *         unusable, or only a top-up), or rescale the record to the row
     *         and due left (a part leg).
     * @dev    Diamond-internal: RiskMatchLiquidationFacet self-calls it after
     *         the leg is paid and applied, under the guard the match already
     *         holds, so it carries no guard of its own.
     * @param loanId             The FallbackPending loan.
     * @param collateralConsumed What this loan's row paid the leg it funded
     *                           (that leg's debt plus the matcher's fee).
     * @param leg                What this loan's own leg did.
     */
    function settleMatchLeg(uint256 loanId, uint256 collateralConsumed, MatchLeg calldata leg)
        external
    {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        uint256 lenderProceeds = leg.principal;

        // #591 / #1566 slice 2 — top-up-aware split. A FallbackPending
        // loan's collateral is all in `loan.borrower`'s vault under ONE
        // lien (`s.loanCollateralLien[id]`), in two parts:
        //   row   = the fallback custody row (`fallbackVaultCustody`),
        //           already debited by `_consumeLeg` for this match. The
        //           match only ever draws from it (sized by `_matchable`).
        //   topUp = the AddCollateral top-ups, liened on arrival and
        //           never matched: the lien in excess of the row, read
        //           through `LibVaipakam.fallbackTopUp` (the one home of
        //           that subtraction). `_consumeLeg` decremented the lien
        //           by exactly what it debited from the row, so the match
        //           leaves the excess unchanged.
        // `loan.collateralAmount` already reflects this match's decrement
        // and equals `row + topUp`.
        uint256 row = LibFallbackCustody.held(loan.id);
        uint256 topUp = LibVaipakam.fallbackTopUp(loan.id);

        // Full when the leg cleared the interest, late fee and principal:
        // the fallback ends as a cure ends it, with no bonus (design ruling
        // 2026-12-01). A part leg always leaves principal ({_split}).
        if (leg.full) {
            // Full rescue. Lender was made whole in principal asset
            // via `_payLeg`. The residual (`row + topUp`) is already
            // in the borrower's vault under the lien (#1566 slice 2), so
            // nothing moves. Treasury's at-fallback cut is dropped with
            // the snapshot, as at a cure.
            //
            // #585 — record the matched proceeds as a lender claim
            // (REPLACING the prior `delete`, which left a transferred
            // lender position with no way to extract the funds
            // `_payLeg` deposited into `loan.lender`'s vault). This
            // overwrites any stale at-fallback snapshot lender claim
            // with the match proceeds owed to the current holder.
            lenderProceeds = LibLenderSide.setFinal(s, loan.id, LibVaipakam.ClaimInfo({
                asset: loan.principalAsset,
                amount: lenderProceeds,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                claimed: false
            }));
            // #998 S10 (#1006 / #1132) — both holders' fail-closed markers are
            // recorded centrally at the `InternalMatched` transition (terminalize).
            // #585 — VPFI proceeds reservation (see the Active branch).
            if (loan.principalAsset == s.vpfiToken) {
                LibEncumbrance.encumberLenderProceeds(
                    loan.id, loan.lender, loan.principalAsset, lenderProceeds
                );
            }
            if (LibLoanCollateral.amount(loan) > 0) {
                // #577 / #591 — retain the residual as a drain-protected
                // borrowerClaims row owed to the current borrower-position
                // NFT holder (not freely withdrawable by a transferred-away
                // `loan.borrower`).
                //
                // #1566 slice 2 — the residual (`row + topUp ==
                // loan.collateralAmount`) is already in the borrower's
                // vault under a lien of exactly that size, so nothing
                // moves and nothing is re-liened; `claimAsBorrower`
                // releases the lien and routes the residual to the
                // rightful NFT owner. (The former Diamond-to-vault deposit
                // of the residual and its lien increment would now pay it
                // twice and double the lien.)
                s.borrowerClaims[loan.id] = LibVaipakam.ClaimInfo({
                    asset: LibLoanCollateral.asset(loan),
                    amount: LibLoanCollateral.amount(loan),
                    assetType: LibLoanCollateral.assetType(loan),
                    tokenId: LibLoanCollateral.tokenId(loan),
                    quantity: LibLoanCollateral.quantity(loan),
                    claimed: false
                });
                // #998 S10 (#1006 / #1132) — the borrower-side fail-closed
                // marker is recorded centrally at the `InternalMatched`
                // transition below (terminalize).
            } else {
                delete s.borrowerClaims[loan.id];
                // Nothing is left to protect: tombstone the zero lien, as
                // `_retainInternalMatchResidual` does for an Active leg.
                // Since slice 2 the entry lien is live through the episode
                // (it used to be released at fallback entry), so without
                // this a zero-amount lien would outlive the loan.
                LibEncumbrance.releaseCollateralLien(loan.id);
            }
            s.fallbackSnapshot[loan.id].active = false;
            // The episode is over: return the custody row (0 when the
            // match consumed all of it) to the ordinary pledge with its
            // `ReturnedToPledge` row move. After the snapshot is retired,
            // so the custody discriminator never reads this unscaled
            // snapshot against the debited row.
            LibFallbackCustody.returnToPledge(loan.id);
            // #1067 — DURABLE liquidation reward forfeit: an internal match
            // is a liquidation-class terminal, so close the reward entries
            // here (borrower forfeits durably, lender keeps). Stamping it now
            // is the one item no status fallback can cover — a later
            // ClaimFacet `InternalMatched → Settled` would otherwise drop the
            // status-derived forfeit and pay the liquidated borrower (Codex
            // #1061 P1). Bubbling (#2739): a terminal transition closes
            // its reward entry in the same transaction or reverts.
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    InteractionRewardsFacet.liquidationRewardClose.selector,
                    loan.id
                ),
                IVaipakamErrors.RewardHookCallFailed.selector
            );
            // #1132 (S10 central enforcement) — route through the terminalize
            // host (both holders' markers recorded there).
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    EncumbranceMutateFacet.terminalizeFromAny.selector,
                    loan.id,
                    LibVaipakam.LoanStatus.InternalMatched
                ),
                bytes4(0)
            );
            return;
        }

        // #585 P1 (Codex round-2) — a PARTIAL fallback rescue paid THIS
        // leg's matched proceeds (principal asset) into the lender's
        // vault via `_payLeg`. The scaled snapshot below tracks only
        // the REMAINING collateral residual, so accumulate the matched
        // proceeds into `heldForLender` (the priors-carrier) — the
        // eventual terminal claim then pays the current lender holder
        // BOTH the matched principal and the residual. See the Active
        // partial branch.
        if (lenderProceeds > 0) {
            // #3379 — the fallback can still be cured and the loan run on.
            LibLenderSide.notePrincipalArrived(s, loan, loan.lenderTokenId, lenderProceeds);
            lenderProceeds = LibLenderSide.addHeld(s, loan.id, loan.principalAsset, lenderProceeds);
            // #998 S10 (#1006) — same as the Active partial branch: record the
            // frozen marker now (match is HF-gated, oracle up) since these
            // held proceeds are claimed at a LATER terminal that can run during
            // an outage.
            LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, true);
            if (loan.principalAsset == s.vpfiToken) {
                LibEncumbrance.encumberLenderProceeds(
                    loan.id, loan.lender, loan.principalAsset, lenderProceeds
                );
            }
        }

        // Partial rescue. Loan stays FallbackPending with reduced
        // principal + collateralAmount. The residual row stays in the
        // borrower's vault under the lien (#1566 slice 2; `_consumeLeg`
        // already debited the consumed slice from the row and the lien),
        // so the snapshot stays `active` and continues to describe it.
        // Rescale the snapshot's reference fields + the claim records to
        // the surviving row so a later match or claim sees a
        // self-consistent, smaller FallbackPending loan.
        //
        // #591 — the snapshot describes ONLY the row (the at-fallback
        // collateral); the top-up is tracked by the lien and is owed to
        // the borrower untouched. So scale by the consumed fraction of
        // the ROW, not of `loan.collateralAmount` (which includes the
        // top-up):
        //   newCollat = row                       (row after this match)
        //   oldCollat = row + collateralConsumed  (row before == the
        //                                          snapshot total, K5)
        // The top-up's share of the lien is left UNTOUCHED below.
        uint256 oldCollat = row + collateralConsumed;
        uint256 newCollat = row;

        // #591 (Codex #605 round-2 P1) — if THIS partial match consumed the
        // ENTIRE custody row (`row == 0`) while a top-up is still live,
        // the fallback's liquidatable collateral is fully gone and only
        // the borrower's top-up remains. The snapshot-driven fallback
        // claim path distributes only the row, so scaling the snapshot to
        // 0 would strand the top-up. Resolve TERMINALLY,
        // reusing the proven full-rescue mechanism: record the top-up as a
        // drain-protected `borrowerClaims` (paid from the borrower vault to
        // the CURRENT position holder by `claimAsBorrower`, which releases
        // the lien), clear the snapshot, forfeit the borrower LIF, and
        // transition to InternalMatched. The matched proceeds are already in
        // `heldForLender` (above); the remaining principal is written off as
        // the lender's fallback shortfall — the liquidatable collateral is
        // exhausted, so nothing more is recoverable. (`topUp == 0` keeps the
        // pre-existing non-topped-up behaviour: fall through and scale to 0.)
        //
        // #3819 — the same close when this loan's own row was what bounded
        // the match (`leg.exhausted`): the match used the row up to the
        // value rounding's dust while part of the snapshot's lender due is
        // still owed. Left FallbackPending, the loan would carry a dust
        // row and an unpaid due with nothing to recover them from. The
        // dust goes to the lender's claim (lender first), the top-up (if
        // any) to the borrower's, and the rest of the due is written off.
        if ((row == 0 && topUp > 0) || leg.exhausted) {
            // What the close leaves unpaid, stated apart: what a cure would
            // still charge (principal, unpaid interest and any late fee; the
            // leg has already been applied) and the principal alone. No
            // fallback bonus: a match pays none (design ruling 2026-12-01).
            uint256 owedLeft = leg.owedLeft;
            LibOwedAtInternalMatch.onFallbackShortfall(loan, owedLeft, loan.principal);
            if (row > 0) {
                LibFallbackCustody.debit(loan.id, row, LibFallbackCustody.Move.ToLender, loan.lender);
                LibEncumbrance.decrementCollateralLien(loan.id, row);
                LibSanctionedLock.beginMoveOut(s, loan.borrower);
                LibDelivery.requireFull(
                    LibLoanCollateral.asset(loan),
                    row,
                    LibVaultOutflow.toClaimCustody(
                        loan.borrower, LibVaultOutflow.ERC20, LibLoanCollateral.asset(loan), 0, row,
                        loan.id, loan.lenderTokenId, OutflowReason.LIQUIDATION
                    )
                );
                LibSanctionedLock.endMoveOut(s);
                LibLoanCollateral.reduce(loan, row);
                if (LibLoanCollateral.asset(loan) == s.vpfiToken) {
                    LibEncumbrance.encumberLenderProceeds(loan.id, loan.lender, LibLoanCollateral.asset(loan), row);
                }
            }
            if (topUp > 0) {
                s.borrowerClaims[loan.id] = LibVaipakam.ClaimInfo({
                    asset: LibLoanCollateral.asset(loan),
                    amount: topUp,
                    assetType: LibVaipakam.AssetType.ERC20,
                    tokenId: 0,
                    quantity: 0,
                    claimed: false
                });
            } else {
                delete s.borrowerClaims[loan.id];
                // Nothing is left under the lien: tombstone it.
                LibEncumbrance.releaseCollateralLien(loan.id);
            }
            // #998 S10 (#1006 / #1132) — the borrower-side fail-closed marker
            // is recorded centrally at the `InternalMatched` transition below
            // (terminalize). The lender held-credit marker for this partial
            // leg was already stamped at the `heldForLender +=` above.
            // The matched proceeds already exited; the lender's collateral
            // claim is the row's dust (zero when the row is empty).
            // #3268 — this claim row (its amount is the row) and the row's
            // `FallbackCustodyMoved` (ToLender) are the dust row's recorded
            // amount: collateral TAKEN by the lender side, never a payment.
            // #3760 — through the one lender-side writer.
            LibLenderSide.setFinal(s, loan.id, LibVaipakam.ClaimInfo({
                asset: LibLoanCollateral.asset(loan),
                amount: row,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                claimed: false
            }));
            // The episode ends here, with no retry to wait for: an open
            // cash-out advance takes its part of the row at the
            // fallback's own rate now, while the snapshot still holds
            // that rate (LenderCashOutDesign §6.6), as the claim's and
            // the dated end's in-kind settlements do.
            LibLenderSide.settleFinalInKind(s, loan.id, row);
            // Fallback shortfall written off — loan terminal. #1808 — the
            // owed principal is kept, so a seller claim on this loan still
            // ranks behind the holder's principal.
            LibInterestLedger.writeOffPrincipal(s, loan);
            s.fallbackSnapshot[loan.id].active = false;
            // #1067 — DURABLE liquidation reward forfeit: an internal match
            // is a liquidation-class terminal, so close the reward entries
            // here (borrower forfeits durably, lender keeps). Stamping it now
            // is the one item no status fallback can cover — a later
            // ClaimFacet `InternalMatched → Settled` would otherwise drop the
            // status-derived forfeit and pay the liquidated borrower (Codex
            // #1061 P1). Bubbling (#2739): a terminal transition closes
            // its reward entry in the same transaction or reverts.
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    InteractionRewardsFacet.liquidationRewardClose.selector,
                    loan.id
                ),
                IVaipakamErrors.RewardHookCallFailed.selector
            );
            // #1132 (S10 central enforcement) — route through the terminalize host.
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    EncumbranceMutateFacet.terminalizeFromAny.selector,
                    loan.id,
                    LibVaipakam.LoanStatus.InternalMatched
                ),
                bytes4(0)
            );
            return;
        }

        if (oldCollat == 0 || newCollat >= oldCollat) return;

        // K5 — rescale to the surviving row with the BORROWER slice
        // absorbing the rounding remainder, so the snapshot total equals the
        // row EXACTLY: the custody discriminator (`snapshot total ==
        // row`, `LibFallbackCustody.isLegacy`) stays false and no unit is
        // left attributed to no slice.
        //
        // #3819 — lender first. The snapshot's lender due falls to what is
        // still owed of it ({_fallbackDueLeft}): the principal left, the
        // frozen interest the leg did not pay, and the bonus rescaled to the
        // principal left (the leg itself pays no bonus). The lender's
        // collateral slice follows the due still owed (rounded
        // UP, as it was sized at entry), never more than the row. So with
        // what the match already paid, the lender's side never exceeds the
        // due it had at the split. The treasury's slice follows the row or
        // the due left, whichever is lower, rounded down, and gives way to
        // the lender's; the borrower's slice is what remains. Scaling the
        // lender's slice by the row instead would let the matcher's fee,
        // paid out of this row for the other loan's leg, come out of the
        // lender's side.
        LibVaipakam.FallbackSnapshot storage snap = s.fallbackSnapshot[loan.id];
        uint256 dueBefore = snap.lenderPrincipalDue;
        (snap.lenderPrincipalDue, snap.lenderBonusDue) = _matchDueLeft(loan, leg);
        uint256 lenderSlice = dueBefore == 0
            ? 0
            : Math.ceilDiv(snap.lenderCollateral * snap.lenderPrincipalDue, dueBefore);
        if (lenderSlice > newCollat) lenderSlice = newCollat;
        // The treasury's slice and due fall with the row AND with the debt
        // left, whichever is lower. Scaling by the row alone would let a
        // match that paid more debt per unit of collateral than the split
        // priced (any match not at a deeply fallen price) leave the treasury
        // a share of debt that no longer exists, taken from the borrower.
        uint256 treasurySlice = _scaleDown(snap.treasuryCollateral, newCollat, oldCollat, snap.lenderPrincipalDue, dueBefore);
        uint256 treasuryDue = _scaleDown(snap.treasuryPrincipalDue, newCollat, oldCollat, snap.lenderPrincipalDue, dueBefore);
        // #4127 (design correction 2026-12-01) — the treasury's ordinary
        // cut of the interest the leg paid ({_payLeg}) is NOT netted
        // against this due. The two are different fees with different
        // payers: the fallback due is the borrower's, paid from the
        // collateral at a close-out in kind; the interest cut came out of
        // the lender's interest receipt. Netting them would hand the
        // borrower's slice an amount the lender paid. So the due and slice
        // scale with what is left only.
        if (treasurySlice > newCollat - lenderSlice) treasurySlice = newCollat - lenderSlice;
        snap.lenderCollateral = lenderSlice;
        snap.treasuryCollateral = treasurySlice;
        snap.borrowerCollateral = newCollat - lenderSlice - treasurySlice;
        snap.treasuryPrincipalDue = treasuryDue;

        LibLenderSide.setFinalAmount(s, loan.id, snap.lenderCollateral);
        LibVaipakam.ClaimInfo storage borrowerClaim = s.borrowerClaims[loan.id];
        borrowerClaim.amount = snap.borrowerCollateral;
        borrowerClaim.claimed = snap.borrowerCollateral == 0;
    }

    /// @dev What a FallbackPending loan's snapshot lender due is after its
    ///      part leg (design ruling 2026-12-01): the principal left, the frozen
    ///      interest the leg did not pay, and the fallback bonus rescaled to
    ///      the principal left (rounded up: the bonus is the lender's). The leg
    ///      pays no bonus, so the bonus falls only with the principal it is
    ///      sized on. Read after the match applied the leg, so `loan.principal` is the
    ///      principal left and the principal before is that plus the leg's
    ///      principal. The snapshot holds the due as principal + frozen
    ///      interest + bonus; a due below the principal fails closed (the
    ///      subtraction reverts) rather than being read two ways.
    function _matchDueLeft(LibVaipakam.Loan storage loan, MatchLeg calldata leg)
        private
        view
        returns (uint256 dueLeft, uint256 bonusLeft)
    {
        LibVaipakam.FallbackSnapshot storage snap = LibVaipakam.storageSlot().fallbackSnapshot[loan.id];
        uint256 principalBefore = loan.principal + leg.principal;
        uint256 rest = snap.lenderPrincipalDue - principalBefore;
        uint256 bonus = snap.lenderBonusDue < rest ? snap.lenderBonusDue : rest;
        uint256 frozen = rest - bonus;
        uint256 paidInterest = leg.interestPaid;
        frozen = frozen > paidInterest ? frozen - paidInterest : 0;
        bonusLeft = principalBefore == 0 ? 0 : Math.ceilDiv(bonus * loan.principal, principalBefore);
        dueLeft = loan.principal + frozen + bonusLeft;
    }

    /// @dev `amount` scaled down by the lower of two fractions: the row left
    ///      (`rowLeft / rowBefore`) and the lender due left
    ///      (`dueLeft / dueBefore`), rounded down. A zero `dueBefore` reads as
    ///      no due fraction, so only the row's applies.
    function _scaleDown(
        uint256 amount,
        uint256 rowLeft,
        uint256 rowBefore,
        uint256 dueLeft,
        uint256 dueBefore
    ) private pure returns (uint256 scaled) {
        scaled = (amount * rowLeft) / rowBefore;
        if (dueBefore != 0) {
            uint256 byDue = (amount * dueLeft) / dueBefore;
            if (byDue < scaled) scaled = byDue;
        }
    }
}
