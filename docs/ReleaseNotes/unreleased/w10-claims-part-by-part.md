## Claims are paid part by part, and money held for a borrower always has a place (PR #5309)

A refused payout stops nothing else. Money a sale leaves over for the borrower's side of a loan is held in the borrower's vault, as before. When the token refuses that vault, it is held in the lender's vault instead, under a lien of its own, until the borrower's side collects it. A record on the loan names whose vault holds it, and the money can never be withdrawn, lent or claimed by that vault's owner.

A claim now pays each part it owes separately: the final claim, amounts held while the loan was open, the collateral, and what a basket close left. A part the token refuses stays on record under its lien, the other parts are paid, and the position token stays with its holder. The holder claims again for the rest, and the loan is settled when the last part is out. If every part is refused, the claim says so and names the asset. A lock, a sanctions flag, a short delivery or too little gas is never treated as a refusal.

How the funds move: a held amount goes straight from the settling step into the vault that holds it, stated by one event with the vault's owner, the amount and the reason the first vault refused. The claim moves it from that vault into the holder's own vault, measured on arrival, with its own event. A new read lists every part a side is still owed, what it is for, where it waits and how much.

A sale that succeeds during a claim now leaves the borrower's part on the same record as every other sale, so the borrower's claim screen reads one place.
