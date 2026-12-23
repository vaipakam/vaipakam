## Thread — Approvals end with the step that asked for them (app)

Many actions in the app need two wallet prompts: an approval that lets
Vaipakam move an asset, then the transaction that uses it. If the second one
is declined, stopped by a late check, or fails on the network, the app now
always asks the wallet to put the approval back to what it was before. An
approval you had already given for something else is restored to its earlier
figure, never set to zero.

The same rule now covers every action that approves first: posting, accepting
and renting, repaying and adding collateral, preclosing, handovers and
refinancing, top-ups, vault additions, desk orders and the "all my loans"
actions. It covers token approvals, collection approvals and single-NFT
approvals.

When a transaction was sent but its result is not known yet, the approval is
left in place, because the transaction may still need it, and the page says
so. When putting an approval back is itself declined, the page says that the
approval still stands. If the page is closed part-way, the Approvals list
shows what is still in place.

A signature is offered instead of an approval only when the app has read that
no direct approval is in place and that the wallet's one-time approval for
signatures covers the amount. If either can't be read, the app takes the
ordinary approval route and reads it again there.
