## alpha05: MetaMask's own smart account is no longer shown as an unknown delegation

A MetaMask wallet that has accepted MetaMask's smart account upgrade carries an EIP-7702 delegation to MetaMask's own account contract. The new app read that as a delegation the owner had not confirmed, showed the red warning and stopped every signature until the owner pressed "I set this delegation", although the owner had set nothing outside the wallet itself.

The app now keeps a short list of wallet providers' own smart account contracts, per network, each taken from the provider's published deployments (for MetaMask, its delegation framework 1.3.0 smart account, listed in MetaMask's deployments package on every network the app serves). A wallet delegated to one of them is named calmly as that provider's smart account, with an explanation behind the help icon, in place of the red warning. It is still a delegation, so it is confirmed once per wallet and network with a plain "I use this MetaMask smart account" button before the app asks for a signature, as the specification asks of every delegation.

A delegation to any other contract, or to a listed contract on a network the provider does not list, keeps the strong warning and still stops every signature until the owner confirms it. The help panel now also fills the provider's name into its explanation.
