## alpha05 — Sell now lists every buyer and sells through the lender's one door (PR #4419)

The "Get cash from this loan" door used to offer one buyer for "Sell now": the
first Auto-lend that would take the loan over at face value, or else the first
standing buy offer. It never looked at Auto-lends that buy existing loans at
their own price, and it chose for the lender.

It now reads every kind of buyer the protocol's cash-out door knows: Auto-lends
with the takeover consent, Auto-lends that buy loans, and standing buy offers.
It asks the door's own preview what each one would pay into the lender's vault
now, and lists them by that figure, with who each buyer is, what it costs in
interest difference and any held funds that move with the position. A buyer
that would refuse is listed with the protocol's reason. When there are more
candidates than the page reads, it says the list may be missing one.

The sale is one transaction through the door's `sellNow`: it tries up to eight
buyers in the order shown and stops at the first that pays at least what the
best one paid in the review. If none does, nothing moves. The review names the
first buyer, the least the lender receives, and how many others are tried. The
receipt states what the transaction measured into the vault.

The page states the figures and does not recommend a buyer.
