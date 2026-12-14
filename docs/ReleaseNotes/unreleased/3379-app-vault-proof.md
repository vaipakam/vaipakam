## Thread — Offer posting in the app signs the vault commitment (PR #4559)

Since the vault commitments of #3379 (part 2c), a new offer is posted only with the creator's own proof: a signature, made in the creator's own vault, over exactly the offer and over what the offer sets aside in that vault. The connected app now asks for it on every route that posts an offer: the offer form, the Rate Desk ticket, the refinance request (alone and in a batch) and the NFT listing. The wallet shows one extra free signature, named "Sign the offer you just read", between the approval and the post.

A first-time creator has no vault yet, and the signature has to name the vault's address, which the app cannot work out in advance. So the app first sends the one-time vault creation, which moves nothing, and says so as its own step. A suggested contract view that returns a creator's future vault address would remove this step.

When the wallet has a standing Permit2 approval, the post still takes one transaction: the Permit2 signature now names the creator's vault as the receiver and carries the commitment as its witness, so the same signature is the proof. The separate posting entry that took a Permit2 signature is gone from the contracts, and the app no longer calls it.

A refinance request sets nothing new aside, because it carries the loan's own collateral over. Its commitment says so (an amount of zero), which is what the vault checks. A batch refinance asks for one signature per loan before its single transaction.

The dry runs that check an offer before it is posted still reach the book and Terms checks: for the check only, they place a stand-in signer at the creator's address, so the placeholder proof does not stop the check early. Nothing is signed or sent by a dry run.

The live test drives for the refinance and the illiquid-collateral seed now expect the vault creation (only when needed), the commitment signature in the borrower's vault, and a post carrying exactly that signature.

Advances #3379. Lands in the same wave as the contract change (#4557); the alpha05 side is its own change (#4558).

> Caveat: no browser test drives a first-time creator's vault creation through the app, or a batch refinance's per-loan signatures.
