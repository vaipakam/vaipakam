## The owner is told when the platform ends a refill rule (PR #5309)

A reserve refill rule can end without its owner doing anything: a loan in the borrowing changes holder, or another asset is named for the reserve. The owner now gets a notice each time, saying which of the two it was and that no more refills run under that rule. The activity history shows the same step.

Every ended rule is shown, even when several end on one day. When an owner ends their own rule, only the vault's own record is shown. Nothing moves when a rule ends: what is already in the reserve stays there.

Advances #4534.
