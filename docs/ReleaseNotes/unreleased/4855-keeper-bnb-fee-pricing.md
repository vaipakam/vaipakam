## Keeper — fee pricing from the deployment record, BNB Chain included (PR #4864)

The keeper values each transaction fee it weighs (the Auto-lend roll's gas floor, the discounted liquidation, the flash-loan discount path, the safety relayer's quote, the fee balance alert) in the network's wrapped gas token, through the Diamond's own pricing rule. Which token that is, and how the network charges (gas only, or the OP-stack L1 data fee and operator fee on top), used to be tables in the keeper's code that left BNB Chain out. So on BNB Chain Testnet every step that weighs its fee declined, and the Auto-lend roll showed as not armed there while it ran on Arbitrum Sepolia.

That data now lives in the deployment record. A reviewed file, `contracts/deployments/network-gas.json`, names each network's canonical wrapped gas token and fee model, and the deployments export copies it into each network's stanza as `gas`. No deploy script writes it and a fresh redeploy does not archive it, so a network keeps its entry across fresh deploys. BNB Chain Testnet now values its gas through canonical testnet WBNB, never through its deployment's mock `weth`, and BNB Chain mainnet through WBNB. Base Sepolia and Arbitrum Sepolia read the same values as before. The export refuses an entry that names one of the network's test mocks, names the deployment's `weth` on a network whose gas coin is not ETH, or differs from `weth` on an ETH-gas network.

A step that cannot value its fee now declines by a public named reason: `GAS_TOKEN_UNCONFIGURED`, `FEE_MODEL_UNSUPPORTED` or `GAS_PRICE_UNAVAILABLE`. The Auto-lend roll checks once per network per minute that the record is complete, the gas price reads and the Diamond values the gas token above zero, bounded to five seconds, and its row on the indexer's `/keeper/steps` endpoint carries the reason in a new `reason` field (null while it runs). The endpoint publishes only those codes. The new shared migration adds the column; it is additive.

A new read-only command, `keeper-host.mjs --gas-readiness`, runs the same check per network, and also compares the configured fee model with a recent receipt from the network. The runbook asks for it on the primary and the standby before arming a fee-weighing pass.

If the BNB Chain Testnet price guard does not yet price WBNB, the readiness check says `GAS_PRICE_UNAVAILABLE` there; registering its BNB/USD feed is a separate owner step.

Closes #4855.

The roll's held-payment re-commit, which has its own switch, now has its own `matcher` / `recommit` row on `/keeper/steps`, under the same gas check: it reads as running only when that switch is on and the check passes.

> Caveat: the matcher's match step has no row of its own on `/keeper/steps`.
