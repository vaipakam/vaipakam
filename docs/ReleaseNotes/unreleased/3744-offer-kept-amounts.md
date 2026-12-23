## Thread — Amounts an offer keeps for its token's holder can be found and collected (PR #5156)

An open offer belongs to whoever holds the offer's position token. When a step someone else started, such as clearing an expired offer, returns part of the offer's money or collateral and that holder can't be paid right then, the protocol keeps the amount for the token. It stays in the vault of the wallet that made the offer, set apart from that wallet's own balance, until the token's holder collects it.

The indexer now records each kept amount and serves the list for one holder: the offer, the position token, the asset, the amount and since when. The list follows the token: whoever holds it now is the one who sees the amount, also after the offer has closed. A line leaves the list when it is collected. The record of a cancelled offer is kept for as long as an amount is kept for it.

The main app's Claims page shows these amounts, each with a Collect step. Collecting moves the amount from the offer maker's vault into the holder's own vault, as free balance. Nothing is paid to a wallet; the ordinary withdrawal does that.

The figure on the page is the contract's own, read when the page opens and again before signing. If it can't be read, the page says so and offers no button.

Each line shows the token's contract address, and a token the app does not list carries a mark saying so, because anyone can make a token and give it any name. A refusal is worded only from the protocol's own reasons. A long list is served in pages, newest first; the page reads amounts in listed tokens first and the rest on request, and says how many it has not read. Asking for more goes further back in the list each time, with no last page, so every kept amount can be reached in the app.

Every screen in the main app now cleans a token's symbol the same way before showing it, and shows the token's address when nothing usable is left.

For an account that was moved to a new wallet, the wallet that manages it sees and collects the account's amounts, and they go to that account's vault.
