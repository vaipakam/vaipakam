## Thread — A backup refuses what a restore would refuse, an order's status matches the book, and failing rows no longer hold a queue (#4944 review, advances #4810, #4537)

The nightly backup and the restore script judged an archive by separate rules. With the database's upgrade stopped part-way, the backup reported success on an archive the restore then refused. Both now read one set of rules. A database between migrations stops the nightly before anything is written, the alert says so, and the last good archive stands.

Where the restore would refuse one record rather than the whole shape, the backup still writes the archive, because it may be the only copy of everything else. The report then says it was written but cannot be restored as it is, and names the record without showing its contents.

The status of a signed order could say "listed" for an order the public book leaves out: one signed in an earlier format, or one whose due date had come too near for its interest schedule. "Listed" now means the public book lists it at that moment, decided by the book's own rules. An order the book keeps but will not list is answered as not listed, with the reason: closed, lapsed, earlier format, or too short a term. The alpha05 private order page shows each reason in words.

The indexer re-reads a few rows per run in several places: who holds a basket loan's collateral, offer and loan details, unpublished listings, and whether a settled row still exists on the chain. Rows that kept failing stayed first in line and could hold back every row behind them. Each of these now takes turns: a run starts after the last row tried, stops after a few failures so the next task keeps its share, and comes back to the failed rows on their next turn.

> Caveat: the shared backup rules were tested against the real migrations on a local database, not by a nightly run or a restore on the live one. The first nightly after the backup Worker is published should be checked.
