## alpha05 — an offer's money goes back to your vault (PR #5164)

When an offer is cancelled, lapses or closes with something left, what it held
becomes free in the vault of whoever holds the offer's position token. alpha05
now says this everywhere: when you post a lending offer, a borrowing request, a
rental request or an NFT for rent, in Your offers, on an offer's own page and in
the offer book. Taking it to a wallet is a separate step, Withdraw, under the
account's own rules.

The four posting screens share one wording, and a check refuses a text that names
a wallet instead.

The Cancel button follows the same rule as the protocol. It is shown to the wallet
that holds the offer's position token. A wallet that posted an offer and has since
sent the token on is told that only the new holder can cancel it. A refinance
request always stays with the wallet that posted it.

The user guide says the same, and that borrowed money arrives in your vault.

Closes #5042.
