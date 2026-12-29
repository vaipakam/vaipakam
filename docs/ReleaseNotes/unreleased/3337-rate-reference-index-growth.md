## Rate reference — readings by index growth

The rate reference reads how much each market's borrowing index has grown since its last update, and states that as a simple yearly rate. The figure is what borrowers of that market owed over the hour, so a rate that stood high for a moment weighs only for the time it stood.

An index counts only when the market's own second figure confirms it, and only when it was noted at the reference's last update. A source that could not be read once is noted afresh and counts again from the update after. More than half of the sources a series names have to agree, whether or not they all answered. One market can be named only once in a series.

A proposed series starts without a figure and gets it from its first agreed update. On a test network the set-up script proposes the series in its first run and opens them in a second one, at least 15 minutes later. The deploy plan now holds that second run itself: it waits, opens the series on every test network and checks that each one is open.

A request to take over a loan's debt can't carry a market link: the handover books the rate the request states, so a link there is refused when the request is posted and when its rate is edited.

Operators: mute a rate source only when the reference should stop. For one bad source, propose a series without it.

> Caveat: a new network needs two runs of the rate reference set-up script (the deploy plan makes both) before its market-linked rates can be used.

Advances #3337
