## alpha05 — reserves, top-ups and stray assets follow the account's own state (PR #5309)

A reserve set aside for a loan stays with that loan while its owner's account or position tokens are locked. Claims now says so before the wallet opens, and the reserve can be taken back once the lock is lifted.

An automatic top-up is described from the loan's own plan. A locked account no longer makes the page say a top-up will be skipped, because a top-up still runs then.

Giving up an asset sent straight to the vault is stopped, with the reason, when the wallet has been replaced or when its account state cannot be read.
