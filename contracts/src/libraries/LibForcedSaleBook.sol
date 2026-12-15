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
 *         alike.
 */
library LibForcedSaleBook {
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
    ) internal returns (uint256 lenderPaid, uint256 borrowerExtra) {
        // `sp.lender` is already capped at the debt ({_split}), so the
        // interest it recovers never exceeds the interest owed.
        uint256 treasuryInterest;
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
