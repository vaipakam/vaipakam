## A queued unpause names the pause it lifts, and queued changes lapse

An unpause that waits in the governance timelock now names the one pause it lifts. If the platform, an asset or a cross-chain contract has been unpaused and paused again by the time it runs, it does nothing. Only an unpause of the platform or of one asset that names the pause in force may use the short 48-hour wait. A plain unpause waits the standard seven days like any other change.

Every queued change now has an end. It can run for 14 days after its wait, and after that it can't run at all. The timelock says when each one lapses, and a lapsed one can be queued again with a full new wait, or cancelled to take it off the list. The same rule, from one shared place, now holds for the protocol registry's changes, the outflow limits and the rooms of single tokens, a new vault code, the replaceable parts of the position tokens and the sanctions delistings: a change nobody applied in its 14 days reads as none and has to be asked for again. A tighter outflow limit also ends an older, looser one that was still waiting. No change can be queued with a wait longer than 30 days.

The switch that closes a network to new positions counts its uses too, so a queued reopening can name the closing it ends and never lifts a later one.

Before the platform has opened for the first time, only the launch step can open it. A plain unpause is refused until then. The named test networks are the exception.

An urgent approval is now given for the calls themselves, not for a bare id, and the approval record shows every call. The timelock also refuses to lose its last proposer, canceller, executor or administrator, and refuses an outside administrator.

Every cross-chain contract now counts its pauses in one shared place. The scripts that print an unpause for the timelock read the pause in force first and write nothing if they can't. The queued changes page and the operators' alerts show which pause an unpause lifts and when each change lapses.
