# NFT rental workflow

## What changes for each person

A renter can browse listings without connecting a wallet, inspect one exact token, then check its terms. A renter looking for a specific token can post a request instead. An owner can browse requests or list a token. Both paths use the same market and match one order in full.

| Screen | Decision | Information and controls |
| --- | --- | --- |
| Rental market | Find an existing order or create one | Listings and requests together by default, side counts, collection or token search, network on each result, daily price and full-term rent. The network picker beside creation applies only to new orders. Missing feeds stay visible. |
| List or request | Choose a token and fixed term | Collection, exact token ID, quantity for ERC-1155, daily rent for the entire quantity and days. Show opposite orders for the same token. No implied price or automatic acceptance. |
| Order details | Inspect the counterparty's terms | Read-only token and terms, network, order number, counterparty and token addresses. Identify the viewer's role. The maker can manage their order from Portfolio. |
| Review | Know what moves before approval or signature | Separate rent, buffer and total from network costs. A listing reserves the NFT, a request reserves payment. Acceptance starts use. Only the renter prepays. A permission alone does not open a rental. Show the scope of any NFT approval. |
| Portfolio | Understand the remaining time and money | Show the original use expiry separately from settlement and grace dates. Show remaining prepayment, buffer, accrued rent, late charge and estimated renter refund separately. The renter can return during the payment window. An eligible daily charge and a verified default have distinct consequences. |
| Closed position | Collect what is recorded | Each holder claims separately to their own vault. Withdrawal to the wallet is another transaction. Keep unavailable payouts distinct from zero. |

## Interaction and boundaries

Use a compact market list with recognizable collection symbols, labelled figures and one link per row. Keep the estimate beside the editor on wide screens and immediately below the fields on small screens. Use the same visual vocabulary inside Portfolio. Show a short explanation next to the decision and a help link to the rental article. Keep addresses selectable and numbers readable in right-to-left layouts. No external NFT media is fetched.

The collection's own renter record is advisory. For ERC-721 use the vault's exact interface query. A failed read is unknown. ERC-1155 use is recorded per rental in the owner's vault. A collection record cannot establish whether another app recognises use. Never gate a transaction on the optional read.

## Contract checks

- LoanFacet and the vault implementation (VLT-139) give time-limited use. The NFT stays in the owner's vault. The daily price covers all units. Multiply once by days. The order's nonzero buffer snapshot takes precedence over the live rate. Until the read succeeds show only the rent subtotal.
- RepayFacet and RepayPeriodicFacet (VLT-148) charge started days on ordinary return, at least one, accounting for previous daily charges. Preserve any full-term condition on existing positions. Display the quoted late charge and return estimate at the same block. A final daily charge closes the rental. Claims follow separately.
- Use ends at the original expiry even if a pause shifts settlement deadlines (PLT-043). After grace the ordinary return path closes. Default pays remaining rent to the lender side and protocol and the buffer to the protocol. Show no refund for that outcome.
- Keep the existing token checks, access checks, exact order re-read, opt-in acknowledgement, wallet and chain checks and transaction simulation. No new write methods, secondary sales or permissions. NFT collateral remains a distinct journey.

## Acceptance

Check each posting direction and both holders on a fresh local deployment. Cover wrong ownership, stale terms, an unavailable record read, a partial day, daily deduction, post-grace default, early return, both claims and separate NFT withdrawal. Check both themes and phone and desktop widths, long identifiers, filtered and unavailable results, keyboard help and right-to-left text. Local tests do not demonstrate live indexing or keeper activity.
