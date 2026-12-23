## Basket loans: closing in kind when a collateral token cannot be sold (#4537 part C4) (PR #4944)

When a basket loan is liquidated or defaulted and one of its collateral tokens finds no route that will buy it, the loan now closes in the same transaction instead of the whole step failing. The token is put back under the loan's hold in the borrower side's vault, no further token is sold, and every sale already made in that step stands: its proceeds pay the lender first, after the one capped reward, exactly as before.

What the lender is still owed, and the treasury's share on the principal, are then split over what is left of every token, leg by leg. Each token is priced once, by the same rule a single-collateral loan uses: a token with no price is left to the borrower whole, and a price that is not trusted stops the whole step, naming the token, so nothing moves. When the priced tokens cannot cover what the lender is owed, every token goes to the lender.

In that same transaction each token's treasury share leaves for the treasury (a share the treasury cannot receive waits under its own hold, as it does elsewhere), and the borrower's part is released to the borrower side's vault. Only the lender's part of each token stays held, recorded against the loan. The loan ends Defaulted. A basket has no retry, cure, match or dated end of this state.

The lender's ordinary claim moves every held part to the lender side's vault. A part whose token refuses the move stays recorded, and the lender position token is kept, so a later claim of those parts moves it once the token allows; the position token is retired with the last part.

Every movement is stated by its own event: the token put back unsold, the split per token (lender part, treasury share, borrower part), each treasury share taken, and each part handed over or kept. A preview shows the split before anyone acts. The new statement this depends on awaits the owner's approval before this part joins the basket branch.
