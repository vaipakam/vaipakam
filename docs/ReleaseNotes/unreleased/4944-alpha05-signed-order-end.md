## alpha05 — a signed order's end counts its deadline's own second (PR #4944)

A signed order can carry two limits: the offer's expiry, which ends it at that second, and the signature's deadline, which still counts during its own second. alpha05 took the earlier of the two as they stand, so an order limited by its deadline was given an end one second early in its cancel receipt and wherever its end is named. When the deadline fell on the last second of a minute, the page named the minute before.

It now uses the one shared rule the order book already follows, so the time shown is the first second at which nobody can take the order.
