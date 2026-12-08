## Indexer — the rate curve's reference half is filled from the rate reference (PR #4353)

The public rate curve has two halves, labelled apart: the outside-source term
average and the platform's own repaid-loan rates. Until now the index wrote
the first half as "not published" on every row. The hourly rate-curve pass now
reads the rate reference itself: it finds the reference from the Diamond, lists
the assets the reference follows from its series, and reads the term average
at each curve point (7, 30, 90, 180 and 365 days) and the market's unusual
state, all at one settled block through Multicall3. Each day's row keeps that
day's latest reading, so the history shows how the curve moved.

Each reference point now also states the long average the term average used
and its window in days, the unusual state, and the time and block of the
reading. The 90-day field is filled only when the long window really was 90
days, so a 60- or 30-day average is never shown under that name. An
unavailable term average carries no figure, only the weight setting.

What the pass could not read is a state, never a figure: no series for the
asset, no rate reference on the network, a reading the node did not answer, or
no reading recorded for the day. Rows written before this build took no
reading, and a migration relabels them "not recorded" instead of "not
published". A reading never overwrites the own-loans half, and the own-loans
pass no longer touches the reference half.

The reading's external reads are asked of the Worker's live subrequest
allowance before they are sent; when too little is left, the day keeps its
earlier reading. The new fields are additive on the wire, and the shared
reader fills them with null for an index that predates them.

An integration note, `docs/RateCurveIntegration.md`, documents the on-chain
read for integrators: the units, the states a reader must refuse to act on
(unavailable, and unusual or not known), the weight table and its delayed
change, that the figure adds no premium for the term and prices nothing on
the platform, and the public history reads.

Closes #3751 (the indexer half and part 3; the page is in the app's own PR).

> Caveat: one reading reads at most 40 assets; an asset the reference follows past that cap says "unread" for the day.
