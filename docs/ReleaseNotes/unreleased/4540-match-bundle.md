## Keeper — the offer matcher can send several matches in one transaction (PR #4594)

The keeper's offer matcher used to send each match it found as its own
transaction. With the new `MATCH_BUNDLE_ENABLED` flag armed, it queues the
matches it clears and sends them several at a time, as one call to the
Diamond's multicall with one match per item. Each item is allowed to fail on
its own, so one match the book has moved past does not undo the others.
The flag ships unset, so nothing changes until an owner arms it.

Each pair is previewed against the book as it will be once the matches
already queued have run (one read through the same multicall, made from the
keeper's own address), so a borrower or lender that an earlier queued match
fills is not matched twice. Before a pair joins a bundle the keeper works out
the gas limit it would be sent with; if that would pass `MATCH_BUNDLE_GAS_CAP`
(15.6 million by default, never above what a network takes in one transaction), the bundle goes first and the pair is previewed again on its own.
A bundle holds at most `MATCH_BUNDLE_MAX_ITEMS` matches (5 by default, never
more than the Diamond's limit of 30). The whole bundle is simulated once more
just before it is sent, and any match the simulation refuses is left out.
Both the gas check and the gas limit the bundle is sent with are measured with
every match required to succeed. A node's own estimate for a bundle whose
matches may fail can be far too low, and the matches would then run out of gas
inside a transaction that still succeeds. This is the rule the connected app
already uses for its batches; both now read it from one shared place.

Which matches landed is read from the receipt's match events, never assumed
from the transaction's success. The amount each borrower offer has filled is
taken from the same events, because a match can fill a different amount than
its preview when an earlier one in the bundle fails. A match that did not land backs its lender
off for the rest of the run and gives the borrower back the room the preview
had counted. A bundle whose broadcast failed, or whose receipt did not arrive
in time, is treated like an uncertain single match: its lenders back off and
its borrowers are held in flight, so the intent pass does not fill them
against a state that may still change. The matcher stops queueing about
twelve seconds before its time is up so the last bundle can still be sent and
waited on.

The gas saving per match has not been measured yet; it will be measured on
testnet once the flag is armed there.

Advances #4540. Bundling the standing-intent fills the same way is left for a
later change.

> Caveat: the per-match gas saving is not yet measured.
