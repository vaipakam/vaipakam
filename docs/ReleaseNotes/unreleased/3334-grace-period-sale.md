## Cash-out — sell ERC-20 collateral during the grace period (PR #<n>)

A loan whose terms allow a sale before default (the lender's existing
"sale before default" term, until now offered only for NFT collateral) can
now have its ERC-20 collateral sold through the limit-order route while the
loan is still open. The borrower position's holder may post their own sale:
an amount of the collateral, a starting price that falls to a lowest price by
an end time before the grace period ends, and optionally one named buyer.
Once the due date has passed, anyone may post a sale ending the second
before the grace period ends, unless the holder has turned the automatic sale
off for the loan. Its size and price follow what a default of the loan would
do at that moment. Where the default would sell the collateral, the sale
offers only the amount a forced sale would sell to repay the loan and the
rest stays the borrower's collateral. Where the default would hand the whole
collateral to the lender, the sale offers all of it, starting at its value
from the price feeds (the higher of the value now and at the last hourly
check) and falling to the floor, the amount that repays the loan plus the
listing buffer, by the end; with no price at all it asks the floor. Where
the default would be refused, or a price is distrusted, nobody but the holder
may post a sale. Posting a priced sale needs prices that have been steady
over the last two hours. While the price feeds vouch for a price, the sale
never accepts less than the collateral's value less the forced-sale
allowance of its tier. A whole-collateral sale stops filling if the loan's
default would come to sell instead. The posting states which default it read
and how the amount was set. A sale anyone posted is neither posted nor filled while
the network is recovering from a sequencer outage, since that time is the
borrower's. It is a forced close, so the borrower locking their account does
not stop it; the holder's own sale still waits for the lock to lift.

A fill pays the platform, which settles the loan as repaid in the same
transaction, exactly as the repay-with-collateral route does; the price
asked never falls below the floor. The holder's own sale reads no price
feed: its price is the holder's, never below the floor. If nothing has sold when the grace period
ends, the order stops filling and the default goes ahead as before, taking
the order down. A repayment in full or in part, a periodic interest payment
or added collateral takes down a sale anyone posted at once; the holder's own
order still refuses them until the holder cancels it, as any live order
does. The holder can cancel either order at any time; nothing moves, since
the collateral never left their vault.

Every fill on the limit-order route, the repay-with-collateral route
included, now re-checks at the fill that the order pays the platform and
sells from the loan's own vault, and screens the buyer against the list in
force at that moment, refusing the fill when the list cannot be read. A named
buyer who becomes unfillable after posting is reported to the holder by the
sale read.

The sale ships behind an admin switch that is off by default. The sale's price and route reads sit in a separate read facet. The shared
order registration of the repay-with-collateral route moved into one library
both routes use, with no change to that route's rules. The app copy for the
term is: "The collateral may not sell. If it has not sold when the grace
period ends, the loan can be closed out as a default." At a default,
collateral with a usable price is sold only as far as the debt and charges
need, and the rest stays with the borrower; collateral that had no deep enough
market when the loan opened, or is worth well below the debt, goes to the
lender whole; and when no usable price can be read, or no exchange can sell
it, the collateral stays in the borrower's vault for the lender's claim, which
can cover all of it. The keeper pass that posts the
sale anyone may post, the indexer's handling of the two new events and the app
screens follow in their own changes.

Advances #3334

> Caveat: the keeper does not post this sale yet; until its pass ships, anyone may post it by hand.
