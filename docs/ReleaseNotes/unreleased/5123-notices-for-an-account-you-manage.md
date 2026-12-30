## Thread — The app shows a manager the notices of the accounts they manage (#5123)

When an account is moved to a new wallet, its loans stay in the account, and so do the notices about them: a loan falls due, a repayment came in, a loan ended. Those notices are addressed to the account. The wallet that manages it now had to open the Positions page to learn of them.

The bell in the main app now reads both: the notices of the connected wallet, and those of every account it manages. A managed account's notice names the account, and a tap opens the loan, where the manager can repay or collect. The app asks the chain which accounts a wallet manages, so the list is right as soon as an account is moved, and it includes the account's earlier notices.

If the app can’t read which accounts a wallet manages, or one account’s notices, the bell says that some may be missing. What was read is kept for each account on its own, so an account’s earlier notices are new until the manager has opened them, and notices that could not be shown are never counted as read.

A notice about an account's reward has no link, because the claims page it would open lists the connected wallet's own rewards.

> Caveat: this is the bell in the main app. Telegram and push messages still follow the wallet that set them up.
