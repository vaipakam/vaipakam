## Lenders' turns: the index records how long lenders' money has waited

Lenders at the same rate now take turns by how long their money has waited
(owner decision 2026-12-02). The index now records each lender's
waiting-since time in a lending asset, the time each Auto-lend slot's terms
were last set, and every slot fill with the waiting time it counted.

Two new public reads use these facts. The first tells a lender where each of
their Auto-lend slots stands among the open slots at the same rate on a pair:
how many have waited longer, how many exactly as long, and how many the index
cannot place. Other lenders are counted, never named. The second gives each
open lender offer's waiting-since time on a pair, so the instant-borrow
chooser can put offers in the same order: an offer funded from a wallet
counts from when its terms were set, and a signed offer from when it entered
the book.

A time the index does not hold is stated as unknown, never guessed, and such
a source is counted apart rather than placed. Both reads are held back while
the index is still filling the book or has recorded events past the block it
has finished scanning. Activity has plain words for the two new events.

Part of #4160.
