## Thread — the app signs accepts in the acceptor's own vault (#3379 B3 part 2c-2)

Since part 2c-2 the contract no longer checks an accept signature in a domain of its own. The acceptor proves the accept to their own vault, the same way an offer post is proven: the signature is an "Accept" commitment in the vault's domain ("Vaipakam Vault", version 1, the acceptor's vault as the verifying contract). It carries the vault header (the nonce, the deadline and what the accept sets aside) and then every accept term except the acceptor, the nonce and the deadline.

The shared library gains one builder for that commitment, used by the connected app and by every test driver, so the field list exists in one place. A test reads the contract's own type string and the accept's ABI and fails if either drifts. The rule for what an accept sets aside mirrors the contract's: only a borrower taking a token lender offer sets aside its collateral.

The connected app signs both accept routes (the direct accept and the signed-offer fill) this way. A wallet with no vault yet signs against the address the accept will create it at, so there is still no separate vault step. The e2e desk driver, the live seed and refinance drives (whose write plans now expect the lender's vault domain and refuse any other) and the Anvil harness sign the same way.

The Advanced user guide's two sentences naming the old signature domain now name the vault's, in every language.

Advances #3379. The alpha05 app's accept signer is updated separately.
