## alpha05: the loan page reads how a loan holds its collateral (#4537, part F1)

A basket loan keeps its collateral in its own record of two or three assets and leaves the loan's single collateral fields empty. The loan page now reads the chain's collateral view first, so it never shows a basket as "no collateral".

A basket loan shows its status, the reader's role, its terms and each asset with its amount, the limit it opened under and the lender's own limit. Its value and health factor are said to be not shown yet rather than worked out in the app, and none of the single-asset steps is offered on it until each step carries baskets.

Where the collateral view cannot be read and the loan names no collateral asset, the page says how the loan holds its collateral could not be read and shows no collateral figure or step. A loan that names its collateral asset reads as before.
