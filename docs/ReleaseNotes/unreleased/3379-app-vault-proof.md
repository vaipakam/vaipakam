## Thread — Offer posting in the app signs the vault commitment (PR #4559)

Since the vault commitments of #3379 (part 2c), a new offer is posted only with the creator's own proof: a signature, made in the creator's own vault, over exactly the offer and over what the offer sets aside in that vault. The connected app now asks for it on every route that posts an offer: the offer form, the Rate Desk ticket, the refinance request (alone and in a batch) and the NFT listing. The wallet shows one extra free signature, named "Sign the offer you just read", between the approval and the post.

A first-time creator has no vault yet, but its address is already fixed: the platform creates every vault at an address worked out from the owner's wallet. So the app signs against that address, and the post itself creates the vault in the same transaction, before the vault checks the signature. There is no separate vault-creation step.

When the wallet has a standing Permit2 approval, the post still takes one transaction: the Permit2 signature now names the creator's vault as the receiver and carries the commitment as its witness, so the same signature is the proof. The separate posting entry that took a Permit2 signature is gone from the contracts, and the app no longer calls it.

A refinance request sets nothing new aside, because it carries the loan's own collateral over. Its commitment says so (an amount of zero), which is what the vault checks. A batch refinance asks for one signature per loan before each transaction. If a signature is declined after an earlier transaction of a large batch went out, the loans not yet sent are listed as left out with the reason, and the requests already posted still get their payoff permits.

The dry runs that check an offer before it is posted still reach the book and Terms checks: for the check only, they place a stand-in at the creator's address that accepts the placeholder proof and the new position token, so neither stops the check early. Nothing is signed or sent by a dry run.

The live test drives for the refinance and the illiquid-collateral seed now expect the commitment signature in the borrower's vault (the existing one, or the address the post creates it at) and a post carrying exactly that signature.

Advances #3379. Lands in the same wave as the contract change (#4557); the alpha05 side is its own change (#4558).

> Caveat: no browser test drives a batch refinance's per-loan signatures. A Safe whose other owners must still approve the signature cannot post yet (#4561).
