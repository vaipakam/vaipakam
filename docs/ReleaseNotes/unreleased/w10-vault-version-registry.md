## Vault versions: pins, proposals and what a version is

The registry that decides which code a vault runs now asks the vault itself before a pin changes. While a vault is locked, or its new owner's waiting time runs, no pin is set, changed or removed, and its pin delay stays as it is. A cancel always stays open, and it ends everything that waits for the vault. An additional signer can use it too. What waited when a vault was locked, or its owner wallet replaced, never applies later: it is asked again. A vault goes on running whatever it answers.

A pin delay longer than two days is the owner's own choice, and it counts for the wallet that chose it. When another wallet takes the account over, the delay is two days until that wallet chooses its own.

A version is the code it was registered with. The registry records a fingerprint of the code, shows it in the registration event, and compares it again before any vault moves to that version. A wallet that only points at code cannot be registered.

A proposed change of the vault code can be applied for fourteen days once its wait is over. After that it has lapsed and is proposed again. A pinned vault follows up to thirty-two security patches of its version, and runs the current version past that; a revoke is never refused for the length of that line.

No funds move in any of these steps.
