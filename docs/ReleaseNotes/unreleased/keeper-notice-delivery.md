## Keeper: a notice counts as sent only when it arrived somewhere

A keeper notice is now recorded as sent only when Telegram or Push accepted it. Before, a notice that no channel could take at that moment (no chat linked, the chat refusing the bot, a channel switched off) was recorded as done, so an owner who linked a chat an hour later never got it.

This holds for the health factor warnings, the warning before a loan is due, the notice that an automatic step has not run, the notices of a loan in the fallback state, and the alert about announced Terms. An undelivered notice is tried again on the next run for as long as it still applies, with the figures of that moment. A Terms alert that no channel could take is tried again after six hours.

A notice that one channel accepted is never sent again because the other failed. Notices that cannot be delivered do not hold back the others when a run has more to send than its limit. The run's log line counts them apart from the ones sent.

Alerts of protected accounts are unchanged: they follow the event record in order, keep no "sent" mark, and count an alert nobody could receive as not delivered.

No setting changes and nothing new to arm.
