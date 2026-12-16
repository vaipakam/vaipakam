## Thread — An unreadable figure shows as unknown, never zero (PR #4642)

Several app reads turned a failed contract read into zero or "nothing there". The clearest case was the VPFI page: when the amount of VPFI pledged to open loans could not be read, it was taken as zero, so the whole vault balance looked free to withdraw and Max offered all of it.

The rule is now one sentence. A failed read is unknown: the screen says it cannot read the figure now, and never offers Max or a claim from it. Only a confirmed missing route, where the Diamond itself answers that it has no such function, may read as "absent", and only where the screen then hides that feature: absence is never shown as a zero balance, claim or entitlement. Every other failure, a revert or empty return data included, is unknown.

Applied reader by reader: the pledged VPFI amount and the protected-account hold-back feed the withdrawable figure and Max, so any failure of either, a missing route included, leaves the VPFI snapshot unknown. The vault's deposit list is read the same way, so a deposit never drops off the vault page. The interaction rewards card is hidden on a network without rewards rather than saying there is nothing to claim, and the held sanctions reward shows no line there. A loan's fee entitlement, the reward claim window and the reward expiry countdown, where absent, each hide their own line and draw no figure. The reward claim preview no longer reads empty return data as "nothing owed"; it reports the preview as unavailable.

A sweep of the other catch blocks near contract reads found no further reader that turns a failure into a figure: the rest already read named contract errors, return unknown, or refuse the step.

Closes #4641.

> Caveat: the Claim Center's claim-all card still leaves out a leg whose read failed without saying so; that is tracked separately.
