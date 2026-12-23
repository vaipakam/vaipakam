// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibSwap} from "./LibSwap.sol";
import {LibFallback} from "./LibFallback.sol";
import {LibFallbackGate} from "./LibFallbackGate.sol";
import {LibSaleSizing} from "./LibSaleSizing.sol";
import {LibSanctionedLock} from "./LibSanctionedLock.sol";
import {LibFacet} from "./LibFacet.sol";
import {LibBasketSale} from "./LibBasketSale.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {IBasketLienHost} from "../interfaces/IBasketLienHost.sol";
import {IBasketSaleEvents} from "../interfaces/IBasketSaleEvents.sol";
import {IBasketInKindHost} from "../interfaces/IBasketInKindHost.sol";

/**
 * @title  LibBasketLegSale
 * @author Vaipakam Developer Team
 * @notice #4537 part C — the ONE sale of one basket leg, inlined in every
 *         host that sells basket legs (`BasketSaleFacet` for the close-outs,
 *         `BasketOpenSaleFacet` for the steps that leave the loan open), so a
 *         leg leaves its vault, is sold and is recorded one way whatever the
 *         step. It lowers the leg's lien (part B's host), pulls the amount to
 *         the Diamond under the step's outflow reason, sells what arrived
 *         demanding the leg's floor, records the leg's new amount and emits
 *         one {IBasketSaleEvents.BasketLegSold} with the measured proceeds.
 *         Every route failing never passes a leg over for another: on a
 *         liquidation or a time-based default the leg goes back under its
 *         lien and the loan goes to the in-kind close-out (#4537 C4,
 *         `BasketInKindFacet`), once the loan's fallback is open by the same
 *         gate a single-asset sale follows ({LibFallbackGate}, #3538); while
 *         it is not open, and on every other step, the whole step reverts
 *         naming the leg. The basket entries (`BasketLiquidationFacet`)
 *         record that refusal and leave the loan open.
 */
