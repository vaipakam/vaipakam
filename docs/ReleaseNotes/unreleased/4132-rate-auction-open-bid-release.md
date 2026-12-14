## Rate auction — open, bid, improve, close and release (step 1)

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
auction when it opens, and the open reports the smallest loan so the review
can show any possible shortfall as an amount. Where the cap is 1 no auction
can fit, so the open refuses with its own named refusal stating the cap.

Anyone may close an auction from its closing time. The close moves no funds
and gives the same result whoever calls it: it records a lapse when the bids
total less than the least amount, otherwise the amount to fill and the
clearing step, the lowest rate at which the bids reach that amount. Bids
below the clearing step fill in full and bids above it fill nothing. On the
clearing step bids fill earliest first, in the order they joined the step (an
improved bid joins the back again): each in full while it fits, then one in
part, and the rest nothing, so at most one bid is filled in part. A share
for that one below the smallest loan is not filled and lowers the amount to
fill. That can leave the fill below the least amount by less than one
smallest loan; the auction still fills, and the close event states the
remainder. The close writes each fill against its bid and names them in its
event; a bid it filled nothing can be released at once. Releases need no pause check, so a held amount can always
come back to its owner's free balance, including while the platform is
paused or the network is closing. From the end time (the closing time plus
the settle window recorded at the open) everything not lent can be released.

The feature ships switched off. Its settings (the smallest auction, the
smallest bid share, the longest closing time, the settle window, the
collateral margin and how many auctions one wallet may have open) are
bounded, and the settle window is fixed for each auction when it opens.

Anyone may settle a closed auction until its end time; it refuses while the
network's sequencer is down or recovering. A settle call names only how many
loans to open, never which: it takes the next filled bids in the close's own
order (lowest rate first, and on each rate in the order the bids joined), so
no caller can choose an outcome. How many one call may open is a bounded
admin setting (1 to 2, default 2, because one loan costs about 5 million
gas; it rises only after the fill gas work is re-measured), readable on
chain, and a larger or zero count is refused by name with the limit and the
count sent; a caller may always settle fewer. The call returns each bid's
outcome (loan opened, skipped with its reason, or waiting with its reason),
the same as its events, and whether the settle is complete; the last call
states the loans opened and the bids skipped. Each filled bid becomes
its own loan at the one clearing rate, whatever rate the bid named: its
principal is lent from the bidder's vault to the borrower's through the
ordinary match, with no matcher share, its collateral is that loan's share of
the posted collateral, and the part of a bid that was not filled is released
in the same step. A bid that cannot open for a reason of its own (its money,
its bidder flagged, its Terms or risk standing, its own limits) is skipped
and its reason reported, the rest go on, and the skip is final: its turn is
spent and its money can be released at once. A refusal the bid shares with
the auction (the pair's price, the borrower, a paused asset, or any refusal
not known to be the bid's own) spends no turn: the settle reports the bid
waiting and stops there, and the next call tries it again once the condition
clears. At the end time whatever is still unsettled lapses and every held
amount can be released. Once
the settle is complete the borrower can release the collateral no loan took.
The first loan opens a borrowing for the borrower and the rest join it; until
the end time the borrowing keeps a place for every loan still to open (a
skipped bid gives its place back), and the auction's loans join under the cap
recorded at its open. A party is held to what it committed to, and to nothing
else: a Terms version that comes into force after it committed, or a change
to its risk level, stops no loan of the auction, while sanctions, the pause,
the closing switch, the price guard, loan-to-value, health factor, cadence
and the concentration cap are all asked at the settle as they stand then, and
its next step outside the auction asks Terms and risk afresh. Each loan
states the auction, the bid, the bidder, the amount, the collateral, the rate
and the borrowing.

The keeper passes for close, settle and release are recorded as gaps on the
same card and will ship disarmed.

At the settle, each loan's two sides are built in the call and never rest on the book. The filled part of a bid moves from the bid's hold to a hold for that one loan, the rest of the bid is released to the lender, and the loan names its source as a rate auction bid. The money never leaves the lender's vault unheld.

Advances #4132.

> Caveat: a release returns money to the owner's free vault balance, not to a protected Ready balance it may have been drawn from.
> Caveat: a filled bid the settle does not reach by the end time is released, not lent.
