## Secured vault — the clawback's and sweep's screen, and the full queue's most

The clawback now refuses a flagged owner and a flagged trigger by name, as it already refused a
flagged recovery address. While the screen cannot be read, it stays open for any wallet never
confirmed flagged, the same rule the payee follows. The sweep of a recovered account refuses a
flagged owner, recovery address or caller. It also refuses every sweep while a screen is set
and cannot be read. A network with no screen set refuses neither step. A clawback asked with no
recovery address in force now states when the waiting one comes into force, or zero when none
waits. Closes #4379.

A payout asked while the account's queue is full now states the queue's most (16), at both
places the refusal is raised. Closes #4380.

> Caveat: the clawback's and sweep's pause refusal does not yet state its time; #4269 adds it.
