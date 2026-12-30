## Thread — A lender can sell its side of a basket loan (PR #5309)

A lender can now leave an open basket loan early, in the two ways a lender
leaves any loan. It can sell at once to a lender's standing basket offer, or
list the position and let a buyer accept.

The basket never moves in a sale. Its assets, their lock and the vault that
holds them are the same before and after. Only the lender position and the
principal change hands: the buyer's principal pays the seller, into the
seller's vault, and earned interest is settled as it is on any other sale.

The buyer's terms are held to the loan as it stands. A standing basket offer
buys the loan only if it names every asset the loan holds and each asset
opened at no more than the offer's limit for it. The buyer of a listing signs
every asset, the least the loan must hold of it and the highest opening limit
it accepts. If the basket fell below what was signed, the purchase is refused
with the asset named.

A sale needs the loan to be as sound as a new one: the health factor, each
asset's recorded limits against today's, and the whole basket's borrowing
power against the debt. A listing works even when new basket loans are
switched off, because it opens none. A matcher cannot fill a listing.

The reads a lender's screen uses now answer for a basket loan. The cash-out
options offer the sale to an offer only, and an advance is refused by name,
where before the reads failed. Selling to an Auto-lend slot and taking an
advance stay refused on a basket.

With this part a build carries everything an open basket loan needs: the seven
steps, the payments from the reserve and the public reads.

When a basket loan that was sold ends in collateral, the former lender is
still owed the interest they earned. What the lender's side recovered, the
cash and a slice of each asset, is valued together at the prices recorded when
the loan ended. The principal comes first, then former lenders, oldest first.
A former lender's part is taken from the cash and from every slice in the same
proportion and goes into their own vault, whoever collects first. A read gives
the part of each slice, and each piece paid has its own event.

Advances #4537.
