## Rate Desk: lending in one asset on one network (PR #4159)

Beside the pair view, the Rate Desk now shows the lending asset across every pair on the active network. Under "waiting to lend" it shows what the chain's ledger counts as available in Auto-lend slots, the money set aside in lending balances, the open offers on the book and the signed offers. Under "already lent" it shows what is lent on every route, and the parts lent from Auto-lend slots and through the instant market.

Each figure names its source. The slot and lent figures are the contracts' own market ledger, read from the chain with the time of the read, and a refresh that fails is stated rather than leaving older figures in place; the chain counts Auto-lend as of the start of today (UTC) and counts each lender's balance once. The offer figures come from the indexed record through a stated block and that block's time. The two are read at different times, so they are shown apart and never added together. A figure that cannot be read says so and is never shown as zero.

The index answers the offer figures from a new read that sums open lender offers in the asset across every collateral asset, on-book and signed apart, with the same filters as the pair view. It is held back while the index holds events past the block it has finished scanning, or an open offer it recorded from a read whose block is not known, and a book with more open offers than the read takes is stated as too large rather than summed from part of it. The signed total is stated as not shown while the index re-reads, after the network replaced recent blocks, which of its orders were taken or cancelled. A signed offer posted after part of it was taken carries the block at which its taken part was read, so that read holds the total back until the scan reaches it.

The line for flash loans reads "not available yet": flash loans are not on any network yet, and the line shows their figure once they are.

Advances #4147. The flash-loan figure follows #4150.

> Caveat: money set aside in lending balances can serve every pair a lender has a slot on, so it is stated for the asset and not split by pair.

The Auto-lend line is the ledger's figure, not what a borrow will get. The view says so beside it: the ledger can count a lender's balance that is below the smallest fill of every slot with room left, and slots whose terms are still too new to fill, so a borrow preview is the binding answer for one borrow.
