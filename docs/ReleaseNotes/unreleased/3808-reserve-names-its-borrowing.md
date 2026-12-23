## Thread — A reserve step acts on the borrowing that was reviewed (advances #3808, #4537)

A borrower can group loans into one borrowing and set aside a reserve for it. Adding to that reserve, choosing its asset and setting its standing instructions now name the borrowing the review showed, both in the signature and in the transaction. A loan that is in no borrowing yet is still named as the loan, and the step opens a borrowing for it.

Right before it asks for a signature, the main app checks that the loan is still in the borrowing it showed. If it is not, it says so and sends nothing. An approval given for the step is put back.

The rule lives once in the shared package, for the payment reserve and the collateral reserve alike.

One message is also clearer: a signed offer that names both a wallet and a list, without a time for the list to start, now says that this time is what it lacks. It is updated in every language.
