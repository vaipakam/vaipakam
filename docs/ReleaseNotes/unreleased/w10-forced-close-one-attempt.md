## Close-outs: a sale is one attempt, and the fallback starts where the collateral stands

A liquidation or a time-based default sells the collateral in one attempt.

- When every route fails, or the collateral's token refuses to leave the borrower's vault, the attempt is undone whole. The collateral never leaves its vault or its reservation for the loan.
- Such a failed sale follows the rule every failed sale follows: the first one is only recorded, and the fallback opens once a later attempt fails at least the waiting span after it. Until then the loan stays open and the borrower can repay it.
- When the fallback opens, the loan enters it with the collateral in place. No token moves, so a token that charges a fee on each transfer charges nothing there. The step asks that the vault really holds the whole collateral under the loan's reservation.
- A basket follows the same rule asset by asset: an asset that can't be sold is undone alone, nothing after it is sold, and what the earlier assets raised is booked as usual.
- When a position has changed hands and its collateral or held money can't follow it to the new holder's vault, that side stays where it is and the close goes on from there. The new holder's claim is paid from that vault.
- A part of the collateral whose token still refuses at the fallback's dated end stays reserved for the side it belongs to, and is released later.

Funds: the only movements are the ones a sale that succeeds makes. A failed sale and the fallback's entry move no token; the entry is stated by the custody event with the whole collateral.
