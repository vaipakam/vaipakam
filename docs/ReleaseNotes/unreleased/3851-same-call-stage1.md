## Thread — Same-call loan creation, stage 1: the offer and the fill travel as values

Stage 1 of the same-call loan creation work changes how a loan's terms move between the steps that agree it. It changes nothing a user sees: the same loans open on the same terms, with the same events. The change is in what the steps hand each other.

Until now, a match wrote its agreed figures (amount, rate, collateral, matcher, the lender offer) into storage, called the accept, and deleted them afterwards. A signed-offer accept stored its real taker the same way, and the fee charge stored the loan id it had charged for and the integrator it had paid, for loan creation to read back. Each of those was a stored record whose only job was to carry a value to the next step in the same transaction. They are retired. The fill's figures now travel as one value from the step that agrees them to the steps that open the loan, and whether the fill is a match is a field of that value, not something read from storage.

The accept now reads the stored offer once, when it starts, and hands that value whole to loan creation. Loan creation no longer reads the offer record at all. The other steps it calls (the origination rate, the cadence rule, the initiation-fee charge) are handed only the figures they read, each as a named set declared in one file. This is what the next stage needs: a fill from an Auto-lend slot or an instant borrow will build its lender side in the call and never store it, so no step after the builder may depend on a stored record.

Building an offer and storing it are now two steps. Every check that makes an offer valid runs when the offer is built; the one writer of a new offer record is on the offer book facet. The offer creation and materialize hosts both use it, which also brought the materialize host back under the contract size limit. The accept facet's room for reading the offer once came from a separate pure move, which put the accept-terms check on its own facet first.

Every entry point that takes one of these carried values refuses any caller but the platform itself. A new pre-deploy check reads the compiler's syntax tree and refuses a build where such an entry point is open, and a test shows each refusal at run time. The retired storage fields keep their slots under retired names, so the storage layout only grows.

Advances #3851 (stage 1 of 5). Stage 2 makes slot fills and instant-borrow fills stop creating a resting offer for each fill.

> Caveat: the maker's price-move guard and the Full-tariff charge still read records keyed by the stored offer's id. Both are properties only a stored offer can carry, and a fill built in the call has neither.
