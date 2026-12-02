## Indexer, agent and app — off-chain signature checks accept accounts not deployed yet

Every off-chain check of a wallet's signature now goes through one shared rule in the shared library. A plain wallet signature is checked locally, with no network call. Anything else is decided by one read-only simulated call on the right chain, which runs the standard universal signature validator without deploying it. That one call answers for a deployed contract account (EIP-1271) and for an account that does not exist on chain yet, whose signature carries the call that would create it (EIP-6492). Nothing is sent and nothing is written.

The check has three outcomes, not two: yes, no, and "could not check" (the endpoint failed, timed out, or serves a different chain). A blind service never tells an account its signature is bad.

The agent's Telegram link and diagnostics erasure already accepted contract accounts and now share this rule. The indexer's signed-offer intake accepted ordinary wallets only; it now accepts contract accounts and accounts not deployed yet. It answers 503 `signature-check-unavailable` when the check could not run. A signature that is not a plain wallet signature costs the intake one simulated call, metered by the existing per-caller limit.

The contracts accept EIP-1271 signatures but not EIP-6492 ones: they never read the wrapper. So an order signed by an account not deployed yet passes intake but does not pass on chain as posted. The intake's answer says so with `signedBeforeAccountDeployed: true`, and the signature is stored exactly as posted. How such an order reaches a fill is an open design question.

Closes #4233. Advances the #4203 condition. The #4201 safety-step intake should use the same shared check when it is built.

> Caveat: a signed offer from an account not deployed yet is listed but does not fill on chain as posted.
