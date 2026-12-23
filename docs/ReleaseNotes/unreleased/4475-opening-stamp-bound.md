## Auto-lend — the borrower's bound on a loan's opening stamp (PR #4944)

When a loan opens, it records the collateral's liquidation line and the
liquidation discount it will use for its whole life. Both come from the
collateral's market depth at that moment. Until now the borrower agreed to
an offer without any say over those two figures, so a loan could open on a
lower line or a larger discount than the borrower saw when they signed.

Every way a borrower agrees to a loan now carries a bound: the lowest
liquidation line and the largest discount they accept. A borrower offer
(posted or signed) stores it, a borrower accepting a lender, collection or
signed lender offer signs it in the accept terms, the instant market takes it
per call, and a collateral swap takes it on the call. Loan creation checks
the stamp against the bound in one place, where the stamp is written, and
refuses with `OpeningStampBelowBound`, naming the stamped figures and the
bound. In the instant market a source that would break the bound is skipped
and reported like any other refusing source. A handover moves no stamp, so
it carries no bound.

A loan whose discounted liquidation route is closed has no discount, and so
always meets a discount bound. "No bound" is the explicit pair of 0 and
10000; a zero discount ceiling refuses every loan with a discounted route, so
a caller that forgets to set the bound fails closed instead of opening
unprotected.

A new view, `getOpeningStamp(collateralAsset)`, reports the figures a loan
opening now would record, and the collateral-swap preview reports the
figures after the swap, so apps can fill the bound from what the borrower
was shown.

The signed types change: the accept terms, the signed offer, the signed
offer set and the Permit2 witness each gain the two fields at the end, so
signatures made before this change do not verify. That is fine at the fresh
deploy. The off-chain signers (the shared wire format, the indexer's book,
the test harness, both apps) are updated; the apps sign "no bound" for now.

The keeper's matcher reads each collateral's opening stamp once per pass
and leaves out a borrower's offer whose bound the stamp would miss now, so it
does not pay for a preview or a match that would be refused.

To make room, the cadence rule's two Diamond-only checks moved, unchanged,
from the offer preview facet to their own facet, `CadenceAdmissionFacet`.

Advances #4475.

> Caveat: the apps sign "no bound" until their own follow-up fills it from the preview and shows it in plain words; until then a borrower using the apps has the same protection as before this change.
> Caveat: an offer edit keeps the bound the offer was posted with; changing it means cancelling and posting again.
