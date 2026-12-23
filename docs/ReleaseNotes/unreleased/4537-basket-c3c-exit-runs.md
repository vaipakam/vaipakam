## Basket loans: the "sell and repay before liquidation" instruction on a basket (#4537 part C3c) (PR #4944)

A borrower can now set the exit instruction on a loan backed by a basket of two or three collateral tokens. The level and the target are read as the basket's health factor, the price tolerance applies to each token sold, and the fast-market switch covers every token in the basket. A basket loan joins a borrowing keyed on its lending asset alone. The other standing instructions (top-up, interest payment, repayment at the due date) are still refused on a basket by name.

Anyone may run the instruction once the basket's health falls to the level. The close form sells the tokens in the chain's order, deepest market first, only up to what clears the loan, and returns every token not sold to the borrower side's vault. The reduce form sells just enough, in the same order, to bring health up to the instruction's target and then stops. If no sale can reach the target, or selling a token would lower health, the reduce does not run and nothing is sold: a reduce never turns into a close.

Each token sold is reported with its own event, and the step ends with one settlement event naming the holder, the lender's payment, the treasury share and any surplus left for the borrower. A run that cannot go ahead (prices not calm, no checkpoint yet, a price unreadable, the account locked, the side newly held) reports why with the shared skip event. The runner is paid nothing, as for a single-collateral loan.

A preview reports, before anyone runs it, whether the run is due, the sale plan per token and any refusal. The keeper's basket pass ships switched off.
