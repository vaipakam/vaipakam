## alpha05 — contract structs typed from the compiled ABI (PR #4096)

Every instant borrow and every instant-borrow preview in alpha05 failed
before the wallet was asked. The borrowing record added a borrowing
reference to the instant request (#3808), and alpha05 still built the request
without it, so encoding the call threw. The app's typecheck did not catch
this, because alpha05 typed each contract struct it builds by hand, and the
exported ABIs are JSON files whose types are too wide for the compiler to
check against.

The request now carries the reference, set to "a new borrowing". The fix
also goes after the cause. alpha05 keeps typed copies of the functions of the
twelve facets it calls with a struct. A generator writes them from the
exported ABIs, the ABI export runs that generator, and alpha05's typecheck
refuses a copy that is missing or out of date.

Every struct the app builds is now typed from those copies: the instant
request, its sources and both results, offer creation and editing, rental
listings and requests, the Auto-lend setup call, the batch's calls, the
acceptance terms, a signed offer's set placement and fill authorisation, the
risk pair and the transfer permit. A field the contract adds, drops or
renames is now a compile error at the place that builds the struct. Two
structs are written in a shared package, the signed offer and the vault
protection authorisation. alpha05 does not change those; it checks both
against the ABI in both directions at compile time.

A new test encodes the instant borrow and its preview against the real ABI
and decodes them back, so the run-time encoding is also checked.

Advances #3808.
