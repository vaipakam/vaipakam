## Borrowing — a vault-funded reserve stays in the vault that holds the collateral (PR #5309)

Funding a borrowing's collateral reserve from the owner's vault is now refused while any loan
the borrowing counts keeps its collateral in another vault. That happens when the borrower side
of a loan has changed hands and its collateral has not yet been moved to the new holder's vault.
The reserve would otherwise sit in a vault where no loan of the borrowing has its collateral.
The refusal names the loan and the vault owner, as the same check on collateral added from the
vault does. Funding from the wallet is unchanged.

Nothing changes for the top-up run: it already moves a reserve into a loan only once that loan's
collateral sits in the owner's vault, and otherwise skips the loan with its reason.

Statements: VLT-166, VLT-422, VLT-423. Advances #4534.
