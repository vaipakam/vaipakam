## Thread — Grace-period sale orders on the loan page and in the indexer (#3334)

Every amount on a loan's page, shown or typed, is in the units of the tokens the loan itself names on the chain. The page reads those tokens once from the loan's record. Until that read answers, no amount can be typed, and a card that waits for it says so.

Inside the grace period anyone may post an order for a loan's collateral. The review of that order now depends on who reads it. The holder of the borrower position sees that the order offers their own collateral, how much, at what start and end price, and what a default does with what stays unsold. Another wallet sees that only its gas is at risk. A wallet whose holding could not be read is told that, with both cases.

A holder's own order holds back repayment, interest payments and added collateral until it is taken down, also after its end time and after the position moves. The card and the order's review both say so for as long as the order is recorded. An order posted by anyone keeps its own line: a repayment, an interest payment or added collateral takes it down.

In the indexer, an order that ended stays ended when its posting is read again. Only a later posting opens it, and an earlier ending never ends a later posting.

No contract and no movement of funds changes.

The loan page keeps the loan's tokens up to date while it is open. A loan's collateral can be exchanged for another token, so the page reads the tokens again with every refresh of the loan. If the collateral token changes, amounts already typed for it are cleared, and adding or taking back collateral checks the token once more before the wallet is asked to sign. An amount of collateral is shown only with the token it was read with.
