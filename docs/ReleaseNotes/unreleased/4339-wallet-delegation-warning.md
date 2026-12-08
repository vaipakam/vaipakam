### App: a warning before signing from a delegated wallet (#4339)

A wallet that has signed an EIP-7702 authorization runs another contract's code on that network, and that contract can take any step the wallet can, including every step on the wallet's vault. The connected app now reads the wallet's code on its network on every page, before anything is signed. When the wallet is delegated, a warning at the top of the page names the contract it is delegated to, says what that contract can do, and says that Vaipakam never asks for a delegation and does not know this contract.

When the code cannot be read, the app says that whether the wallet is delegated is unknown, and never treats it as not delegated. Until the first read answers, a quiet line says the check is running and asks the user not to sign unless they know the wallet has no delegation. A delegation already seen stays shown through a failed refresh. The read repeats every 30 seconds, so a delegation set or removed in the wallet shows up without a reload.

The app never asks for a 7702 authorization, and a test checks that no app source asks for one. Vaipakam keeps no register of delegates an owner chose, so every delegate is shown as one Vaipakam does not know. The agent's delegation alerts (#3434) are separate and unchanged.
