## Thread — A request read from the chain carries its due date (advances #4734, #4884)

A borrower's request may name the date it must be repaid by instead of a term. Its term is then the whole days left to that date. Lists the main app builds from the chain, such as the Rate Desk's order book and a wallet's own offers, now carry that date for each request, so they show and group it by the days left.

The list view on chain does not carry the date, so each request's date is read from its own record. If one cannot be read, the list falls back to its other source, as for any failed read. It never states the stored term as the request's term.

The shared package now has one reader for these dates, and one type that tells a date that was not read from an offer that has none.

The check that guards how terms are read now also covers records read untyped from the chain, offers built without stating their date, and the local test harness.
