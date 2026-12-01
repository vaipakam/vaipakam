## Governance — the launch check reports the flash lending and internal match switches

Flash lending is approved for phase 1 and goes live switched off on every main network. The deploy leaves the Diamond's flash lending switch off, as it already did, and the launch list now says so: a new row, flash-lending, expects off on main networks and on on test networks, where every feature runs (the testnet deploy's master-flag step reads the row and turns it on there). A second new row, internal-match, does the same for the internal liquidation match, which stays off on every network until its build ships.

Each row is read from the Diamond's own settings getter. A switch that disagrees with its row is a difference in both the handover gate and the daily launch check, which share one comparison; a getter that cannot be read is reported as unknown, never as off. The public lines carry only the row and the two states, as for every other row.

Turning either switch on is a recorded decision: its row changes first, so the check stays the record of what each network is meant to run.

Closes #4129
