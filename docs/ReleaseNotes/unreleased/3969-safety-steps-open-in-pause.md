## Secured vault — safety steps stay open in a pause, and say so

A pause is meant to stop value leaving, so a step that can only stop value
leaving has no reason to wait for the pause to end. Seven such steps were
refused in a pause and are now open: putting an account's position tokens
under the holder lock, turning the co-signature requirement on, asking for a
vault version pin and asking to remove it, cancelling a signed offer
on-chain, voiding a signed-offer nonce, and raising the floor below which
every signed offer is cancelled. Asking to turn the co-signature
requirement off is a loosening change and is still refused in a pause.
Asking for a pin now needs the vault to exist: it used to create the vault
first, and creating a vault is a step a pause refuses.

Each step that stays open now says so in its own description, beside the
steps that already did: locking a vault, cancelling a pending setting
change, cancelling a queued payout, closing an open allowance and applying a
vault's posture. The tests take each newly opened step in a pause.

Closes #3969
