## Auto-lend — basket loans, part A1: the record and the one collateral reader (#4537)

A loan or an offer can now carry a basket record: two or three ERC-20
collateral legs, each with its asset, its amount, the cap stamped at
opening and the lender's own cap. Nothing creates one yet; offers,
acceptance and matching come in the next part. Whether a loan or offer is
a basket is read from that record itself, so no separate field can
disagree with it.

Every read of a loan's or an offer's collateral now goes through one
library, which answers for a single collateral as before and refuses a
basket by name, naming the step that asked. So a step that has not been
taught about baskets stops instead of acting on an empty single
collateral. A new pre-deploy check reads the compiled syntax tree and
refuses any collateral read outside that library, and the existing
collateral-writer check now also refuses any touch of the leg records
outside it.

A new switch admits basket offers and loans. It ships off. Turning it on
is the administrator's (behind the timelock once handed over); turning it
off is the administrator's or the pauser's, at once. Two new reads state
how a loan's or an offer's collateral is held: single or basket, with its
legs.

Routing every read through one place cost bytes in the facets closest to
the size limit, so one offer-building step moved from the offer book
facet to the offer creation facet, under the same selector, and a few
repeated reads were folded together. Every facet stays under the limit.

Advances #4537.
