## alpha05 — Observed rates reads the outside source from the chain

The Observed rates page in alpha05 now shows the outside rate source's average for each term, read from the chain when the page opens instead of from the index. Until now that half only said "not published", because the index still writes it that way.

For each term the page draws one line through the terms that have a figure. Below the line, each term has a row with its average, the 24-hour average, the longer average and the weight that blends them. A term the reference holds, finds stale or marks unusual is named in words, as is an asset with no rate series. Such a term shows no figure and leaves a gap in the line. A network that names no reference, or a failed read, says so and shows no figure.

This half no longer depends on the index, so it still shows on a build that has no index. The platform's own loans and the daily history are still read from the index, unchanged.

Advances #3751.

> Caveat: the index still writes the outside source's half and its daily history as not published. Filling them is the index's part of #3751.
