// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title IBasketHealth
 * @notice #4537 — the one health-factor read of a basket loan (part A2's
 *         seam), hosted on the Diamond and self-called by every step that
 *         decides on a basket's health: the basket liquidation entry's
 *         trigger, its closing line and its per-leg check.
 * @dev Fail-closed: it reverts (`BasketNotSupported`, or the price reader's
 *      named refusal, an unpriced leg included) and never returns a guessed
 *      figure.
 */
interface IBasketHealth {
    /**
     * @notice A basket loan's health on the basket valuation.
     * @param loanId The basket loan.
     * @return healthFactor 1e18-scaled: the counted collateral value over the
     *         debt value.
     * @return countedValue The collateral value counted after the per-tier
     *         limits and each leg's liquidation threshold, 1e18 numeraire.
     * @return debtValue The debt, 1e18 numeraire.
     */
    function basketHealthFactor(uint256 loanId)
        external
        view
        returns (uint256 healthFactor, uint256 countedValue, uint256 debtValue);
}
