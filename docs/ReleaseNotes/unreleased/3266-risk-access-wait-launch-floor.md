## Governance — a mainnet launches with the full 48-hour access wait

Closes #3266.

A wallet that raises its own asset access, or consents to an illiquid pair,
waits before the first deal that uses it, so a stolen key cannot open a risky
position at once. The deploy already set that wait to 48 hours on a mainnet,
and the launch check already refused a wait of zero. The setter allows a
mainnet wait as short as one hour, so a wait shortened before launch would
have passed the check.

The launch check now refuses a mainnet whose wait is under 48 hours, and
names the figure it read. The deploy and the check take the 48 hours from one
place. Governance can still shorten the wait after launch through its
delayed route, never below one hour. Test networks are unchanged.

The public threat model now lists this defence as in place.
