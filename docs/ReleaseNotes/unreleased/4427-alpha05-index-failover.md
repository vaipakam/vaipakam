## alpha05 reads a second index when the first cannot be trusted (#4427 A5) (PR #4465)

A build can now name more than one index origin: the first in `VITE_INDEXER_ORIGIN`, the rest in `VITE_INDEXER_FALLBACK_ORIGINS`. The app asks every origin for its health and reads the one that proves it describes this build's protocol contract and is furthest ahead. When two are level, the earlier one in the list is read.

An origin that cannot prove it describes this build's contract is never read, whatever block it reports. When no origin proves it, the app stays on the first and the freshness stamp says unknown or unavailable, as before.

Under the stamp, a line says which index is read and why each other one was not: not proven (with the reason), behind, or level with an earlier one. Changing index refreshes every index read, and the live update stream is kept per index, so one index's updates never age another's stamp.

The choice is made per network from the same health answers, so a page showing another network (the rates page) reads the index that proves that network. An origin whose latest check failed gives way to one that answered, even if its last answer was further ahead. When the choice changes, reads still in flight from the old index are cancelled before everything is read again.

The signed-order book and every write stay on the first index whichever one is read for the chain: an order lives only in the database of the index that received it, so moving the book with the chain reads would hide orders on a switch. While another index is read, the source line and the rate desk's market list both say that its totals may leave signed orders out, and that a market with only signed orders may be missing.

A malformed fallback origin, or fallbacks named with no first origin, stops the build with a message that does not echo the value. The content security policy lists every named origin.

Advances #4427.
