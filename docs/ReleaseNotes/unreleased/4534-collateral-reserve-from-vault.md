## Borrowing — fund a collateral reserve from your own vault (PR #5309)

A borrowing's collateral reserve could be funded only from the owner's wallet. It can now also
be funded from the owner's own free vault balance. Nothing moves: the amount stops being the
owner's withdrawable balance and is reserved for the borrowing in the vault where it already
lies. With the existing reserve withdrawal, which returns an unused reserve to the owner's own
balance, the app can move an unused collateral reserve from one borrowing to another in one
signed batch, as the owner's own act.

The step follows the rule for collateral added from the vault. Only what the owner could
withdraw now can be reserved, never a loan's collateral, another reserve or money held for
someone else. A protected account reserves only from its Ready balance. A locked account
cannot reserve from its vault; funding from the wallet stays open. A wallet permit is refused,
since it would pull from the wallet. One event names the source, separate from the wallet
funding's event.

The payment reserve is not offered from the vault. A draw on it pays the lender without the
wait that a repayment from the vault takes, so funding it from the vault would carry vault
balance past that wait.

This is the first part of the shared top-up. Advances #4534.

> Caveat: the payment reserve stays wallet-funded only; the design question of a vault-funded payment reserve that keeps the repayment wait is open.
