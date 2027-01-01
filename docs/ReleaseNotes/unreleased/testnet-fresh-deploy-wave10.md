## Thread — Fresh testnet deploy of wave 10 on Base Sepolia, Arbitrum Sepolia and BNB testnet

A fresh deploy of every contract, from commit b57594faaa, on the three
testnets. All three Diamonds sit at 0x97D17D210a41A919485d055C6cBa5777E2D3Cbf1
with 205 facets. The position NFT, the vault beacon, the platform token and the
timelock also have one address on all three. The earlier Diamonds are recorded
in the archive manifest, so the indexer starts a new epoch on each network. This
change carries the new records and the deployments bundle the apps and Workers
read.

After the last step every planned setting was read back from the live networks
and compared with the desired-state file: 337 of 337 rows are in order.

The run stopped at its very last check on BNB testnet, which only reads, because
one answer from the network's node did not arrive. All sending was finished by
then. The rest of that check was done by hand and is clean.

Each network now also has two test NFT collections that support rental, listed
under the test assets in the deployment records, beside the multi-token
collection.

Four new contracts are classified for the watched-contracts list: the record of
platform pauses and the three that carry a vault's withdrawal limit, its owner's
own limits and the replacement of its owner wallet.

Alpha06 recognises a test token by its address and a fingerprint of its code. Its
list now names the nine new test tokens, read from the three live networks; the
wrapped tokens are the same as before. The Arbitrum and BNB test tokens share
their addresses this time, so the test that keeps networks apart now picks a
network whose tokens differ.

> Caveat: the arb-sepolia and bnb-testnet provenance stamps read "(dirty)" because the phases ran one after another and the first chain's uncommitted records counted; the source tree was clean.
