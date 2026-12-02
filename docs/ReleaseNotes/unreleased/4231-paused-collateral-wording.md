## The paused-collateral message no longer says who paused the token

When a loan's collateral token is paused on a network, the app refuses a top-up of it and says why. The message used to say that governance had paused the token. A token can now also be paused for a set time by the automatic pause watcher (#4190), so the message now says only that the token is paused on this network, which is true whoever paused it.


The same change makes one passkey message clearer. A passkey account exists on a network only once its setup there is complete. Asking it to sign or send anything on a network where it is not set up was already refused, but the refusal named an internal check. It now says the account is not set up on this network yet, and explains how to finish the setup: send its address a little of the network's coin, then find the account with the passkey.

Closes #4231.
