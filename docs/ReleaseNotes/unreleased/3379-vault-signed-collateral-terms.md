## Secured vault: the collateral row records the loan terms the borrower signed (PR pending)

When a borrower accepts a loan offer, they sign the terms in their own vault. Before this change the vault used that signature only to check the collateral being set aside. The loan the collateral backs (how much was lent, at what rate, for how long) was left as the platform's word, and nothing wrote those terms onto the vault's record at all. Now the vault reads the principal, the rate, the term and the full-term interest choice from the signed terms and writes them on the collateral row when it opens.

The platform then states the loan it actually opened, once, at the opening, and the vault checks that statement against what the borrower signed:
- the principal lent may be at most the signed amount (a ranged offer may lend less);
- the rate may be at most the signed rate, and the row keeps the signed rate as the highest the loan may reach;
- the term and the full-term choice must match;
- no fees may be added;
- the collateral may not be taken for a missed due date before the term ends.

Every statement also keeps the late-fee cap within the most any loan may carry on its principal, keeps the loan-to-value limit at or under 100%, and names the borrower's position token. A statement that breaks any of these is refused, so the loan does not open. The platform can no longer change the commitment a row stands under.

A collateral row opened another way (a match, a slot fill, a handover) still takes the platform's statement alone, with the same bounds, until a later step binds every opening to the owner's signed terms. The launch check carries a new row for this: a main network needs every collateral row bound, and it is refused until that later step ships.

Advances #3379.
