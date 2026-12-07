## Keeper — sanctions list freshness alert (#4319)

The keeper has a new read-only pass that watches each network's own sanctions list and tells the operator chat when it has fallen behind OFAC. It never sends a transaction. It ships disarmed: it runs only when the keeper is armed and `SANCTIONS_FRESHNESS_ALERT_ENABLED` is set on the machine.

Once an hour, for every network whose deployment records a sanctions list, it reads the publication the list was last built from: its date of issue, its hash and the update number. It also reads how many additions and delistings from that publication are still outstanding, and whether the Diamond actually screens against this list. On a testnet the list is a rehearsal list the Diamond does not screen, and the alert says so.

There are two alerts, each on its own key. A stale alert fires when the recorded publication is more than nine days old, or when the list has never been updated or records a date that cannot be read. OFAC does not publish on a schedule, so this alert asks the operator to check whether a newer publication exists. It does not claim that one does. A part-applied alert fires when a publication has had additions or delistings outstanding for more than a day. Additions wait on the adder; delistings wait on the remover.

The list does not record when a publication's first batch landed, so the keeper keeps its own record of the first run that saw it part applied, in its private database. The alert states that time as a lower bound. While a condition holds, its alert is sent again every twelve hours, and one recovery message closes it once it clears. A network whose list cannot be read is reported in the run line, and its alert state is left as it was.

Closes #4319

> Caveat: the part-applied time counts only from the keeper's first run that saw it, so time before that run, or before a restore cleared the record, is not included.
