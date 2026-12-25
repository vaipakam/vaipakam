## Thread — Nobody may bill notifications at launch

Push alerts are off and stay off at launch, and no service
charges a wallet for a notification. The role that could charge one now has no
holder, on every network, from the first day.

The handover refuses to give the role to anyone and does not ask for a key for
it any more. The handover gate and the daily launch check fail if somebody holds
it, whatever the operator's settings say.

On the test networks the deploy settings now name the role as one nobody holds,
instead of giving it to the keeper's account. The deploy plan has the admin give
it up right after a deploy. The readback that compares a live network with the
settings fails if any account holds it: the admin, a service account, or an
account the settings do not know, found from the grants the network recorded. If
those grants cannot be read, the check says so and does not pass.

The decision stands in one place in the handover plan, so billing can be started
later with a one-line reviewed change, and a waiting grant on a network that is
already handed over.
