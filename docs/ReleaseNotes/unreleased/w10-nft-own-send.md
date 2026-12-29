## An NFT enters a vault by its owner's own send (PR pending)

The owner sends an NFT from its wallet to its vault with an ordinary NFT transfer. The vault measures what arrived, the platform asks every check a deposit asks, and the NFT is booked as the owner's to withdraw, all in the same transaction. When any check refuses, the transfer is undone and the NFT stays in the wallet. A send by anyone else is refused.

A send may name one commitment, for example the offer or the acceptance the NFT is meant for. The vault then accepts that commitment once, for that NFT and that number of units, until the commitment's deadline and only while the NFT stays in the vault.

Posting or accepting an offer sets aside an NFT that is already in the vault and free. The platform never takes an NFT from a wallet on an approval. On a protected account, an NFT is committed only by the send that brings it, so one that already rests in the vault is first withdrawn, with its wait, and sent again.

Advances #4988.
