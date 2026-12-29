## Thread — A basket claim that pays in part stays open in the app and the indexer (PR #5309)

A claim on a basket loan moves each collateral asset on its own. When one
asset's token refuses the move, that share stays held for its side, the
position token is kept, and the same side claims again later. A claim that ran
is therefore not the end of that side.

The indexer's claim list now follows the position token alone: a loan stays
listed for the lender or the borrower until their token is retired, which
happens only when nothing is left to collect. Claim events no longer remove a
loan from the list.

The main app says after a borrower's claim whether anything stays held, read
from the chain at the claim's own block. While a share is held, the claim
button and the card with the held amounts stay on the position page. If the
record could not be read, the app says that too, and does not call the claim
complete.

Activity rows for a share handed to the lender's side, or released to the
borrower's side, now carry the amount that arrived.

The app also has words, in every full language, for a claim where every held
share was refused (nothing moved, claim again later) and for an asset that
can't be sold easily enough right now to be lent against a basket.

Advances #4537.
