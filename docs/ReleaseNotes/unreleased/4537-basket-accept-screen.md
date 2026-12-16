## App — the basket offer accept screen (basket loans part F)

A basket offer can now be accepted in the app. The contract refuses a basket
offer on every route but its own basket accept, so the Offer Book sends a
basket row to a new screen, `/basket-accept`, whichever side posted it, and an
old `/borrow` or `/lend` link to a basket offer lands there too. The book
states a basket row's collateral as its assets (a lender's offer) or its
amounts (a borrower's offer), or says its legs are not read yet, instead of
"no collateral".

Accepting a lender's basket offer, the borrower chooses two or three of the
assets the lender named and an amount of each. Each leg's lowest accepted
liquidation line is filled from one source only: the line the chain reports
for that asset when the screen reads it. It is never typed, and if it falls
before the loan opens, the loan does not open. Accepting a borrower's basket
offer, the lender may set their own cap per asset, or leave it to the tier's
cap.

Before anything is signed the screen shows the loan's terms and fee, each
leg's cap and line now, and what the chain answers for exactly these legs at
this principal: the borrowing power and the opening health factor, or the
reason it would refuse. Right before the wallet opens, the signer reads the
offer, its legs, the lines and the verdict again, refuses to sign anything
that moved since the review, screens every token, and then asks for the typed
basket acceptance, so the wallet shows each leg. The access check for each
asset has no preview for a stored basket offer; the screen says so.

The single accept's stale-offer checks and its creator tariff check moved
into shared functions both signers call, with no change in behaviour. The
basket error messages the base branch carried in English only are now
translated with the new screen's copy.

Before any wallet prompt the screen also refuses what the opening would refuse: a leg whose liquidation line is below a borrower offer's own bound, a market-linked rate whose reference cannot be used now, and a rate far from the term average unless the acceptor ticks that they accept it. A market-linked offer is signed at the rate it opens at now, as the acceptor's limit. It names a token whose details cannot be read instead of showing a blank amount, and states when the operators have switched accepting off. The network-fee card shows before the send, and a basket offer the indexer has not served yet still opens this screen.

Advances #4537. Still to come in part F: the borrow wizard's basket shape,
the lender's basket offer and Auto-lend slot screens, and the loan view per
leg.

> Caveat: there is no per-asset access preview for a stored basket offer, so a blocked asset is learned from the refused transaction (nothing moves).
