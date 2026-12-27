## Deploy scripts refuse what they used to accept silently

A number an operator gives a deploy script in the environment is now read in one place. A number too large for its use is refused and named, where some scripts kept only part of it and went on with a different figure. A check in the pre-deploy gate keeps new scripts to the same reader.

The record that reward custody was activated on a new deployment is now written from the chain, after the transactions are confirmed. Before, it was written during the trial run, so a run that stopped early left a record of something that had not happened. Running the configure phase again fills in a missing record.

The script for vesting wallets now records each wallet by its beneficiary. The later funding run mints the grant into that wallet. It no longer creates another one, and it refuses when the grant, the schedule or the owner differ from the record, or when the wallet already has its grant.

The testnet script that registers the VPFI token on its own now also gives the chain its role, main or mirror, through the same step as the full deploy, and reads both back. The in-place refresh of a deployment now also looks at the messenger the Diamond itself sends through.
