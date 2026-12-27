## Thread — A position counts as closed only when the network says so

The apps, the indexer and the keeper ask the position token who holds a position. They now use the token's own holder read, which always answers: an address, or "nobody" for a number that was never used. Together with the network's record of closed positions, that is the only thing that makes a position read as closed.

Any read that fails is shown as a read that failed. The claim list says that a position could not be confirmed, a position page says that it could not be read, and an action stops with "couldn't check, try again". The same holds for the list of a wallet's positions, which counts such a position as not checked.

Accepting an offer that has ended in the meantime now says that the offer is gone, in the same words as before the position tokens were kept after closing.
