# Opening-fee slices: a party is whoever holds a side now

Advances #4226.

The opening fee pays a matcher slice only to a matcher who is not a party to
the loan, the integrator slice only when neither side is the integrator, and
the inviter slice only when the inviter is not the lender. Those checks
compared the caller against the wallets that created the offers. Since an
offer's position token can move before the fill, the side it opens belongs to
the token's holder, not its creator, so a holder could match its own held
offer and be paid the matcher slice as if it were a third party.

Each check now treats as a party every wallet on either side: the holder of
the lender position, the wallet whose vault funds the loan, the holder of the
borrower position and, on a borrower offer, its creator whose vault posts the
collateral. A slice refused for this reason stays in the remainder, half to
the treasury and half to the reserve, and the loan opens as before.

Found in review of the W9 automation-notice change (Codex, round 1).
