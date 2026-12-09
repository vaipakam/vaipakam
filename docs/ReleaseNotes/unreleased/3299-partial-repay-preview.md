## Cash-out — preview a part repayment before paying (#3299)

A borrower or an app can now ask what a part repayment would do before sending it. `previewPartialRepay` on the periodic-repayment facet answers with the refusal the payment would meet now, or, when it would go ahead, the interest it charges (including any late fee past the due date), how that charge splits between the treasury and the lender side, the total that leaves the payer, and the principal (or rental days) left afterwards.

The refusals and the charge are one rule, shared by the preview and the payment itself, so the two cannot disagree. The payment's own checks were moved onto that rule unchanged in substance; the "retires the whole principal" refusal is now raised before the health-factor read instead of after it.

The preview says what it does not cover: who may pay, the payer's balance and approval, the health-factor check, and which periodic-interest periods the payment closes. The treasury and lender split is reported before any lender yield-fee discount, with a flag saying whether one may apply; a discount only moves part of the treasury share to the lender side, so the payer's total is exact either way.

Closes #3299
