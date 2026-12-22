## Basket loans: the close follows the same fallback gate as a single-asset loan

When a liquidation or a default of a loan with one collateral asset finds no
working sale route, the collateral is not split in kind at once. The failed
sale is undone and recorded, and only a sale that fails at least ten minutes
after the first recorded failure settles in kind. A loan backed by a basket of
assets now follows the same rule.

Until that time passes, a basket sale with no route for one of its assets
changes nothing: sales of the other assets in the same step are undone too, the
loan stays open, and anyone with a working route can still sell. The same event
and the same read that a single-asset loan uses say when settlement in kind can
open.

An asset with no price cannot be sold at all, so it does not wait: the basket
settles in kind over it as before.
