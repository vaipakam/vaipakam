## Offers — four reads and one signed fill moved to new hosts, selectors unchanged (PR #4944)

To make room for the due-by date and the signed list offer, five functions moved between facets. Each keeps its selector, arguments and result, so a caller reading through the combined Diamond ABI sees no change. A caller that reads through one facet's ABI must switch to the new host's ABI.

The match preview, `previewMatch`, is now on its own `MatchPreviewFacet` (it was on `OfferMatchFacet`). The cadence preview, `previewCadenceAdmission`, is now on `CadenceAdmissionFacet`, beside the rule it previews (it was on `OfferPreviewFacet`). The transaction value an identity check reads, `calculateTransactionValueNumeraire`, is now on `OfferAcceptTermsFacet` (it was on `OfferAcceptFacet`), and the accept and its preview now value a fill through one rule. The signed collection offer's fill and its fill key (`fillSignedCollectionOffer`, `signedFillKey`) are now on `SignedCollectionOfferFacet` (they were on `CollectionOfferFacet`).

The signed offer's taker rule (the named wallet, the wallet list and the two stage times) is now answered by one host on `SignedOfferFacet`, which every signed route and its preview ask, so the rule cannot differ between routes.

The keeper and the alpha05 app read the moved previews from their new hosts. No funds move differently.

Advances #4734 and #4810.
