// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLenderSide} from "./LibLenderSide.sol";
import {LibMetricsHooks} from "./LibMetricsHooks.sol";
import {LibFacet} from "./LibFacet.sol";
import {LibFeeFloor} from "./LibFeeFloor.sol";
import {LibEntitlement} from "./LibEntitlement.sol";
import {LibSanctionedLock} from "./LibSanctionedLock.sol";
import {LibCloseoutFreeze} from "./LibCloseoutFreeze.sol";
import {LibEncumbrance} from "./LibEncumbrance.sol";
import {LibLenderYieldFeeHost} from "./LibLenderYieldFeeHost.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibForcedSaleSplit} from "./LibForcedSaleSplit.sol";
import {LibInterestPayment, IInterestPaymentHost} from "./LibInterestPayment.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {SettlementLegFacet} from "../facets/SettlementLegFacet.sol";

/**
 * @title  LibForcedSaleBook
 * @author Vaipakam Developer Team
 * @notice The ONE booking of a terminal forced sale's proceeds: the handling
 *         fee and the treasury's cut on the recovered interest, the lender's
 *         share for the claim, and the borrower's extra held for the
 *         borrower position. Moved whole out of `ForcedSaleFacet` (#4537
 *         part C) so the basket close-out (`BasketSaleFacet`) books its
 *         proceeds by the same rule rather than a copy. It reads no
 *         collateral field, so it serves a single-asset loan and a basket
 *         alike. The periodic booking (the loan stays open) moved here too
 *         (#4537 C3) so the basket periodic sale books by the same rule.
 */
