## Keeper — the rate reference's hourly update pass (#3337)

The rate reference keeps one or more series of a market lending rate for each asset. Nothing in the protocol writes a series by itself: someone has to call the permissionless update for each asset. Until now nothing did. A series therefore went stale three intervals after it opened (three hours at the default hourly interval). From then on every read reported the reference unavailable, so every market-linked rate limit was refused and no band was offered.

The keeper now has a pass for this, `rateReferenceUpdate`, which runs every minute on every chain with a Diamond (a run with nothing due only reads). It finds the reference in force through the Diamond's own pointer, not through the deployment record, which can lag it. It then reads every series at the head block. For each asset with a pending or live series it reads which series an update would actually write, and each one's spacing and interval. An asset is due when one of those series is past its minimum spacing and would pass its interval before the next run. So an hourly series is written once an hour, within a minute of its interval.

Each due asset gets its own simulated update call, at most ten a run, in an order that rotates. The pass checks each landed call's events and states what the quorum decided for every series it wrote. Where the update was held, it says why: a muted source, too few readings, or no agreement. That puts disagreeing sources in front of an operator without anyone opening the contract. The run line also names any newest series that was already stale when read, whose rate links stay refused until this run lands, and any series another caller wrote first.

The caller chooses nothing but the moment. The reference forms the value from its own sources and bounds it by the series' own step limit and ceiling. The call moves no value, and the keeper pays only gas. The permissionless-steps ledger now shows the update as keeper-backed instead of a recorded gap.

The pass ships disarmed behind `RATE_REFERENCE_UPDATE_ENABLED` as well as `KEEPER_ENABLED`, like every new pass. Arming it is the owner's call. Until it is armed, testnet series configured by the batch still go stale three hours after they open.

> Caveat: a Diamond whose registry pointer is unset, or that predates the rate reference, is skipped with that reason, and nothing is written for it.
