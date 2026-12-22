## Thread — Opening checks repeat before every wallet prompt (app)

Opening a position can take several wallet prompts: a signature, one or two
approvals, and the transaction. The app checks the same things before each
of them: that both sides may open a position, that none of the assets is paused, and that the wallet still holds
what the opening takes. If something changes while a prompt is open or an
approval is being confirmed, the next prompt doesn't appear, the page says
why, and an approval already given is put back.

The other side of an offer is the wallet that posted it and, when the offer
has changed hands, the wallet that holds it now. Both are checked.

The balance and the paused assets are read before the acceptance is
signed, so nobody signs terms they can't complete. Renting reads the
rental buffer and the prepayment token before the signature.

This covers posting and accepting offers, desk orders, basket acceptance,
renting and listing an NFT, offset offers, refinance requests (one loan or
several at once), and adding assets to your vault.

Running a match on the Rate Desk opens a loan between two posted offers. It
checks the wallets behind both offers, the assets of both, and that the two
still match, and asks again after the network fee card closes.

Once a refinance request is posted, the signature that funds its payoff
completes it, so these checks no longer hold that signature back.
