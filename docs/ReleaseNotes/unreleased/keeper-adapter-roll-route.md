## Keeper — Auto-lend rolls and re-commits for aggregator adapters

The keeper's roll pass now serves slot loans owned by an aggregator adapter.
An adapter cannot grant the platform's keeper delegation, so sending its
roll or re-commit straight to the platform was refused. The pass now asks
which loan owners are adapters and, for each, who the adapter's keeper is.
Where this keeper is that keeper, a repaid loan is rolled through the
adapter's own roll step and an open loan's held payments are re-committed
through the adapter's own re-commit step, with the same value-to-gas and
pause checks as before. An adapter another keeper runs is left to it, and
an owner whose answer could not be read waits for the next run; the pass
summary counts the first.

The re-commit still runs only while its arming flag is set, as before.
