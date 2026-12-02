## Rate auction — open, bid, improve, close and release (step 1, part 1)

A borrower can now open a rate auction: they name the amount they want, the
least amount they will take, the highest rate they will pay, the term and a
closing time, and post collateral enough for the whole amount at the highest
rate plus a safety margin. Lenders bid an amount at one of the auction's
rates (the ladder: up to 256 equal steps down from the borrower's highest
rate), may improve a bid by lowering its rate or adding money, and a bid in
the last ten minutes moves the closing time by ten minutes, never more than
one hour past the first closing time. The design is
`docs/DesignsAndPlans/RateAuctionDesign.md`.

Nothing leaves the owners' vaults while an auction runs. The collateral and
every bid rest in their owners' own vaults under two new lien kinds in the
one encumbrance ledger, so the Diamond holds nothing. Money a party has not
yet put in its vault is drawn from its wallet into the vault first, and the
event that records each hold states what came from the vault and what from
the wallet, measured as it arrived. Each release states the owner, the
token, the amount and the reason (lapse, above the clearing step, not filled, the end
time, or a cancel), and the freed amount is the owner's free balance again,
ready to withdraw. Views report each auction, its ladder totals, each bid
and what each wallet holds in auctions per token.

The smallest bid must be at least twice the amount wanted divided by the
borrowing's cap on open loans in force at the open (25% at the default cap
of 8, 12.5% at 16), so the loans of one auction always fit one borrowing.
That figure and the smallest loan the platform opens are fixed for the
auction when it opens.

Anyone may close an auction from its closing time. The close moves no funds
and gives the same result whoever calls it: it records a lapse when the bids
total less than the least amount, otherwise the amount to fill and the
clearing step, the lowest rate at which the bids reach that amount. Bids
below the clearing step fill in full and bids above it fill nothing. On the
clearing step bids fill earliest first, in the order they joined the step (an
improved bid joins the back again): each in full while it fits, then one in
part, and the rest nothing, so at most one bid is filled in part. A share
for that one below the smallest loan is not filled and lowers the amount to
fill. The close writes each fill against its bid and names them in its
event; a bid it filled nothing can be released at once. Releases need no pause check, so a held amount can always
come back to its owner's free balance, including while the platform is
paused or the network is closing. From the end time (the closing time plus
the settle window recorded at the open) everything not lent can be released.

The feature ships switched off. Its settings (the smallest auction, the
smallest bid share, the longest closing time, the settle window, the
collateral margin and how many auctions one wallet may have open) are
bounded, and the settle window is fixed for each auction when it opens.

Not yet in this part: the settle that opens the loans. The keeper passes for close and release are recorded as gaps on the
same card and will ship disarmed.

Advances #4132.

> Caveat: a release returns money to the owner's free vault balance, not to a protected Ready balance it may have been drawn from.
> Caveat: bids that the close filled stay held until the settle lands, or until the end time.
