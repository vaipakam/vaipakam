## Releasing a queued payout: who may send it, and which co-signature counts

Anyone may still release a queued payout once its wait is over, except a wallet on the sanctions list. A payout whose destination is no longer allowed can be cleared by anyone, because nothing leaves the vault then.

When a payout needs a co-signature, the release judges it at that moment. It counts while its giver is one of the account's signers and reads clean on the sanctions list. While the list cannot be read it does not count, and the payout keeps its place and its amount. Each signer's co-signature is kept on its own, so another signer can sign at any time, and one signer leaving never affects what another gave. A flagged signer cannot co-sign.

A queued payout's public read says whether it has a co-signature that counts now. The apps and the keeper read the same field as before.
