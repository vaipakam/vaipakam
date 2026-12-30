## alpha05 adds to and takes back a named asset of a basket loan (#4537)

The page of a basket loan now lists each collateral asset the loan holds and how much of it can be taken back now. The holder of the borrower position chooses what to do, then the asset, then the amount, and reviews it before signing.

More of an asset the loan already holds can be added from the wallet or from the holder's own vault balance. From the vault no token moves: the amount becomes locked to the loan. Adding stays open while the protocol is paused.

Taking back is limited by what the whole loan needs, and the amount goes to the holder's vault. The page says why it is closed when it is, such as a pause or an open refinance request.

The actions for a single collateral token no longer appear on a basket loan, where they reported that the collateral could not be read.

A browser test adds to and takes back from a basket loan, and buys one listed for sale, on a local chain. No test network has a basket loan yet, so none of this has been tried on one.

Advances #4537.
