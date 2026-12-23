## Basket loans: the acceptance is proven to the acceptor's vault, and the legs follow the borrowing (#4537 part B, off-chain) (PR #4944)

Accepting a basket offer is now signed the way a single accept is: the
acceptor signs a basket acceptance in their own vault's signing domain, each
of the basket's assets (up to three) shown in the wallet as its own named
fields. One builder in the shared library makes that signature for every app,
and its test pins the signed type to the contract's own. The accept call
itself is unchanged; only the signature moved.

When a basket loan's borrowing changes hands, its collateral assets now follow
it, one move per asset, each stating what left and what arrived. The indexer
reads the loan's assets again after each such move, the statement shows the
move as the previous holder's out and the new holder's in (and says so when
less arrived than left), and the activity feed names it in every language.
The same holds when what is left of the assets goes to the borrowing's holder
after the loan closes.

A claim on a basket that was closed out in kind now states what the split
still holds for that side, asset by asset. The lender's claim shows each share
owed to the lender's side, waiting for that claim. When the borrower's wallet
was flagged, the borrower's claim shows the rest held for the borrower's side
until that claim. The two are told apart from the close-out's own record of
the lender's shares, never from the lien's totals, so neither side's amount
is ever shown as the other's. The reason for a flag is stated only in the
flagged wallet's own banner.
