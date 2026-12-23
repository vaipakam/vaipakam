## Adding collateral needs no price

A borrower can add more of the collateral a loan already has at any time, from the wallet or from the vault. Neither a price nor market depth is asked, whatever the asset's standing when the loan opened. The pledge must be a token counted in amounts; a loan backed by an NFT refuses the step by name.

The collateral-added event states the loan's health factor and loan-to-value after the step. When either could not be read, both are logged as 0, which means "not read".

A loan in the fallback state returns to active only when both figures were read and both are inside the loan's own limits. The automatic top-up still waits for a price, because it sizes what it adds by the price.
