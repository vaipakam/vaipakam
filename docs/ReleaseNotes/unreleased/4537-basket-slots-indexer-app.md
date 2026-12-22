## Indexer, lib and app — basket Auto-lend slots (basket loans A3d-1)

A lender's basket Auto-lend slot accepts two or three collateral assets, each
with the lender's own cap, in place of one collateral asset. On chain it is
keyed by the lending asset with the zero address where a pair slot names its
collateral, so the lending asset's totals already include it. The indexer now
folds the two basket slot events (set and cancelled) into the same slot book
as the pair slots, under that zero key, and keeps the accepted assets and
caps in a new table, one row per asset.

The assets follow the same ordering rule as every other slot column: the rows
always mirror the set event that is the slot's current stored terms. An older
or out-of-order event never replaces them, a later set replaces the whole
list, and a cancel removes them. The table is rebuilt by replay from the
activity record, like the rest of the slot book, and the restore procedure
clears it before replay.

The zero key is never shown as a pair with asset zero. The lending-book pair
read refuses it by name, saying the zero address keys basket slots, which
accept two or three collateral assets each. The activity feed labels the two
events as a basket Auto-lend slot set or cancelled, in every app language,
and the shared participant list names the slot owner as the one party.

Advances #4537. Deferred: a read route for a lender's basket slots and their
assets, and the app screens that show them, come with the basket fill (A3d-2).
