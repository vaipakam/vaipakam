## Thread — Every message the keeper pays for has a fee ceiling (PR #5095)

The keeper pays the fee of the reward messages it sends between networks from
its own wallet. Each of those messages is now held to a ceiling at one place:
the check every keeper transaction passes just before it is signed. A
transaction that carries a payment is signed only when its call is on the list
of paid messages and the payment is at or under that call's ceiling.

Budget remittances, remittance acknowledgements and commitment reports gain a
ceiling setting each, in the same form and with the same default as the day
close, the zeroed-day quote and the returns: 0.002 of the network's coin per
message. A message quoted above its ceiling is not sent and stays owed. The
operator chat is told the call, the quote and the ceiling, at most once every
six hours for each call on each network.

A held message takes no place in the run, so one expensive
network does not hold up acknowledgements on the others.

The default is one figure for every coin. The mainnet checklist now asks for a
figure per network before the reward steps are switched on there, and names
Polygon, where the default is too low to send anything.
