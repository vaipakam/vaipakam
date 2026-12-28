## Thread — A deploy rehearsal can finish on a fresh machine (PR #5261)

The first complete rehearsal on GitHub ran every deploy step, every reading and every user flow on copies of the three test networks without a fault. It was still marked as failed, because the last two steps, which only check and pack the results, did not fit a machine that had never built the project before. Nothing was sent to a real network.

Three things are corrected. The export of the contract interfaces makes a build of its own, and the check that a rehearsal writes nothing outside its own folder now knows that build's two folders. The copy of the contracts package no longer keeps a link to the installed programs, because the results may hold plain files only. And the search for secrets no longer takes the plain name of a network, such as Arbitrum Sepolia, for a secret key when a provider writes that name in its address. The key itself and the full address are still searched for in every file.
