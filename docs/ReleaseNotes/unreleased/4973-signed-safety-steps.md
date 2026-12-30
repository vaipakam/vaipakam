## Signed safety steps: someone else may pay the network fee

A holder can now sign one of three steps, and any wallet may send it and pay
the network fee: repay a loan from their own vault (in full or in part), add
collateral from their own vault, or collect a repaid loan's side into their
own vault. A signed step is the signer's own step: every balance, claim and
wait reads as if the signer had sent the ordinary step. One extra event names
who sent it.

**Where the money goes.** A repayment and a top-up take only the signer's own
free vault balance, and a repayment never takes more than the most the signer
allowed. A claim pays the position holder's own vault. The sender chooses
nothing but the moment and is paid nothing.

**What each message says.** It names the loan, the token and the amounts, has
a last second, and works once. A signer can cancel a message before it runs. A
claim also names how often the position had changed hands, so it ends for good
when the position moves.

**What stays as it is.** All the ordinary step's rules apply to the signer:
the wait of a newly held position, the account lock, the screens and the
lender's agreement to part repayments. Signed claims work only for loans that
were repaid, and only while collections run by others are switched on.
Repayments and top-ups stay open in a pause.

A preview for each step says what it would meet now and, where the refusal
lifts by itself, when.

Advances #4973 (#4201).
