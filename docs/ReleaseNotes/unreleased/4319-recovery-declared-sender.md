## Thread — The recovery page checks the declared sender before you sign (PR #5309)

Recovering tokens that landed in a vault asks the user to declare who sent
them. The network's own sanctions list and a second screen, where one is set,
have different effects on that declaration: a sender on the own list would add
nothing and lock the vault, while a sender only the second screen flags is
refused with nothing recorded.

The recovery page now asks both, in the order the contract does, before the
signature and again before the transaction is sent. In either case it stops
there and says which one it is. If the answer can't be read, it says so and
sends nothing.

The page's availability check asks for both answers too, so it opens only on a
network whose list can answer them.

Advances #4319.
