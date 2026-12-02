## Contracts — the in-place extension's charge gets its own facet

The auto-lifecycle facet had grown past the 24,576-byte contract size limit,
so it could not be deployed. It is now split along the seam between deciding
an extension and paying for it. The auto-lifecycle facet keeps everything
that decides: who may extend, both parties' limits, the extension window,
the rewrite of the loan's term, the interaction rewards and the keeper
reward. A new facet, the auto-extend charge facet, holds everything that
moves money: the closing window's interest and any late fee (the lender
side after open seller claims, and the treasury's share), and the
initiation fee for the added term, all drawn from the borrower-position
holder's payment reserve first and then their other free balance.

The extension reaches the charge through one internal call that only the
Diamond itself may make, at the same point in the step where the charge
used to run inline, so the order of checks, payments and the term rewrite
is unchanged. The events stating the draw and the added fee, and the error
refusing a fee above the borrower's limit, are declared on the new facet
with the same signatures, so their topic hashes and selector are unchanged
and nothing that reads them needs to change.

The auto-lifecycle facet is now about 17.7 KB, leaving about 6.8 KB of room,
and the charge facet is about 10.8 KB. The two carry one behaviour and must
be refreshed together; the all-facets refresh carries both, and the new
facet's one selector is an addition.

This is a structural change with no change to what an extension charges or
pays.
