## Thread — The basket acceptance review states every figure exactly (#4537)

The screen that accepts a basket offer now shows the same six-row receipt as the other lending and borrowing reviews: what you receive, lock, may owe and can lose, the fees, and when the loan ends. Every amount is exact. A borrower sees the least that arrives, which is the loan amount less the initiation fee before any discount.

The grace window for the loan's term is shown and read from the network. Signing waits until that read succeeds.

Your agreement covers everything the screen states. Just before your wallet opens, the app reads the grace window, the rate's place against the market average, and the network's own check of the loan again. If any of them differs from what you agreed to, nothing is signed, both ticks are cleared, and the screen shows the new figures. A figure that moves and comes back also needs a new tick.

The review lists each wallet confirmation before the first one: the terms, each token that needs an approval (with a reset to zero counted when one is needed), and the final transaction. When an existing approval can't be read, the count is given as "up to".

An amount with more decimals than its token has is named as that, with the number of decimals the token supports.

In the Offer Book and the guided matches, the security badge now covers every token in a basket. A basket whose assets have not been read yet is marked as not screened. The guided matches also name a basket's assets, and choosing one opens the basket screen.
