## Alpha06 — Wallet connections, network selection and account access (PR #4953)

The wallet picker supports browser and mobile connections. A refresh can restore the selected wallet while its session remains valid. Disconnecting clears that selection. Restoring a connection does not authorize a transaction (#4717, #4724).

Markets and orders share a network filter. Base Sepolia, Arbitrum Sepolia and BNB Testnet show their own offers and rates, including a comparison for pairs available on more than one network. Browsing does not switch the wallet. Before a transaction or typed signature, Alpha06 checks the active account and network and requests a switch on mismatch. This supersedes the alternate signing path explored in #4874 (#4851, #4867, #4881).

Market access shows saved and effective risk tiers, Strict mode, pair consent and pending changes. Token checks separately examine the selected network, contract code and decimals. The review distinguishes a contract listing from a risk finding and identifies limited coverage. Severe findings can block new exposure (#4822, #4826).

The home page separates lending, borrowing and renting. Settings brings together language, appearance and help. The header adjusts to available space, and the market calendar and rate controls work at phone widths (#4729, #4732, #4821, #4823).
