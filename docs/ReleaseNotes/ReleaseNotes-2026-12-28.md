# Release Notes — 2026-12-28

The first complete deploy rehearsal on GitHub passed, and its result is signed. An earlier run had gone through every step on copies of the three test networks without a fault, but its last two steps, which check and pack the results, did not fit a machine that had never built the project; that is corrected.

With the rehearsal done, the address plan describes the live test networks again, so the daily launch check compares them with the right addresses. Nothing was sent to a real network, and nothing changes for users.

## Thread — A deploy rehearsal can finish on a fresh machine (PR #5261)

The first complete rehearsal on GitHub ran every deploy step, every reading and every user flow on copies of the three test networks without a fault. It was still marked as failed, because the last two steps, which only check and pack the results, did not fit a machine that had never built the project before. Nothing was sent to a real network.

Three things are corrected. The export of the contract interfaces makes a build of its own, and the check that a rehearsal writes nothing outside its own folder now knows that build's two folders. The copy of the contracts package no longer keeps a link to the installed programs, because the results may hold plain files only. And the search for secrets no longer takes the plain name of a network, such as Arbitrum Sepolia, for a secret key when a provider writes that name in its address. The key itself and the full address are still searched for in every file.

_Committed 2026-12-28 01:53 UTC (be3825d1c)._
<!-- assembled-fragment: 5225-rehearsal-wrapping.md sha256=453f01126a9d6e5239d25e5816380a554e62eeb627945d098c169adb4689036e -->

## Thread — The address plan describes the live test networks again (PR #5272)

The first complete deploy rehearsal on GitHub passed and its result is signed. It needed new planned addresses for the six contracts that sit at one address on every test network. With the rehearsal done, the plan goes back to the addresses the live test networks use, so the daily launch check compares them with the right plan again.

No contract, no live network and no main-network value changes. The next testnet deploy moves the plan forward again just before its own rehearsal.

Advances #5225.

> Caveat: a rehearsal or a deploy from this plan refuses to start, because its addresses are in use on the live test networks. That is intended until the next testnet deploy is prepared.

_Committed 2026-12-28 08:08 UTC (7c259e3cc)._
<!-- assembled-fragment: 5225-testnet-address-plan-back-to-live.md sha256=c08b8966061edd84b3e400fb2d4a628238d61bda988b473c0e78e5192132e291 -->
