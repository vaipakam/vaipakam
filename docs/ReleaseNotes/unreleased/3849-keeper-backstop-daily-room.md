## Keeper — the backstop fill follows the daily limit (#3849)

The backstop now lends at most a governed share of its capital in each lending asset per UTC day, and the fill preview does not show that limit. The keeper's backstop fill step therefore reads each lending asset's room left for the day before it fills anything.

It takes the due offers oldest first. An offer larger than the room left is passed over, and a smaller, later offer that still fits is filled. Before, each run started at a different offer to spread the tries; now the oldest waiting offer gets the day's room and the run's sends first.

An offer the limit holds back is not an error. The run's line names it, with the room left, the day's limit and when the day ends. If the contract refuses a fill because the room moved since the keeper read it, the offer waits in the same way. When an asset's room cannot be read, its offers are still tried, and the contract's own check decides.

The step stays behind `BACKSTOP_FILL_ENABLED`, which ships unset.

Advances #3849.
