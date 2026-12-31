## The deploy asks for no more gas than one transaction may have

Networks refuse a transaction that asks for more than about 16.8 million gas, even when it would use less. Two steps of a fresh deploy read the platform's whole function table and need about 14 million; with the usual safety margin they asked for 18 million, and Base Sepolia refused the first of them. Both now name their own gas, which fits. The part-finished deploy on Base Sepolia is left unused.

The rehearsal did not show this, because its copies of the networks did not apply that limit. They do now.

The six contracts that sit at one address on every test network move on to their fourth planned address, because the third is used up on one of them. The main networks' plan is unchanged.
