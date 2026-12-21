# Loans opened in one transaction, grouped in one borrowing (#4786, VLT-169)

## What it does
`BorrowingFacet.groupOpenedLoans(holder)`, called last in the borrower's own `MulticallFacet.multicall`, puts every loan the transaction opened for `holder` into one borrowing. The target is the one borrowing this transaction opened for `holder`. If the transaction opened none, a fresh borrowing with default settings and no reserve is opened. The target is never a borrowing from an earlier transaction, and no settings are copied.

## Where the lists come from
- `LibTxOpened` holds two transient lists per party. A list's length sits at `keccak(tag, party)` and its items follow.
- `LoanOpenRecordFacet.recordLoanOpened` notes each loan under its borrower-position holder. This is the one opening record every route reaches: accept, match, instant market, intent fill, signed offers, basket and rate auction settle. Lender-sale vehicles do not reach it.
- `LibBorrowing.open` notes each borrowing under its owner, in the same place `BorrowingOpened` is emitted.
- Because transient storage clears at the end of the transaction, a later transaction can never see the lists. Nothing from the caller enters them.

## Checks
Every loan must be on the first loan's pair, held by `holder`, and either outside any borrowing or already in the target. Each join runs `LibBorrowing.add`, so the eligibility, pair and cap rules live in one place. It also runs `_requireCarriable` (the settings-carry rule shared with gather). For a governed account, a join that `LibSettingsLoosening.gatherLoosens` would wait on is refused, as `GroupWouldWait`. It is never queued, so nothing outlives the transaction half-done. The caller must be `LibProtectedAccount.manager(holder)`. Pause and sanctions gates apply.

## Alternatives considered
1. **Caller passes the loan ids.** Rejected. The ids are then the caller's claim, and the entry would need to prove they opened in this transaction. The contract's own list proves it without trust.
2. **Group automatically inside loan creation.** Rejected. It changes every opening route's behaviour and gas for all borrowers, and it would group loans the borrower meant to keep apart.
3. **Storage marks cleared at the end.** Rejected. A mark that survives a failed clear outlives the transaction. Transient storage is exact.

## Recommendation
An explicit opt-in step that reads the transient lists (this design). It needs one new entry. Opening routes gain only a list write.
