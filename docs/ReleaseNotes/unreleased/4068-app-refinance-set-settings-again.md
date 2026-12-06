## App — set a borrowing's settings again after a refinance (batch 2026-11)

A refinance closes the old loan and opens a new one. A borrower's standing
settings (collateral top-ups, interest and due-date payments from the reserve,
the exit instruction and automatic extension) belong to the borrowing the old
loan counted in, not to the loan, so the new loan starts with none. The loan
page of a loan a refinance opened now shows the borrower-position holder that
borrowing and its settings, and offers the one step that adds the new loan to
it. Nothing is copied or signed again and nothing happens on its own: the
borrowing's own settings act on every loan in it.

The card finds the earlier loan from the refinance event in the transaction
that opened the new loan, read from the chain's receipt, and finds the
borrowing from the membership history filed under the earlier loan. It never
asks the chain which borrowing the earlier loan counts in now, because a closed
loan counts in none. Before the holder confirms, the card lists every setting
that will act on the new loan with its figures, says that adding the loan
moves no funds, and says plainly that until it is added the new loan has no
standing settings.

When the owner's account is protected and adding the loan would loosen its
settings, the contract makes the change wait the protection delay. Loosening
is measured against the settings the loan has now: a sale instruction it does
not have, or one that acts sooner, more widely or in a fast market, and
renewal limits switched on or allowed a higher highest rate. The card applies
that same whole rule, written once for the app as the contract writes it
once, so it never omits the wait for a borrowing whose only new setting is
automatic extension. It says so before the step, then shows when the change can complete and offers
the completion once it is due, or a cancel. A lock of the protected vault
cancels a waiting change; the card then offers the step again. While the
vault is locked a change that would wait is refused, and the card names that
refusal as the lock rather than showing a bare error. A borrowing on
a different pair, or one another account owns, is named and not offered.
Every refusal (a setting that cannot act on this loan, a lock, a pause, a full
queue of waiting changes) is the contract's own, read by simulating the call
before the wallet is asked.

Advances #4068.

> Caveat: covered by unit tests only so far; an Anvil drive needs an indexer stub answering per-loan activity and a borrowing with settings set before the refinance.
> Caveat: when the indexer cannot answer, the card says it could not check, rather than showing nothing.
