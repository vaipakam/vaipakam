## Governance — flash lending on at launch, and the launch check reads its switches

Flash lending is approved for phase 1 and goes live switched on, on every network (owner decision of 2 December 2026), with a lender fee of 5 basis points and no platform part of that fee. The launch list says so: a new row, flash-lending, expects on everywhere, and the deploy reads that row, sets the lender fee bounds from a new settings file and turns the Diamond's switch on while the deployer still holds the admin role. A second new row, internal-match, expects the internal liquidation match off on every network until its build ships.

Each row is read from the Diamond's own settings getter. A switch that disagrees with its row is a difference in both the handover gate and the daily launch check, which share one comparison; a getter that cannot be read is reported as unknown, never as off. The public lines carry only the row and the two states, as for every other row.

Where flash lending is on, the daily check also compares the lender fee bounds with the governed values in that settings file (5 and 5 at launch, never above a 100 basis point cap) and the platform part of the fee (zero at launch, both as set and as in force), and runs five probes on its own local copy of the chain, sending nothing: a lender who has not consented lends nothing, a lender can withdraw consent while the platform is paused, a sanctioned caller is refused, a closing network refuses every caller, and a one-unit flash loan from a lender who has consented on the chain, repaid with its fee, leaves the treasury's and the Diamond's balance of the asset unchanged. On a Diamond still paused before launch, the borrowing probes lift the pause on the local copy first. A probe it cannot set up is reported as unknown, never as a pass. Until the changes that make these rules true have shipped, the check reports the difference, which is what it is for.

Because a flash loan reaches every other feature in the same transaction, the launch list now refuses a main network where another feature is on beside flash lending without naming its flash-reach review. A feature with no row yet gets a row and that review before its switch goes on.

Turning any switch on or off is a recorded decision: its row changes first, so the list stays the record of what each network is meant to run.

Advances #3937
Closes #4129
