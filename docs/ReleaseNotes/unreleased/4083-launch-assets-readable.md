## Thread — The services can read a network's launch assets

The launch assets of each network are named once, in the network's
desired-state file. The shared contracts package now carries a generated copy
of that list, so a service can read the assets of the network it works on
instead of relying on a setting copied by hand. A check fails when the copy
and the desired-state files differ, so there is never a second list to keep.

The keeper's confidence readings are the first reader; that change follows
separately. Until it is in, the keeper setting is still needed. This follows up
on #4083.
