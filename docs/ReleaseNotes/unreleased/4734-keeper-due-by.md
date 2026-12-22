## Keeper — the matcher reads a request's due-by date

The keeper's matcher now reads a borrower request's due-by date. Before it spends a preview on a pairing, it checks the term the request would take at a fill (the whole days left to its date, the same rule the platform uses), not the term the request showed when it was posted. Because the keeper's clock and the block that runs the fill can differ by a little, it keeps a pairing when any term within a few minutes either side would fit; the platform's own preview still decides.

A request with less than one whole day left is passed over, and an Auto-lend slot whose longest term is shorter than the days left skips it. When the slot preview refuses a request for being too close to its date, the keeper skips only that pairing and moves the slot on to its next request.

No funds move differently.

Advances #4734.
