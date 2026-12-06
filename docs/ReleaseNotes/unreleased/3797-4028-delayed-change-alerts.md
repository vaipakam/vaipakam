## Keeper: alerts on every delayed change to a protected account

The protected account's owner alerts used to cover four events: a lock, a queued payout, a proposed replacement of the primary wallet and a loan queued to join a borrowing. Every other delayed change went unannounced, so an owner whose key was stolen would learn of it only once it was in force.

The alert pass now covers each change that waits before it applies. These are: a signer added or removed; a payout destination added; the protection delay lowered; protected mode switched off; an unlock; the co-sign requirement switched off; a recovery address set; the recovery claim switched on or its wait shortened; a recovery claim opened; the positions moved after a replacement; a Ready top-up; the Ready idle period lengthened or its expiry turned off; and a borrowing's exit instruction loosened. Each alert names the change, who asked for it and the earliest time it applies. It also says that cancelling it in the app before then, or locking the vault, ends it. A lock does end every one of them: the vault's epoch drops the vault's own pending changes, and the Diamond cancels its waiting changes by the lock that follows them. Where a LOCK sent from the owner's linked chat would lock the vault, the Telegram message offers that too.

The alert travels to the agent as one typed shape, with each field allowed only where its change carries it, and is rendered from the shared catalogue in all ten languages. A duration is shown in the largest unit that states it exactly, so the figure shown is the figure set.

Most of these events are emitted by the vault, not the Diamond, and the indexer's event ledger reads only the Diamond's logs. Those alerts begin once the indexer carries the vault's events into the ledger, checked against the vault the factory records for the account. That work is with the indexer. The co-sign switch-off, the Ready changes and the exit loosening come from the Diamond and are alerted now.

The alerts ride the existing PROTECTED_ALERTS_ENABLED flag, which ships unset. No new flag is added.

Closes #3797. Closes #4028.

> Caveat: the vault-emitted changes (and the existing lock and replacement alerts) stay dark until the indexer's ledger carries the vault's events.
> Caveat: changes that apply at once, such as the Ready window extension, are not alerted here (#3434).
