## Contracts — the accept-terms check gets its own facet

Advances #3851. The next step of the same-call loan creation work hands
the accepted offer to loan creation as a value, which adds code to the
accept facet and would have taken it past the 24,576-byte contract size
limit. This change makes room first, as a pure move with no change in
behaviour.

The check every accept runs on the acceptor's signed terms (the signing
deadline, the acceptor binding, the one-time nonce, the signature, the
field-by-field match against the stored offer, and the acknowledgements it
hands to the accept) moves from the accept facet to a new facet, the accept
terms facet. The rule, the order of its checks and its errors are
unchanged. The direct accepts, the signed-offer fills and the collection
fills all reach it through the same internal call that only the Diamond
itself may make, so there is still one copy of the rule.

The four errors the check raises (a term that does not match, a signature
that does not verify, a signer who is not the acceptor, a nonce already
used) are now declared in the shared error list, so every facet's ABI,
the accept facet's included, still decodes them by name. Their selectors
are unchanged.

The accept facet is now about 20.0 KB on its own, and the new facet about
4.5 KB. The accept facet, the new facet, the signed-offer facet and the
collection offer facet carry one behaviour and must be refreshed together;
the all-facets refresh carries all four, and the curated stale-facet
refresh now carries the new facet beside the accept facet. The moved
selector changes host by a replacement; no selector is new.
