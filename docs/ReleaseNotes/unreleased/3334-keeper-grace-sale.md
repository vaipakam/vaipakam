## Keeper: posting the grace-period sale of ERC-20 collateral (#3334) (PR #4944)

Advances #3334.

The keeper has a new pass, `graceSale`, that posts a loan's grace-period sale
order when no one else has. While an ERC-20 loan on ERC-20 collateral is in its
grace period and its terms allow a sale before default, anyone may post an
order, signed by the borrower's own vault, that offers the collateral for the
lending asset until one second before the grace end. Without a poster the grace
period passes with no market attempt. Every minute the pass reads a window of
open loans, finds those in grace with no live order and a holder who has not
opted out, and asks the contract to post. The contract sizes the lot and sets
the price from the default the loan would take now; the keeper chooses
neither, and builds only the order fields the contract requires.

After a post lands, the pass hands the order's hash to the agent, which is the
one submitter to the order book that resolvers read. The hand-off is the fast
path only. The agent's own pass over posted orders is what makes sure every
order reaches the book, because anyone may post one. A refused or unanswered
hand-off is named on the run's line and changes nothing on chain.

The pass pays only gas and moves nothing to the keeper. It is armed by
`GRACE_SALE_ENABLED` and ships unset; it stays unset until the indexer's
handler for posted orders and the agent's pass that submits them both exist.
