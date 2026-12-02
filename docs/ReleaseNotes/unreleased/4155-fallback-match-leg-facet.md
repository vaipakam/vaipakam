## Contracts — the fallback side of a match leg gets its own facet, and a cash-out advance is settled when a match closes a fallback loan (PR #4155)

The internal match facet had grown past the contract size limit. The part
of a match leg that writes a waiting fallback loan's record now lives in its
own facet: ending the fallback as a cure does, closing the loan in kind, or
rescaling the record to what is left. The match facet reaches it with one
call per leg on a fallback loan. Nothing about a leg's outcome changes. The
match facet now has about 1.7 KB of room.

There is one fix in the same place. A match can leave a waiting fallback
loan with a row too small to use, and it then closes the loan in kind. If
that loan's lender position had a cash-out advance open, the final claim was
written while the fallback record was still active. The advance was not given
its part of the row, as if a retry were still to come, and none ever was.
Now the close settles the row in kind on the spot, at the rate the fallback
itself used, as the claim and the dated end already do. The advance takes
collateral worth what it is owed, and the holder keeps the rest.

The two internal match gas budgets were raised to the measured cost plus 10%.
The match was already over them before this change, and the new facet adds
one call per fallback leg.

The new facet must be refreshed together with the match facet and the rest
of the fallback custody family. The curated facet refresh refuses a Diamond
that does not already have it.
