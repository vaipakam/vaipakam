## Indexer, agent and app fixes — who may take a signed order, in stages (#4810)

A signed order can now be reserved for one named wallet, for a list of wallets, or for one then the list then everyone, each stage opening at a time the maker signs. Every off-chain surface that builds, signs, stores or fills a signed order now carries the three new fields (the list's root and the two opening times), and a fill carries the taker's proof that it is on the list.

The indexer's signed-offer intake applies the protocol's taker rules before storing an order and refuses, by name, each form no fill could take: a list time without both a named wallet and a list, a named wallet and a list with no list time, an open-to-everyone time with nobody reserved, and an open-to-everyone time not after the list time. The book holds only orders that become public: it also refuses, by name, an order reserved for a wallet or a list with no time to open to everyone (that is a private order, which travels as a private link), and one that opens to everyone only at or after it ends, by its expiry or its signature deadline.

A reserved order stays out of the shared book until it opens to everyone (migration 0161 records when that is, or that it never is). The shared book, its count of orders awaiting replay, the lend book, the asset depth figures and the market summary leave it out until then, and the market summary picks the order up when its time comes. The maker's own reads still list every order they signed.

The lenders' waiting-time figure counts a reserved order from when it opens to everyone, as if posted then. One that filled, was cancelled or expired before it opened never waited in the market, so it is left out and counted on its own line (migration 0162); the connected app states that line when it is not zero.

The connected app and alpha05 sign every new order with no list and fill with an empty proof, so nothing either app creates changes. Both name the six new acceptance refusals; alpha05 gives each its own words.

> Caveat: the typed ABI modules in alpha05 were generated from a local stand-in of the export; they are regenerated from the real export when the contract change lands.
