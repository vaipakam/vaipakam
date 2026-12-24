## alpha05 — Returned offer money can be collected from Claims (PR #5157)

What an open offer returns goes to the holder of its position token. When that holder's vault cannot be paid at the moment someone else clears the offer, the protocol sets the amount apart in the offer creator's vault, for that token. Claims now lists such amounts for the wallet that holds the token, and collects them.

Each line shows the offer, the amount, since when it waits, the token's full address and its trust tier. Anyone can make an offer in any token, so the page says to check the address, reads a long list in steps and always says how many lines are left. The index names the lines; the amount and the holder are read from the chain, and again before signing.

The review says where the money is, and that it goes into the holder's own vault as free balance, never to a wallet. For an account whose wallet was replaced, the wallet that manages it now collects it into that account's vault. An outdated Terms acceptance does not stop it.

A list that cannot be read, or that was cut short, is said, never shown as empty.

Advances #3744
