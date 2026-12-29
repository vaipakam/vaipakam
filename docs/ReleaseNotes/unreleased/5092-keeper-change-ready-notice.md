## Thread — The keeper tells an owner when a protection change can be applied

When the owner of a protected vault asks for a change that loosens its
protection, the change waits, and the owner then applies it. It lapses if it
is not applied within one more delay. The keeper no longer sends the step
that applies such a change. It tells the owner instead, on Telegram and Push,
that the change can be applied now and the last date it can be.

The notice covers a lowered delay, switching protection off, an unlock,
switching the second signature off, a shorter replacement delay, a recovery
claim setting, adding a destination, adding or removing a signer, and a
replacement of the owner's wallet, which the new wallet completes.

Whether a change can be applied is asked of the chain, as the wallet that
would apply it. While something still holds the change back, such as a payout
that is still queued, no notice goes out. Each change is told once, and once more
if a different delay has moved its last date.

This runs with the owner alerts and adds no switch. The agent is published
before the keeper, because it writes the message. Advances #5092.

> Caveat: the unlock of position tokens that waits in the same way is not told
> yet.
