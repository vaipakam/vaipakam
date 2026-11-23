## Two near-full facets split along a seam (#3902)

Two facets had reached the contract size limit, so every queued change to them was undeployable. Each now hands part of its surface to a new facet. Nothing changes in behaviour: every function keeps its name, arguments and results, every event and error keeps its signature, and no storage moves.

- The listed lender sale's settlement (completing a sale after a buyer accepts the sale offer, and the manual recovery entry for it) moved off the early-withdrawal facet to a new settlement facet. The listing step stays where it was. Accepting a sale offer still completes the sale in the same transaction.
- The reward staging reads (a claim domain's and a legacy slice's state, a transport batch's priority window, the count of live reservations, and a staging record with its paged lists) moved off the staging domain facet to a new view facet.

The issue's third seam, the in-place extension's reads, was already taken by the Borrowing A change: the funding read moved to the auto-lifecycle settings facet and the window and charge rule became one shared library there. This change leaves that seam as it is.

The keeper reads the staging figures through the new view facet's interface. Anything that calls the moved functions through the old facet's interface needs the new one or the combined Diamond interface. The new facets are registered in the deploy, the all-facets refresh and the curated lender-exit refresh, which moves the two settlement entries by replacement. Each must be refreshed together with the facet it came from.

Closes #3902.
