## App: which borrow requests can take over a loan

The screen for handing a loan to another borrower now lists a request only
when it pledges the loan's own collateral. For an ERC-20 that is the same
token and at least the same amount. For an ERC-1155 it is the same token id
and at least as many units. The same check runs again on fresh figures right
before the handover is sent.

A loan secured by a single NFT can't be handed over, because that NFT is
already pledged to the loan. The page then shows no handover card, and the
list of ways to repay or exit early says why.
