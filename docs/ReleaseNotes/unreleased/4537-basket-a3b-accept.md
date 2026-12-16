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
then asks the one basket opening rule before anything is recorded or
locked: the room left under each asset's exposure limit, the basket's
borrowing power with the weakest-asset limit, and its opening health. It
then records each asset's liquidity tier and liquidation line, locks the
assets and checks the interest schedule for each asset. The loan's
opening events state no single collateral amount for a basket; a new
event beside them states the basket: each asset, the amount pledged, the
limit that governs it and the lender's own limit.

The checks on the two parties run for a basket exactly as for a single
collateral, before its collateral opens: the acceptor's acknowledgement of
an illiquid lending asset, and, when the risk-access gate is on, each
party's risk level and pair consent, asked once for the lending asset with
each asset of the basket. A basket can never open on a pair either party
may not enter.

The borrower can protect itself per asset (#4475): with each asset it
states the lowest liquidation line it accepts, and the opening refuses,
naming the asset, if that asset's line is lower. A basket offer and a
basket acceptance leave the single-collateral bound fields at zero, and a
lender's side never carries a line bound; a borrower's basket offer
carries one per asset, and its event states them.

Every other accept route, including the ordinary accept, refuses a basket
offer by name and points to the basket accept. A basket loan cannot be
given an automatic refinance. The lock over a basket's assets is a later
part; until it lands, the opening stops there and refuses by name, so no
basket loan can open yet. A lender accepting a borrower's basket offer
comes with the lock part.

Advances #4537.
