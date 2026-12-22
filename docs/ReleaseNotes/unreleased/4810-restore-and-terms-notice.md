## Withdrawn signed offers stay withdrawn after a restore, and the Terms notice counts only offers that can fill (#4810, #4734)

A signed offer its maker withdrew is gone for good. The nightly backup read the
offers and the list of withdrawals one after the other, so a withdrawal landing
between the two could leave both in one archive, and a restore would have put
the offer back in the book as live. The backup now reads tables that depend on
each other at one moment. That covers this pair, a wallet's alert settings with
their per-loan state, legal holds with their audit record, and the failed
transaction record with its position. The restore also leaves out any offer the
same archive says was withdrawn, so archives already written are safe to use.

During an update, the release being replaced can still store a signed offer in
its own older format, which the contract no longer accepts. One such offer used
to make the whole restore stop. The restore now recognises exactly that format,
leaves the offer out, and prints how many it left out and why. A row it does
not recognise still stops the restore.

The notice that new Terms are coming goes to wallets with open commitments. It
counted signed offers nobody could take any more: ones in the older format, and
requests whose due date is now too close for their interest schedule. Those no
longer count. Offers held for a named wallet or a list still do, because that
taker can fill them.

The check that every read of the offer books applies these rules now covers the
keeper as well as the indexer and the agent.
