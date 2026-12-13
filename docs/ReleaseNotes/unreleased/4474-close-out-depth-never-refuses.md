## Close-outs — a live depth read no longer refuses or reroutes a loan liquid at opening

A health-factor liquidation (full, partial or split) of a loan whose collateral was liquid when the loan opened is no longer refused because a live read of the collateral's market depth finds it thin. The sale is tried and held to its least output. When no route can make the sale, the existing failed-sale rules take over and share the collateral by its worth.

The time-based default of a loan priced and liquid at opening now always takes the sale route. It moves the whole collateral in kind only when the loan's value has collapsed (its loan-to-value is above the volatility threshold), which reads price, not depth. Before, a live depth read that found the collateral illiquid sent such a loan to the whole-collateral transfer, or refused the default.

Depth can move between a loan's opening and its close-out, so it must never decide who is paid what. This brings the code to the stated rules (PRC-514, PRC-525, PRC-534, PRC-622). What stays: a distrusted price still refuses a close-out until the feeds agree, a pair with no usable price still takes the unpriced fallback, and loans that were illiquid at opening keep the live check.

The liquidation discount stamped at opening still reads the close-out tier. Changing that waits for the owner.

Advances #4474
