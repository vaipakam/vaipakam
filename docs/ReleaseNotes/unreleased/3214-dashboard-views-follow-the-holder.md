### The dashboard views follow the position holder (#3214)

Closes #3214.

The dashboard's loan and payout lists, and the counts on its headline,
looked for loans by the wallet each loan first recorded. A position token
moved to another wallet did not move with them: the sender kept seeing the
loan, the new holder saw nothing, and a payout was listed for a wallet the
claim no longer pays. They now walk the position tokens the wallet holds, so
each loan and each payout shows for the wallet that holds the position and
that a claim pays. A position already claimed (kept as a receipt) is not
listed.

The offer list and its counts now use the one rule for an offer's state. A
cancelled offer, whose record is gone, and an offer past its expiry are no
longer shown as open.

A new read, the claim-pending batch, answers for each loan side whether a
claim is still pending, using the same rule the claim itself applies. A wallet
holding a position it received on an ended loan can ask it directly instead
of guessing. Pending does not promise the claim pays now: the claim can still
refuse, for instance while a lender payment parked at settlement is still
refused by its token.
