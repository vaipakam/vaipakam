### alpha05: a top-up follows the loan's class at opening (#4474)

The protocol now decides whether it takes a collateral top-up, or a cure of a loan in fallback, from the class the loan's collateral had when the loan opened. A loan whose collateral was liquid then takes a top-up on its price alone, so a thinner market today no longer refuses it; a missing price, or price sources that disagree, still do. A loan whose collateral was illiquid at opening keeps the live check and takes a top-up only while the protocol prices the token now.

The loan page and the top-up review in alpha05 now follow the same rule. They read the price for a loan liquid at opening and the live liquidity only for one illiquid at opening, and say which of the two holds a top-up when one does.
