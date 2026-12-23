## Signed offers — the taker rule asks the current holder of the matched offer

A signed offer can name one wallet that may take it, a list of wallets, or a co-signer that approves each fill. When a keeper matches such an offer with an offer stored on chain, all three ask about the current holder of the stored offer's position token. That holder is the party the match opens the loan for, and the same holder the sanctions, Terms and risk checks ask about.

A refinance request belongs to its creator for as long as it stands, so for a request the rule asks the creator.

A service that co-signs fills names the stored offer's current holder when it signs. If the token changes hands before the fill, the fill is refused and the service signs again for the new holder. A direct fill is unchanged: its taker is the caller.
