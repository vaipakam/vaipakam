## alpha05 — what waiting money is doing (PR #4568)

The Auto-lend section on Positions now carries one facts panel per lending
balance. Each panel states the balance and the average time its money has
waited (the protocol's weighted average of arrival times, said as an average,
not as the arrival of its oldest part); whether single-transaction lending
(flash loans) can draw from it, with the owner's fee and the fees it has
received to date and over the last 30 days; and that holding at an outside
venue is not available on this network. Where it is known that nothing draws
from the balance, the panel says the balance receives nothing while it waits
for a borrower.

The panel states facts only. It projects nothing, ranks nothing, recommends
nothing and pre-selects nothing. A figure the app cannot read is stated as
unknown, and a single-transaction consent the network or the asset does not
let take draws is named as such rather than shown as on.

The owner can turn single-transaction lending on, change its fee, or turn it
off from the panel. Each goes through the usual review: the one
`setFlashConsent` call, dry-run from the wallet before and again right before
signing, with a fee the owner types inside the network's bounds (none is
pre-filled), the Risk and Terms consent (never pre-ticked), and the outcome
measured from the transaction's own log.

The fees received come from a new index read,
`GET /statements/{address}/flash-fees?chainId=`, which sums the wallet's own
"Flash loan fee received" statement rows per lending asset. Its 30-day figure
is counted back from the time the index has read the chain to, and it states
none when the index gives no such time. It refuses a history it cannot read
whole rather than state a short sum. The answer's shape, its sum rule and its
parser are one shared module in `@vaipakam/lib`.

Closes #4547

> Caveat: the outside-venue line says "not available on this network" on every network until the outside-venue holding (#4168, #4170) is built; that change updates the line.
