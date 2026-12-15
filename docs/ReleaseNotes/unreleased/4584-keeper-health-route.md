## Indexer: whether each keeper pass is on (#4584)

The indexer has a new public read, `GET /health/keeper?chainId=N`. For one network, it states whether each automatic keeper pass is on, as the keeper machine last reported it. The connected apps can then say whether, for example, the standing-instruction runner or the exit runner is active, rather than leaving it unstated.

Each row gives the pass's name, whether it is on, off or not known, when the keeper reported it, and the keeper build. If the keeper has not refreshed a row within 15 minutes, or three of the pass's own intervals if that is longer, the row reads "not known" rather than "on". A pass the keeper has not reported is not listed, and callers treat it as not known, never as off. Only the keeper's own report says a pass is off.

The read shows posture only: no keys, wallets, addresses or figures. It reads the shared `keeper_pass_posture` table, which the keeper writes. Until that table exists, the read answers that the posture cannot be read.
