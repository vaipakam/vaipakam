## alpha05: the offer book reads the chain when the index is down

When the offer index cannot answer and the app holds no earlier copy of the
book, the Offers page used to say only that the book could not be read. It now
reads the protocol's own list of open offers from the chain instead.

The read is one moment of the chain: every figure comes from the same block,
and the page names that block. It reads the newest 60 open offers and says how
many it shows out of how many the chain lists, and how many older ones are left
for the index. Offers bound to a running loan or reserved for a takeover are
left out, as the index-fed book leaves them out, and an offer whose record
could not be read is counted rather than dropped.

Two things only the index records, whether the position behind an offer has
moved and the maker's standing on the Terms, are shown as unknown in this
list. An offer's own page still reads it from the chain before anything is
offered.
