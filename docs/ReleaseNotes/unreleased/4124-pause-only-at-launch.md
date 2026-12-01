## Governance — the urgent route is off at launch

At launch the governance Safe is 2-of-3 with signers who are related to each other, so the two Safes' signers are not independent. The 48-hour urgent route relies on exactly that independence: once the Pauser Safe holds both the veto and the urgent approval, the two Safes together can run a change after 48 hours. So the Timelock now goes live on a production chain with no urgent approver. The Pauser Safe can pause and cancel, and nothing else, and every fix waits the full 7-day standard wait; only the unpause itself keeps the 48-hour restart wait.

One setting decides it, read in one place: TIMELOCK_URGENT_APPROVER. Unset, it is off on a production chain and on elsewhere. Off, the timelock deploy builds the Timelock with no urgent approver, the handover refuses before anything moves a Timelock that grants the role to the Pauser Safe, and the handover gate fails if anyone holds the role. On, all three require the Pauser Safe to be the one urgent approver, as before.

An outside signer will be added to the governance Safe. Only after that, and only once the two Safes' signer sets are disjoint, may the route be switched on, and only by a queued Timelock grant at the 7-day wait, so the change is public before it takes effect. The public key page, the multisig setup and the governance runbook now describe this launch setup instead of the larger signer sets they used to name.

Closes #4124
