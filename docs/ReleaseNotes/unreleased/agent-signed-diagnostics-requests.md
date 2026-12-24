## Thread — Signed diagnostics requests, legal-hold operators and the active-loans card (PR #5169)

The people who may place, lift or change a legal hold on error-diagnostics records are now a list the owner sets in the agent service's own settings, as wallet addresses. A hold is a record this service keeps, so no network is asked who may change it. With no list set, or a list holding something that is not a wallet address, nobody may change a hold and the service says which of the two it is.

A signed request to erase diagnostics records, to check on an erasure or to change a legal hold works once. Sending the same one again is refused and changes nothing; signing again makes a new one. A legal-hold upload refused for its document can still be corrected and sent with the same signature. The reason for a hold and the note shown to a wallet are each one line of text, up to 300 and 1,000 characters.

The three routes share one limit per caller, like the service's other signed requests.

The active-loans card for Farcaster names every network it could not read, in its text and its picture. It says a wallet has no active loans only when every network Vaipakam is on answered; otherwise it gives the count as a minimum, or no figure when nothing could be read. It also says how many loans gave no Health Factor. The picture shows only the card's own words and the names of Vaipakam's networks.

> Caveat: the owner sets the operator list in the dashboard before the first legal hold can be placed. Each operator is an ordinary wallet with its own key, since a multisig or a timelock cannot sign the request.
