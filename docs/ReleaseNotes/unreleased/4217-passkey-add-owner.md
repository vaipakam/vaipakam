## alpha05 — add an ordinary wallet as an owner of a passkey account (#4217)

A passkey account created without a second signer can now add one ordinary wallet as an owner, from Settings, one network at a time. The person picks what the wallet can do, with nothing pre-selected: alone, where either the passkey or the wallet can move the account's funds by itself, or together, where every step needs both. Settings then says which applies on the current network, and the stated way out now includes adding an owner as well as withdrawing to an ordinary wallet.

Before anything is built, the new wallet signs a short message naming the account, the network, the threshold and an expiry, and the app refuses the change unless that signature comes from the address being added. The address must be an ordinary key wallet: a contract is refused, and so are the account itself, the passkey signer, any account the same passkey controls, and the account's recovery address. A read that fails refuses too.

The change is exactly one plain call from the account to itself, with no value and nothing batched, shown in the app before the passkey is asked. The rule that keeps every other step from changing the account's owners stays in force; only this flow, with this shape, may make the change. Afterwards the app reads the whole account back from the chain with the new owner and threshold, and only then updates the device's record and reconnects, so later steps are checked and co-signed with the new owners.

Owners are kept per network. The screen lists every network and says, for each, whether the change is done, not done, or not possible there because the account does not exist on it. The added owner is always read from the chain, never only from the device: finding the account with the passkey on another device shows the added owner and its threshold before the account is used, and a change whose confirmation was lost is recorded on the next try instead of being made again. Only the one shape this app makes is accepted (the original owners plus exactly one wallet that still passes the refusals above, at threshold 1 or 2); anything else is refused.

> Caveat: a recovery address that is already an owner of the account is not yet refused (#4223).

Closes #4217.
Closes #4224.
