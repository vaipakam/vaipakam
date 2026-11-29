## Secured vault: the owner's commitments, proven to the vault itself (Stage B3 part 2)

Each vault now has its own record of what its owner has committed to, and the proof that the owner did. A commitment is typed data that the owner's wallet shows in full: the asset, the amount and the terms. The vault accepts it once, under one of four proofs. The first is a call from the owner's wallet earlier in the same transaction, for wallets that send several calls as one. The second is the owner's signature in the vault's own signing domain; a contract wallet is asked by static call, so it cannot act during the check. The third is the owner's own send of an NFT to the vault, naming the commitment in the transfer. The fourth is a Permit2 transfer in which the vault itself is the spender and the commitment is part of what the owner signed. A used or revoked commitment can never be used again, and an authorization does not outlive its transaction.

The vault now accepts its owner's own NFT sends. Such a send adds the token to the owner's free balance, and if it names a commitment, it authorizes that commitment for that token alone. A contract that calls the vault's receive hook itself can commit only its own token, never anything else the vault holds. Transfers from anyone else are refused, as before.

The rules live in a new code contract, fixed in the vault code and reached by delegatecall, with its own storage namespace, layout-guard root and size test. The vault's NFT receive hooks moved into it, because the vault code had about 230 bytes of room left.

This is a fresh-deploy change, carried with B3.

Advances #3379. The openings that use these commitments (posting, accepting, the lending mandate, the reserves, the due-date plan, the refinance request) follow in this part, as the outflow policy design describes.
