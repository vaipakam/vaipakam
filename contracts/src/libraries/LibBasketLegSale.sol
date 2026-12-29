// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanFees} from "./LibLoanFees.sol";
import {LibRecipientScreen} from "./LibRecipientScreen.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibSwap} from "./LibSwap.sol";
import {LibFallback} from "./LibFallback.sol";
import {LibFallbackGate} from "./LibFallbackGate.sol";
import {LibRevert} from "./LibRevert.sol";
import {LibForcedPull} from "./LibForcedPull.sol";
import {LibSaleSizing} from "./LibSaleSizing.sol";
import {LibSanctionedLock} from "./LibSanctionedLock.sol";
import {LibFacet} from "./LibFacet.sol";
import {LibDelivery} from "./LibDelivery.sol";
import {LibForcedSalePlan} from "./LibForcedSalePlan.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibBasketSale} from "./LibBasketSale.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {IBasketLienHost} from "../interfaces/IBasketLienHost.sol";
import {IBasketSaleEvents} from "../interfaces/IBasketSaleEvents.sol";
import {IBasketLegSaleHost} from "../interfaces/IBasketLegSaleHost.sol";
import {IBasketInKindHost} from "../interfaces/IBasketInKindHost.sol";

/**
 * @title  LibBasketLegSale
 * @author Vaipakam Developer Team
 * @notice #4537 part C — the ONE sale of one basket leg, run by every host
 *         that sells basket legs (`BasketSaleFacet` for the close-outs,
 *         `BasketOpenSaleFacet` for the steps that leave the loan open), so a
 *         leg leaves its vault, is sold and is recorded one way whatever the
 *         step. The sale is one attempt in its own frame, hosted by
 *         `BasketSaleFacet`: it lowers the leg's lien (part B's host), pulls the
 *         amount to the Diamond under the step's outflow reason, sells what
 *         arrived demanding the leg's floor, records the leg's new amount and
 *         emits one {IBasketSaleEvents.BasketLegSold} with the measured
 *         proceeds. A leg that could not be sold is undone whole, so it is still
 *         in its vault under its lien, and it never passes over for another: on
 *         a liquidation or a time-based default the loan goes to the in-kind
 *         close-out (#4537 C4, `BasketInKindFacet`), once the loan's fallback is
 *         open by the same gate a single-asset sale follows ({LibFallbackGate},
 *         #3538); while it is not open, and on every other step, the whole step
 *         reverts naming the leg. The basket entries (`BasketLiquidationFacet`)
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
    /// @param raised   What the call's sales have raised so far, measured.
    /// @param assured  The floors of those sales, each on what arrived to be
    ///                 sold. Both totals run over the whole call, a reduce
    ///                 that goes on to close included, so the quote margin is
    ///                 counted once ({LibBasketSale.sizeLeg}).
    struct Job {
        uint256 loanId;
        uint8 kind;
        address keeper;
        uint256 expected;
        uint8 reason;
        bool inKind;
        address failed;
        uint256 raised;
        uint256 assured;
    }

    /// @notice The caller's reward rate on `proceeds`: nothing for a caller
    ///         barred from being paid (PLT-063, PLT-065), else the shared
    ///         curve under the plan's cap. The one read every basket sale
    ///         that pays a reward makes.
    /// @param j        The sale's working figures.
    /// @param capBps   The most the plan reserved for the reward.
    /// @param proceeds What the sale raised, in the lending asset.
    /// @return The reward, in basis points of the proceeds.
    function callerRewardBps(Job memory j, uint256 capBps, uint256 proceeds) internal view returns (uint256) {
        if (LibRecipientScreen.isRecipientBarred(j.keeper)) return 0;
        uint256 bps = LibLoanFees.rewardBps(LibVaipakam.storageSlot().loans[j.loanId], proceeds, j.expected);
        return bps < capBps ? bps : capBps;
    }

    /// @notice Size planned leg `lp` against `need`, given what the call
    ///         has sold so far ({LibBasketSale.sizeLeg}), refuse a quote outside its range by name
    ///         (nothing sold), and sell it.
    /// @return got The lending asset the sale raised, measured.
    function sellPlanned(
        Job memory j,
        LibVaipakam.Loan storage loan,
        LibBasketSale.LegPlan memory lp,
        uint256 need,
        uint256 quote,
        LibSwap.AdapterCall[] calldata calls
    ) internal returns (uint256 got) {
        // A leg the last resort for an ended price source covers (#3640) has
        // no floor to sell under: it is a leg no route can sell, so a closing forced step goes to
        // the in-kind close-out there and any other step is refused by name.
        if (lp.unpriced) {
            if (!j.inKind) revert IBasketSaleEvents.BasketLegSaleFailed(j.loanId, lp.asset);
            j.failed = lp.asset;
            return 0;
        }
        LibBasketSale.sizeLeg(loan, lp, need, j.raised, j.assured);
        // A holder's own sale takes the sized amount and no more, as the
        // single-asset one does: a quote built a moment earlier for a little
        // more sells `sell`, and one for a little less sells that, against
        // the floor of the whole sized amount. A forced sale takes the quote.
        bool holderSale = j.reason == OutflowReason.HOLDER_SALE;
        uint256 least = holderSale
            ? lp.sell - (lp.sell * LibForcedSalePlan.QUOTE_MARGIN_BPS) / LibVaipakam.BASIS_POINTS
            : lp.sell;
        if (quote < least || quote > lp.maxSell) {
            revert IBasketSaleEvents.BasketLegQuoteOutOfRange(j.loanId, lp.asset, quote, least, lp.maxSell);
        }
        return sellLeg(j, lp, holderSale && quote > lp.sell ? lp.sell : quote, calls);
    }

    /// @notice One leg's sale as ONE undone attempt (`IBasketLegSaleHost`): it
    ///         either happened whole or left the leg in the vault, under its
    ///         lien, as it was. A leg that could not be sold ends a forced
    ///         close's selling once the loan's fallback is open ({LibFallbackGate},
    ///         #3538: an earlier failed sale is old enough); until then, and on
    ///         every other step, the whole step reverts naming the leg.
    /// @return got The lending asset the sale raised, measured.
    function sellLeg(
        Job memory j,
        LibBasketSale.LegPlan memory lp,
        uint256 amount,
        LibSwap.AdapterCall[] calldata calls
    ) private returns (uint256 got) {
        (bool ok, bytes memory ret) =
            address(this).call(abi.encodeCall(IBasketLegSaleHost.sellBasketLeg, (j, lp, amount, calls)));
        if (ok) {
            uint256 floor;
            uint256 value;
            (got, floor, value) = abi.decode(ret, (uint256, uint256, uint256));
            j.raised += got;
            j.assured += floor;
            j.expected += value;
            return got;
        }
        // selector + (uint256 loanId, address asset). A leg with no price has
        // no sale to try, so {sellPlanned} never asks the gate.
        bool unsold = ret.length == 68 && bytes4(ret) == IBasketSaleEvents.BasketLegSaleFailed.selector;
        if (!unsold || !j.inKind || !LibFallbackGate.opensNow(j.loanId)) {
            LibRevert.bubbleOnFailureTyped(false, ret, bytes4(0));
        }
        // #4537 C4 — the loan goes to the in-kind close-out, and the step
        // sells no further leg.
        j.failed = lp.asset;
    }

    /// @notice The body of `IBasketLegSaleHost.sellBasketLeg`: lower the leg's
    ///         lien, pull `amount` from the stored borrower's vault, sell what
    ///         arrived demanding the leg's floor, and record the leg's new
    ///         amount. A forced sale sells what arrived and asks that amount's
    ///         floor. A holder's own sale refuses a short arrival by name
    ///         ({LibDelivery.requireFull}) and asks the floor of the amount the
    ///         plan sized.
    /// @return got   The lending asset the sale raised, measured.
    /// @return floor The floor it was sold under.
    /// @return value What arrived was worth at the oracle rate.
    function runLeg(
        Job memory j,
        LibBasketSale.LegPlan memory lp,
        uint256 amount,
        LibSwap.AdapterCall[] calldata calls
    ) internal returns (uint256 got, uint256 floor, uint256 value) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[j.loanId];
        LibFacet.crossFacetCall(
            abi.encodeCall(IBasketLienHost.decrementBasketLegLien, (j.loanId, lp.index, amount)), bytes4(0)
        );
        uint256 received = _pull(s, j, loan, lp.asset, amount);
        LibFallback.Rate memory rate = LibFallback.oracleRate(address(this), lp.asset, loan.principalAsset);
        if (j.reason == OutflowReason.HOLDER_SALE) {
            LibDelivery.requireFull(lp.asset, amount, received);
            floor = lp.floor;
        } else {
            floor = LibSaleSizing.floorAtRate(rate, received, lp.floorBps);
        }
        bool ok;
        (ok, got,) = LibSwap.swapWithFailover(
            j.loanId, lp.asset, loan.principalAsset, received, floor, address(this), calls
        );
        if (!ok) revert IBasketSaleEvents.BasketLegSaleFailed(j.loanId, lp.asset);
        LibLoanCollateral.reduceLeg(loan, lp.index, amount);
        value = LibFallback.toPrincipal(rate, received);
        emit IBasketSaleEvents.BasketLegSold(
            j.loanId, lp.asset, s.userVaipakamVaults[loan.borrower], amount, got, lp.floorBps, j.kind
        );
    }

    /// @dev The leg's `amount` out of the stored borrower's vault, measured.
    ///      At a forced close a token that refuses to leave is a leg that could
    ///      not be sold; on a holder's own step its refusal surfaces as it is.
    function _pull(
        LibVaipakam.Storage storage s,
        Job memory j,
        LibVaipakam.Loan storage loan,
        address asset,
        uint256 amount
    ) private returns (uint256) {
        if (!j.inKind) return LibSanctionedLock.pullToDiamond(s, loan.borrower, asset, amount, j.loanId, j.reason);
        (bool ok, uint256 received) = LibForcedPull.tryPull(j.loanId, asset, amount, j.reason);
        if (!ok) revert IBasketSaleEvents.BasketLegSaleFailed(j.loanId, asset);
        return received;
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