library LibForcedSaleBook {
    /// @dev Periodic booking (the loan stays open): the handling fee to the
    ///      treasury, the recovered interest through the one interest booking
    ///      (#3681, `LibInterestPayment` on `RepayPeriodicFacet`, shared with
    ///      the "pay my interest" standing instruction), and the borrower's
    ///      extra held on the surplus row (#3629: neither is paid to a
    ///      wallet). `debt` is the period's gross shortfall the sale was sized
    ///      for; `sp.lender` is what it recovered toward it. The booking
    ///      takes the treasury's share of the interest at the loan's stamped
    ///      rate (lender first on a short recovery) and counts what arrived as
    ///      settled; the caller then advances the period once. Serves the
    ///      single-asset periodic sale (`ForcedSaleFacet`) and the basket one
    ///      (`BasketOpenSaleFacet`).
    /// @return lenderPaid    What the booking credited to the lender side.
    /// @return borrowerExtra What was held for the borrower position.
    function bookPeriodic(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        LibForcedSaleSplit.Split memory sp,
        uint256 debt
    ) internal returns (uint256 lenderPaid, uint256 borrowerExtra, uint256 treasuryInterest) {
        // The treasury accrues what reached it (TreasuryFeeFacet). #3396 — a
        // refused share waits in the borrower's vault (Diamond source 2).
        LibFacet.treasuryShareOrPark(2, loan.borrower, loan.principalAsset, sp.fee);
        uint256 settled;
        (lenderPaid, settled) = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(
                    IInterestPaymentHost.bookInterestPayment,
                    (loanId, debt, sp.lender, LibInterestPayment.SOURCE_PERIODIC_SALE, loan.borrower)
                ),
                bytes4(0)
            ),
            (uint256, uint256)
        );
        // The treasury's cut on the interest the sale recovered: what was
        // settled beyond what the lender side received (#4537 C3).
        treasuryInterest = settled - lenderPaid;
        // #3629 (owner decision 2026-11-15) — held for the borrower position,
        // claimable while the loan is open (`ClaimFacet.claimHeldForBorrower`)
        // or with the borrower claim at loan end.
        if (sp.extra > 0) {
            borrowerExtra = LibCloseoutFreeze.holdBorrowerExtra(
                s, loanId, loan, LibPositionNFT.ownerOf(loan.borrowerTokenId), loan.principalAsset, sp.extra
            );
        }
    }

    /// @dev Terminal booking (the caller ends the loan): the fee and the
    ///      ordinary treasury cut on the recovered interest to the treasury,
    ///      the lender's share into the stored lender's vault for the claim,
    ///      and the borrower's extra held on the surplus row. The lender's
    ///      share repays principal first, then interest and the late fee;
    ///      only the interest part carries the treasury cut, resolved for the
    ///      current lender-position holder's discounts (#1383).
    function bookTerminal(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        LibForcedSaleSplit.Split memory sp
    ) internal returns (uint256 lenderPaid, uint256 borrowerExtra, uint256 treasuryInterest) {
        // `sp.lender` is already capped at the debt ({_split}), so the
        // interest it recovers never exceeds the interest owed.
        uint256 interestRecovered;
        uint256 lenderNet = sp.lender;
        if (sp.lender > loan.principal) {
            interestRecovered = sp.lender - loan.principal;
            // #1832 — terminal seam of the lifetime interest counter: what the
            // sale recovered, not what was owed.
            LibMetricsHooks.onInterestPaid(loan, interestRecovered);
            (treasuryInterest, ) = LibEntitlement.splitTreasury(loan, interestRecovered);
            (, treasuryInterest) = LibLenderYieldFeeHost.resolve(
                loanId, LibPositionNFT.ownerOf(loan.lenderTokenId), interestRecovered, treasuryInterest
            );
            lenderNet = sp.lender - treasuryInterest;
        }
        // #3669 — a frozen treasury never stops the close-out: a refused share
        // waits, liened, in the borrower's vault. #3649 stage 3 — two legs:
        // the handling fee is the treasury's whole, the interest share is
        // split at its floor (fixed at parking when it waits).
        LibFacet.treasuryShareOrPark(2, loan.borrower, loan.principalAsset, sp.fee);
        LibFacet.treasuryShareOrPark(
            2,
            loan.borrower,
            loan.principalAsset,
            treasuryInterest,
            LibFeeFloor.interest(interestRecovered, LibVaipakam.effectiveTreasuryFeeBps(loan))
        );

        // #821 — through the receive-side exemption so a flagged stored lender
        // never blocks the close-out; the claim names what the vault received
        // (#2440).
        // #3669 — a share the token refuses to deposit there parks in the
        // stored borrower's vault under a lien for the lender side; the lender
        // claim releases it. The claim names what was credited.
        bool parked;
        (lenderNet, parked) = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeWithSelector(
                    SettlementLegFacet.depositLenderShareOrPark.selector,
                    // #3268 — principal first, as booked above.
                    LibVaipakam.LegTerms(
                        loanId,
                        loan.lenderTokenId,
                        LibVaipakam.LegPurpose.Repayment,
                        loan.principalAsset,
                        lenderNet,
                        sp.lender < loan.principal ? sp.lender : loan.principal
                    ),
                    loan.borrower
                ),
                IVaipakamErrors.VaultDepositFailed.selector
            ),
            (uint256, bool)
        );
        uint256 lenderKept = LibLenderSide.setFinal(s, loanId, LibVaipakam.ClaimInfo({
            asset: loan.principalAsset,
            amount: lenderNet,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            claimed: false
        }));
        // #1132 (S10) — the row's writer registers its holder: the current
        // lender-position holder's fail-closed claimant marker lands with the
        // claim itself, whichever entry reached this host. The caller's
        // terminal transition records both holders again; the marker is
        // idempotent (first-write-wins for a still-flagged party).
        LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, true);
        // #592 — reserve VPFI lender proceeds against the unstake path until
        // the current holder claims; ClaimFacet releases.
        if (!parked && loan.principalAsset == s.vpfiToken) {
            LibEncumbrance.encumberLenderProceeds(loanId, loan.lender, loan.principalAsset, lenderKept);
        }
        lenderPaid = lenderNet;

        if (sp.extra > 0) {
            borrowerExtra = LibCloseoutFreeze.holdBorrowerExtra(
                s, loanId, loan, LibPositionNFT.ownerOf(loan.borrowerTokenId), loan.principalAsset, sp.extra
            );
        }
    }
}
