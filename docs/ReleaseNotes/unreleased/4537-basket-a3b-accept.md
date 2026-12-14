## Auto-lend — basket loans, part A3b: accepting a lender's basket offer (#4537)

A borrower can now accept a lender's basket offer through a new accept
entry. The borrower signs one typed acceptance: every term an ordinary
acceptance carries, with its single collateral fields empty, and the
basket as a list the wallet shows asset by asset. The borrower pledges any
two or all three of the assets the lender named, each with an amount above
zero, and the lender's own limit for each asset applies. The acceptance
uses the same signing domain and the same one-time numbers as an ordinary
acceptance, so one signature can never be used as the other.

The accept then runs the ordinary accept from start to finish (screening,
the opening fee and the delivery of the loan, the position tokens, loan
creation), and only the collateral steps differ: each signed asset is
moved from the borrower's wallet into the borrower's own vault, and the
loan opens with the basket recorded as its collateral. Opening the basket
checks every asset again (the switch, a trusted price, ready sale, pause),
the room left for each asset's collateral total, the interest schedule for
each asset, then the basket's health as a whole. The loan's opening events
state no single collateral amount for a basket; a new event beside them
states the basket: each asset, the amount pledged, the limit that governs
it and the lender's own limit.

Every other accept route, including the ordinary accept, refuses a basket
offer by name and points to the basket accept. A basket loan cannot be
given an automatic refinance. The basket's opening limit and the lien over
its assets are later parts; until they land, the accept stops at the first
of them and refuses by name, so no basket loan can open yet. A lender
accepting a borrower's basket offer comes with the lien part.

Advances #4537.
