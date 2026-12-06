## Cash-out — what is held for the lender position is readable (#3183)

`getHeldForLender` on the claim reads states, per loan, what an open loan has paid toward the lender position and is holding in the stored lender's vault (interest, part repayments, a rental's daily rent): the asset, the amount, the flagged party it is reserved for when the holder was flagged at a payment, and whether it can be released now. An app can show the held balance as a figure instead of as unknown.

Closes #3183
