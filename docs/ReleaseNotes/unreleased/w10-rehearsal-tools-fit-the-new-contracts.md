## Thread — The rehearsal tools fit the new contracts

The rehearsal flows and the fork scenario driver now follow the contracts they run against. Both are test tools; nothing a user holds or pays changes.

A step that puts more money to work in a vault names the owner's settings version once the vault has one. The two recovery flows and every offer the scenario driver posts or dry-runs now do that, so they no longer depend on running on a vault whose settings were never touched.

A new loan records more of the settings it opened under than it used to. The scenario driver states each of those figures from its own getter, and an automatic test holds the driver's list to the loan record the contracts compile to, so a field added later fails there and not in the middle of a rehearsal. The same test covers what posting an offer sets aside, including a refinance request whose collateral carries over.

A withdrawal can now wait instead of arriving at once. One shared step reads which of the two happened from the waiting list itself, checks it, and releases a waiting withdrawal in the next step. The disown flow brings its own stray token and checks the event and the unchanged books. The fee flow is skipped, saying why, where a change of that fee is already announced or where no allowed cut would lower the loan's fee, and it never overwrites a change somebody else made meanwhile.

The script that leaves two opposing loans matched on a testnet reports the caller's reward each leg really paid, read from the loan and from the settlement itself.

Running every flow and scenario against a local deployment of the new contracts showed where the tools still followed older rules, and they now follow the new ones. An NFT enters a vault by its owner sending it there, a buyer of a listed loan signs that loan's due date, money a loan returns goes back into the lending balance only under renewal terms its owner signed, and a side with nothing left to claim has its position token retired at the close. The flows also keep the collateral they pledge small enough, and close the loans they no longer need, so a rehearsal on a fresh deployment, where no asset has a proven liquidity tier yet, no longer runs into the lower borrowing limits that apply when much of one collateral is pledged.
