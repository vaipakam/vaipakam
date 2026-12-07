## Tooling — the gas suite measures on one pinned forge

Gas budgets are now tied to the forge version they were measured on.
The same action costs very different amounts on different forge releases.
Forge 1.5.1 does not fully charge the first touch of storage in an isolated
call, so it read 20% to 89% below forge 1.8.6 across the suite, even though
every action took exactly the same path on both. The internal match budgets
had been measured on 1.5.1 while the rest were measured on 1.8.x. That is why
the match looked about 40% over budget when it had not changed at all.

The budgets file now names the forge release and build the budgets were
measured on: 1.8.6, the version CI pins for the release gate. Every file the
gas suite writes records the forge that produced it. The budget check refuses
a measurement taken on any other version, or one that names no version,
instead of comparing it against budgets set on a different meter.

Every budget row was measured again on 1.8.6 and set to that figure plus 10%,
with the reason recorded on each row. The Auto-lend instruction rows and the
late-skip instant borrow row are left as they are. They will be re-measured on
1.8.6 together with the test changes that go with them.

Closes #4178.
