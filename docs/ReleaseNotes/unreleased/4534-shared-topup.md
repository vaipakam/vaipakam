## Auto-lend — the shared top-up between a borrower's own loans (PR #<n>)

A borrower who has gathered several loans into one borrowing can now turn on a shared top-up. When a loan in that borrowing falls below its top-up trigger and the borrowing's collateral reserve cannot bring it back to target, collateral moves from the borrower's healthiest loans in the same borrowing to the weakest ones. The move happens inside the existing permissionless top-up run, straight after the reserve has been used, so the order is always reserve first, then the shared draw.

The move stays inside the borrower's own vault. Nothing leaves it and no token is transferred: the source loan's collateral lien goes down by the amount moved, the destination loan's lien goes up by the same amount, and both loans' recorded collateral change through the one collateral writer. Each move emits one event naming the borrowing, both loans, the owner, the asset, the amount, both loans' health factors before and after, both loans' collateral after, and who ran the step. A preview returns the moves the next run would make and the reason each loan would be skipped.

A source never gives below the owner's keep level, which must sit at least a margin above the top-up target, and never more than the ordinary withdrawal limit for that loan allows at the time of the move. Its room is also sized against the lower of the live price and the last hourly checkpoint, so a price spike cannot inflate it. A loan that received collateral cannot give it back in the same run, a loan listed for sale is not a source, and the run is skipped as a whole when the account is locked, a party is flagged, the price is unreadable or the pair is not calm. Turning the shared top-up on, or lowering the keep level, waits the protected account's delay; turning it off is immediate. The setting lapses when the account's lock generation changes.

Lenders of a source loan can read whether their loan may give collateral to the borrower's other loans, and at what keep level, through a dedicated view. The feature has its own admin switch and ships off.

The design and the alternatives considered are in docs/DesignsAndPlans/BorrowingDesign.md, section 19. Advances #4534 (steps 1 and 2).

> Caveat: the owner-signed refill (step 3b) is not in this change; the shared draw does not yet refuse a run that should wait for a refill.
> Caveat: the keeper does not yet read the shared preview, the indexer does not yet record the move event, and the app does not yet show the source lender's statement; those land in their own threads.
