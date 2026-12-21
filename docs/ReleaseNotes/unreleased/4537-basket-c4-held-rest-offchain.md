# Basket loans: the borrower's held rest, claimed from the loan page (#4537 C4)

When a basket loan is closed out with its collateral split in kind, each
collateral asset's rest normally goes free to the borrower position's holder
at once. If that holder was flagged at that moment, the rest is held for the
borrower's side instead, in the borrower's own vault under the loan's lien,
until the holder claims it once the flag clears.

The loan page now shows that held collateral to the borrower position's
holder, asset by asset, as the chain records it, with a button to claim it.
The claim makes each amount free balance in the holder's vault. The page
names only what is held; the reason for a flag appears only in the flagged
wallet's own banner.

The activity feed labels the hold and the claim, and the indexer reads the
loan's collateral again after either. The account statement shows a claim
as money moving only when the claimer is not the wallet whose vault held it
(the borrower position changed hands after the close-out); a claim in the
same vault is no money row, and a short arrival is said. Plain-language
messages for the in-kind close-out's refusals (nothing held to claim, a
lender share its token refused, a price not trusted) are added in every
language.
