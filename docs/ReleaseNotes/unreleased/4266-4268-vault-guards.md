## Secured vault — pins wait for new code, vault creation refusals, orders unsigned in a pause

A vault owner's pin now names only a version that has been visible in the version registry for the full vault code wait. The pin is refused before that, naming the time from which the version can be pinned, and a pin that waits behind the owner's delay is checked again when it is applied. Before this change the pin was the one route by which a vault could run code the moment it was registered.

A waiting pin to a version that governance revoked since it was asked now reads as lapsed straight away: the pending-pin read shows nothing, a cancel finds nothing to cancel, and a new pin ask clears it instead of being refused as "a change is pending". The vault never runs the revoked version either way; this only stops the owner from being told to cancel something that can no longer apply.

The public step that creates a vault now refuses an address that cannot have one: the zero address, a vault, and the platform's own addresses (the Diamond, the vault beacon, the position token core and the treasury), with an error naming the address. It also refuses while the platform is paused; an existing vault is still returned. A vault created inside one of the platform's own steps is not refused there, so a payer's first vault created inside a repayment or a collateral top-up in a pause still goes ahead, and every other step keeps its own pause check.

While the platform is paused, every order a vault made (a marketplace listing or a swap order) reads as unsigned to the protocol asking, so none can fill during the pause, including one whose fill never calls the platform. The orders come back with the unpause. A pause that cannot be read counts as a pause.

To make room in the vault code for that check, the vault drops an unused example read of an offer amount through the Diamond; nothing in the platform called it, and the same figure stays readable from the Diamond itself.

Closes #4266. Closes #4267. Closes #4268.

> Caveat: the vault code and the vault beacon change, so this reaches a chain with the fresh deploy.
