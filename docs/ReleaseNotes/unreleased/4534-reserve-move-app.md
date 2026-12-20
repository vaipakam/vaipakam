## Apps — move a collateral reserve between borrowings (PR #<n>)

The alpha app's Claims page now lists a borrowing's collateral reserve beside its payment
reserve, under the renamed heading "Borrowing reserves". Where some collateral is reserved, the
owner can move part or all of it to another of their own borrowings on the same collateral
token. The owner types the other borrowing's number and the amount; nothing is pre-filled.

The move is one transaction of two protocol steps, both or neither: the reserve withdrawal
releases the amount into the owner's own free vault balance, and the new vault-funded collateral
reserve step sets the same amount aside for the other borrowing. The owner signs one message,
the Reserve commitment naming the token, the amount and the destination borrowing, and sends
one transaction; no token approval is asked and no token leaves the vault. The review refuses
what it can read for certain (a pause, a flagged wallet, nothing reserved, the same borrowing,
one the wallet does not own, a different collateral token, an amount above the reserve), and the
protocol's dry run, with the signature assumed, says the rest before anything is signed. The
finish card is measured from the two events, the release and the reservation.

The new event is filed under the reserve's holder in the shared activity rule, named in the
indexer's statement table as moving nothing, and labelled in both apps' activity feeds. The
app's error copy and its translations gain the two new refusals the branch brought.

Advances #4534.
