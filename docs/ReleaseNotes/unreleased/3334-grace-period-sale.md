## Cash-out — sell ERC-20 collateral during the grace period (PR #<n>)

A loan whose terms allow a sale before default (the lender's existing
"sale before default" term, until now offered only for NFT collateral) can
now have its ERC-20 collateral sold through the limit-order route while the
loan is still open. The borrower position's holder may post their own sale:
an amount of the collateral, a starting price that falls to a lowest price by
an end time before the grace period ends, and optionally one named buyer.
Once the due date has passed, anyone may post a sale of the whole collateral
at the live floor (the amount that repays the loan, plus the listing buffer),
ending the second before the grace period ends, unless the holder has turned
the automatic sale off for the loan. No liquidity tier or price source is
needed, so collateral the forced sale cannot handle well has a way to sell
for enough before default.

A fill pays the platform, which settles the loan as repaid in the same
transaction, exactly as the repay-with-collateral route does; the price
asked never falls below the floor. If nothing has sold when the grace period
ends, the order stops filling and the default goes ahead as before, taking
the order down. A repayment in full or in part, a periodic interest payment
or added collateral takes down an at-floor order at once; the holder's own
order still refuses them until the holder cancels it, as any live order
does. The holder can cancel either order at any time; nothing moves, since
the collateral never left their vault.

Every fill on the limit-order route, the repay-with-collateral route
included, now re-checks at the fill that the order pays the platform and
sells from the loan's own vault, and screens the buyer against the list in
force at that moment, refusing the fill when the list cannot be read. A named
buyer who becomes unfillable after posting is reported to the holder by the
sale read.

The sale ships behind an admin switch that is off by default. The shared
order registration of the repay-with-collateral route moved into one library
both routes use, with no change to that route's rules. The app copy for the
term is: "Your collateral may not sell. If it has not sold when the grace
period ends, the lender takes all of it." The keeper pass that posts the
at-floor sale, the indexer's handling of the two new events and the app
screens follow in their own changes.

Advances #3334

> Caveat: the keeper does not post the at-floor sale yet; until its pass ships, anyone may post it by hand.
