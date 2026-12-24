## The restore guide names every keeper and agent switch

The restore guide's table of keeper switches to record, and its list of switches to turn off before a restored keeper starts, now each name every switch the keeper has. The table also says what stops while each one is off, one switch to a row.

The guide has a table for the agent's own switches too, among them the one that sends open grace-period sale orders to the order book until they are accepted. That switch is separate from the keeper's, which posts the orders on chain, and the agent's README, its configuration notes and the keeper machine guide now say so.

A check in the keeper's typecheck compares both keeper lists and the agent's table with the switches in the code. A new switch that is not in the guide, or a name the code no longer has, fails it. CI runs it when only the guide changes as well.
