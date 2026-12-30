## Position tokens stay while their account is locked

While an account is locked, and for good once it was replaced or recovered, its position tokens make no plain move and grant no approval. The token contract asks the holder's own vault at the moment of the move, so nothing has to be passed on for the lock to hold. When the account is unlocked its tokens can move at once, unless the owner's own lock on the tokens is on too.

An approval given earlier, an unlock that is waiting and a shorter lock delay that is waiting all end at the next lock, whether that lock is the account's or the owner's own on the tokens. A vault that does not answer keeps the tokens where they are. Locking, cancelling an unlock and choosing a longer delay never depend on the vault's answer.

An unlock or a shorter delay that has finished its wait can be applied for seven days. After that it has lapsed and is asked for again. The token contract shows both dates.

`PositionNFT.holdOf(address)` says whether a holder's tokens are held and which of the three reasons applies.
