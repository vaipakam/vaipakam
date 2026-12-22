## Thread — One status for sending a grace-period sale order to buyers (#3334)

The agent sends grace-period sale orders to the 1inch order relay, and one answer now says how that goes. The keeper's hand-off, the agent's public read and the loan page all use the same status, the same reasons and the same rule for whether an order is sent again.

An order has one submission at a time. A submission takes the order for a minute before it uses the shared 1inch allowance, so the keeper's hand-off and the agent's retry pass never send the same order together, and one that never finished is taken over after that minute. The network read and the call to the relay share eight seconds, so the keeper gets its answer inside the ten it waits, and a relay that gave no answer in that time is reported as such. The retry pass stops starting orders after two minutes.

Before an order is sent, one call to the network answers whether it is live, what it holds and whether the borrower position it is bound to has moved. An order whose position moved is not sent. A buyback order's record and its validity are answered by one call as well.

The hand-off answers whether the agent will send the order again by itself. The public read lists each network the relay serves with what stops the agent there: no contracts in its build, no connection to that network, no relay key, or no limit set for relay calls.

The loan page says what stops the sending before anyone posts an order, and beside an open order whether it is sent again. It promises that only when the agent will do it. The texts are in all ten languages. Advances #3334.

> Caveat: the retry pass stays off until an owner turns it on, and until then the page says so. The relay serves mainnets only, so a testnet order reads as not sent.
