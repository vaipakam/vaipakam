## Secured vault — every signature states a deadline and can be voided

A survey listed every signature the platform accepts. Three had no deadline:
the vault owner's signed requests to pin or unpin a vault version, to cancel
a pending pin, and to set the pin delay. Anyone could submit one of these, so
a signed request left unused stayed good for as long as its nonce did. Each
now carries an expiry. A request is refused once its expiry has passed, and
a request with no expiry is refused outright. The expiry bounds only when a
request may be submitted; a change already requested keeps its own wait.

A vault owner can now void an unused pin signature directly, by moving the
vault's pin nonce on by one, without signing another change. Two other
signatures gained a void too: an account can mark one of its own accept
nonces used, so an unused acceptance signature is never taken, and it can
move its own adoption nonce on by one, so an unused adoption acknowledgement
is never taken. All three voids stay open while the platform is paused,
because a void only ever refuses an action.

The three pin signatures, their digest views and the platform's version pin
entries all take the expiry as a new argument. No app signs these requests
today, so only the exported interface changed.

Closes #3973
