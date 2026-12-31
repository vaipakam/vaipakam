## A borrowing's collateral reserve can refill itself from your vault (PR #5309)

A borrower who set a collateral top-up can now sign a refill rule for that borrowing. When a loan falls below the level the rule names and the reserve cannot cover it, free money of the same asset in the borrower's own vault joins the reserve, and the reserve then tops the loan up as before. The order is always the refill and the reserve first, and collateral from the borrower's other loans last.

No money leaves the vault. The amount stops being free and becomes part of the reserve, which the borrower can still withdraw while it is unused. The vault checks every refill against the signed rule: the most per refill, the most per 24 hours, the free money that must stay, and an end date. The platform decides only when one is due and how much the loans lack.

Each refill is stated once by the platform with the amount, the reserve after it and which limit set the amount. A refill that was due and could not run says why, and when a wait ends. The shared top-up between a borrower's own loans now waits while a refill is due.

The rule ends when the owner ends it, at its end date, when the vault changes hands or is recovered, and when any loan of that borrowing moves to another holder. A loan backed by several assets refills the one asset its owner chose for the reserve, and choosing another ends the rule. The feature ships switched off.

Advances #4534.
