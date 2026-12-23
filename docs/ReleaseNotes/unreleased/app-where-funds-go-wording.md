## Thread — Where collateral, claims and reserves go, in plain words (app)

The close-out card and the grace-period order now say what a default does with
the collateral, by the route it takes. With a usable price, only as much is
sold as the debt and charges need, and the rest stays with the borrower.
Collateral that had no deep enough market at the start, or whose value has
fallen well below the debt, goes to the lender whole. Without a usable price,
or when no exchange can sell it, the collateral stays in the borrower's vault
for the lender's claim, and the borrower can still repay until then.

When the figure that decides between a sale and a hand-over can't be read, the
close-out card names that figure, offers no close-out until it can be read,
and says this is not a refusal by the protocol.

Claims on a loan say that they pay into your vault as free balance, and that
moving the money to your wallet is a separate withdrawal. With vault
protection on, only the VPFI withdrawal in a claim-all batch waits in the
queue, and the page names the wait.

Adding to a borrowing's reserve says how unused reserve comes back: you
release it to your vault's free balance and then withdraw it, and a release is
refused while the platform is paused or your account is restricted.

A signed order that this version of the app can't read is left out of the
order book. The rest of the book stays, and your own list says that some of
your orders are not shown. One-time token approvals by signature are offered
only for ordinary tokens, never for an NFT. All texts are in every language
the app supports.
