## Indexer, agent and app — off-chain signature checks accept accounts not deployed yet

Every off-chain check of a wallet's signature now goes through one shared rule in the shared library. A plain wallet signature is checked locally, with no network call. Anything else is decided by one read-only simulated call on the right chain, which runs the standard universal signature validator without deploying it. That one call answers for a deployed contract account (EIP-1271) and for an account that does not exist on chain yet, whose signature carries the call that would create it (EIP-6492). Nothing is sent and nothing is written.

The check has three outcomes, not two: yes, no, and "could not check" (the endpoint failed, timed out, or serves a different chain). A blind service never tells an account its signature is bad. The agent's Telegram link and diagnostics erasure accept both kinds of contract account.

The signed-offer book is different, because what it stores is later replayed to the contracts, and the contracts accept EIP-1271 signatures but never read the EIP-6492 wrapper. So the book stores only a signature the contracts accept as stored. A plain wallet signature works as before. A contract account's signature is checked by the simulated call. A wrapped signature from an account that already has code on that network is unwrapped, and the inner signature is checked and stored. A wrapped signature from an account with no code yet is refused with "this account is not set up on this network yet; set it up, then post again" (409 `account-not-deployed`), and nothing is listed. The order ticket shows that sentence.

A failed check answers 503 `signature-check-unavailable`, never "bad signature". A signature that is not a plain wallet signature costs the intake one or two reads, metered by the existing per-caller limit.

Closes #4233. Advances the #4203 condition. The #4201 safety-step intake should use the same shared check when it is built.
