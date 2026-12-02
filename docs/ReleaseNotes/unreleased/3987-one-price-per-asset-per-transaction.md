## Rate reference thread — one price per asset per transaction, first cut

Within one transaction, an asset's price is now read from the price guard once and reused, instead of up to thirty times. The rule is "the first answer the guard gave in this transaction". The kept answer is the guard's whole reply: a price, or the guard's own refusal. A refusal stays refused for the rest of the transaction, even if an outside source a caller can move (a Pyth push) would cure it later in the same transaction.

A kept answer is stored with a stamp the guard now publishes. The stamp combines the guard's settings epoch, the feed registry's epoch, and a new count that every guard write raises. Every reuse compares the stamp. A changed stamp, or a stamp that cannot be read, means the guard is read again as before. The kept answer is also bound to the guard that gave it, so during a unit-of-account change two guards never share an answer.

Views cannot keep anything, because a view reaches the guard through a static call. So the four entries that price many times keep their two assets' answers first, and every read after that, including the views those entries call, uses them. The four entries are the instant borrow, the accept, the match, and the Auto-lend slot match.

An answer is kept only when the guard's read completed under the usual gas checks. If it cannot be kept, the entry refuses by name (PriceNotKept, naming the asset) and does not fall back to slower reads that could run out of gas without explanation. With no guard configured there is nothing to keep, and every read refuses with the guard lookup's own error, as before.

Once a transaction has kept answers, a read needs to hold only enough gas for the guard lookup and the stamp, not the whole guard read budget. A read that turns out to need the guard (nothing kept for that asset, another guard, a moved stamp, or a stamp read that fails or runs short) still needs the whole budget and otherwise refuses by name (PriceReadOutOfGas). A best-effort self-call that fails with no revert data is never kept and never read as a price or a refusal: it refuses by name, PriceReadOutOfGas when it ran out of gas, PriceReadEmptyRevert otherwise. So the answer never depends on the caller's gas; only the gas a transaction must carry goes down. The guard's unit-of-account answer is also kept per guard address for the transaction, so it is asked once; the registry pointer is still read on every lookup, and a change of the recorded unit mid-transaction is checked again. Reads at a stated price version, used by the calm-pair rule, are not kept in this first cut.

Still owed before the tag, as design asked:
- a pre-deploy check that every state-changing entry which reaches a price read keeps its answers first;
- a source-change test for one entry per family, liquidation and default included.

Advances #3987.

> Caveat: entries other than the four named above still read the guard on every price read until the pre-deploy check lands.
