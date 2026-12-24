## alpha05 — pay from your own vault (PR #5161)

Repaying a loan in full, paying part of it and adding collateral can now be paid from the payer's own vault as well as from the wallet. The review offers the choice only for a token loan whose borrower side the payer holds, and it states what the vault can pay now. Paying from the vault asks for no token approval and takes nothing from the wallet. The review says that no approval caps such a payment: one that confirms later takes what is owed then, as long as the vault can pay it.

A repayment from the vault opens once the borrower side has been held for the withdrawal delay; the review says when it opens, and the wallet stays open meanwhile. A locked account pays only from a wallet. Adding collateral from the vault does not wait for the delay.

The choice is read again just before sending, and the outcome is measured from the protocol's own record of the vault payment. A payment that confirmed after the time the review covered is shown as paid, and the finish card says so. While Confirm checks the review one last time, every choice in it is held, on every screen, so what is sent is what was confirmed.

Advances #4211.
