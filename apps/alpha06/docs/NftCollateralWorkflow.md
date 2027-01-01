# NFT-backed loan workflow

## Find an order

Borrowers have a specific token. Lenders have an amount and need to identify the exact collateral. Both see one book of fixed offers and requests. Search by collection name, address or exact token ID. Keep the network attached to every result, including identical token numbers across chains. Choosing a network for a new order affects only creation. A missing feed stays visible. A registered test collection name is a label. Its identity is its network and contract address.

## Set terms or take the other side

- A borrower selects the collection, token ID and quantity and requests mUSDC. A lender offers mUSDC against an exact token. One order fills once, for the whole quantity. Opposite orders for that token remain visible with their own quantities and terms.
- Each row shows the principal, fixed annual rate and term. Show principal plus gross interest at maturity while editing. Use whole base units and the contract's 365-day convention. Keep opening fees separate. The total assumes a full term with no late charges. It is neither the borrower's net receipt nor the lender's net proceeds. Invalid or incomplete terms have no estimate.
- A public order reserves assets in the maker's vault. Acceptance opens the loan. The borrower receives the proceeds in their vault. The NFT is pledged. Display both addresses and applicable permissions at review. An ERC-721 approval covers one token. An ERC-1155 operator approval can cover other tokens in the collection. Permission, the order and the vault signature are distinct. Access, review, simulation and individual consent remain in the existing transaction path.
- The platform provides no market value for this collateral. Do not infer a health factor, a liquidation price or a resale value. The lender can receive the full NFT quantity on default. A wallet's own order links to Portfolio and cannot be taken by that wallet.

## Manage from Portfolio

Show the actual position holder's role, network, block, exact pledge, rate, due time and grace deadline. A borrower sees the repayment quote, wallet approval amount and full payment step. A lender sees the same borrower quote separately from any recorded claim. Group interest and late charges after maturity. A payment approval can leave unused allowance. Full repayment creates separate claims. A default is available only after the grace period and a successful simulation. Show each recorded claim independently, including the actual token and units. If no collateral or surplus is owed to the borrower, the screen shows that fact without a claim button. A claim goes to the holder's vault. A wallet withdrawal is separate.

## Protocol and boundaries

The sources are LoanFacet, LibEntitlement, RepayFacet.calculateRepaymentAmount, LibDefaultRoute.erc20Route, DefaultedFacet.triggerDefault, getLoanDeadlines, getClaimable and the vault rules in CanonicalSpec. Portfolio reads the protocol deadlines including applicable pauses. This screen supports the registered test collections with fixed, single-fill mUSDC orders and pro-rata interest. It does not enable partial payments, collateral sales or new approval paths. Rental pricing and temporary use stay in the rental market.

## Evidence

Use local disposable borrower and lender wallets for both order directions, ERC-721 and ERC-1155, refusal, grace, default, claims and withdrawal. Check the book, editor, approval, acceptance, payment and claims in light and dark at desktop and mobile widths. Check translated views separately. Mocked market data and a fresh local deployment cannot verify public indexing or keeper activity.

## What the quantity means

A user reviewing a pledge needs the number of NFTs that can move. For ERC-721 this is always one. New Alpha06 orders encode one. Existing orders can encode any unsigned 256-bit quantity. The list shows one NFT and the review explains a differing stored value beside the exact field the wallet will sign. The indexed field must match the offer read from the contract, including zero. The original offer goes to the shared acceptance signer. A changed value stops the review. The claim and position also show one NFT.

For ERC-1155, the order covers all the specified units. The current position may have a different quantity from the opening. In Portfolio, read details only for ERC-1155 positions on the visible page, using the inventory block. Read a single loan directly or combine multiple distinct loan IDs. Verify the position token, loan, status, collection, type and token ID. A failed or inconsistent detail leaves that quantity unavailable. Other positions and their controls remain accessible. Opening Manage always gets a fresh review.

The collateral guide and order review explain signed fields in every supported language. These changes add no transaction method, permission or spender.

## Named handover checks

A handover moves an existing obligation. It supplies no new principal. The borrower can check a request number in Portfolio. The market excludes named requests and rechecks the binding at ordinary acceptance. A single ERC-721 cannot be substituted. An ERC-1155 pledge needs the same collection and ID and at least the current number of units. The check reads the link, loan and request at one block, then simulates the protocol action. Only a successful simulation shows its block. The result is historical, grants no approvals and does not authorize any later transaction. Alpha06 has no handover submission path. A future sender must repeat the check with current values at submission.

### If the second wallet prompt is declined

A protected transfer authorizes one exact order. Review within five minutes. Both steps share a 20-minute deadline shortened by any earlier offer expiry. The app requires at least five minutes left before requesting the transfer.

After the transfer confirms, an explicit wallet rejection of the order lets the user review the same terms and confirm again on this page. The app checks the receipt, unused vault commitment, wallet, network, current terms, settings and pending transaction count again. It sends only the original order. Closing the page, leaving the review or waiting past expiry discards the retry. If a submission is uncertain, check wallet activity and the vault before taking further action. A confirmed transfer is never undone by leaving the page.
