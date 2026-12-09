## Rate reference — a short pledged total stops new exposure until it is corrected

The platform keeps, for each collateral asset, the total pledged under live collateral liens, and the exposure limit reads it. Until now a release of collateral that took more than that total held reverted, which would have held a party's collateral for a fault in the record. Now no release or close-out is ever refused for the total: it stops at zero, an event names the asset, the total recorded and what the release took, and the asset is marked short (PRC-635). A second short release says so again without restarting the stop.

While an asset is short, the exposure limit reads it as at its limit (PRC-636). Every loan opening that would add collateral in that asset is refused by its own name, `PledgeRecordShort`, with the asset. A loan that adds nothing, such as a same-size refinance, gets the High concentration response (the lowered cap). Top-ups, cures, repayments and releases are never refused for it, and no open loan changes. Events mark the stop's start and end. The exposure and concentration readings carry a "short" flag with no room, and the accept, match and intent previews report the stop as a new refusal member appended to their lists. The app and alpha05 say in words that new loans against the asset are stopped until the record is corrected.

Only a correction ends the stop (PRC-637, PRC-638). Anyone may run a count of the live liens on an asset, in steps of loan ids, at any time, including during a pause. A lien change on a loan the count has already passed moves its running total in the same step, including a refinance that carries a lien across the cursor. Only a finished count sets the total, and a count made while the total is not short sets it to what it finds and starts no stop. Governance's own step is the fallback: it sums the live liens in one call and refuses any figure below them. Every correction that changes the total states the figure before and after.

To keep facets near the EIP-170 limit within it, the common path of a lien change stays inline: the total moves and one more storage read says whether a count is running. The rare steps (a change while a count runs, a release larger than the total) self-call one host on CollateralLienFacet, which raises the events.

The keeper's protocol upkeep pass gains a step 8, behind two flags that ship unset: PLEDGE_SHORT_ALERT_ENABLED sends an ops alert for each short asset and clears it once corrected, and PLEDGE_COUNT_ENABLED runs the count on a short asset, or carries on one anyone started, at most three sends a run.

Closes #4399.

> Caveat: governance's step sums every loan id in one call, so its gas grows with the number of loans ever opened; at a scale past one block the stepped count is the route.
> Caveat: the count reads every loan id once per asset (about three storage reads each); on a deployment with many loans it takes several runs.
