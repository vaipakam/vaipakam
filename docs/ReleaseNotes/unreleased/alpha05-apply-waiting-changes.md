## alpha05 — You apply each waiting safety change yourself, by a stated last date (PR #5309)

A change that loosens a protected account waits the account's delay first. When the wait is over, the account's owner now puts the change in force, and has one more delay to do it. A change not applied by then lapses: nothing changes, and the owner can ask again.

The Account safety card shows both dates for every waiting change: when it can be applied and the last moment it can. Each change that is ready has its own Apply button and its own review, because the vault applies one change at a time. The review names the change, its last date and what it does. For a shorter delay it also says that other waiting changes then have less time left to be applied.

The unlock is asked for and applied from the same card. Both steps work while the protocol is paused. The other changes wait until the pause ends.

Payout destinations and secondary signers follow the same rule. A request that lapsed no longer holds a place and does not have to be cancelled first: the page says that it lapsed and offers to ask again. A signer's removal shows the date to carry it out by; if it is not carried out, the wallet stays a signer.

The recovery claim setting and the replacement wait, which this app does not change yet, are still only listed while they wait.
