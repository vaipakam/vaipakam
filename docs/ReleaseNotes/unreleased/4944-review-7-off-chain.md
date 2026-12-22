## Thread — Order times, the nightly backup and the interest card (PR #5001)

How long lenders wait for a borrower is now worked out from the network's own times throughout. When an offer was cancelled, the service used to record the moment it read the cancellation. If it was running behind, an order kept for one person and cancelled before it opened to everyone could be counted as one that had been on the market. The service now records the time of the block that ended the order. If that time is ever missing, no figure is written, because a guess could go either way.

A signed order is valid through the last second of its signature. The order book refused a reserved order that opened to everyone in exactly that second. It now accepts one, by the same rule the contracts use.

The nightly backup made 51 database requests on a full night, one more than the free plan's limit of 50. It now makes 44. It reads the columns of related tables together, and it counts open support tickets from the copy it has already taken.

The interest-payments card now follows the rule the contracts use for who may record a payment while the sanctions list can't be read. A wallet that was confirmed as listed before is told it can't record the payment, instead of being offered a button that would fail.
