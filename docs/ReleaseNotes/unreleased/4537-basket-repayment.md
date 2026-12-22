## Thread — Basket loans can be repaid, and the reads answer for them (PR #<n>)

A loan with a basket of collateral can now be repaid in every way a loan with
one collateral can: in full from the wallet, from the payer's own vault or
from the payment reserve on the due date, in part from the wallet or the
vault, and by an early close. Before this, each of those steps refused a
basket by name.

Every closing repayment gives the collateral back through one shared step. A
basket's assets go straight to the vault of whoever holds the borrower
position, one event per asset, and the borrower has nothing more to claim. If
that holder is flagged by the sanctions list, the repayment still completes
and the assets stay held until the flag clears. A part repayment moves no
collateral and needs no collateral price, so a missing price never stops a
borrower from paying down a loan. The payment reserve also pays a basket
loan's interest.

Settings that could never act on a basket loan are now refused when they are
set: the automatic extension limits of both sides and the lender's sale
instruction. Repaying by selling another asset from the vault stays refused
on a basket, by its own name.

Network totals, wallet summaries and a position's summary, picture and worth
used to fail when a basket loan was open. They now count or list every asset.
A value or a health figure is stated only when every asset in the basket has
a price. The position summary moved to the contract part that serves the
position's worth; anything that reads it by that part's own interface must
follow.

A new check lists every step whose code can refuse a basket and requires a
recorded decision for each one, so a step cannot be left out unnoticed again.
A network can also be asked which of the seven basic basket steps its build
carries. Baskets stay switched off everywhere until all seven are carried.

Advances #4537.

> Caveat: adding to, withdrawing from and selling a basket loan are still refused; they follow in the next parts.
