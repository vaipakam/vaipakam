## Thread — Rentals: the renter update to a collection is bounded (PR #4155)

When a rental opens, ends or changes hands, the user's vault passes the renter to the NFT collection itself (the collection's own rental standard), so that marketplaces and games reading the collection see the right renter. That call now runs with a fixed gas allowance, and so does the check of whether the collection supports the standard.

Ending a rental (a repayment, a default, a close-out) no longer depends on the collection accepting the update. If the collection refuses, or uses up its allowance, the vault still clears its own renter record, emits a renter-forward-failed event naming the collection and token, and the loan settles as usual. The vault's own record is what the platform reads, so nothing the platform pays or releases depends on the collection's answer.

Opening a rental stays strict: if a collection that says it supports the standard refuses to take the renter, the rental is refused by name rather than opened with a renter the collection does not know about. A call that arrives with too little gas to give the collection its full allowance is refused by name too, so the outcome never depends on how much gas the caller chose to send.

> Caveat: a collection that refuses the clear keeps showing the old renter on its own records until it accepts a later update. The vault's record, the platform and the event all show the rental as ended.
