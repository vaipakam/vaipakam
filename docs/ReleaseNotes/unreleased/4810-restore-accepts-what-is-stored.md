## A restore accepts everything the services store, and the last backup before the update (#4810, #2197)

The restore checks every row against what the service that wrote it can produce,
and stops when a row does not fit. Two of those checks were narrower than the
services. A signed offer from a smart-contract wallet can carry a signature of
any length, or an empty one when the wallet approved the offer on chain, and
one such offer stopped the whole restore. So did a record of a loan withdrawn
from publication, since that record began to keep rental rows. Both are
restored now. An offer reserved for a named wallet or a list must carry its
maker's signed consent to be listed later, as the service requires.

The rules are now stated once and used by both sides, and each service's own
tests pass every row it writes through the restore, so the two cannot drift
apart unnoticed.

The last backup made before this update can be restored. Its signed offers are
in an earlier format that the contract no longer accepts, so they are left out
and counted, and everything else is brought back. An archive that has merely
lost the list of withdrawn offers is still refused, because which offers their
makers withdrew would be unknown.

The nightly backup now stops when anything it needs cannot be read, instead of
treating it as absent: the list of database updates already made, a table's
rows, or a listed legal document. Each archive also records which updates had
been made, so a later restore can tell a table that did not exist yet from one
that is missing.
