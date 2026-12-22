## Thread — Adding to a lending balance and funding a reserve sign the vault commitment (PR #4612)

Since the vault commitments of #3379 (part 2c-3a), money is added to a lending balance, and a borrowing's reserve is funded, only with the owner's own proof: a signature made in the owner's own vault over exactly the asset and the amount, and for a lending balance also the renewal terms the balance will stand under. The two apps now ask for it wherever they make those steps.

In alpha05, setting up Auto-lend with money and adding money to a running Auto-lend both show a new part of the form, "Lending repaid money again". The owner types the most that may be kept lending by putting repaid money back; the app never fills it in, not even from the terms signed last time, and the step cannot be reviewed until it is typed. Typing 0 states that no renewal is wanted, but for now the vault only records that limit, and the Auto-lend's own setting for lending returned money again (called Reinvest in alpha06) decides whether that happens. Above 0, the owner also says whether interest may be put back too and the last day it may happen. The review lists these terms as binding rows and says that they replace the terms signed before for that asset's balance. A change that adds no money signs nothing and asks for none of this.

In the connected app, funding the payment reserve from the auto-extension card asks for the reserve signature between the approval and the transaction.

The wallet shows one extra free signature on each of these steps, which the review counts among its prompts. The review's dry run assumes the signature, so every other check runs before anything is signed. The signature moves nothing, is good once, and lapses with the transaction's deadline.

The test scenarios now sign the same commitments through one shared harness step, and the live auto-extension driver expects the reserve signature in the borrower's vault and a transaction carrying exactly that signature.

Advances #3379. Lands with the contract change in the same wave branch.

> Caveat: the vault records the renewal terms but does not yet enforce them; keeper renewals stay platform-written until the next step of #3379. The relend choice on an Auto-lend slot is separate from the renewal limit, so once the vault enforces the limit, a limit of 0 stops renewals even with relend on.
> Caveat: these steps use the signature route only; the one-signature Permit2 route that offer posting has is not wired for them yet.
