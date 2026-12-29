## Thread — Confidence readings: whole answers, exact sizes, one lapse time (PR #5309)

Four changes to how the platform reads a token's liquidity on chain and to
what it states about a confidence step.

Each size is now measured in units far finer than the token's own, so the
small roundings along a sale's path can no longer decide a size that sits
right at the limit. Liquidity added to a market never lowers its reading.

When none of a token's markets keeps a price and liquidity record over the
reading window, or a price the reading needs can't be read, no reading is
recorded, whoever asks. A missing price is never taken for thin liquidity. The attempt is refused
by name, the hour gets no verdict, and nothing about the token's steps
changes. The keeper logs the reason and sends nothing.

What a market answers about its past is read whole or not at all: both of its
lists must be complete and in place, and its average price and its present
price must be ones such a market can have. A market whose answer is malformed
is left out, and the others still count.

The confidence view states one time for the held step, `heldLapseAt`: when it
lapsed, or when it will unless an hour clears it. Hours that clear a lapsed
step on its way back do not move that time. The keeper's alert for hours with
no verdict now names when the step lapsed. This replaces the earlier field,
`heldClearedUntil`.
