## Thread — The keeper follows the vault contracts' new payout, lock and sale rules

A withdrawal can now be held for two reasons: the platform's or the account's
withdrawal room is used up, or the token's price cannot be trusted now. The
keeper reads which one applies before it sends a release, sends a part where
the contracts allow one, and names what holds the rest. The owner's alert for
a new payout says when it is the price that holds it.

Locking an account from Telegram works for every wallet with a vault, whether
or not its protected mode is on. Only a wallet with no vault is told that
there is nothing to lock. The alert texts say "vault" instead of "protected
vault" for the same reason, in all ten languages. The agent is published
before the keeper, because it writes these messages.

The grace step for NFT collateral now starts the falling-price sale and
renews its marketplace order as the price falls (#3334). The price is the
contract's; the keeper never chooses one. Where the marketplace order cannot
be posted, the sale still runs on the platform and the keeper's log names the
reason. The switch keeps its name and stays off until it is turned on.

The auto-pause watcher gained a fourth alert beside its signals: a payment to
a wallet that took more of a token than all vaults together had left of it
for now. The contracts allow this in three named cases, so an operator checks
which one it was. This alert never pauses anything.

> Caveat: while a payout's holding reason cannot be read, only the
> contracts' own check decides whether a release goes out.
