## Activity — the new account events are named (PR #4345)

Nine events added in this wave name a wallet, and each now has a decision on whether it reaches that wallet's Activity page.

Seven of them concern the account's own money or protection settings, so they are filed under the account and shown with a label in all ten languages. They are:

- part of a queued payout released;
- a payout counted toward the 24-hour withdrawal limit;
- a payout held by that limit;
- an accept-terms or adoption signature voided by its owner;
- the three changes to a protected account's replacement wait (set, a shorter wait asked for, and a shorter wait withdrawn).

The three replacement-wait events come from the account's own vault. The indexer now reads them with the other vault events, keeping each one only when it comes from the vault recorded for that account.

None of these events moves money in a way the statement does not already show. The statement leaves each one out and says why: what left the vault is stated by the outflow row.

A keeper stopped or released for every account is a step taken by the admin or the pauser. It is recorded as protocol administration and does not appear on any wallet's page.
