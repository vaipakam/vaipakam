## Thread — The Telegram bot answers a plain start (PR #5234)

The alerts bot answered only a link code from the app, LOCK and CANCEL. Somebody who opened the bot and pressed Start without a code, or wrote help, got no answer and could not tell a quiet bot from a broken one.

In a private chat the bot now answers start, help and stop. It says which wallets and networks the chat is linked to, or that it is linked to none, and that links and alerts are changed in the alert settings of the Vaipakam app. If the links cannot be read at that moment, it says so instead of calling the chat unlinked. The words change nothing by themselves: removing a chat still needs the wallet's signature. In a group the bot stays silent, so other members never read which wallets are linked.
