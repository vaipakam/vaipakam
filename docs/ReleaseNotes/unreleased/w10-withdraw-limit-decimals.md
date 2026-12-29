## Withdrawal limit: one read for everything a value needs

The withdrawal limit values a withdrawal from three things: the token's guarded price, that price's scale and the token's own number of decimals. All three are now read in one place, and a price counts as vouched for only when all three read.

When they do not all read, the limit does what it does for any price that is not vouched for: an ordinary withdrawal waits and says why, a queued one keeps its place until the value can be given, and an escape withdrawal pays at once and counts as the whole daily limit. A transaction sent with too little gas for these reads is refused by name and changes nothing.
