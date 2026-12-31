## An advance follows the funding slot's own terms (PR #5309)

An advance against a lender position now meets every term of the Auto-lend slot that funds it, as a loan opened from that slot does.

- The loan's loan-to-value now is at or below the slot's own limit.
- The loan is due within the slot's longest term, counted from now.
- A slot that lends for full-term interest only funds no advances.
- No payment for the position is still waiting in a payer's vault.

The preview names each refusal in the order the advance meets them. The advance's event also states since when the lent money had waited.

The admission rule and its previews moved to their own contract part, `LenderAdvanceRuleFacet`, because the rule and the opening step no longer fit in one. The calls and their answers are the same.

Part of #4530.
