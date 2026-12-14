## Rate reference — the platform keeps its own record of sequencer outages

A late fee leaves out every sequencer outage after the due date. The outage clock read that history only from the sequencer uptime feed, which holds a limited number of recent rounds and only for its current phase. A feed upgrade, a change of the feed the price guard reads, or a busy run of outages could leave part of the history unread, and that unread time then counted as outage.

Now the platform keeps its own outage record, a small contract deployed beside the price guard. Anyone may bring it up to date: it reads the guard's current sequencer feed back to the point it last recorded and appends the outage windows it finds, each with the outage time recorded before it, so a read for any span is two searches. The windows are facts about the sequencer, not about one feed, so they survive a feed upgrade and a feed change. Where one update cannot read back far enough (a round that cannot be read, the first round of a new phase, or more rounds than one update reads), the gap counts as outage for at most the unreadable-state cap in force when it is written, seven days by default, and the record names that gap in an event.

The outage clock now reads the record up to the time it was last brought up to date, joins the unreadable-feed episode's window to it without counting any time twice, and reads the feed's own rounds only for the time after. A span that starts before the record began, and a network with no record, read the feed alone as before, with the seven-day cap on unread time.

The record is bound once, by its deployer, to the guard whose reader's clock pins it. The keeper's sequencer record pass will bring it up to date when the feed has a newer round, shipped disarmed; until then the step is listed as owed.

A missed interest period's grace end now moves the same way as a loan's grace end: when it falls inside the latest sequencer outage or its recovery window, it moves to the window's end. Nobody can settle a period against a borrower who could not pay during the outage. The settlement preview and the check that sends a refinance request to settle first both read the moved date.

Advances #4455
