## Thread — A bot's account is made on the machine that uses it (PR #<n>)

The auto-pause watcher and the safety relayer each need an account of their
own. Until now the owner made the account elsewhere, typed its key into the
machine and passed the address to the deploy by hand, so a slip in either step
gave the role to an address the machine does not hold.

A small script now makes the account on the machine itself. It writes the key
into that bot's settings file and shows only the address. The key is never
shown and never leaves the machine, and running it again never replaces a key.
A second command shows the address of the key already there, which is how the
address in the deploy plan is confirmed.

It starts nothing and arms nothing. If the machine is lost, the account is
replaced: a new one is made and the role is moved to it. Advances #4190 and
#4201.
