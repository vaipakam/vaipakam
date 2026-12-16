## Thread — An unreadable figure shows as unknown, never zero (PR #4642)

Several app reads turned a failed contract read into zero or "nothing there". The clearest case was the VPFI page: when the amount of VPFI pledged to open loans could not be read, it was taken as zero, so the whole vault balance looked free to withdraw and Max offered all of it.

The rule is now one sentence. Only a confirmed missing route, where the Diamond itself answers that it has no such function (an older deploy without that view), may read as "absent". Every other failure, a revert or empty return data included, is not knowledge: the read fails and the screen shows the figure as unavailable instead of as zero. Max is never offered from an unknown, because the VPFI page offers it only from a snapshot that was fully read.

The same rule now applies to the pledged VPFI amount, the reward held for a wallet under a sanctions hold, the reward claim window, the interaction rewards summary, the stamped fee entitlement of a loan, the reward expiry countdown, and the vault asset scan's VPFI token and deposit list reads. The reward claim preview no longer reads empty return data as "nothing owed"; it reports the preview as unavailable.

A sweep of the other catch blocks near contract reads found no further reader that turns a failure into a figure: the rest already read named contract errors, return unknown, or refuse the step.

Closes #4641.

> Caveat: the Claim Center's claim-all card still leaves out a leg whose read failed without saying so; that is tracked separately.
