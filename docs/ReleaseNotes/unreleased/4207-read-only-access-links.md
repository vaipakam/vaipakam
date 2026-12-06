## alpha05 and agent — read-only access links (PR #4257)

An owner can now give an accountant, a partner or a co-owner a link that opens a read-only view of the owner's address on one network: its loans, its open offers and its vault holdings. The page the link opens loads no wallet code at all, so it has nothing to sign with; the build walks every chunk that page can load and fails if any of it is a wallet library or the app's own wallet setup.

The owner makes, lists and withdraws links on Settings, each by signing a message, never a transaction. The link's secret is drawn by the owner's browser, and only its hash is signed and sent, so the alert service never receives the secret when a link is made. The link the owner shares carries the secret after `#`, which a browser never sends to a server; the page sends it once to the service's open route to learn which address and network to show. The service keeps the hash, the label, the network, the dates and when the link was last opened, and nothing else.

A link keeps the network it was made on and never widens. The create screen and the owner's list name that network, and the page says that it covers that network only and that the address may hold positions elsewhere. A loan, offer or vault read that fails is shown as unknown, never as empty or zero. The create screen also states the limit: the account's activity is public on the chain anyway, and withdrawing a link stops it at once but cannot make a person forget an address they have already seen.

A withdrawn, expired or never-made link answers the same "this link is no longer active" and shows nothing about the account; a link the service could not check is said to be unchecked, never withdrawn. Labels are shown only to the owner, never on the page. Opening is rate-limited per caller, links expire after the period the owner picks (one day to a year), a wallet may hold at most twenty live links, and deleting a wallet's data removes its links. The new shared table is not archived, so a restore can never bring back a withdrawn link.

Closes #4207
