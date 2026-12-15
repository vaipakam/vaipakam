## Grace ends follow the sequencer outage window everywhere they are shown (#3525, PR #4514)

On a network with a sequencer, a loan's grace end that falls inside the latest sequencer outage window moves to the end of that window. The contracts already do this. The indexer, the reminders and the app now do the same, so none of them shows or acts on a grace end earlier than the chain's.

The indexer reads the outage window once per network on every pass and stores it beside the loan clock it already keeps. No event announces an outage, so it cannot wait for one. The loan pages' grace end is moved by it, and each loan now says whether its grace end was computed with the window. When the window could not be read, the grace end shown is the unmoved one and is marked as able to move.

The grace reminders follow the moved grace end too. The "grace has ended" reminder states the contract's own test for when a loan can be defaulted, so it is held back while the window is not known, rather than sent early. The reminder pass picks loans by the same moved grace end, so loans already reminded inside the moved window do not crowd out others.

In the app, every check that refuses an action once grace has ended (repayment, refinance, close-out) and every figure bounded by the grace end (the refinance request's last fillable moment and its payoff bound) reads the window from the chain at the same block as the loan. A read that fails stops the action with a visible retry, as an unread pause record already does, rather than assuming no outage.

The agent's periodic interest reminder names the period's payment deadline, which an outage does not move, so it needs no change.

The Advanced user guide's two default sentences now say that a grace end falling inside a network outage moves to the outage's end, in every language.

Advances #3525.
