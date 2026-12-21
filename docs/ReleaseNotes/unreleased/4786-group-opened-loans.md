## Auto-lend — loans opened in one transaction go into one borrowing (PR TBD)

A borrower who opens several loans in one transaction, for example by accepting two offers in one multicall, can now put them all into one borrowing in that same transaction. The new BorrowingFacet entry groupOpenedLoans is meant as the last item of the borrower's own multicall. It reads the loans that this transaction opened for the account and puts them in one borrowing: the borrowing this transaction opened for that account if there is exactly one, otherwise a fresh borrowing with default settings and no reserve. It never adds them to a borrowing an earlier transaction opened, and it copies nothing from one.

The contract keeps the list itself. Loan creation notes every loan it records under the borrower position's holder, and opening a borrowing notes the borrowing under its owner. Both lists live in transient storage, so they exist only for that transaction and nothing is written to lasting storage. The caller cannot supply or edit them. Lender-sale vehicles never reach the loan record, so they are never listed.

Each loan joins through the ordinary add rule, with the existing BorrowingLoanAdded event: the eligibility check, the pair check, the most loans a borrowing may hold, and the settings-carry check all apply. No value moves. Only the account's manager may call it. It refuses, by name and moving nothing, when the transaction opened no loan for the account, when it opened more than one borrowing, when a loan is already in an earlier borrowing, when the loans are on different pairs, when a loan's borrower position has left the account, or when, for a protected account, a join would loosen a setting that must wait. In that last case the borrower adds the loan later through the ordinary gather, which applies the wait. Because the step is part of the same multicall, a refusal undoes the whole route, including the loans it opened.

Statement VLT-169. Design note: docs/DesignsAndPlans/GroupOpenedLoansDesign.md. Closes #4786.

> Caveat: the app routes (the borrower's multicall that ends with this step) are owned by the app threads and land there.
