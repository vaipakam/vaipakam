## Owners can set their own withdrawal limits (PR pending)

An owner can now choose their own withdrawal settings: from which value a withdrawal waits, how long it waits, and how much may leave for each asset. They can also name a few trusted addresses.

Making a setting tighter works at once, also while the account is locked or the platform is paused. Making it looser waits the longest withdrawal delay in force, and the owner or one of the account's signers can cancel it meanwhile. Locking the account ends every looser change that still waits. Replacing the owner's wallet ends every looser setting and every trusted address.

A withdrawal to a trusted address doesn't wait because of its size. It still counts, the limits on how much may leave still apply, and so does a protected account's own delay. Only the owner's own wallet or an address already on the account's withdrawal list can be trusted.

The settings live in the owner's vault. The platform keeps its own date for each change that loosens, and a looser setting counts only when both dates have passed. If the platform can't be told, it keeps its own setting until anyone tells it.
