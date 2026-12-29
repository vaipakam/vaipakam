## alpha05 — What holds your position tokens, and how to unlock them (PR #5309)

A wallet's position tokens can be held in two ways: by the lock set on the tokens themselves, and by the wallet's own vault while its account is locked, replaced or recovered. alpha05 now reads both from the token contract and says which one applies.

The Account safety card no longer says that the tokens are free to move while the account's own state holds them. The card also offers to unlock the tokens' own lock. The request waits, and the card shows the date it can be applied and the last date it can; a request not applied by then lapses and can be made again.

With protected mode on, the request goes to the account's vault, waits the account's delay, and only the owner applies it. With protected mode off, tokens that were locked earlier keep their lock, so the card now says so and offers the same unlock at the token contract, which has its own wait and gives seven days to apply it.

Asking to unlock an account states what the tokens do after it: they can move again at once, or they keep their own lock until a separate request.

Giving a loan's lender side away names each reason in plain words, a vault that gave no answer included.
