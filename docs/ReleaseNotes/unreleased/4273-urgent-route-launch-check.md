## Governance — the launch checks that the Timelock's urgent route is off

A production chain now goes live only when the Timelock's urgent route is
off. The launch readiness list gains a fifteenth check, "the Timelock's
urgent route is off". It reads who holds the urgent approver role on the
Diamond's owner and is met only when no one holds it, or when every holder
appears in the owner's reviewed exception for that chain. On a testnet the
route may run, and the check reports how many accounts hold the role.

The Timelock could not answer this before, because its roles are plain
access-control roles and cannot be listed. It now keeps its own list of the
urgent approvers. Each grant, revoke and renounce updates the list, and a
new read returns it. The list holds that one role and nothing else.

The exception is a reviewed file per chain, never an environment flag. It
must say who decided and why, and it names the accounts allowed to hold the
role. The launch carries the named accounts into the on-chain launch gate,
so the gate checks the same rule again. The printed Timelock proposal names
the allowed accounts, or says that none are allowed.

Before the handover the Diamond's owner is the deploy key, not a Timelock,
so no urgent route exists and the check says so. The handover checks
decide who owns the Diamond, and a production launch refuses before the
handover anyway. An owner contract that cannot report its urgent approvers
shows as not checked, never as met, and a production launch cannot pass
that state.

Closes #4273
