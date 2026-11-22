## Thread — Testnets get a working rate reference

The rate reference that market-linked rates and floating loans read is
deployed with every Diamond, but it starts with no series, and an asset with
no series refuses every rate link as "reference unavailable". Testnets are
meant to run every feature, so the testnet configure step now sets one up.

A new configuration step, run by the testnet deploy's configure phase,
deploys four test rate sources on each testnet, sets each liquid test lending
asset's rate on them with a small spread between sources, opens one series
per asset at the design's default settings (hourly updates, a half-point step
limit per hour, a three-point agreement tolerance, the protocol's maximum rate
as ceiling) and adds the standard cap and floor levels: caps two, five and ten
points above the asset's base rate, floors two points below it (never under
half a percent) and at half a percent. It does nothing a second time.

The base rates are proposals, since no decision fixes testnet figures: 5% for
the test dollar coin, 2.5% for test ether and 8% for the volatile test token.
The design takes a level list's base from the 30-day average of the
reference; a fresh testnet has no history, so the base is the figure the test
sources are set to. The test sources refuse to deploy on any mainnet, and so
does the step.

> Caveat: a series stays usable only while someone runs the reference's
> hourly update. The keeper pass for it does not exist yet, so until it ships
> and is armed a series goes stale three hours after it opens and the links
> refuse again.
> Caveat: the testnet handover moves the test sources' ownership to the
> Timelock with every other owned contract, after which a source's rate
> changes only by a governance action.

Advances #3337.
