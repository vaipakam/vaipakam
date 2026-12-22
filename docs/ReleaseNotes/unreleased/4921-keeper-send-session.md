## Thread — Keeper: sending over more than one provider (stage 2 of a second read provider, first part)

Each provider of a network knows only the transactions it was given or has heard of. If the keeper moved to a second provider and simply trusted its answers, it could reuse the number of a transaction still waiting at the first one, and replace it or send the same step twice.

The keeper's sends now follow one set of rules, in one place. A signed transaction that a provider does not answer is handed to the next provider as the very same signed bytes, so a second transaction can never come of it. A provider that refuses the transaction ends the attempt. If the first provider may already have passed it on, that stays the recorded outcome whatever the next one says.

Before choosing the next number, the keeper hands the provider it is now using every earlier send that provider does not show. Each such number is then held for a minute, and given up only if the send still does not appear. The number, the gas and the fees of a send all come from one provider, or the send is not made.

The fee relayer follows the same rules. It also no longer treats "no receipt" as proof that a transaction was dropped unless the same provider reported the account's finalized count, so a fee is never released on two providers' mixed answers. The emergency-pause watcher hands an unanswered pause to the next provider at once; it never waits behind an earlier transaction.

Only the first provider in each list is still used, so nothing moves to a second one yet. Two things change today: the fee relayer holds the number of its own recent send for a minute, and a pass that waits for the keeper's earlier transaction now counts a public send made in the last minute even when the provider does not show it. Private submission is unchanged. Advances #4921.
