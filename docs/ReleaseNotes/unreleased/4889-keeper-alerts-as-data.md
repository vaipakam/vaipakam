## Keeper alerts — sent as data only, Push written by the shared renderer

The keeper no longer writes any alert wording or link of its own. Each of its alert passes (health factor bands, the reminder before a due date, the dated end of a fallback loan, a new version of the Terms, and the protected account alerts) now hands the alert seam only what happened and who should hear of it. The agent writes the chat message from that, as before, and the keeper's alert seam now writes the Push notification from the same message through the shared renderer that the agent uses. So a Push notification follows exactly the same content rules as the chat: at most one view link, on the app's own address from the deployment's configuration, chosen by the kind of alert and never by event data, and no request to sign or connect.

Before this, the health factor alert built its own Push title, body and link from the keeper's copy of the wording, and the other passes built their Push links by hand. Some of those links pointed at the app's home page rather than the page the alert is about. Now every Push link opens the page the alert names, and when the configured app address cannot be linked the notification carries no link rather than a bare path.

A keeper test renders the Push notice for every alert kind the keeper sends and checks it against the shared content rules. The keeper's leftover copy of the health factor wording is removed.

Advances #4889
