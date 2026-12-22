## Fresh testnet deploys: price checkpoints first, and an Auto-lend readiness run per network (PR #4860)

The fresh-deploy guide now has two more steps for each network.

**Price checkpoints come first.** The first fill from an Auto-lend slot is refused (`PairNoCheckpoint`) until the hourly price checkpoint pass has written both assets' prices for the two completed UTC hours before the current one. A new Diamond has no such records. The guide now says to arm the checkpoint pass before the matching passes, to plan the first match about two hours later, and to treat the refusal in that window as the protection working. This was seen on Arbitrum Sepolia on 2026-12-21: matching passed at 08:00 UTC, as soon as both records existed.

**A network counts as automation-ready only after one full Auto-lend lifecycle.** A keeper scan shows that the passes run. It does not show that a lender's returned money is lent again. The guide now asks for one complete run on each network:

1. The keeper matches a request against a slot.
2. A partial repayment is re-committed to the slot.
3. A full repayment is rolled back into the slot.
4. A second loan is opened that needs the rolled funds, with no new lender funding.

The run is recorded with its transactions and the slot's available balance at each stage. The Arbitrum Sepolia run of 2026-12-21 is the reference. The live driver that performs this run is tracked in #4858.

Closes #4859
