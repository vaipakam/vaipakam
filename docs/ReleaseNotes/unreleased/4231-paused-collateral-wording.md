## The paused-collateral message no longer says who paused the token

When a loan's collateral token is paused on a network, the app refuses a top-up of it and says why. The message used to say that governance had paused the token. A token can now also be paused for a set time by the automatic pause watcher (#4190), so the message now says only that the token is paused on this network, which is true whoever paused it.

Closes #4231.
