## Thread — Alerts for a loan the wallet does not hold (PR #5209)

A wallet can now watch any active loan by its id and get Telegram alerts about it on the chat it linked for that network. It is told when the health level falls into a worse band, when the final due date is three days away or has passed, and when the loan is repaid or otherwise closed, which also ends the watch. A loan waiting in settlement is still open, so its watch stays until the loan ends. Every message says the wallet is watching and holds no position in the loan. A wallet that holds a side of the loan is refused, because its own holder alerts already cover it.

Watching, stopping and listing are three new agent routes. Each is signed by the wallet over a message naming the action and the loan, and accepted once. A request signed before a newer one for the same loan is refused, so an old "watch" cannot start again what a newer "stop" ended. The list is private to the wallet, and a contract wallet's approval covers the signed network only.

The limits are configuration: 10 watched loans and 20 changes a day for each wallet by default. The alerts are checked every ten minutes, on a minute of their own; the vault code change alerts, which had that minute, now run every ten minutes instead of every five. Each event is recorded once Telegram has taken it, so one that was not taken is sent again without repeating the others.

> Caveat: a loan with no health level (an NFT side, or a missing price) gets the due date and closing alerts only. Periodic interest checkpoints and partial repayments are not covered, and the messages are in English. A wallet with no linked chat is told so when it adds the watch.

Design: `docs/DesignsAndPlans/FeaturesOverExistingPartsDesign.md` section 9.

Closes #3769
