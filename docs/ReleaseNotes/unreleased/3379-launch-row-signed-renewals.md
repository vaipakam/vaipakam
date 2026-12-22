## Launch list — a main network waits for the owner's renewal terms

When a lender sets money aside to lend, they sign how far repaid money may be put back to lend again: a limit, whether interest may be put back too, and an end date. The launch list now has a row for whether the vault itself applies those terms. The launch check reads a rule number from the vault's own code. Vault code that states no such rule only records the terms, so the row reads off.

A main network needs the row on, so the launch check refuses mainnet until the vault applies the terms. Test networks expect it off for now and are not held up.

The reading of the vault code is one shared step for this row and the signed-collateral row.

Advances #3379.
