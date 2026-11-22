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

The base rates are 5% for the test dollar coin, 2.5% for test ether and 8% for
the volatile test token. The volatile token's level list is marked test-only:
the rule gives level lists to top-tier assets only, and the token carries one
here only so levels on a volatile asset get exercised.
The design takes a level list's base from the 30-day average of the
reference; a fresh testnet has no history, so the base is the figure the test
sources are set to. The test sources refuse to deploy on any mainnet, and so
does the step.

> Caveat: a series stays usable only while someone runs the reference's
> hourly update. The keeper's update pass ships disarmed, so until it is armed
> on a testnet a series goes stale three hours after it opens and the links
> refuse again.

On testnets the test rate sources stay with the admin wallet through the
governance handover, so the test admin can keep moving their rates. This is
the handover's one listed exception, recognised by chain id and by the test
source's exact code, and both the handover and its check name each source it
leaves behind. A source can do nothing but set its own test rate, and every
change is a public event. Everything governance owns still moves to the
Timelock: the rate reference itself, so its source bindings, unmutes, step
limit and series changes. The exception never applies on a mainnet, where a
test source cannot be deployed at all.

Advances #3337.
