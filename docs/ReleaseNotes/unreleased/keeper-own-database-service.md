## Thread — The keeper's programs get their own way to their databases

The keeper, the auto-pause watcher and the safety relayer run on an always-on machine and keep their state in two databases. Until now the machine reached them with an account token, which cannot be limited to those two. There is now a small service of the keeper's own that is bound to the two databases and to nothing else.

Each program has its own token for the service, and the service holds it to a written list of the tables that program reads and writes. A statement outside the list, or in a form the service does not know, is refused before anything runs. Changes to a database's structure are always refused. Taking one program's token away at the service stops that program without touching the machine.

The programs use the service once its address and token are set, and the earlier way until then. If only one of the two settings is present, no database is opened, so a mistyped setting never brings the account token back into use.

The keeper's emergency mode, which keeps liquidations and other closing steps going while a database is away, now also starts when the shared database answers that it cannot take more work. The keeper's own database is treated as before: while it refuses, the keeper sends nothing.

Each program can count its database requests, and the keeper can tell the operators when there are more than they set. Both are off until switched on. An operator publishes the service and sets the tokens; the steps are in `apps/keeper-db/README.md`.

> Caveat: a pass that starts using a new table needs that table added to the service's list in the same change, or its statement is refused. The keeper's tests check this.
