## The price guard's rules for its settings have their own contract

Before the price guard accepts a change to one of its settings, it checks that the new value may stand: a number is within its fixed bounds, an address is a contract, and a price source answers now in the form the guard reads. Those rules now live in a contract of their own, next to the one that reads prices, together with the rules about a price source that has gone silent. The rules are the same as before, and the guard asks them at the same moments: when a change is proposed, when it is carried out, and for the settings a new guard starts with.

The reason is room: the guard had reached the network's limit on a contract's size, and the next safety rule did not fit. No price read passes through the new contract, so reading a price costs what it did.

A guard names both contracts when it is created and keeps them for life. It refuses one built for another currency or network, and the deployment checks the code of each before the guard is created. The deployment record lists the new address.
