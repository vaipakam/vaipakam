## alpha05 — keepers the platform stopped are shown, and a replacement can be added (PR #4416)

Closes #4378

The platform can stop a keeper address for every account. A stopped keeper
can take no step, and it no longer counts toward the five keepers a wallet may
approve, though it still takes one of the list's ten places until it is
removed.

alpha05's keeper settings now read that stop for each keeper on the wallet's
list. A stopped keeper is marked on its row, its actions are no longer offered
for change (removing it still is), and the count of approved keepers counts
only the live ones. Approving a new keeper is offered while fewer than five
live keepers are approved and the whole list has room; the page says which
bound is reached when one is. Where the stop could not be read, the keeper is
counted as live and the row says so. The Auto-lend re-lend step uses the same
rule.
