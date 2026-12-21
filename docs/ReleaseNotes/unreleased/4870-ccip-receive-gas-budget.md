## Deploy tooling — reward messages carry enough gas for their heaviest receive (PR #4872)

On testnet, reward days 1 to 5 never landed on Arbitrum Sepolia or BNB testnet. CCIP delivered Base's daily broadcast, but the mirrors' receive ran out of gas. The reward messengers carry one gas limit for every message kind, and the cross-chain deploy set it to 400,000. The broadcast receive needs about 490,000 on both test networks.

The cross-chain deploy now uses a default of 1,000,000. The figure lives in one place, a small library the deploy and the tests both read. The `CCIP_DEST_GAS_LIMIT` override still works.

The tests now hold every receive to that figure, so a receive that grows past it fails a test, not a live lane:
- The test stand-in for the CCIP router gives the receiver exactly the gas the message carries, as CCIP does. Before, it gave all the gas the test had.
- The limit is split into a transport share and a Diamond share. The transport share covers the two messenger hops before the Diamond. All nine reward message kinds, in both directions, are delivered into a do-nothing Diamond under that share alone.
- The Diamond share is what remains after the 1/64 a call keeps back. The four receives that move rewards are each run on real Diamonds within that share, with 20% to spare: a mirror's daily report and commitment report on Base, Base's armed-day broadcast on each mirror, and a remit ack on Base. These runs are isolated, so they pay cold storage as a live delivery does.
- Each Diamond test first shows the same delivery failing with far less gas, which proves the limit really binds there.

On the live testnet, Base's limit has already been raised to 1,000,000. Messages from the mirrors to Base need about 138,000 there, so they pass at the mirrors' current 400,000. The keeper re-sends the failed days from Base to the mirrors unchanged, so nobody has to re-run them by hand on CCIP. The mirrors move to 1,000,000 at their next fresh deploy.

Closes #4870

> Caveat: one limit serves every kind and both directions, so the cheaper kinds pay for gas they do not use. Per-kind limits are left for later, if mainnet fees call for them.
