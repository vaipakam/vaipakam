// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title IBasketHealth
 * @notice #4537 — the one health-factor read of a basket loan (part A2),
 *         hosted on the Diamond and self-called by every step that decides on
 *         a basket's health: the basket liquidation entry's trigger, its
 *         closing line and its per-leg check, and any step that changes a leg
 *         or the debt (a withdrawal, a partial sale) and must judge the loan
 *         as it would stand afterwards.
 *
 *         The health factor is each leg's value times its OWN liquidation
 *         line, summed, over the debt. The weakest-leg limit does not apply
 *         to it: that limit bounds what a basket may borrow, not how much of
 *         its value can cover the debt in a sale.
 * @dev Fail-closed: it reverts (`BasketLoanRequired`, `BasketLegsNotStamped`,
 *      `BasketLegCountMismatch`, or the price reader's named refusal, an
 *      unpriced leg included) and never returns a guessed figure. A leg whose
 *      amount is zero is worth nothing and is not priced.
 */
interface IBasketHealth {
    /**
     * @notice A basket loan's health now, on its stored legs and its debt now.
     * @param loanId The basket loan.
     * @return healthFactor 1e18-scaled: the counted collateral value over the
     *         debt value, floored; the largest figure when there is no debt.
     * @return countedValue Each leg's value times its own liquidation line
     *         stamped at opening, summed, 1e18 numeraire (floored).
     * @return debtValue The debt (principal plus interest accrued to now, net
     *         of interest already settled), 1e18 numeraire, rounded up.
     */
    function basketHealthFactor(uint256 loanId)
        external
        view
        returns (uint256 healthFactor, uint256 countedValue, uint256 debtValue);

    /**
     * @notice A basket loan's health as it would stand with leg amounts
     *         `legAmounts` and debt `debtAfter`, by the same valuation as
     *         {basketHealthFactor}.
     * @param loanId The basket loan.
     * @param legAmounts One amount per leg, in the stored leg order.
     * @param debtAfter The debt, in the lending asset's own units.
     * @return healthFactor As {basketHealthFactor}.
     * @return countedValue As {basketHealthFactor}.
     * @return debtValue `debtAfter` in the numeraire, rounded up.
     */
    function basketHealthFactorOf(uint256 loanId, uint256[] calldata legAmounts, uint256 debtAfter)
        external
        view
        returns (uint256 healthFactor, uint256 countedValue, uint256 debtValue);

    /**
     * @notice #4537 C3 — what basket loan `loanId`'s legs are worth now, at
     *         `legAmounts` and with no liquidation line applied, beside `debt`
     *         of its lending asset: the whole-basket cushion a forced sale's
     *         floor reads (`SaleFloorFacet.basketLegFloorBps`). The amounts are
     *         the ones the sale plan is about (the stored amounts, or what a
     *         reduce leaves before its close), so a preview and the sale value
     *         the same basket. Same price reads as {basketHealthFactor}.
     * @param loanId The basket loan.
     * @param legAmounts One amount per leg, in the stored leg order.
     * @param debt The debt, in the lending asset's own units.
     * @return collateralValue Every leg's value, summed, 1e18 numeraire (floored).
     * @return debtValue `debt` in the numeraire, rounded up.
     */
    function basketValueOf(uint256 loanId, uint256[] calldata legAmounts, uint256 debt)
        external
        view
        returns (uint256 collateralValue, uint256 debtValue);
}
