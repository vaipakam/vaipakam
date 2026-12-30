## Thread — The keeper says what became of each grace-period sale order (#3334)

When the keeper posts a grace-period sale order it hands the order to the agent, which sends it to the order book. The keeper's log line now gives the agent's answer for each order: the book acknowledged it, it is waiting for an answer, it was not handed over and why, it has ended, or the answer could not be read.

The line says that an order is sent again only when the agent's answer says so. A reason that holds until somebody changes the setup, such as a missing key or a network the book does not serve, is marked as one an operator has to act on. Advances #3334.
