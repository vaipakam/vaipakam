## alpha05 — the borrower signs the liquidation line and discount they were shown (PR #4490)

A loan on priced collateral fixes two figures at opening: its liquidation
line and the discount a liquidator may buy the collateral at. The contracts
now let the borrower set a bound on both, and refuse an opening outside it.
Until now alpha05 signed the bound that accepts anything.

Each borrower review in alpha05 now reads those two figures as the protocol
would record them now, states them in plain words as binding rows, and signs
exactly them as the bound. That covers taking a lender's offer, posting a
borrow request, Borrow now, and a borrower's signed order on the rate desk.
A closed discounted sale is signed as "no discount", so the loan opens only
if it is still closed. If either figure moves before signing, the review
names it as a change.

All four routes read the figures and both assets' classes by one rule. The
classes come from the same liquidity check that loan creation records, which
reads the pool's depth now, not the slower check a close-out uses. If either
class changes, the review also names it as a change, because the wording of
the rows depends on it.

Collateral with no market price records neither figure, and the review says
the line does not apply. This holds on Borrow now too, which signs no
bound for such collateral. When the borrowed asset has no market price, the
figures are still recorded and signed, but the review says the loan is never
liquidated on them: it settles in kind at default. When the borrowed asset's
price is not trusted now, the review says liquidation waits on a trusted
price. The discount row also says the discounted sale runs only while the
network's setting for it is on. That setting can change while the loan is
open, and the app cannot read it yet. For a posted request or a signed
order, which a lender fills later, the review shows the figures and the bound
but says that whether they can be used is settled by both assets' prices at
the fill, since the loan takes its classes then. A lender's offer or acceptance, a rental and an NFT
request sign no bound, since no borrower's figures are in question there.

The bound is the exact figure shown, with no tolerance. If the figures get
worse between the review and the transaction, the step fails rather than
open on terms the borrower did not see. A posted request or a signed order
keeps the figures it was made with.

Advances #4475.

> Caveat: a long-lived request or signed order stops filling if its collateral's figures worsen after posting; the borrower posts again to accept the new ones.
