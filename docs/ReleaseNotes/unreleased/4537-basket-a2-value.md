## Rate reference — basket loans, part A2: what a basket is worth (#4537)

A basket loan's collateral is now valued by one rule, kept in one place
that every opening, preview and health check asks. Each asset in the
basket opens at its own limit: the lower of the limit its market depth
allows today (crowding included) and the lender's own limit for it. The
borrowing power adds each asset's value at its own limit, with one
safeguard: the thinner assets may add at most a set share beside the
deeper ones. With the share at 50%, each thinner tier may count at most as
much as all the deeper tiers above it count. The deepest tier always
counts in full, so a basket of equally deep assets is not held back, and a
small deep asset cannot be used to lift a large thin one. The share is
50% by default, can be set between 25% and 75% by the admin behind the
time lock, and its changes are on record.

A basket opens only when every asset has a trusted price now, each asset's
limit is above zero and no higher than the limit in force, each asset's
amount fits under that asset's exposure limit (one asset over its limit
refuses the whole basket; nothing is shrunk to fit), the debt fits
inside the borrowing power, and the opening health is at or above the
floor a single-asset loan meets. A preview reads exactly the same figures
and names the first reason a basket would be refused.

At opening, each asset's depth tier and its liquidation line are recorded
on the loan, and stated in an event. The borrower may name, for each
asset, the lowest line they accept; the opening refuses, naming the asset,
if the line recorded for it would be lower. A basket's health is each asset's
value times its own line, added up, against the debt; the thinner-asset
share does not apply to it, since it bounds what may be borrowed, not what
a sale can recover. Later changes to tiers or lines never move an open
loan's figures. The health check can also judge the loan as it would stand
after a change to its assets or its debt, by the same rule. It refuses,
by name, a loan that holds no basket or carries no record, and an asset
with no price is never counted as worth nothing; an asset whose amount is
zero is simply worth nothing.

The opening steps (part A3) and the basket close-out (part C) call these
reads; nothing opens a basket loan yet.
