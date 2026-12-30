## A waiting change counts only while the right behind it stands

A change that waits before it applies was approved by somebody with the right to ask for it. It now ends with that right. In the protocol registry, the withdrawal limit settings, the vault code beacon, the position tokens and the sanctions delisting contract, everything that still waits becomes void when the contract gets a new owner. In the governance timelock, an operation counts only under the proposer grant it was queued under. If a wallet loses the role, what it left waiting stays void, also when the role is granted to it again.

Each of these contracts says how many changes wait. The handover to governance reads that figure from every contract it moves and refuses while one is above zero, naming the contract. So nothing proposed during setup can be lost or carried over without notice.

The registry now looks at what it is about to point to. A new price guard or settings contract must state its unit of account, and all parts must state the same one. The withdrawal limit settings keep their unit for good, because the same figures in another unit are other limits. A new unit needs a new settings contract. The sets of approved members, which nothing read, were removed from the registry.

An adder on the sanctions list can now be stopped at once by the owner or by a remover, without a new appointment. The delisting contract has no way to do so. Screening goes on while an adder is stopped.

A tighter withdrawal limit ends an older, looser change of the same setting that was still waiting.

Operators get an alert when a change ends this way, and when an adder is stopped. The app's page of queued governance changes says that such a change can never run. It also tells the timelock's two waits apart: the standard one for ordinary changes, and the short one for lifting a pause or an approved urgent fix. The governance runbook has the order of steps for a planned change of the governance wallet.

A closed token lane no longer gets in the way when the token pool changes. If the pool has lost that lane, the owner can take the closing off the list, naming its number. A change of pool closes the lanes the new pool has and skips the ones it lacks. Before, such a lane could not be opened, and the pool change failed.
