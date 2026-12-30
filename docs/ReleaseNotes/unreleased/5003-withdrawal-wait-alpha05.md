## alpha05 — a withdrawal says when it waits (PR #5309)

Money an Auto-lend owner takes back now leaves through the same withdrawal as anything else in the vault. alpha05 follows: the Vault page's Withdraw, an Auto-lend take-back and the withdrawals inside Claim everything all read one rule for where the money goes.

Without protected mode a withdrawal is paid at once, unless the platform's withdrawal limit applies. Then the whole amount waits in the payout queue. The review says so before signing, with how long it waits, and on the Vault page and in Auto-lend how much could be paid at once as a smaller withdrawal. A protected account is told the longer of its own delay and the limit's.

In Claim everything each withdrawal's destination comes from the dry run of the whole batch, because several withdrawals in one transaction count together. The finish card says which were paid, which wait and which stayed free in a locked account's vault.

During a pause, a protected account's withdrawal can still join its payout queue, before and after the escape route opens, and the Vault page says so. Money can be taken back from Auto-lend once the escape route opens. If a recovery address is in force then, the review names it as the address that is paid, and the transaction names it too, so another address is refused. A locked account withdraws nothing, and the page says that as well.

The payout queue is no longer described as empty for an account without protected mode, and a release that pays only part says what stays queued. In Activity, a take-back from Auto-lend leads its line and says whether it was paid, queued or kept in the vault.

Advances #5003.
