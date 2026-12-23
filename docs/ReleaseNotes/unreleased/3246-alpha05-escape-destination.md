## Thread — A withdrawal during a pause says who is paid (PR #PRNUM)

When an administrative pause has lasted its escape period, a vault's free
assets can be withdrawn. Where they go depends on the account. A recovery
address in force is paid at once, in place of the wallet, whether protected
mode is on or off. Without one, a wallet without protected mode is paid at
once. A protected account without one can start no new withdrawal, because a
pause queues nothing; payouts it queued earlier can still be released once due.

The Vault page's pause notice, the withdrawal's review and its finish card in
alpha05 now all read that one rule. The notice and the review name the
recovery address in full, and the finish card measures what reached that
address. If the recovery address cannot be read, no withdrawal is sent. If it
changes while the review is open, the review says so and asks again.

The Basic and Advanced guides state the same rule. A new browser scenario
withdraws from a protected account through the open route and checks that the
recovery address is paid and the wallet is not. The contracts are unchanged.
