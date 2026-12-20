## Testnets: instant market fill count follows the network limit

The testnet desired settings now set the instant market's fill count per borrow to the network limit rather than a fixed 2. The setting writes 0, which restores the default: as many fills as the network's per-transaction gas cap allows. Today that is 1 on Base Sepolia and BNB testnet and 2 on Arbitrum Sepolia, and the readback expects those figures. This follows the owner's choice on 2026-12-15.

The live testnets already read these figures, because the read reports the lower of the stored value and the network limit.
