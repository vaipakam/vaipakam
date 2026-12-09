## Cash-out — preview a part repayment from collateral before selling (#3186)

`previewSwapToRepayPartial` answers what selling a given amount of collateral to repay part of a loan would book now: the expected proceeds at the oracle price and the least the sale may deliver under the slippage cap; the interest charged (with any late fee), its treasury and lender shares, the principal retired and the principal left; what is held for the borrower position above both; and the principal a sale at the floor would retire. A sale the route would refuse is reported as that refusal instead.

The sizing is one rule shared by the preview and the sale, so the two cannot disagree. The preview states what it does not cover: who may run the sale and the checks made after it (health factor no worse, loan-to-value back inside the loan's opening limit). The loan's term and due date do not change.

Closes #3186

The settlement of a part repayment from collateral (sizing the proceeds by that rule, the treasury share, what is held for the lender and borrower positions, the principal and collateral reductions, and the checks after the sale) moved to its own facet, the swap-to-repay settlement facet, beside the preview, because the part repayment facet had run out of contract size room. The sale still runs and decides who may sell exactly as before, then hands the measured proceeds to the settlement in the same transaction; no tokens move between the two, and the events are unchanged.