library LibBasketLegSale {
    /// @notice A sale's working figures.
    /// @param loanId   The basket loan.
    /// @param kind     The step, as the leg event states it.
    /// @param keeper   Who is paid the reward, if the step pays one.
    /// @param expected The oracle value of everything sold so far, in the
    ///                 lending asset (the reward's execution-quality base).
    /// @param reason   The outflow reason the legs leave the vault under
    ///                 (an `OutflowReason` ordinal).
    /// @param inKind   #4537 C4 — whether a leg whose every route fails may
    ///                 send the loan to the in-kind close-out (a liquidation
    ///                 or a time-based default, once {LibFallbackGate} is
    ///                 open) instead of refusing the step.
    /// @param failed   The leg whose every route failed, once one has
    ///                 (`inKind` steps only); zero until then. The step sells
    ///                 no further leg after it.
    struct Job {
        uint256 loanId;
        uint8 kind;
        address keeper;
        uint256 expected;
        uint8 reason;
        bool inKind;
        address failed;
    }

    /// @notice Size planned leg `lp` against `left`, the part of the need
    ///         still unraised, refuse a quote outside its range by name
    ///         (nothing sold), and sell it.
    /// @return got The lending asset the sale raised, measured.
    function sellPlanned(
        Job memory j,
        LibVaipakam.Loan storage loan,
        LibBasketSale.LegPlan memory lp,
        uint256 left,
        uint256 quote,
        LibSwap.AdapterCall[] calldata calls
    ) internal returns (uint256 got) {
        // A leg with no price has no floor to sell under (Codex #4861 r1):
        // it is a leg no route can sell, so a closing forced step goes to
        // the in-kind close-out there and any other step is refused by name.
        if (lp.unpriced) {
            if (!j.inKind) revert IBasketSaleEvents.BasketLegSaleFailed(j.loanId, lp.asset);
            j.failed = lp.asset;
            return 0;
        }
        LibBasketSale.sizeLeg(loan, lp, left);
        if (quote < lp.sell || quote > lp.maxSell) {
            revert IBasketSaleEvents.BasketLegQuoteOutOfRange(j.loanId, lp.asset, quote, lp.sell, lp.maxSell);
        }
        return sellLeg(j, loan, lp, quote, calls);
    }

    /// @notice One leg: lower its lien, pull `amount` from the stored
    ///         borrower's vault, sell what arrived demanding the leg's floor,
    ///         and record the leg's new amount.
    /// @return got The lending asset the sale raised, measured.
    function sellLeg(
        Job memory j,
        LibVaipakam.Loan storage loan,
        LibBasketSale.LegPlan memory lp,
        uint256 amount,
        LibSwap.AdapterCall[] calldata calls
    ) internal returns (uint256 got) {
        LibFacet.crossFacetCall(
            abi.encodeCall(IBasketLienHost.decrementBasketLegLien, (j.loanId, lp.index, amount)), bytes4(0)
        );
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 received = LibSanctionedLock.pullToDiamond(s, loan.borrower, lp.asset, amount, j.loanId, j.reason);
        LibFallback.Rate memory rate = LibFallback.oracleRate(address(this), lp.asset, loan.principalAsset);
        bool ok;
        (ok, got,) = LibSwap.swapWithFailover(
            j.loanId,
            lp.asset,
            loan.principalAsset,
            received,
            LibSaleSizing.floorAtRate(rate, received, lp.floorBps),
            address(this),
            calls
        );
        if (!ok) {
            // #3538 — the fallback gate, as on a single-asset sale: until an
            // earlier failed sale of the loan is old enough, this one undoes
            // the whole step, the earlier legs' sales included. A leg with no
            // price has no sale to try, so {sellPlanned} never asks the gate.
            if (!j.inKind || !LibFallbackGate.opensNow(j.loanId)) {
                revert IBasketSaleEvents.BasketLegSaleFailed(j.loanId, lp.asset);
            }
            // #4537 C4 — the loan goes to the in-kind close-out: what was
            // taken out for this leg goes back under its lien, and the step
            // sells no further leg.
            LibFacet.crossFacetCall(
                abi.encodeCall(IBasketInKindHost.returnUnsoldLeg, (j.loanId, lp.index, amount, received)), bytes4(0)
            );
            j.failed = lp.asset;
            return 0;
        }
        LibLoanCollateral.reduceLeg(loan, lp.index, amount);
        j.expected += LibFallback.toPrincipal(rate, received);
        emit IBasketSaleEvents.BasketLegSold(
            j.loanId, lp.asset, s.userVaipakamVaults[loan.borrower], amount, got, lp.floorBps, j.kind
        );
    }

    /// @notice What is left of every leg goes back to the borrower side,
    ///         one {IBasketSaleEvents.BasketLegReturned} per leg released (or
    ///         one {IBasketSaleEvents.BasketRestHeld} per leg held while the
    ///         borrower position holder is flagged, #4844), and the borrower
    ///         row closes. The one in-kind return of every basket step that
    ///         closes the loan; its body is the in-kind split's release rule
    ///         on `BasketInKindFacet.returnRestInKind`.
    /// @return holder The borrower position's holder.
    function returnInKind(uint256 loanId) internal returns (address holder) {
        bytes memory ret = LibFacet.crossFacetCallReturn(
            abi.encodeCall(IBasketInKindHost.returnRestInKind, (loanId)), bytes4(0)
        );
        holder = abi.decode(ret, (address));
    }

    /// @notice The borrower's collateral claim row after a basket step that
    ///         closed the loan: written claimed (nothing is left to claim in
    ///         kind; any extra of the lending asset is paid from the surplus
    ///         row on its own), with its claimant marker, as a single-asset
    ///         terminal sale writes it. Shared by {returnInKind} and the
    ///         in-kind close-out (#4537 C4).
    function closeBorrowerRow(LibVaipakam.Storage storage s, uint256 loanId, LibVaipakam.Loan storage loan) internal {
        s.borrowerClaims[loanId] = LibVaipakam.ClaimInfo({
            asset: address(0),
            amount: 0,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            claimed: true
        });
        LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, false);
    }
}
