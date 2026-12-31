## Your vault keeps your reserve refill rule (PR #5309)

A borrower can now sign a refill rule once, for one borrowing. It tops up that borrowing's collateral reserve from free money in the same vault. The vault records the rule against the reserve and, from then on, moves money into the reserve only inside that rule. The rule sets a most per refill, a most per 24 hours for the asset (counted across every rule in the vault), and a floor of free money that must stay behind. Refills are at least one hour apart, and the first one after the vault is unlocked waits one hour.

The vault refuses every refill while it is locked or after it was recovered. The rule ends by itself at its end time, when the owner wallet or its signers change, or after an escape or claw-back pays out of the vault. The owner, or the platform for the owner, can also end it at any time. Each refill emits one event that names the amount, the reserve after it, what is left of the 24-hour limit, and the free money left. A read reports how much a refill could move now and, if none, the reason and the time the wait ends.

The vault does not price the borrowing. The platform decides when a refill is due and how much it needs, and the vault caps it at the room the rule leaves.

Advances #4534
