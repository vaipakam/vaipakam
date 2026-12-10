## Secured vault — pins wait for new code, vault creation refusals, orders unsigned in a pause

A vault owner's pin now names only a version that has been visible in the version registry for the full vault code wait. The pin is refused before that, naming the time from which the version can be pinned, and a pin that waits behind the owner's delay is checked again when it is applied. Before this change the pin was the one route by which a vault could run code the moment it was registered.

A waiting pin to a version that governance revoked since it was asked now reads as lapsed straight away: the pending-pin read shows nothing, a cancel finds nothing to cancel, and a new pin ask clears it instead of being refused as "a change is pending". The vault never runs the revoked version either way; this only stops the owner from being told to cancel something that can no longer apply.

Vault creation now refuses an address that cannot have one: the zero address, a vault, and the platform's own addresses (the Diamond, the vault beacon, the position token core and the treasury), with an error naming the address. This applies to the public creation step and to a creation a platform step makes for its own caller. No vault is created there for a flagged wallet, even inside a close-out that may still reach a flagged wallet's existing vault. In a pause, the public creation step is refused, and a platform step still creates its own caller's vault, so a payer's first vault inside a repayment or a collateral top-up goes ahead. A vault a platform step creates to pay someone else keeps its earlier behaviour for now, so no payment newly fails; holding such payments for a payee with no vault is a separate, later change (#4302), so #4267 is advanced here rather than closed. An existing vault is always returned.

While the platform is paused, every order a vault made (a marketplace listing or a swap order) reads as unsigned to the protocol asking, so none can fill during the pause, including one whose fill never calls the platform. The orders come back with the unpause. A pause that cannot be read counts as a pause.

To make room in the vault code for that check, the vault drops an unused example read of an offer amount through the Diamond; nothing in the platform called it, and the same figure stays readable from the Diamond itself.

Closes #4266. Advances #4267 (the held payout for a payee with no vault is #4302). Closes #4268.

> Caveat: the vault code and the vault beacon change, so this reaches a chain with the fresh deploy.
