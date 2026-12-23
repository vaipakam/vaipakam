## Thread — The app says where a withdrawal goes, and how long it waits (#3206)

A withdrawal over the platform's withdrawal limit waits in the account's payout queue, whole, before any of it is paid. The vault page, the VPFI page and Claim all now say so before the user signs, with the wait. With vault protection on, they give the longer of the account's own delay and the limit's wait.

During a long pause, once the emergency exit is open, a withdrawal pays the account's recovery address if one is in force. The app names that address and says it is paid instead of the wallet. An account with protection on and no recovery address can't queue a new payout until the pause ends, and the app says that too.

If the app can't read one of these facts, it names the one that is missing. It keeps the withdrawal off when that fact decides whether the money is paid now. Just before sending, it reads everything again, and sends nothing if the answer is no longer the one shown.

After the transaction, the app says what the withdrawal's own record says: paid to the wallet, queued, or paid to the recovery address.

The three pages now share one rule and one set of texts. No contract changes, and no funds move differently.

The guides say the same, in all ten languages.
