## Thread — The app can recover an account: lock it, move it to a new wallet, or send its balance to its recovery address (#5097)

An owner who has lost their key, or thinks somebody else may have it, can now open "Recover an account" from the vault page or the protection page. A signer can open it for an account they protect. The page says what the connected wallet may do for that account and which steps are open to any wallet.

The lock comes first. It needs one signature, moves nothing and can be undone. The page then says when the account could be unlocked at the earliest, and whether a known signer can cancel an unlock. An account without protection has no recovery address to send to, but its owner can lock it here too, and the page says that the owner's own withdrawals then wait for the unlock as well.

If the signers can move the account to a new wallet, that choice comes before the final one, with the earliest date of every step. Only the named wallet completes the move. The account's loans and offers follow in a second part: the new wallet asks for them, waits, and then any wallet can send the step that moves them, only to the new wallet. The page shows one step at a time and names each position that can't move and why. If the key is only lost and nobody else can have it, the page says the lock isn't needed.

The final step sends what is free in the vault to the recovery address in force, and to no other address. Before it, the page lists what will be sent, what stays and why, and asks the user to confirm that the recovery wallet's key is still in the right hands. The send carries the address the user confirmed, and the vault refuses it if another one is in force by then. It can't be undone: the account stays locked, and anything it receives later can go only to that address. If the step isn't possible now, the page says why.

Money the account had set aside, for lending, for a loan or behind an offer that is open or expired, can be brought back into the account's own vault and then sent on. Any wallet can take these steps; it pays only the network fee.

After each transaction the page names each token and amount from the transaction's own record. If it can't read that record, it says so.

A new check lists every step the vault's protection, recovery and position contracts offer an owner, with the page that has it or the reason none does. The settings still missing from the app are in #5111. Texts that are new or changed show in English until they are translated. No contract changes.

> Caveat: a recovery address can't ask for the account itself in the app yet. That is a later part of #5097.
