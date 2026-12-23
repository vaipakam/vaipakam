## Alpha06 — Borrowing across offers and repaying several loans (PR #4953)

A borrower can review eligible direct offers together. Alpha06 checks the total collateral approval, collects the required signatures and simulates the full transaction. If one acceptance fails, none of the loans opens. Separate confirmations remain available and can leave earlier loans open (#4714).

The route review also compares eligible direct offers with instant Auto-lend slots. It shows the cost, collateral and terms of each resulting loan. Borrowers can compare total cost and the number of loans. A mixed fill can leave separate loans outside the same borrowing. When eligible, the receipt offers a separate grouping transaction (#4769, #4771, #4781).

For a verified borrowing, one reminder lists the parts and the earliest deadline. Repay all parts checks membership again before submission. Each loan retains individual repayment controls and its own risk alerts (#4750, #4762).

A borrower can restrict a request to fills during the current UTC day so the whole-day term lands on the selected repayment day. A remaining amount can become a new draft after expiry. The shortfall view compares a borrowing’s collateral reserve with its target and prepares an amount within the available wallet balance. Funding still needs confirmation (#4721, #4726).

The separate designs in #4725 and #4782 describe additional permissions and grouping at opening. Those proposals do not grant permission or turn on automation.
