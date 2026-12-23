## Thread — Push alerts aren't offered yet, and the marker is an emoji (PR #5160)

Alerts reach people by Telegram, which is free, and in the app. Push alerts are not offered for now, and the app says exactly that. It no longer describes push as something this deployment fails to send.

One setting decides it. While it is off, nothing is sent on push by any of our services, a new push choice is refused, and nobody is charged for one. A push choice made earlier is kept, and the app says that nothing is sent on it for now. Anyone who has not linked Telegram is told that alerts reach them only in the app until they do.

A wallet that once agreed to pay for push alerts still sees that agreement and can withdraw it at any time. The fee itself is no longer advertised, and there is no button to agree.

The alert service also no longer needs the push signing key while push is off, so it can be published where that key does not exist. Turning push on later is one reviewed change that brings back both.

The site and the user guides say the same, in every language. On the alerts card, "Pick a picture" now reads "Pick an emoji", which is what the list shows.

> Caveat: someone who chose push and never linked Telegram gets no alert outside the app until they link it.
