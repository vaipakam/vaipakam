## Thread — The keeper reads large offer books with fewer requests

The keeper matches lender and borrower offers and checks how well each loan's assets can be sold. Both jobs used to ask the network about everything again each minute, so their cost grew with the number of open offers and loans. They now remember what cannot have changed and ask only about what is new.

For matching, the keeper first compares two offers itself and leaves out a pair the contracts refuse whatever the market does, such as two rates that do not meet or two terms that differ. Every remaining pair is still judged by the contracts' own preview before anything is sent. A pair the contracts refused is asked about again after a few minutes, or at once when either offer changes. A sample of the pairs left out is put to the contracts regularly; if the contracts ever accept one, the keeper stops using its own comparison and tells the operators.

A match can also be refused while its transaction is being prepared, after a preview that allowed it. The keeper used to try such a pair again every minute, and the other side of it waited for that run. It now leaves the pair alone for a few minutes; where the contracts confirm that a wallet on the sanctions list is the reason, that wallet's other offers wait too and the other side stays free.

The keeper fits the size of its requests to what the network node answered the last time.

A large offer book is followed through the network's event records and read whole again every fifteen minutes, or earlier when the number of open offers does not agree. A small book is still read whole.

For the sale check, the keeper asks for the largest and smallest test sizes first and stops as soon as the answer is settled. The result is the one that asking for every size gives. The list of assets that loans name is kept between runs and read whole again every fifteen minutes.

None of this memory is used for liquidations, defaults or repayments. Those still read each loan from the network on every run.

> Caveat: a pair the contracts refused for a reason outside the two offers can wait up to five minutes before it is tried again.
