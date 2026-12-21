## Testnet mock tokens name their network

The testnet mock tokens and NFTs now carry the network in their full name, for example "Mock USD Coin (Arb Sepolia)" or "Vaipakam Test Liquid (Base Sepolia)". A wallet that holds the same mock on several testnets can then tell them apart. The symbols (tLIQ, mUSDC, tILQ, tILQ2, mWETH, vRENT, vART, vMULTI) do not change.

One helper derives the label from the chain's folder slug and refuses any chain that is not a testnet or the local node. The change applies at the next fresh testnet deploy; the tokens already live keep their names. The apps label these tokens by symbol and by their own copy, never by the on-chain name, so nothing in them changes.
