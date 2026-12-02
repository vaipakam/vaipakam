## A passkey account's recovery address cannot be one of its owners

Adding an owner to a passkey account (#4217) already refused the account's recovery address. This adds the reverse check: the account cannot name as its recovery address a wallet that is already one of its owners. The app reads the owners from the chain on the current network, so an owner added on another device is caught too. Before the account exists on a network, the app checks against the owners its setup will install. If the owners cannot be read, the address is refused.

The same check covers an answer link from the recovery wallet. If that wallet has since become an owner, the link is refused with the reason.

Closes #4223.
