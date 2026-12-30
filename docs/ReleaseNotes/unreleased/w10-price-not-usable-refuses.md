## Openings — an asset whose price can't be used now is refused, not treated as unpriced

A step that opens a position asks whether each asset is liquid. That question now has three answers instead of two: liquid, not liquid, and "its price can't be used at this moment". The third one refuses the step and names the asset.

- Posting an offer, changing its amount, accepting, matching, borrowing on the instant market and opening an auction loan all ask the same read, so all give the same refusal. The same call goes through once the price can be used again.
- Two situations count as the third answer that were read as "not liquid" before: a network outage and the time just after it, and a price that is out of date.
- The refusal covers every loan with such an asset, including an NFT rental or a loan with an NFT leg, because the outage affects all prices.
- Repaying and claiming don't ask this question and stay open. A default that needs the answer waits, and goes through once the price can be used.

A second read gives the answer without refusing, for pages that show it.
