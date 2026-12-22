## Thread — Order ends, reserved orders, withdrawn loans and flagged senders (#4537, #4810)

**When a signed order ends.** The contract accepts a signature through the whole second of its deadline, while an offer's expiry ends the offer at that second. The books, the depth and market figures, a maker's order status and the keeper's count of a wallet's open orders each ended both at the same moment, so an order disappeared a second before the contract stopped accepting it. One shared rule now says when a signed order ends, and a check refuses a query that compares a signature deadline by hand.

**A reserved order is signed on its own.** Orders signed together each carry the identities of the others. If one of them was public, any reader could look up the reserved one's status. The indexer now refuses a reserved order that was signed in a set with others, and the restore tool refuses a stored one. No Vaipakam screen signs orders that way.

**How long lenders wait.** A reserved order joins the market when it opens to everyone. The wait figures now judge that by the indexer's own time, as the order book does, rather than the server's clock. An order partly taken by its reserved borrower counts from its opening with what is left; before, that private match removed it from the figures. Only an order used up, cancelled or expired before it opened is listed as ended while reserved.

**A withdrawn loan leaves nothing behind.** When a chain reorganisation removes a loan, its open sale order and its other records are now removed with it, so a new loan given the same number can't show the old loan's sale. Every table that names a loan is listed with what happens to it, and a test fails if a new table isn't.

**A loan page doesn't depend on tables that aren't there yet.** If the indexer were published ahead of its database changes, a loan's page would have failed because the sale-order table was missing. The loan is now served with its sale order left out, which the app reads as not known. A test asks for every public read on the previous release's database and on each step up to today's, and names the few that need the new columns.

**In the app.** The form for a holder's own sale order refuses a zero address as the named buyer, because that would open the sale to anyone. The confirmation names the buyer, or says anyone may buy, and stays open only for the order that was reviewed. A wallet flagged by the sanctions screen is told on the overdue-loan card and on the interest-payments card that it can't send that step and that any other wallet can, and it is shown no button.

> Caveat: withdrawing a signed order from the book still removes it from past lender wait figures. Keeping that history needs a database change and is left for the next wave.
