## Thread — Reward totals include every payment

A reward day with very many entries is prepared in several transactions and paid by the last one. The protocol announces that payment with its own event, and the indexer now counts it: in a wallet's claimed total, in the daily figures, and in the share of rewards that stays in vaults.

A share that is set apart for a flagged wallet is not a payment and is not counted. If it is released later, that release is counted on its own day.

Each network's reward record is rebuilt once from the stored events, in their order. While that runs, the pages say that the record is being rebuilt and show no total.
