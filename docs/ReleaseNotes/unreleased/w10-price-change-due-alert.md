## Keeper: an alert for price changes that nobody carried out

A change of a price feed or of a price setting waits out a delay before it can be applied, and lapses if nobody applies it in the days after that. Nothing told the team when such a change was ready and still waiting.

The keeper can now tell the operators' chat, once a day for each such change: what it changes, since when it is ready, when it lapses and which step applies it. It covers proposals on the price-feed registry, setting changes on the price guard, and the removal of a second price source.

The alert only reads. Applying a change, or cancelling it, stays a person's decision. It ships switched off, behind its own setting (`PRICE_CHANGE_DUE_ALERT_ENABLED`).
