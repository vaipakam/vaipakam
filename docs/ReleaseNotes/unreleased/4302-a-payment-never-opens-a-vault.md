## Thread — A payment never opens a vault for the one it pays (#4302)

Some payments used to open a vault for a wallet that had none. Now no platform step does that. A step opens a vault only for the wallet that sent it. A payment to a wallet without one is not made: what it is owed stays on record, and its own claim opens the vault and collects it.

Repayments, defaults and other closing steps still complete, because the borrower's and the lender's vaults exist since the loan was opened. A step that would make a wallet without a vault a party to a loan is refused by name, and the previews say so first. The wallet can open its vault and take the step in one transaction. An integrator's payout account needs a vault before it registers.

No amount changes. Only when, and by whose step, a vault is opened does.
