## Sequencer uptime feed: a testnet one to rehearse with, and a launch check (#4455)

Networks run by a sequencer publish an uptime feed, which the platform reads to give borrowers back the time an outage took and to stop using prices while the sequencer is down. No testnet has a published feed, so that behaviour could not be rehearsed on a live network. There is now a small feed contract for testnets that the admin key switches between up, down and not readable. It keeps every past status, as a published feed does, and neither the contract nor its deploy script can be used on a main network.

The launch check that must pass before a main network opens has a new row: the feed in use must be the one published for that network (Arbitrum One, Base or OP Mainnet), and a network without a sequencer must have none.

A new test reads the three published feeds on the real networks and checks that the platform's outage record matches their real past outages. It runs before a main network launch.
