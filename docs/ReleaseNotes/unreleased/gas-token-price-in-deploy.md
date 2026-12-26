## Thread — Every deploy prices its network's gas token

A fresh testnet deploy now gives the network's gas token a price by itself, and
the check that reads a deployment back fails when that price does not answer.

The keeper weighs its own transaction fees through the wrapped form of the
network's gas coin. On Base Sepolia and Arbitrum Sepolia that token is the
wrapped ether the test setup already prices. On BNB Smart Chain testnet it is
wrapped BNB, whose price had been registered by hand. The next fresh deploy
started without it, and nothing reported the gap. The keeper then left out the
steps that need the price, as it should, and no funds were affected.

The reviewed file that names each network's gas token now also names the live
price feed to use where the gas coin is not ether. The test setup checks that
feed before it sends anything: right pair, eight decimals, a positive price no
more than a day old. It then registers a fixed copy of the price, as it already
does for ether, so the price cannot go stale later. The gas token gets a price
and nothing else, so it stays an illiquid asset on the testnets.

The readback has one new line for every network in the deployment: the gas
token's price must answer above zero. It applies to a main network too, where
the price comes from the feed list and never from the test setup.

The check that every setting a deploy script reads is on the list a rehearsal
covers now runs before each deploy and in CI. It had not been run there, and one
file had fallen off the list; that file is listed now.

This follows up #4855.

> Caveat: the change reaches a chain with its next deploy. A deployment already
> running still needs its price registered once by the admin.
