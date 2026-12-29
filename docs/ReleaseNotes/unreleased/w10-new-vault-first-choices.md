## A new vault's first choices apply at once, and a step that adds money names the settings (PR pending)

The owner of a new vault can make three choices once each, and each applies at once: raise the withdrawal threshold up to a fixed ceiling, name one trusted address, and choose a risk level. A vault is new until the first time money or an NFT is recorded in it, or its owner first holds a position or an offer, posts an offer, or sets Auto-lend. It is never new again, and a recovered or adopted account is not new.

Only a call from the owner's own wallet makes these choices, not a signature that somebody else sends and not a keeper. They are not open while the vault is locked or the platform is paused. Every other loosening waits as before.

Every change that loosens a vault now makes a new version of its settings. A step of the owner that adds money or an NFT to the vault names the version the owner was shown, and is refused, with nothing moved, when the settings have changed since. This covers accepting a loan whose money is paid into the vault.

A step that only collects, releases or cancels what is already the owner's names no version and is never refused for it. Money that arrives without a step of the owner names none either.
