## Indexer, agent and app — a position token's transfer approval on the loan page

The position token accepts an approval for one token at a time, and the approved address can move that position at once, with the collateral or the repayments it carries. The in-app inbox already records each approval as it is given. The loan page now also shows it while it stands: for each position token the connected wallet holds that carries a transfer approval, the page states the approved address in full, what that address can do, and when the approval ends (when the holder removes it, when the token moves, or when the holder locks their position NFTs). A "Remove approval" button clears it in one step, which asks the wallet to approve no one on that token.

The page reads the approval in force from the position token itself, so an approval given before the holder's latest lock, which the token no longer honours, is not shown. When the read fails, the page says it could not tell rather than showing no approval. A token the wallet does not hold is not read.

Advances #3721 (the app part; alpha05's row is that app's own).
