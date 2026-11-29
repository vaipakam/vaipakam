## Keeper — a closed network is no longer served (#3858)

When a network has finished winding down, governance records it as Closed in its deployment record, in a reviewed commit, only after the chain shows the closing switch on and no loan open. The keeper now leaves such a network out of the networks it serves, so all of its passes stop there. Each run says which configured networks it is not serving because they are closed.

A network that is only Closing is still served. Whether a network is closing is the chain's own fact. The passes that would open a position read it and stand down, and the passes that help a loan end keep running.

Reopening works in reverse. The record is set back to open first, and the keeper serves the network again from the deploy that carries that record.

Advances #3858.
