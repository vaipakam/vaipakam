## Thread — Fresh testnet deploy of wave 9 on Base Sepolia, Arbitrum Sepolia and BNB testnet

A fresh deploy of every contract, from commit 9de1b7fb91, on the three
testnets. All three Diamonds sit at 0x01703a75B3f0d3F42d880B5333ee0dC980B617E4
with 187 facets. The position NFT, the vault beacon, the platform token, the
cross-chain messenger and the timelock also have one address on all three. The
earlier Diamonds are recorded in the archive manifest, so the indexer starts a
new epoch on each chain. This change carries the new records and the
deployments bundle the apps and Workers read.

After the last step every planned setting was read back from the live networks
and compared with the desired-state file: 343 of 343 rows are in order.

The canonical reward pool on Base Sepolia holds 100,000 VPFI. The owner had it
minted straight to the admin, who paid it into the pool with the pool's own
funding step; the total supply there is 23,100,000. On main networks the reward
funding still comes from the treasury.

The deploy ran before a rehearsal had fully passed, by owner decision, and each
contracts phase records that reason. The remaining checks run on local copies of
the deployed networks.

The new outage-record contract is classified for the watched-contracts list, and
two mainnet fork tests are repaired: one moved a pool's price further than the
walk may read, the other asked the feed registry for the wrong name of ETH. The
priority fork test now also proves, on each of the three networks, that a wallet
which has not accepted the Terms is refused by name and passes once it has.

Alpha06 recognises a test token by its address and a fingerprint of its code. Its
list now names the nine new test tokens, read from the three live networks; the
wrapped tokens are the same as before.

> Caveat: the arb-sepolia and bnb-testnet provenance stamps read "(dirty)" because the phases ran one after another and the first chain's uncommitted records counted; the source tree was clean.
