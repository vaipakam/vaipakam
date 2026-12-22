## alpha05: set, see and end a reserve refill rule

On a loan whose borrowing has a collateral top-up, its owner can now set the refill rule from the position page. The form has three steps: the health factor levels, the limits (what always stays free, the most per refill and the most per 24 hours) and the end date. Nothing is filled in for a first rule. Replacing a rule starts from the owner's own current values.

Setting a rule takes one signature for the owner's vault and one transaction, and moves nothing. The review states each limit, that a refill locks free tokens into the reserve, that reserved tokens can later become collateral and be sold in a liquidation, and that a refill does not promise to stop one. Ending a rule is one transaction on the owner's own vault.

The card states the rule's state with its reason and any wait, what is left of the 24-hour limit, and what a refill would do now by the platform's own plan. While the network has refills switched off, it says so, offers no new rule, and still lets the owner end one. A read that fails is stated as a failure, never as "no rule". On a basket loan, the card and the top-up token step both say that naming a different token ends the rule.

The Alerts page reads the four new refill alerts: a rule was set, a refill ran (with the amount and what the reserve then held), a due refill did not run (with the reason), and the platform ended a rule, because a loan of the borrowing got a new holder or the reserve is to hold another asset. They name a borrowing rather than a loan, so they open the owner's positions.

The read and the rules behind it are one shared module that the connected app uses too.

Advances #4534.
