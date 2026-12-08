## Indexer, agent and app — owner alerts for vault outflows and wallet delegations (PR #4340)

The agent can now tell an owner each time money leaves their vault. It reads the movements the indexer stores (only those the Diamond emitted): each `VaultOutflow`, and each `VaultGrantSettled` that took something, which is how a swap-to-repay lot or a listed item leaves the vault through a one-transaction allowance. It groups them by owner and transaction, and sends one message per owner per transaction: what left, where it went, of what kind, for which loan or offer, and the transaction. It goes to the owner's linked Telegram chat, led by their alert phrase, and to Push when they opted in. It says nothing about whether a movement was expected.

Who is told is the owner's choice, stored with their alert settings: on, off, or the default. The default is on while the account is protected on that network and off otherwise. When protection cannot be read, the default sends. An owner with no alert settings on a network is not told. The app already sends and signs this choice; the agent now stores it (migration 0148) and offers it through `GET /thresholds/fields` only while the pass that acts on it is switched on, so the app never shows a choice that sends nothing.

The agent also watches each wallet that keeps alert settings for an EIP-7702 delegation: since that upgrade, one signature can make a wallet run a contract's code, and that contract can then take any step the wallet can, including every step on its vault. When the delegate changes, the owner is told the contract it is delegated to, the one before, and what that means. A wallet first seen already delegated is told too. An owner who turned vault alerts off is not.

Both passes ship off. Each runs only while its dashboard var is set to "true" (`VAULT_OUTFLOW_ALERTS_ENABLED`, `DELEGATION_WATCH_ENABLED`). They are sized for the agent's small per-tick allowance: about 40 stored movements and 5 alerts per network per tick, and 20 wallets per network per tick for the delegation read, in one batched request after the endpoint has shown it serves that network. A movement older than six hours is never announced, so a first run, a new Diamond or an indexer catch-up does not replay old news. Each channel goes on its own: a Telegram send refused for now is tried again on the next tick without repeating what already went, and Push is tried once per alert.

Closes #3434. The app warning before signatures, when the connected wallet is delegated, is split out to #4339.

> Caveat: the alert wording is English only for now, like the pre-grace warning.
> Caveat: the six-hour bound means a movement the indexer stores more than six hours late is never announced.
