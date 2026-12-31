## The app signs a rate-linked offer at the rate you reviewed (PR #5309)

Some offers follow a market rate. Their typed rate is only the maker's outer limit; the loan opens at the rate the market link gives when the offer is taken. The app showed and signed the typed rate. The contract reads the signed rate as the taker's own limit, so it refused the loan as soon as the market rate differed. No loan could open at a worse rate than the one shown, but the signature, and sometimes an approval's network fee, was wasted.

The review now reads the rate the loan would open at, shows it with a note that it is your limit, and works out the interest from it. You sign exactly that rate. If it moves against you before the wallet opens, the app stops and shows the new one. If it moves in your favour, the loan opens at the better rate. When the market rate cannot be used, the review says why and nothing is signed. Offers with a typed rate and no link are unchanged.

This covers taking an offer directly and filling a signed order. Offers backed by several assets already worked this way.

> Caveat: the offer lists still show a rate-linked offer's typed limit; the live rate appears once the offer is opened.

Advances #3635.
