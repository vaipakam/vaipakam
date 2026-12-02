## Local testing — the testnet deploy plan no longer arms the backstop

The owner has retired the backstop (#4137). The testnet desired-state file no longer arms the keeper's backstop fill pass on any chain. The file records why, so the deploy plan and its rehearsal leave the backstop's switches off. Neither the plan nor its rehearsal had a step that funds or seeds the backstop vault, so nothing else in them changes.

The deploy script still creates the backstop vault while it builds the Diamond, because the vault code records the backstop vault's address as fixed at build time. Removing it is contract work, which belongs to the backstop's own retirement card and not to the plan.

Advances #4137.
