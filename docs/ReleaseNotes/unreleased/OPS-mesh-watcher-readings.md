## Operations — the mesh watcher says what it judged (PR pending)

The mesh watcher now changes its stored state only on a current, complete
reading. A sent alert is forgotten only when the run read what that alert is
computed from and found nothing, a stale reading of the main network removes
nothing, a windowed run advances once per scheduled time, and an event-scan
position belongs to the address it was read from.

One record of what happened to each message now feeds the health result, the
storage alert and the summary, so the storage alert names only the parts that
failed. Numeric settings and the manual run's query are read strictly, and a
value that cannot be read is refused by name. The script that keeps the
watcher's ABI subset compares it with the list of what is read, in both
directions.

> Caveat: this adds a database migration. Apply it (`npm run db:migrate` in
> the watcher's folder) before publishing the Worker.

> Caveat: check the watcher's dashboard variables before publishing. A numeric
> setting that is present but empty now fails the run.

> Caveat: an event-scan position stored before this change is kept when it is
> at or after the current deploy block, and nothing before it is read again.
> This is accepted: the fresh deploy's readback was clean.
