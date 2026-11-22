## Thread — the platform's own record of terms and protection steps in the inbox (#3719)

A user who opens a loan, posts an offer or sets a lending slot through another website sees only what that website shows. The in-app notification centre now carries the platform's own record of each such step, built from the chain event alone, so the true terms reach the user whichever front end was used. A loan opening adds its terms to the existing "your loan is now active" row for both parties: both assets by name, the amounts, the rate (and whether a rate link set it), the term and due date, the integrator named, and a plain line for each warning the step accepted. An offer created or edited and a lending slot's rate terms each get a row of their own, to the creator or owner.

Each step that lowers a user's protection gets a row too: an illiquid pair consent given, asset access raised, NFT protection or protected mode switched off, keeper access switched on, a keeper given more actions or enabled on one loan or offer, and an approval over a position token to anyone but the platform itself. These rows end with "Not you? Review your account in Settings now."

Every figure is the event's own. Where an event does not carry a fact, the row says so rather than filling it in from other records: an offer edit names neither the assets nor the term, so its amounts are not shown. A warning bit the app does not recognise is reported by its code rather than dropped.

When the inbox holds a protection step, or a loan or offer whose amount the platform values at 100 numeraire units or more, and this device shows no linked alert channel, the panel asks once to link one, with a link to Settings and a "Not now" that hides it for that wallet. The ask never blocks anything. "No linked channel" is this device's own record, because the alerts service has no read-back of a link, and the wording says so.

The rows are free and informational, so they ship on. Sending the same record through a linked channel (Telegram or push) is a separate alert pass in the agent and keeper, which ships disarmed. A change of manager or recovery wallet has no event on this build, so it has no row yet.

Advances #3719.

> Caveat: the e2e stub derives only the keeper-access event from the local chain; the loan, offer and slot rows are pinned by unit tests.
