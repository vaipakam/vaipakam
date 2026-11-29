## alpha05 — protection offered at the first deposit, and the instant borrow's fill bound stated

The deposit that creates a wallet's vault now offers account protection, with "Set up now" (which goes to the Vault page's safety card) and "Remind me later". It states, for the amount being deposited, what protection would mean: the amount would be the Protected balance, a withdrawal to a wallet would wait the protection delay, and the Ready balance would start at none. It says what the Ready balance is and that protection needs a recovery address which signs for itself. Protection stays a choice. Later deposits do not repeat the offer.

An owner who did not switch protection on sees one later reminder on the Vault page, once the vault's value is known to be at least 1,000 numeraire units. After it has shown, it does not show again for that wallet on that network. The value is the protocol's own numeraire value of each counted token. If a part could not be read, the sum is a lower bound: it fires the reminder only if it already reaches the threshold, and otherwise it counts as unknown. When and whether each of these shows is one shared rule in the shared library, which the connected app uses too.

The instant borrow review now states the most lenders one borrow fills from in one transaction. That bound is read from the network's own setting, not written into the app. Where the lenders within the bound cover less than the amount asked, the review says how much they cover and that the rest can be requested after the borrow. The estimate of lenders and rates now stops at the bound, so it never shows more covered than one transaction can fill.

Advances #4064 and #4067; the connected app's halves are built separately.

> Caveat: the offer does not mention the signers' fast route into the Ready balance, because that route is not on chain yet and how many signers it needs is still an open design question.
