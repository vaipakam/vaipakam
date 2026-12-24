## The test networks' plan lists the keeper passes agreed for them

The file that states what the next test network deploy should look like had fallen behind the agreed list of keeper passes. It now also names the passes that run a user's exit, top-up and payment instructions, the protected vault's waiting changes, its owner's warnings and its lock by chat, the re-lending of returned money, the vault code's waiting changes, the warning before new Terms, the notice that an automatic step has not run, the market rate reference, the upkeep of fee tiers and pledged totals, the refresh of sanctions flags, the closing, return and staging steps of the reward days, and the operator's own alerts. The keeper's own hold on an asset's liquidity tier joins it too, and the sequencer outage record stays in: it skips a network that has no such feed. The asset rankings leave it, because they cover main networks only. The file only records the plan: nothing is switched on until the deploy itself.

The vault risk levels now start off on the test networks, like the loan limits by liquidity tier. No asset has earned a tier on a fresh network, so with them on a vault at the default level could open no loan. The deploy guide says when each goes on and who does it.

The keeper's account no longer gets the auto-pause watcher's role at the deploy; it never used it. That role belongs to the watcher's own account, which may hold no other role, and the admin grants it when that account exists. The plan refuses a file that gives the role to an account holding another one, also when two entries name the same account.

Advances #3824
