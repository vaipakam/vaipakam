## Thread — Protocol Console reads the remaining switches and bundles

The shared settings reader now publishes the switches and bundles the
Protocol Console still listed as not read: the risk-access gate, service
capacity posts, the keeper reward, collateral-sale listings and their
price margin, the full fee tariff, the depth-tiered loan-to-value bundle,
the internal-match liquidation bundle, the fee discount's VPFI price and
ETH price token, the recycling margin, the reward claim horizon, the lapse
schedule version in force and the reward reporter's configuration. Each
names the events that announce its change, so the indexer's snapshot
refreshes on them, and the Console reads them the same way from the
snapshot or straight from the chain.

The full tariff is shown as it acts: on only while its switch is on and
the network is the main VPFI network, which is what the protocol's own
getter answers. The claim horizon reads as off at zero, its deploy
default. The fee-discount price source is a value rather than an on or
off switch, so its switch row points to the settings list.

Both Consoles show them. The connected app's console has new rows and
two new sections (loan-to-value by market depth, and the VPFI fee tariff
and rewards), and the knob reference gained headings for the settings it
did not yet document. The alpha05 Console reads the switches it named as
not read and lists the rest under settings. What stays unread is said so:
tier-push spacing, the expected source chains (a list), each lapse
schedule version's window and gap (read by version), the reward custody
cutover and the discounted-liquidation switch (no read), the fixed
constants and keeper posture.

The indexer needs a redeploy to publish the new values in its snapshot.
Until then both Consoles see an incomplete snapshot and read the chain,
and say why.

Closes #3606. Advances #3180.
