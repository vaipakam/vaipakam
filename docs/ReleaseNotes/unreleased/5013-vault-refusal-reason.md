## Thread — A refused accept or post says why (PR pending)

Accepting or posting an offer first finds, or creates, the wallet's vault.
When the vault step refused, the offer steps replaced its reason with one
general message, "could not resolve your user vault". A wallet the sanctions
list names saw that message instead of the refusal that names it.

Every offer step now asks for the vault through the one shared call the rest
of the platform uses, and the vault step's own reason comes through. This
covers single and basket offers, accepted or posted, for a wallet with or
without a vault. No check is added, removed or reordered, and nothing that was
refused before is allowed now.

The general error is removed, with its text in every language of the app.

Closes #5013.
