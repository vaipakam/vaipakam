## Indexer, agent and app — protection offered at the first deposit (PR #4081)

The connected app now offers vault protection on the deposit that creates a wallet's vault. The offer says what protection would mean (what you deposit would be your Protected balance, and a withdrawal to a wallet would wait the delay), what the Ready balance is, and that protection needs a recovery address set with that address's own signature. It offers "Set up now", which opens Vault protection, and "Remind me later". Nothing changes on chain unless the owner sets it up.

For an owner who did not set it up, the Vault page shows one later reminder, once the vault is known to be worth at least 1,000 in the protocol's reference currency. It shows once per wallet and network, never on a value the app cannot back, and protection stays the owner's choice.

When each shows is the shared rule in the app library, the same one alpha05 uses. The fast route to Ready with three signers is not on chain yet, so the copy does not name it.

Closes #4064
