## Off-chain loan clock: grace ends move for a sequencer outage (PR #4513)

The shared loan clock that the indexer, the agent, the keeper and the app use now applies the same outage rule as the contracts. When a grace end falls inside the latest sequencer outage window, it moves to the end of that window, which includes the outage's recovery time. The due date and a periodic payment date never move for an outage. Only the grace end after them does.

The window comes from the chain's own published read. Each network is read once per pass, not once per loan, and nothing off-chain reads the sequencer feed itself. A network whose contracts predate the outage clock moves nothing.

Every reader of a loan's deadlines now has to pass that window. A reader that has not read it must say that the grace end can still move. The clock also gains the grace end of a missed periodic payment: the payment date, plus the grace for the interval, moved the same way. This matches the contract rule decided in #3525. The loan routes and the app still pass no window for now. They report the unmoved date and say, with each loan, that it can still move. A follow-up change wires the window into them, into the calendar notices and into the periodic reminder.

Advances #3525.
