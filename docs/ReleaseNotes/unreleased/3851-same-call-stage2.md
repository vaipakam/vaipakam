## Same-call loan creation, stage 2: fills no longer leave offers on the book (#3851)

A loan opened from an Auto-lend slot, or from the instant market, used to
create an ordinary offer for each fill, accept it in the same call and leave
its record behind. Each fill now builds the offer as a value and opens the
loan from that value directly. No offer record, offer id or position token
is created for the slot's side, and the loan records which kind of source
it came from on its opening record.

An offer id of zero now stands for "no stored offer" everywhere. Loan
creation, the fee step and the match core refuse to look up a stored row
under id zero, and the accept refuses an offer value whose creator is
empty. A stored offer and a built one go through the same checks.

The refusals an accept of a stored offer runs (is it open, may this caller
take it, does it match) move to the accept-terms facet, which the accept,
match, signed-offer and collection routes reach by one self-call each.
This brings the accept, match and collection facets back under the
contract size limit.

The curated facet refresh refuses a Diamond from before this stage: it
refreshes loan creation but not the accept or the fill hosts, so the
crossing is a fresh deploy or the all-facets refresh.

Advances #3851 (stage 2 of 5).

> Caveat: Slot and instant fills no longer emit offer-creation events; a reader that followed those fills through offers sees only the loan and its opening record.
