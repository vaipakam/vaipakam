## A sold collateral NFT leaves every record of the vault

When a listed collateral NFT is sold, the seller's vault now states the sale the same way whichever listing sold it. The sold lot is booked out of the vault once: for a listing on an open loan, for a listing on an offer that became a loan, and for a listing on an offer nobody has taken yet. This holds for single NFTs and for multi-unit (ERC-1155) lots.

The sale also ends the lot's role as security for the loan in the same transaction that repays the loan. A second loan secured by more units of the same token keeps its own lot, and its lender receives that lot if the second loan defaults.

One collateral carries one listing at a time. That rule is asked at one place, for every step that opens a listing on a loan: a fixed-price listing, a falling-price listing, a match with a marketplace offer, and the listing anyone may post in the grace period. While a listing posted on the loan's offer is live, each of these is refused by name, and its seller can end that listing first.

No event, entry or price changes.
