## Rate reference — a limit on what one collateral asset may carry (#4164)

No new loan may take the value pledged in one collateral asset past that
asset's exposure limit: a multiple (20 by default, admin-settable up to 100)
of the trade size its liquidity tier is measured at. The tier the limit sizes
from is the lower of the tier the asset measures now and the tier it has
proven over time; where either is none, the smallest probe size ($5,000) is
used. A loan that would cross it is refused as `ExposureLimitReached`, naming
the asset, the room left in the asset's own units and what the loan would
pledge. Loans already open are never touched: a fall in the tier can leave the
total above the limit, and then only new pledges are refused (PRC-540).

What counts is what a step adds. A refinance and a lender-sale vehicle count
only the increase over the loan they replace in the same asset; the obligation
handover asks only when the new borrower pledges more than the loan held, and
is checked inside the handover. Swapping a loan's whole collateral for
another asset is new exposure in the new asset and counts there in full: the
new asset's limit is asked after the sale, on the amount that arrived in the
vault and before the new lien is written, all in one transaction, so a
refusal undoes the sale. Releasing the old asset frees room only in the old
asset. A swap into an asset whose pledged record is short is refused; a swap
out of one goes through, because on that side it is a release. Adding
collateral, curing and repaying never ask (PRC-541).

The concentration ratio (the level a loan records and the High lowering of the
opening cap) now sizes from the same figure, which does not lapse when
readings stop. A lapse lowers the cap once, through the effective tier; High
does not lower it a second time. Caps and every other tier figure still read
the effective tier (PRC-522, PRC-526, PRC-610, PRC-615, PRC-630, PRC-632).

The accept, match and standing-intent previews ask the same rule through one
host, so each reports the refusal the opening would raise. The app can read an
asset's exposure (pledged, the tiers, the limit and the room) and whether a
given amount fits.

> Caveat: at a fresh deploy no asset has a proven tier, so every asset's limit is the floor ($100,000 pledged) until its tier is proven.
> Caveat: alpha05 names the new accept and match refusal with plain copy; the room figure is not shown yet.
> Caveat: one borrower can fill an asset's whole room under the limit, and others then find none until loans close. The owner accepted this trade-off on 2026-12-09, together with a two-day warm-up before launch.

Closes #4164
