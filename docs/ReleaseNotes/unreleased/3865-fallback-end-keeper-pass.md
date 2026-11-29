## Thread — the keeper finishes and announces a fallback loan's dated end

A loan left in the fallback state (every swap route failed at its liquidation
or default) now has a dated end, after which anyone may finish it in kind. This
adds the keeper pass that backs that step, so a loan does not stay in the
fallback state past its end only because nobody called the finish, and so both
of its holders hear about the date before it arrives. It advances #3865.

The pass runs hourly in the position-upkeep slot, after that pass's own steps:
every minute of the hour already carries a scheduled pass, and finishing a
fallback loan is the same kind of step position upkeep exists for, a
permissionless step on one loan that nothing else calls on a schedule. It
remains its own module with its own two switches, so arming one never arms the
other. It reads one window of the active-loan list at a pinned block and asks
the contract for each loan's fallback end. With the finish switched on, it
finishes up to five loans a run that the contract reports finishable,
simulating each first, and counts one finished only when the receipt carries
that loan's finish event. Another caller finishing first is treated as a race. A loan whose lender leg is parked cannot be finished until that leg is collected: the contract reports it not finishable, so the pass skips it and lists it as held past its end, and a leg parked between the read and the send is treated as a race too.
A Diamond from before the dated end is skipped and named.

The notices go to the live holder of each position, lender and borrower: once
when the end date is first seen, once about a week before it and once about a
day before it, by Telegram through the agent and by Push to a holder subscribed
to the channel. They are held while the protocol is paused, since paused time
moves every date later. Each notice names the date as it stands, says it can
still move, says what that holder can still do before it (the lender can claim,
the borrower can cure), and names no amount, because the split is the
contract's record. A holder first seen late is told from the current stage
only. The stage sent is kept per loan episode, role and holder in the keeper's
private database, so a loan that is cured and later falls back is a new
episode and is told again. The payment-reminder opt-out does not apply: the
end of the fallback is not a payment date, and a holder who turned off payment
reminders still needs to know their loan is about to be closed in kind.

Both switches ship off: the reads and notices behind one, the finish sends
behind the other. The permissionless-steps ledger now records the finish as
keeper-backed by this pass instead of as an open gap.

> Caveat: on a book larger than one scan window, a loan is read only when its window's turn comes, so a finish or a notice can wait a few hours beyond its mark.
