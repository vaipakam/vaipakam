// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibSwap} from "../libraries/LibSwap.sol";
import {LibFallback} from "../libraries/LibFallback.sol";
import {LibSaleSizing} from "../libraries/LibSaleSizing.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibForcedSalePlan} from "../libraries/LibForcedSalePlan.sol";
import {LibForcedSaleSplit} from "../libraries/LibForcedSaleSplit.sol";
import {LibForcedSaleBook} from "../libraries/LibForcedSaleBook.sol";
import {LibBasketSale} from "../libraries/LibBasketSale.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IBasketLienHost} from "../interfaces/IBasketLienHost.sol";
import {ForcedSaleFacet} from "./ForcedSaleFacet.sol";

/**
 * @title BasketSaleFacet
 * @author Vaipakam Developer Team
 * @notice #4537 part C — the ONE place a basket loan's legs are sold to close
 *         it: the chain's leg order, each leg under its own floor, sold to
 *         need, one capped reward, one event per leg sold or returned. The
 *         plan is `LibBasketSale`'s, which the preview here reads too.
 *         Design: designs/notes/2026-12-14-basket-collateral-design.md §3.4,
 *         with the closing-step ruling and Security's five conditions.
 * @dev Part of the Diamond Standard (EIP-2535). Its own facet because
 *      ForcedSaleFacet has no EIP-170 room; the proceeds are booked by the
 *      same terminal rule (`LibForcedSaleBook`), never a copy.
 *
 *      WHAT THIS STEP CARRIES NOW (C1): the two steps that close the loan,
 *      the Health-Factor liquidation's closing form and the time-based
 *      default (`ForcedSaleKind.HealthFactorLiquidation`, `TimeBasedDefault`).
 *      The caller (the basket liquidation entry, the default) owns its own
 *      preconditions and the loan's terminal transition, as with
 *      `ForcedSaleFacet.sellToNeed`. Any other kind is refused by name
 *      ({BasketSaleKindNotCarried}).
 *
 *      A LEG WHOSE EVERY ROUTE FAILS: the walk never moves on to a thinner
 *      leg. Until the basket's in-kind close-out is built (part C4), the whole
 *      step reverts {BasketLegSaleFailed} naming the leg, so nothing moves;
 *      C4 turns that branch into the in-kind close-out over what is left.
 *
 *      TRUST MODEL: the mutator is `address(this)`-gated and carries no
 *      reentrancy guard of its own, because every caller already holds the
 *      Diamond guard.
 */
