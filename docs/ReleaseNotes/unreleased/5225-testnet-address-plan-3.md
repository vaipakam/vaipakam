## Thread — New planned addresses for the next testnet deploy (PR #5256)

The six contracts that sit at one address on every test network get new planned addresses for the next testnet deploy. A planned address can carry a contract only once, and the current ones are in use since the last deploy, so a rehearsal or a deploy of the same plan would refuse to start.

The recorded code of the vault proxy moves with them, because it covers the address of the contract that creates the vaults. It was read from a complete rehearsal on copies of the three test networks, where all three gave the same value. Nothing changes for the main networks.

Advances #5225.

> Caveat: until the next testnet deploy, the daily launch check reports the three live test networks as different from the plan. Their contracts are unchanged; the plan now describes the next deploy.
