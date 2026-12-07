## Keeper — the fee relayer for signed safety steps, intake and machine side

A position holder will be able to sign one typed message for one safety step
on one loan (repay, add collateral, or claim into the vault) and have it sent
by someone else. This change builds everything off chain except the call
itself: the shared admission rule, the agent's intake route and queue, and the
fee relayer that sends a queued message and pays its network fee. Design:
`docs/DesignsAndPlans/SignedSafetyStepDesign.md`. Advances #4201.

The agent takes a message at `POST /safety-step`, checks its shape,
recomputes its digest, checks the signature with the shared off-chain rule (a contract wallet's
through a read call), its deadline (at most an hour ahead) and that its nonce is unused,
and queues it. A signature wrapped for an account that is not deployed yet
(EIP-6492) is accepted only once the account has code on that network: the
wrapper is removed and the inner signature is checked and queued, because the
contracts read only that one. Before then the intake answers that the account
is not set up on this network yet. It is metered per address of origin and per signer, and stores
no address of origin. It refuses to queue, saying the relayer is not running,
unless the relayer reported itself armed on that network in the last ten
minutes, so the app never tells a holder a message is on its way when nothing
will send it. `GET /safety-step/<digest>` says where a message stands, and
`GET /safety-step/status` shows the relayer's address, balance, today's spend
and limits per network.

The relayer is a separate service on the keeper machine, built from the same
attested bundle, with its own env file, key and lease; the keeper never holds
its key and it never holds the keeper's. Each run it re-checks a message with
the same rule the agent used, simulates the call, and refuses one whose fee
would pass the per-send cap, today's cap, the balance it keeps, or the
signer's daily count. It records a reservation in its private spend ledger
before sending, and settles each send from its receipt. A send whose record
was lost is concluded only after the message's deadline, from its nonce.

The service is installed with every kit and enabled by no one; it ships
disarmed (`SAFETY_RELAYER_ENABLED`), sends nothing on a network without an
operator-set limits row, and sends nothing at all until the safety-step facet
exists and its interface is bound from the compiled facet. Runbook:
`docs/ops/KeeperMachine.md` §4b.

> Caveat: no message can be sent yet: the facet is not built, so every network reports itself unbound and the intake refuses to queue. Binding the interface and the permissionless-steps rows follow the facet.
> Caveat: clearing the off-chain databases in a restore resets the day's spend and each signer's count, so on that day the relayer may spend up to one more day's limit.
