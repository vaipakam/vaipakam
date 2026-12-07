## Secured vault — a vault owner cannot pin a version still inside its wait

A vault owner may pin their vault to one registered code version. Until now
that pin could name a version registered moments ago, so an owner could be
moved onto code that had not yet passed the seven-day wait every new version
serves before it may become current. The pin request now asks the same
question the move to current asks: has this version served its wait? A pin
to a version still inside it is refused, and the refusal states the version
and the time it becomes usable, so the app can say when to try again.

The one exception is the first version a fresh deployment starts with. It is
current from the deployment itself, before any vault exists, so it has no
wait to serve, and a pin to it is admitted as before.

Closes #3983
