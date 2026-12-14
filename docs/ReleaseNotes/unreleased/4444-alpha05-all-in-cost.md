## alpha05 — what a borrowing costs in all, as one yearly figure

The borrower's reviews showed the interest rate and the loan initiation fee apart, and nothing joined them. On a short loan the fee can weigh more than the interest, and two figures side by side do not show that. Each borrower view now carries one more line, "All in, a year": about X% a year, simple, if repaid on the due date, made of the interest at the agreed rate for the agreed term plus the fee, over the amount the borrower receives (the amount less the fee, the money in hand), scaled from the term in days to a 365-day year. It is not compounded, and it is rounded up to one decimal place so it never reads lower than the cost.

The line names the parts it is made of, and a tap opens the sum in words, one step per figure. Under it, always shown, is what it leaves out: the late fee if repaid late, the paid notification fee where the borrower turned it on, network fees and any change in the collateral's value. It also says how an early repayment changes it: with interest by time it costs less; with the full term's interest a full early close does not, though a partial repayment, where the loan allows one, still lowers the future interest on what it repays.

It appears on the review of taking a lender's offer (with the fee the protocol's preview gives this wallet, after any discount), on the instant borrow review (one line per loan, each at its own source's rate), on a borrower's own request before it is posted, and on an offer's page when the connected wallet would be the borrower of a plain loan. A refinance request gets no line: its new principal pays the old lender, so the borrower receives none of it. The last three use today's list fee and say that a fee discount can only lower it. It never appears on a lender's view: a lender's figure is what the loan pays them, which the lender screens already state.

When the fee rule cannot be read the line says "not known now" with the reason, never a figure; the rate and the fee rows stay as they were. The figure is worked out only from the reads each review already makes, so the existing check that refuses a signature when the fee or the fee rule changed since it was read covers it too. It is not compared with anything outside the platform.

Closes #4444.

> Caveat: the signed-order review on the desk shows the fee caps the order signs, not received figures, and carries no all-in line yet.
