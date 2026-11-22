## Thread — indexer read: open loans of a pair due on one date (#3822)

The indexer has a new read, `GET /loans/due-on`, for the app's optional "Due on a shared date" choice. For one pair and one UTC date it answers how many open loans fall due that day and their total outstanding amount, so a user sees "Already due on this date" before picking a date.

The due date it counts is the one the indexer already states for each loan: the original due date moved by the protocol's paused time since the loan started, never start plus term worked out again. A loan falls due at its own opening time of day, so a loan counts when its due moment falls inside the UTC day. Sale vehicles, unhealed records and closed loans are not counted.

When the indexer does not know the chain's pause log or grace schedule, the read says it cannot answer and why, rather than serving a date that might be early. While a pause is in force every open loan's due date moves with the clock, so the answer is dated and says so. A day holding more loans than one read takes is answered the same way rather than with a partial count. The read is not part of the public feed.

Advances #3822 (the app form is the app thread's).
