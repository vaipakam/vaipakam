## Keeper: confidence-tier alert

The confidence-tier pass moves each collateral asset's keeper tier on chain, and a lower tier means worse loan terms for new borrowers. Until now nothing told an operator that a tier had moved, or that it had stopped following its evidence. The pass now has a read-only ops alert, behind its own switch (`LIQUIDITY_TIER_ALERT_ENABLED`, shipped off).

It reports two things to the ops chat. First, a change: the tier on chain differs from the one operators were last told of. It is read from the chain, so it reports what landed, whoever sent it, and never what the keeper only tried to send. The first tier the keeper sees for an asset is a baseline, not a change, and a post that fails, or one the ops chat is not set up to receive, is retried on the next run.

Second, a tier out of step with its evidence for longer than the rule needs to close the gap. Either the sale routes measure less and the step down (which the rule takes at once) has not landed after 6 hours, or both the sale routes and the chain's own measurement support the next step and it has not landed after the rule's own time at depth plus a day. The time is counted the way the rule counts time at depth, so a long gap between runs does not count and sparse runs never make a working keeper look stuck. This alert names what is keeping the keeper from sending, repeats every 24 hours while it holds, and is closed by one recovery message, also when the gap turns the other way. A tier held down by the chain's own measurement is not out of step, because the chain enforces that cap.

Each message states what the routes and the chain measured and the effective tier, and says when one of them is unknown. A run in which no route answered changes no out-of-step state. The alerts run in their own queue beside the run's tier work, so a slow ops chat never delays a tier change, and each starts only while it can still finish before the next run is due; an alert left over is assessed again on the next run. The state is kept in a new keeper-private table (keeper migration 0021), cleared with the rest when a network gets a new Diamond.

Closes #4075
