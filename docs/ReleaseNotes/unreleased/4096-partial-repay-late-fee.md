## Desktop — Partial repayment after the due date pays the late fee (PR #4096)

A borrower who repaid part of a loan after its due date used to retire
that principal without the late fee the loan had started to carry. A full
repayment charged it, so splitting a late repayment into parts avoided it.

Both partial routes now charge the late fee on the principal they retire:
a partial repayment from the wallet, and a partial swap-to-repay from the
collateral. The fee is the loan's late-fee rate at that moment, applied to
the retired principal only, through the same rule a full repayment uses.
It is booked with the interest the payment settles, so the treasury share,
the lender's yield-fee discount and any earlier seller's claim follow the
usual rule.

A partial payment that charges a late fee states it in a new event naming
the principal retired, the fee and the time the fee started to run. The
app sizes the approval for a late partial repayment with the same rule, so
the payment does not fall short by the fee.

Advances #3819.