contract BasketSaleFacet is IVaipakamErrors {
    /// @notice What a basket sale did, for its caller.
    struct BasketSaleOutcome {
        uint256 proceeds;
        uint256 lenderPaid;
        uint256 handlingFee;
        uint256 keeperBonus;
        uint256 borrowerExtra;
    }

    /// @dev The sale's working figures.
    struct Job {
        uint256 loanId;
        ForcedSaleFacet.ForcedSaleKind kind;
        address keeper;
        uint256 expected;
    }

    /// @notice A basket sale was asked for a kind this host does not carry.
    error BasketSaleKindNotCarried(uint256 loanId, uint8 kind);

    /// @notice The caller's quotes do not match the basket's legs (one per
    ///         leg, in the plan's order).
    error BasketQuoteCount(uint256 loanId, uint256 given, uint256 legs);

    /// @notice Leg `asset` was quoted outside the plan's range (`least` to
    ///         `most`; both zero when the plan sells none of it). Nothing
    ///         moved; quote again.
    error BasketLegQuoteOutOfRange(uint256 loanId, address asset, uint256 quoted, uint256 least, uint256 most);

    /// @notice Every sale route for leg `asset` failed. The walk never moves
    ///         on to another leg in its place; nothing moved.
    error BasketLegSaleFailed(uint256 loanId, address asset);

    /// @notice A basket sale was asked for on a loan that is not a basket.
    error NotABasketLoan(uint256 loanId);

    /// @notice A basket sale was asked for while nothing is owed.
    error BasketSaleNotDue(uint256 loanId);

    /// @notice One leg of a basket was sold: `amountSold` of `asset` left the
    ///         stored borrower's vault and raised `proceeds` of the lending
    ///         asset on the Diamond, under the leg's own floor `floorBps`.
    /// @custom:event-category informational/liquidation
    event BasketLegSold(
        uint256 indexed loanId,
        address indexed asset,
        uint256 amountSold,
        uint256 proceeds,
        uint256 floorBps,
        uint8 kind
    );

    /// @notice What was left of one leg after a step that closed the loan
    ///         went, in kind and released from the lien, to `to`'s vault (the
    ///         borrower position holder's).
    /// @custom:event-category informational/liquidation
    event BasketLegReturned(uint256 indexed loanId, address indexed asset, uint256 amount, address indexed to);

    /// @notice A basket close-out's division: what the leg sales raised in
    ///         all, the lender side's share, the handling fee, the caller's
    ///         one reward and the borrower's extra held for the borrower
    ///         position.
    /// @custom:event-category informational/settlement
    event BasketSaleSettled(
        uint256 indexed loanId,
        uint8 kind,
        uint256 debt,
        uint256 need,
        uint256 proceeds,
        uint256 lenderPaid,
        uint256 handlingFee,
        uint256 keeperBonus,
        uint256 borrowerExtra,
        address indexed keeper
    );

    modifier onlySelf() {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        _;
    }

    // ─── Mutator (Diamond-internal) ──────────────────────────────────────

    /**
     * @notice Sell basket loan `loanId`'s legs to close it: in the plan's
     *         order, each leg only for what is still uncovered, each under its
     *         own floor, stopping once the need is covered. What is left of
     *         every leg returns in kind to the borrower position holder's
     *         vault. The proceeds are divided by the single-asset rule with
     *         one reward over the whole sale.
     * @dev Self-call only, from a caller that holds the Diamond guard and has
     *      checked its own trigger.
     * @param loanId       The basket loan.
     * @param kind         `HealthFactorLiquidation` (the closing form) or
     *                     `TimeBasedDefault`.
     * @param quotes       One amount per leg, in the plan's order
     *                     ({previewBasketSale}): what the caller's swap data
     *                     for that leg was built for. The first leg's range
     *                     is the preview's; each later leg's is sized when
     *                     it is reached, against the need less what the
     *                     earlier legs actually raised, so a caller sizes it by
     *                     simulating the earlier sales. A quote for a leg the
     *                     sale never reaches is ignored.
     * @param adapterCalls One failover try-list per leg, in the same order.
     * @param keeper       Who is paid the reward (none if sanctions-flagged).
     */
    function sellBasketToNeed(
        uint256 loanId,
        ForcedSaleFacet.ForcedSaleKind kind,
        uint256[] calldata quotes,
        LibSwap.AdapterCall[][] calldata adapterCalls,
        address keeper
    ) external onlySelf returns (BasketSaleOutcome memory out) {
        if (kind != ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation
            && kind != ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault)
        {
            revert BasketSaleKindNotCarried(loanId, uint8(kind));
        }
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        uint256 debt = LibForcedSalePlan.debtFor(loan, kind);
        if (debt == 0) revert BasketSaleNotDue(loanId);
        LibBasketSale.Plan memory p = LibBasketSale.planFor(loan, debt);
        if (quotes.length != p.legs.length || adapterCalls.length != p.legs.length) {
            revert BasketQuoteCount(loanId, quotes.length, p.legs.length);
        }

        Job memory j = Job({loanId: loanId, kind: kind, keeper: keeper, expected: 0});
        for (uint256 k; k < p.legs.length && out.proceeds < p.need; ++k) {
            LibBasketSale.LegPlan memory lp = p.legs[k];
            if (lp.pledged == 0) continue;
            // Re-size against what is still unraised after the earlier legs'
            // ACTUAL proceeds, so a later leg sells only for what remains.
            LibBasketSale.sizeLeg(loan, lp, p.need - out.proceeds);
            if (quotes[k] < lp.sell || quotes[k] > lp.maxSell) {
                revert BasketLegQuoteOutOfRange(loanId, lp.asset, quotes[k], lp.sell, lp.maxSell);
            }
            out.proceeds += _sellLeg(j, loan, lp, quotes[k], adapterCalls[k]);
        }
        _settle(j, loan, p, out);
    }

    // ─── View ────────────────────────────────────────────────────────────

    /**
     * @notice The plan a basket close-out of `kind` would enforce now: the
     *         debt, the need, the reward cap, whether the legs' floors cover
     *         the need, and per leg in sale order its tier, floor, the least
     *         amount the sale sells and the largest quote accepted. The
     *         first leg's range binds as shown; a later leg's assumes the
     *         earlier legs raise only their floors, and the sale re-sizes it
     *         against what they actually raised.
     * @dev Reverts {NotABasketLoan} for a loan that is not a basket and
     *      {BasketSaleNotDue} when nothing is owed. A price the guard does not
     *      vouch for reverts with the price reader's own error.
     */
    function previewBasketSale(uint256 loanId, ForcedSaleFacet.ForcedSaleKind kind)
        external
        view
        returns (LibBasketSale.Plan memory p)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        uint256 debt = LibForcedSalePlan.debtFor(loan, kind);
        if (debt == 0) revert BasketSaleNotDue(loanId);
        p = LibBasketSale.planFor(loan, debt);
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev One leg: lower its lien, pull `amount` from the stored borrower's
    ///      vault, sell what arrived demanding the leg's floor, and record the
    ///      leg's new amount. Every route failing reverts the whole step.
    function _sellLeg(
        Job memory j,
        LibVaipakam.Loan storage loan,
        LibBasketSale.LegPlan memory lp,
        uint256 amount,
        LibSwap.AdapterCall[] calldata calls
    ) private returns (uint256 got) {
        LibFacet.crossFacetCall(
            abi.encodeCall(IBasketLienHost.decrementBasketLegLien, (j.loanId, lp.index, amount)), bytes4(0)
        );
        uint256 received = LibSanctionedLock.pullToDiamond(
            LibVaipakam.storageSlot(), loan.borrower, lp.asset, amount, j.loanId, OutflowReason.LIQUIDATION
        );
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
        if (!ok) revert BasketLegSaleFailed(j.loanId, lp.asset);
        LibLoanCollateral.reduceLeg(loan, lp.index, amount);
        j.expected += LibFallback.toPrincipal(rate, received);
        emit BasketLegSold(j.loanId, lp.asset, amount, got, lp.floorBps, uint8(j.kind));
    }

    /// @dev Divide the proceeds (one reward), book them by the terminal rule,
    ///      return what is left of every leg in kind, and state the figures.
    function _settle(
        Job memory j,
        LibVaipakam.Loan storage loan,
        LibBasketSale.Plan memory p,
        BasketSaleOutcome memory out
    ) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 rewardBps = LibVaipakam.isSanctionedAddress(j.keeper)
            ? 0
            : LibBasketSale.rewardBps(p.bonusCapBps, out.proceeds, j.expected);
        LibForcedSaleSplit.Split memory sp = LibForcedSaleSplit.split(
            p.debt, out.proceeds, rewardBps, LibVaipakam.effectiveLiquidationHandlingFeeBps(loan)
        );
        out.keeperBonus = sp.bonus;
        out.handlingFee = sp.fee;
        // A reward books nobody by what arrives (LibDelivery outcome 3).
        if (sp.bonus > 0) LibDelivery.pushOut(loan.principalAsset, j.keeper, sp.bonus);
        (out.lenderPaid, out.borrowerExtra) = LibForcedSaleBook.bookTerminal(s, j.loanId, loan, sp);
        _returnInKind(s, j.loanId, loan);
        emit BasketSaleSettled(
            j.loanId,
            uint8(j.kind),
            p.debt,
            p.need,
            out.proceeds,
            out.lenderPaid,
            out.handlingFee,
            out.keeperBonus,
            out.borrowerExtra,
            j.keeper
        );
    }

    /// @dev What is left of every leg goes, released from the lien, to the
    ///      borrower position holder's vault; the leg record then holds
    ///      nothing. The borrower's collateral claim row is written claimed
    ///      (nothing is left to claim in kind; the extra is paid from the
    ///      surplus row on its own), with its claimant marker, as a
    ///      single-asset terminal sale writes it.
    function _returnInKind(LibVaipakam.Storage storage s, uint256 loanId, LibVaipakam.Loan storage loan) private {
        address holder = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        LibVaipakam.BasketLeg[] memory left = LibLoanCollateral.legs(loan);
        LibFacet.crossFacetCall(abi.encodeCall(IBasketLienHost.returnBasketLegsInKind, (loanId, holder)), bytes4(0));
        for (uint256 i; i < left.length; ++i) {
            if (left[i].amount == 0) continue;
            LibLoanCollateral.reduceLeg(loan, i, left[i].amount);
            emit BasketLegReturned(loanId, left[i].asset, left[i].amount, holder);
        }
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
