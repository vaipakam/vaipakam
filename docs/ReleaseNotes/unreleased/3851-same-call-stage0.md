## Instant borrow: one fill per transaction on standard networks until loans are opened in one step (#3851 stage 0)

An instant borrow fills one source per transaction on networks with the
16.7M per-transaction gas limit (Ethereum, Base, Optimism, BNB Chain), and up
to three on the 32M networks (Arbitrum, Polygon). The fill cost the bound is
computed from now uses the cost measured on a live fork (about 7.5M per fill),
so the bound no longer admits a second fill that the network would refuse. The
lowest bound governance may set is now one.

This is the first stage of opening a loan in the same call that agrees it,
which removes the resting offers a fill creates today and brings two sources
back under the standard limit.

The inventory of every place that reads a loan's offer id, and what each does
for a loan opened in one call, is in
`docs/DesignsAndPlans/SameCallLoanCreationOfferIdReads.md`.
