## Protected account — a replacement delay of its own (W6)

A protected account's owner can now set a replacement delay: how long a
replacement of the owner, proposed by the account's signers, waits before it
can complete. It is unset by default, and when set it lies between 7 and 28
days. A signer-majority replacement then waits the longer of this delay and
the account's payout delay, so an owner who wants more time to notice and
answer a replacement they did not ask for can have it without slowing their
own payouts. A replacement the owner proposes themselves still waits the
payout delay only.

Raising the delay takes effect at once. Lowering it waits the current
replacement wait first, and the waiting change can be withdrawn by setting
the value in force again. A lock of the account drops a lowering that is
still waiting, and a matured lowering stays in force.

The delay cannot be changed while the account is locked, or while a
replacement is proposed. This differs from the first design sketch, which
allowed the change at any time: refusing it then means a stolen owner key
cannot lengthen the wait of a recovery already under way. Turning protection
off unsets the delay.

Closes #3350.

> Caveat: the vault protection contract has about 36 bytes of room left under the contract size limit after this change.
