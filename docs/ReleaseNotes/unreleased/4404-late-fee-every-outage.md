## Rate reference — a late fee leaves out every sequencer outage after the due date

A loan's late fee used to leave out only the latest sequencer outage and its recovery window. If the network went down twice after a due date, the borrower paid a late fee for the first outage, a time when they could not act. Now the fee starts at the due date moved later by the total time between the due date and the moment the fee is priced that falls inside any outage window: every outage the sequencer uptime feed's rounds show, and an episode in which the feed could not be read (each such episode counted for at most its cap). An outage that began before the due date counts only from the due date.

The total comes from the same sequencer outage clock the cross-check wait uses (PRC-115), through a new price guard read and a new loan clock read, `getSequencerOutageBetween(from, to)`, which the app and the keeper can use to show the same figure. The clock reads the feed's rounds back a bounded number. Where that walk does not reach the due date, the unread time counts as outage, so the fee can only be lower than the exact figure, never higher.

An end of grace still moves only by the latest outage window. An earlier window has already ended, so a deadline inside it is past either way.

The shared loan clock helper now takes that total in place of the latest window, and the keeper reads it from `getSequencerOutageBetween` before it sizes a partial liquidation past the due date. Where the keeper cannot read it, the loan's late fee is unknown and the keeper skips the loan for that run rather than guess. The app's late-fee figures are upper bounds that leave out every outage (a funding margin, a refinance payoff that only over-covers, an "up to" line), so they stay true and are unchanged. The indexer states only the late fees the contracts' events report.

Closes #4404
