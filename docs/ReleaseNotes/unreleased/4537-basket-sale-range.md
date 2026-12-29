## How much of each asset a basket sale may sell (PR #5309)

When a loan backed by several assets has to sell collateral, each asset is
sold only for what is still needed. Whoever runs the sale builds a swap quote
for each asset beforehand, so the sale accepts a small range of amounts.

The least is unchanged: the amount that is sure to cover what is still
missing after the earlier assets were sold. The most is now judged over the
whole sale, the way a loan backed by one asset is judged: everything sold,
each amount at its lowest accepted price, is worth at most what is needed plus
2%, and never more than is pledged. Before, the most also moved with what the
earlier asset happened to raise, so a quote built from the preview could be
refused although every swap went well.

The 2% is counted once, however many assets are sold, including when a partial
sale goes on to close the loan. Where the money goes does not change: the
lender side is paid what it is owed, the fee is on the debt, the caller's
reward stays within its limit, and any extra belongs to the borrower side.

A liquidation of such a loan either sells part of it and leaves the loan open,
or closes it. The chain now decides which one from its own preview before
anything is sold, and the preview tells the caller which quotes to send. The
liquidation's partial sale moved to its own module, so each part stays within
the contract size limit.

After a partial liquidation brings a loan's health back to 1, the record of
earlier failed sales for that loan ends, for loans with one asset or several. A
later fall in health starts a new record.

The launch check for loans backed by several assets now asks for this too, and
expects every step to work on test networks as well as main networks.

Advances #4537.
