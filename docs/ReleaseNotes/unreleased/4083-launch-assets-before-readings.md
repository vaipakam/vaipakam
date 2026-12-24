## Thread — A mainnet names its launch assets before confidence readings start

The keeper's confidence readings start with the assets it finds on loans and
offers, and a fresh network has neither. Every launch asset must therefore be
named to the keeper before the readings are switched on there.

A mainnet's desired-state file now carries that list for each network, and the
deploy plan refuses a file that switches the readings on for a network without
one. The plan also prints the assets to set on the keeper machine. This follows
up on #4083.

> Caveat: the plan checks the desired-state file, not the setting on the keeper machine itself.
