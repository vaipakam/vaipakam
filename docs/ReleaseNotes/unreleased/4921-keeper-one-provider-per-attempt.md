## Thread — Keeper: one provider from the first read to the signature (stage 2 of a second read provider, second part)

A keeper step reads a loan, asks the exchanges for a price, checks everything once more and then sends. With two providers per network, those reads could come from one provider and the send go through another that is a few blocks behind, so the last check might see less than the first one did.

Each step the keeper takes on a loan, an offer or a reward day is now one attempt on one provider, from its first read until the transaction is signed. If that provider fails on the way, the whole attempt is dropped, even when only an optional read failed, and is made again once from the start on the next provider if the run still has time. Nothing learned from the failed one is carried over. A provider that answers from an older block than it gave at the start counts as failed too.

The last check now matches what each step needs. Where the contract checks everything itself and refuses, the gas estimate is the last check. Where a call can succeed without doing anything, or the contract cannot check what the step rests on, the keeper reads again at one fresh block after its last price quote.

Two steps change today, with one provider. A borrower's "sell and repay before liquidation" run is now judged after the exchanges answered instead of before, so it is not sent when the price, the instruction or the loan changed meanwhile, and it sells the amount the contract gives at that moment. The keeper's hold on an asset's liquidity tier is likewise judged on the tier record read again after the quotes. A step also waits for the next run when one of the keeper's earlier transactions had to be handed over after the step made its own check.

Only the first provider in each list is still used, so no attempt is made on a second one yet. Advances #4921.
