## Basket loans: the borrower's held rest, claimed from the loan page (#4537 C4) (PR #4944)

When a basket loan is closed out with its collateral split in kind, each
collateral asset's rest normally goes free to the borrower position's holder
at once. If that holder was flagged at that moment, the rest is held for the
borrower's side instead, in the borrower's own vault under the loan's lien,
until the holder claims it once the flag clears.

The loan page now shows that held collateral to the borrower position's
holder, asset by asset, as the chain records it. The borrower's ordinary
claim releases it (there is no separate claim), so the claim list and the
loan page's claim count the held collateral as something to claim and name
each amount; the claim makes each one free balance in the holder's vault.
The page names only what is held; the reason for a flag appears only in the
flagged wallet's own banner.

A lender share whose token refuses the move at the lender's claim stays
recorded for the lender's side, and the lender position token is kept. The
claim's done message now says so, and the loan page shows the lender
position's holder each share still waiting, whatever the loan's status, with
a button to try again. What a try moved (as measured on arrival) and what was
refused again are read from the transaction itself.

The activity feed labels the hold and the claim, and the indexer reads the
loan's collateral again after either. The account statement shows a claim
as money moving only when the claimer is not the wallet whose vault held it
(the borrower position changed hands after the close-out); a claim in the
same vault is no money row, and a short arrival is said. Plain-language
messages for the in-kind close-out's refusals (nothing held to claim, a
lender share its token refused, a price not trusted) are added in every
language.

The lender's claim on a basket loan closed in kind now names the basket
collateral it moves to the lender's vault, leg by leg, on the Claims page, in
Claim everything and in the confirmation, even when the claim row itself is
zero; amounts the app cannot read are said to be unread. After a partial
retry of the basket collateral still to collect, the result stays on the card
beside the retry for what remains. The account statement charges a lender's
basket share and the treasury's share to the vault they actually leave, the
loan record's borrower, even after the borrower position changed hands.

A lender whose claim ran while a token refused part of the basket collateral
keeps that loan on the Claims page and in Claim everything until the rest is
collected; the batch collects it with the retry, never a second lender claim,
and the loan page offers only the retry for it.
