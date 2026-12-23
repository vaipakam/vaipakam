## Thread — The checkers read a reverted call as reverted, whatever it says (#4430)

The off-chain checkers share one client for talking to a blockchain node. When
a node answers with an error, the client sorts it: ask again later, the node no
longer holds that block, the call reverted, or something else.

A reverted call is now recognised before anything else. A revert carries words
chosen by the contract that was called, so those words are never used to decide
whether the node itself was busy or missing a block. Answers that really are
about the node are sorted as before.
