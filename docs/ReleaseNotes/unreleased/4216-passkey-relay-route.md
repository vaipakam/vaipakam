## Thread — Passkey accounts: a route for relay services (#4216)

A passkey signs a step but can't put it on chain. That is a relay service's job. The app could already use one, but had nowhere to reach it without putting the service's key in the page.

The read proxy now has a second route for this. It hands the signed step to a relay service, keeps the service's key on the server, and does not pass on the user's internet address. It forwards two calls only, the cost estimate and the send, and only for steps the account pays for itself.

Two services can be set up, tried in order. If neither takes the step, the app still shows the signed step so any ordinary wallet can send it. A relay can refuse or delay a step. It can't change what the step does, what it can cost at most, or when it expires, because the signature covers all three.

The route is off until a service is chosen and its key is added, so nothing changes for users yet.

When a relay is in use, a step's limits now follow the relay's own estimate, and its fee cap leaves room for the network fee to rise before the step lands. The most a step can cost is shown before signing, as before.

Advances #4216. Choosing the services, adding their keys and switching the app on follow.
