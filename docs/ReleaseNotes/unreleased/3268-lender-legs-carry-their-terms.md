### Every lender payment states what it is for and how much of it is principal (#3268)

Advances #3268.

Every payment owed to a loan's lender side now leaves through the one settlement
host, and every one of them carries its terms: the loan, the lender's position
token, the purpose of the payment (today always a repayment), the asset, the
amount, and the part of that amount that repays principal. The host refuses
terms that name another position token, carry no purpose, or claim more
principal than the payment holds. Each payment states the same terms in one
event, `LenderLegPaid`, with the payer and whether the payment was delivered or
left waiting in the payer's vault.

The routes that used to pay the lender side outside the host now go through it:
the discounted liquidation's lender share and the fallback retry's lender share
(both left waiting in the vault the money came from when the token refuses the
lender's vault), and an internal match's principal leg (vault to vault; a token
that refuses it undoes the match, which is optional, so nothing waits).

A payment the token refuses waits in the payer's vault as before, and its
record now keeps the purpose and the principal part with the amount. A waiting
record on a loan that stays open takes only payments of the same asset and
purpose, and its principal part adds up across them. The lender's claim now
moves a waiting payment after the claim-time fallback resolution rather than
before it, so a share the fallback retry left waiting in that same claim is
moved before the payout instead of being looked for in the lender's vault.

The in-kind default's collateral move and the fallback's collateral slices are
unchanged: they hand the lender collateral, not a payment, and are the in-kind
ending the receipt work will name.

An in-place extension's interest to the lender side now goes through the same
host. Open seller claims are paid first, then the holder's share reaches the
holder's vault; a token that refuses it undoes the extension, which is
optional, so the loan keeps its date. A refused collateral hand-over in kind
now waits with a mark that says it is collateral handed over, not a payment.
