## Thread — The testnets' plan caller is recorded (#4365)

The address plan now names the key that deployed the same-address contracts on
the test networks. The launch check could not say whether those six contracts
sit where the plan puts them, because no caller was recorded for the testnets;
with it recorded, the check compares them and gives a real answer.

From now on a testnet deploy of a planned contract with any other key is
refused before anything is sent, because another key would place it at another
address than on the other test networks. Contract tests sign with their own
keys and send nothing, so the recorded caller does not bind them.

The mainnet caller stays empty until the owner creates that key; the launch
check keeps reporting those rows as unknown until then. Advances #4365.
