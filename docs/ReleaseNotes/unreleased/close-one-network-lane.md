## One network can be shut off from the others at once

Until now the only way to stop messages or VPFI moving between networks was to
pause a whole contract, which stopped every network. Now one network, or one
kind of message, can be closed on its own while the rest goes on.

The guardian (the Pauser Safe) or the owner closes, with no wait. Only the
owner opens again, through the governance wait, and the opening names the
closing it ends, so an opening decided for one closing never ends a later one.
VPFI moved by the token pool has its own lane, closed the same way at the
pool's rate guard, which now has the same guardian.

Nothing is lost by a closing. A send to a closed network is refused by name
before a token or a fee is taken. A delivery from it is kept by the bridge as
failed and can be run again once the lane is open.

The messenger's rules are stricter too. A channel's local contract can be
changed only while that channel is closed or the messenger is paused. New code
with another router or message version is accepted only during a pause. The
guardian can't be set to nobody, and ownership can't be given up. A pause made
on top of a pause counts, so a restart asked for the first one doesn't end the
second.

Each token that crosses is now stated by an event of its own on both sides:
the token, the amount measured, and the contract that sent or received it.

`close-network.sh` prints the calls that shut one network off on all the
others and reads them back. Closings and openings are sent to the operators'
alert chat. The indexer, the apps and users' positions are not changed by any
of this.
