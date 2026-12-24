## Thread — The alert service sends Push notifications itself (PR #5160)

The alert service (`apps/agent`) can now send a keeper alert as a Push notification as well as to the linked Telegram chat. The keeper hands over the alert as data, as before, and may say for each alert that Push is wanted. The service itself reads whether the recipient opted in to Push on that network and in which language, writes the notification from the shared wording and sends it. A request that does not mention Push works exactly as it did.

The two channels run side by side and each answers for every alert, so a problem on one never hides what the other did, and an alert that already arrived is not repeated because of the other channel. A Telegram send now ends within five seconds, as a Push send does, and no send starts late in a request. A channel still waiting for its own records then answers "try again" and sends nothing later, so the keeper has its answer while it still waits for one. When the service itself is not set up to send, with no Telegram token or a missing or malformed Push setting, it answers "try again" and the keeper keeps the alert. With no Push setting at all, Push is off on purpose and the keeper moves on.

The shared Push sender now makes its own single request instead of going through a client library. A send ends within five seconds, follows no redirect and reads nothing of the answer but its status. The request is held in tests to ones recorded from the library, signature included. About fifty packages leave the dependency list with it.

A Push notification can't be answered, so it no longer suggests replying LOCK in any language. It says to lock the vault in the app. The Telegram message keeps the suggestion.

The Push status the apps read before they offer the opt-in now comes from the alert service's own setting. It speaks for what the alert service sends, so while Push is offered the apps go on saying that warnings about a risky loan may not reach it, until the keeper's matching change. The record the keeper publishes about its own sender is no longer read; the table stays until a later step.

> Caveat: the keeper goes on sending its own Push notifications until its matching change is released. The alert service is published first, then the keeper.
