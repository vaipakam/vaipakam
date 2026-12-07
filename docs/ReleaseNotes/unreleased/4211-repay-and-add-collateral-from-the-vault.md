## Cash-out — repay and add collateral from your own vault

A borrower, or anyone else not on the lender's side, can now repay a loan in full or in part from the money in their own vault, and a borrower can add collateral from their own vault. There is no wallet transfer and no approval: the money is already in the vault.

The repayment is the ordinary one with a different source. The new entries name the caller as the payer and the vault as the source, and then run the usual full or part repayment, so every check, figure and event is the same as for a wallet repayment. The legs are moved by a new host. A full repayment sends the treasury share through the fee host and the lender's due to the lender's vault, and a leg the token refuses waits in the payer's vault under a lien, as after a wallet repayment. A part repayment refuses a leg the token refuses, as the wallet version does. The repayment from a standing-instruction reserve now uses the same payer binding, with the reserve as its source.

Only the payer's own money can pay: the part of the vault they could withdraw right now. A loan's collateral, a reserve, an offer's funds, a claim held for another party, a parked leg, and tokens sent straight to the vault without being recorded as the owner's can never pay. A protected account may spend only its Ready balance. A short balance is refused whole. Only loans of an ERC-20 lending asset can be repaid this way, because a rental is settled from the renter's own prepayment, which is already in the vault.

Adding collateral from the vault moves the borrower's own balance under the loan's collateral lien without the tokens leaving the vault. It is refused when the loan's collateral is held in another party's vault, because a top-up from the vault never moves between vaults. The usual health, pause and fallback-cure rules apply unchanged.

A vault outflow to the lender on a repayment is now recorded with the repayment reason rather than the standing-instruction reason, for both the reserve and the vault source.

Closes #4211
