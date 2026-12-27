## Thread — The launch check compares wrapped ETH with a reviewed list

The price guard prices one token on each network as ETH: the wrapped ETH it is configured with. The launch check took the expected address for that token from the price guard itself, so its comparison could only agree, and the review of the printed address was all that stood behind it.

The expected address now comes from a reviewed list in the repository, one address for each main network and testnet, kept beside the network's gas coin. On a network whose gas coin is ETH the two are the same token. On Polygon and BNB Chain they are different ones, and the list says so. A network with no entry counts as not declared, which a production launch refuses.

The set-up steps ask the same list. Building the price guard, configuring the oracle and deploying the testnet mocks each refuse another address before they send anything. When the launch check finds a difference, it prints the configured and the declared address side by side.

The deployments export refuses a list that disagrees with itself, and one that disagrees with a network's recorded deployment. The Safe's own look at the printed address stays.
