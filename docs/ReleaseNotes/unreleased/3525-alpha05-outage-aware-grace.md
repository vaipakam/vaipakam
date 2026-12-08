## alpha05 — Grace ends read from the chain, and the term rows say they can move

After #3410, a grace end that falls in a network outage window moves later on-chain. This change audited alpha05 for #3525. Every grace end and "can be defaulted" verdict it shows already comes from the protocol's published loan deadlines, and none is worked out by adding the grace period to a due date.

Some review and receipt rows state only the grace term: offers, requests, the interest schedule and rentals. Those rows now add that a pause or a network outage can move the end later.

Advances #3525. The connected app, keeper and indexer parts of that card stay with their owners.
