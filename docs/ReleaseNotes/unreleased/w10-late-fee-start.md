## Late fees — the days a borrower couldn't act are left out exactly once

A late fee doesn't count time in which the platform was paused or the network was out. That time is now measured from one fixed moment, the moment the loan fell due, and each second is left out once.

- An outage shortly after the due date keeps its credit when a pause follows later.
- A pause and an outage at the same time are counted once, not added together.
- With no pause and no outage after the due date, the fee is the same to the second.

One read on the contracts gives the start of the late fee, and every fee and every event uses it. Apps and the keeper should read it too instead of adding the parts up themselves.
