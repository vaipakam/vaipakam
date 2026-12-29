## Thread — A collection that keeps its own renter record is told of the renter (PR #5309)

Some NFT collections can say who may use an NFT for now, by the common ERC-4907
standard. When such an NFT is rented, the owner's vault is meant to write the
renter there as well as in its own record.

The vault asked a collection for a slightly different version of that standard
than the published one, so collections made elsewhere answered no and were not
told. It now asks for the published one. The vault's own record, the payments and
the return of the NFT were not affected.

The test NFTs answer to the published standard too, so a testnet deploy with this
change needs new rental test NFTs.
