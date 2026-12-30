## Thread — Change a loan's terms from its page in the main app (PR #5309)

The page of an open loan now has a card for changing its terms with the other side. It shows what each side has agreed to, from when that agreement counts and when it ends. Either side can name a new interest rate, a later due date or both, or agree to what the other side named.

Before anything is signed, a review states the terms before and after, what is owed now and at the due date, the interest, any late fee and the opening fee paid at the change, what leaves the borrower's vault and from which part of it, and what the lender's side receives. The borrower sets the most that may leave the vault. The review also says whether the step changes the loan at once or only records the agreement.

A rate far from the average has its own confirmation. For a loan that is late, the card states the least number of days to add so that it is on time again, counted from the end of an account's waiting time where one applies, and a new rate alone is not offered.

The app reads everything again when the person confirms. If the loan, an agreement, a date, a fee or a waiting time moved, it asks for a new look instead of sending. It then checks that the signed step would do what was reviewed. When it is done, the card states from the transaction itself what left the vault.

Taking an agreement back is always offered while one stands, also when the figures cannot be read. On a network whose contracts do not have the change yet, the card is not shown.

This advances issue #4192.

> Caveat: the card has not been driven against deployed contracts; that waits for the fresh testnet deploy.
