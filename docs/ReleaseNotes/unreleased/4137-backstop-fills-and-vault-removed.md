## The backstop's fill role and its vault are removed (fills side of #4137)

The platform never lends. Under the owner decision to retire the backstop
before the tag, its origination route (Role A) is gone with the vault that
held its capital: the borrower's opt-in on an offer and the time after which
the backstop could fill it, the fill itself, the governed intent, seeding,
caps and withdrawals, the per-asset daily limit and its second-oracle gate,
the switches and the delay, and the backstop vault contract with its template
and its provisioning step at deploy. With the claims side, nothing on chain,
in the keeper, in a deploy step or in the launch list names the backstop any
more.

The places that let the backstop vault act as a lender go with it. The
service-capacity rule, the Terms check, the price-move guard of an offer, the
standing-intent owner check and the sanctioned-lock classes no longer carry
an exception for it, and the vault code no longer knows a backstop endpoint.
The outflow class it used is kept as an unused position (it can name no
recipient, so it refuses every movement), and so is the instant market's old
daily-limit refusal code, so the apps and the indexer keep decoding by number.

The keeper's position upkeep pass now makes only the daily NFT-rental
deduction; its fill step and the `BACKSTOP_FILL_ENABLED` flag are removed.
The indexer no longer watches the three backstop settings events, and the
app, the alpha app, the user guides and the operator documents drop the
backstop rows, labels and sentences.

Every chain crosses this by fresh deploy: storage fields are removed and the
Diamond loses a facet.

Advances #4137.
