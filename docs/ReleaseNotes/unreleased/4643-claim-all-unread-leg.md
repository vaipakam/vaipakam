## App — Claim-All never counts an unread leg (PR #4774)

The Claim-All card batches loan claims with two other legs: pending
interaction rewards and free vault VPFI. If one of those reads failed, the
card already said it could not check that leg. But a read that failed after
an earlier success still held the earlier amount, and the card put that amount
in the batch while saying the leg was left out.

Each leg is now read as one of three things: an amount, a feature this network
does not have, or unread. A failed read is unread even when the query still
holds an earlier answer. An unread leg brings nothing into the batch, and the
card states that it was not checked and is not in the batch. A leg the network
does not have leaves without a line. A failed read is never shown or counted
as zero.

Closes #4643.
