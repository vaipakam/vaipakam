## The app checks a wallet for a delegation before every signature (#3434)

A single "upgrade your account" signature in another app can give an EIP-7702 delegation to a key wallet. The delegated contract can then act for that wallet, including on its vault.

The alpha05 app now reads the wallet's code on the network of each step before it asks for any signature or sends anything. If the wallet is delegated to a contract its owner has not confirmed in this browser, the step stops with no wallet prompt and says which wallet and which contract. The wallet notice at the top of the page names the delegate, says what it can do, and offers "I set this delegation". The confirmation is kept per wallet, network and delegate, so a changed delegate asks again. The same check covers the passkey account's co-signing wallet and the proof a new owner wallet signs.

A code read that fails does not stop a step, and the notice says the delegation could not be read. The app never asks anyone to sign a 7702 authorization; a test holds that over the source.

The alerts for a new delegation and for vault payouts are the agent's part of the card and are not in this change.

Advances #3434
