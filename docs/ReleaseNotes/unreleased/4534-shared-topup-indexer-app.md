## Indexer and app — the shared top-up between a borrower's own loans (PR #5309)

The indexer now records each shared top-up move. When spare collateral moves from one of a borrower's loans to another in the same borrowing, both loans' recorded collateral is set to the figure the move's event states for each, so the loan pages and lists show where the collateral backs now. The move gets no inbox row of its own yet; the reason is written down beside the other top-up events, which get theirs together.

On a loan's page, every viewer of an active ERC-20 loan, the lender first, is told whether the loan's collateral may move to the borrower's other loans and the lowest health factor it may fall to that way. A change still waiting counts, so the level shown is the lowest the loan may reach. The same statement sits on both lender sale screens. When the network's switch is off the page says so, a network without the feature says that, and a failed read says it failed rather than reading as off. Each statement also says that a move changes only which loan the collateral backs inside the borrower's own vault, and that no tokens leave it.

The borrowing's owner gets the setting on the same card: whether it is on, waiting the protection delay (and from when), or ended by a lock of the account, the collateral top-up it serves, the keep level with the lowest one allowed now, whether setting it waits the delay, and the switch when it is off. Turning it on or saving a keep level is checked against the contract before the wallet is asked; turning it off is always offered while something is set.

A loan secured by a basket of tokens shows none of this, in either app: the protocol refuses the shared top-up on its borrowing, because that borrowing holds only the one loan. Where the app cannot read how a loan is secured, it says the shared top-up could not be read.

Advances #4534.
