## alpha05: the offer book says where our index disagrees with the chain (#4427 item 6)

The offer book is listed from the index, which only suggests what to look at.
Each listed offer is now read again from the chain: its terms and its state.

Where the two differ on the offer's state, creator, amounts, rate, collateral,
term or expiry, the row is kept and shows the chain's answer, with a notice
that our index disagrees with the chain here and which parts differ. An offer
the chain no longer holds open (filled, cancelled or sold) shows the chain's
state instead of the index's terms. While the chain is being read, the book
says the figures shown are the index's; an offer whose chain records could not
be read shows the index's figures with a notice that they are unchecked, never
as if the two agreed. The comparison covers a rental fee's payment asset too,
and the chain is read again whenever the index files new terms for an offer.

No row is dropped for a disagreement, and no contract changes.
