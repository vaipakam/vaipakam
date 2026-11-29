## The keeper names a Terms refusal and passes over that wallet for the run (#3734)

A wallet that is not current on the Terms takes on no new position: its offers
and its Auto-lend stop filling, and an extension does not start a new term. The
keeper's fill passes now say so instead of treating the refusal as an ordinary
mismatch.

When an offer match or an Auto-lend fill is refused because a party has not
accepted the Terms, the keeper asks the contract which side it is and passes
over every other pair of that wallet for the rest of the run, without spending
a preview on each. One line per run names the wallets and the version each
needs. A backstop fill or an auto-extension that the rule refuses is named the
same way, with the wallet and the version.

The keeper records nothing and accepts nothing for anyone: only the wallet's
own transaction makes it current again.
