## Thread — Telegram link shows which account it reaches (PR #4918)

An owner who had linked a wallet to Telegram could not tell which Telegram account the alerts went to, and linking again from the app seemed to happen without any choice of account. The code step now says plainly that a code links the Telegram account that sends it. The app's "Open Telegram" button sends it from whichever account is signed in on that device. To link another account, the step shows the exact message to send to the bot from that account.

The alert service now keeps the label of each chat that sends a link code: the account's @username or name for a private chat, or the group's title. The owner's signed "Check link status" read returns it, with whether the chat is private or a group. The card states it as "Linked Telegram account: …" and adds how to switch. The chat id itself is still never returned. A chat linked before this record existed reads as unknown, and the card says why an alert phrase cannot be set for it.

The card also shows a refusal from Link Telegram, the status check, the test alert or unlink right beside those buttons. Before, it showed far below them, under the alert switches, so a refused link looked like nothing had happened.
