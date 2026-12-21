## Keeper — chain-only mode while a database is down

The keeper machine can now keep a short list of passes running while one of
its databases is unreachable. Before this, an outage of either the shared
database or the keeper's own database stopped every send at the schema or
lease check, so liquidations, defaults and the other passes that protect
lenders waited for the database to come back. The mode ships off and is armed
by one setting in the machine's env file.

Only passes that find their work by reading the chain take part: liquidations,
grace defaults, periodic settlements, exit instructions, the matcher, the open
loan extension, the fallback end, the sequencer record and the rate reference
update, each still behind its own flag. While armed, every good tick writes a
local record (this runner, this build, the lease acquisition it holds, every
configured Diamond, the networks held for a nonce takeover and every private
send not yet mined), and the mode trusts nothing else from
before the outage.

With the shared database down and the keeper's own database answering, the
mode starts at once and keeps the normal lease and nonce rules. With the
keeper's own database down it waits a full lease time first, so no other
runner can be holding the lease, and it holds back any network with a
recorded private send the chain has not mined past, or a takeover pending; a pass that sells collateral is paused
where sales go privately with no public fallback. A refusal from either
database, as opposed to a dropped connection, always holds the keeper.

A stay lasts at most a set number of hours, and each network has an hourly
and a per-stay spend cap counted at the signing guard; the spend survives a
restart, and a spend file that cannot be read holds the keeper. Every send is
written to a local journal, which is uploaded into the keeper database (and
its send log) before the first normal tick afterwards. Operator alerts go to
the ops chat directly on entry, every six hours, at a cap and at exit; in
case B the entry and six-hourly alerts name the paused sales per network.

The runbook section "Chain-only mode" in the keeper machine guide covers
arming, the two cases, the caps and the files. Closes #4850.

> Caveat: the tests show each listed pass runs with no database use; whether it finds all its work from the chain rests on the code reading recorded beside the pass list.
