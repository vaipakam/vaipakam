## Testnets: instant market fill count follows the network limit

The testnet desired settings now set the instant market's fill count per borrow to the network limit rather than a fixed 2. The setting writes 0, which restores the default: as many fills as the network's per-transaction gas cap allows. Today that is 1 on Base Sepolia and BNB testnet and 3 on Arbitrum Sepolia, and the readback expects those figures. This follows the owner's choice on 2026-12-15.

The live testnets were set to 2 by the 2026-12-15 deploy. Base Sepolia and BNB testnet already read 1, because the read reports the lower of the stored value and the network limit. Arbitrum Sepolia reads 2 until an admin sets 0, and then reads 3.

The testnet version of each same-address contract (Diamond, position token, vault beacon, platform token, messenger, timelock) moves from 1 to 2 in the address plan. The 2026-12-15 testnet deploy used version 1, and the next fresh testnet deploy needs new addresses. Mainnet versions are unchanged.
