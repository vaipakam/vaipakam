## Thread — One recorded rate for a loan that ends in collateral, and a stated split for a partial liquidation (PR #5309)

When a loan ends by handing collateral to the lender's side, more than one
party can be owed a part of it: the lender who holds the position, past
lenders whose interest is still unpaid, and a lender who advanced money on the
position. Their parts are now worked out at one rate, recorded once when the
loan ends. The order is fixed: the principal first, then past lenders, oldest
first. It does not matter who collects first or when, and no price is read
when they collect.

The rate is recorded for every way a loan can end in collateral: a sale that
found no route, a default settled in collateral, and what a match leaves over.
A loan that ended without a price, because it was agreed without one or its
price source has ended, records that too; the holder then keeps the
collateral. A fallback that is cured clears its record. The record can be read
and has its own event.

A partial liquidation now states how its proceeds were divided: the caller's
reward, the handling fee, the platform's cut, what reached the treasury, and
the lender side's part, beside the principal, interest and late fee they
settle. The parts add up to the proceeds.
