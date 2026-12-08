## Pay from your own vault in alpha05

Repaying a loan in full, paying part of it and adding collateral can now be paid from the payer's own vault as well as from the wallet. The review offers the choice only for a token loan whose borrower side the payer holds, and it states what the vault can pay now. Paying from the vault asks for no token approval and takes nothing from the wallet.

A repayment from the vault opens once the borrower side has been held for the withdrawal delay; the review says when it opens, and the wallet stays open meanwhile. A locked account pays only from a wallet. Adding collateral from the vault does not wait for the delay.

The choice is read again just before sending, and the outcome is measured from the protocol's own record of the vault payment. The loan activity list names the two new kinds of entry: a repayment paid from the vault and collateral added from the vault.

Closes #4211
