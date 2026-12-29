## One withdrawal path for the lending balance (PR pending)

Taking money out of the lending balance now goes through the same Withdraw as every other asset in a vault. The amount leaves the lending balance and is then paid to the owner's wallet at once, or waits as a queued payout with its own number, by the rules the vault's other withdrawals follow. A locked or recovered account's amount stays in its own vault as free balance.

The step says what happened: its result and its event name one of three outcomes (paid now, queued, or kept in the vault) and the queued payout's number. A new reading, `lendingBalancePayableNow`, gives the amount that would be paid at once. The transfer itself is recorded where it happens, by the vault.

The vault adapter for outside aggregators follows: the most it offers to withdraw is what can be paid in one transaction, and a new step asks for a larger amount, which waits in the queue and can be taken out once it is released. Its share value does not change while the amount waits.

Every payment from a vault to its owner's wallet, to an address on the account's list or to its recovery address now carries a permission for exactly that payment, used once, which the place that pays asks for. The withdrawal limit gives it for what may leave now, and for the way out during a long pause, which it counts and never holds. The recovery of an account by its recovery address carries its own and is not counted. The Diamond states the rule in `withdrawalLimitRule`, so a launch check can read it.

Advances #5003.
