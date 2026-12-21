## Keeper — machine cross-watch (PR #4846)

A new small check, `ops/cross-watch`, runs on a machine of its own and tells the operators' chat when a keeper machine or the services machine stops answering. Every five minutes it opens each machine's SSH port and waits for the SSH server's greeting. A machine with no answer for 15 minutes gets one message, and one more when it answers again; nothing in between.

The keeper already watches itself: the lease holder alerts on a silent standby and the standby alerts when no machine holds the lease. Those checks cannot speak when the machine that would raise the alert is down, when both keeper machines are down at once, or for the services machine. This watch covers those cases from outside.

It holds no signing key, no login on the machines it watches and no cloud credential; its only secret is the ops bot token. Host names and addresses live only in its env file; the chat and the journal name machines by label. A message counts as told only once Telegram accepts it, and the journal says "accepted by Telegram", never "delivered". It ships off, with an install script, systemd units and a drill in its README.

Advances #4429: the alert service health read and the keeper's watch of it are still to come.

> Caveat: nothing watches the watching machine itself, and an SSH greeting proves the machine is up, not that the keeper on it is running (the keeper's own checks cover that).
