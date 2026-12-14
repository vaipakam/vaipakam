## Cash-out — repay by selling a token from your own vault

The holder of a loan's borrower side can now repay the loan, in full or in part, by selling a token they keep in their own vault. The sale and the repayment are one step: the token is sold for the loan's lending asset, the proceeds pay the ordinary repayment, and what is left over goes back into the vault in the lending asset. No wallet transfer and no approval are needed.

The sale sells exactly the amount the holder names, through the swap routes they list, trying each in turn until one completes. It must bring at least the higher of the holder's own least figure and the price guard's value of what is sold, less the widest slippage the swap-to-repay routes allow. Where either token has no price, the holder must state a least figure and agree to sell without a price. What the sale brings is measured on arrival and pays the repayment exactly as a wallet would: the same amounts, splits and events, with the holder named as the payer. If it falls short of what the repayment needs, nothing moves. The step then checks that the platform holds no more and no less of the lending asset than before it began, so no other money can pay and nothing is left behind. No fee is charged for the sale.

Only the holder's own free balance is sold: never the loan's collateral, a reserve, an offer's funds or money held for another party, and on a protected account only the Ready balance. The leftover is the holder's own balance, outside the Ready balance. The lending asset itself is not sold; it repays from the vault directly. Only the borrower side's holder whose vault holds the collateral may use this step, for loans of an ERC-20 lending asset, and a holder flagged by the platform's own list is refused; the plain repayment from a wallet stays open to them. The sale leaves the vault as a holder sale, so it waits the withdrawal delay after the borrower side was taken, and it is refused while the account is locked.

A new event, `RepaidWithVaultAsset`, records the token sold, what the sale brought, what paid the loan, the leftover, the route used and the least the sale accepted. A preview reports the first refusal, the figures, and when the holder-step wait opens.

The activity statement shows the step to the holder as two rows: the token sold, and what the sale brought in the lending asset, each set against the other. The repayment's own rows show what paid the loan, and the leftover stays inside what the sale brought, so it is not counted twice.

Closes #4210
