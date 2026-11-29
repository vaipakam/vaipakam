# The confidence tier decided on the chain

**Status:** approved by the owner 2026-11-29. Card #4083.
**Build:** with the refactor. Until then the keeper's published rule stands.
**Statements:** the price statements this changes are listed in section 5; their text goes to
the owner before the canonical folder changes.

## 1. The problem

Today two things decide the tier a loan's caps read (PRC-520 to PRC-527):

- the **measured tier**: the chain's own reading, live, at every loan. It simulates a sale of
  each tier's test size on concentrated-liquidity pools against every reference asset, and
  refuses a pool whose price disagrees with the price feed or with its own time-weighted
  price;
- the **confidence tier**: a keeper's word, sent with a role. It starts at the lowest tier and
  the keeper raises it after time at depth. The chain takes the lower of the two.

The keeper can never raise a tier above what the chain measures, so it cannot invent depth.
But "this depth has been there for the whole time at depth" is taken on the keeper's word, from
quotes of outside sale-route services that nobody else can replay. A stopped keeper holds every
asset at the lowest tier; a wrong keeper raises a tier early.

## 2. The design

**The chain keeps the clock. The keeper, and anyone else, only records readings.**

1. **A reading** is the chain's own measurement of an asset at one moment: the highest tier
   size it clears, taken around the pool's time-weighted price with time-weighted liquidity
   over a window of at least one hour, never the moment's. A size whose sale would leave the
   range the measurement can follow is refused, not passed: unknown depth never counts as
   depth. Anyone may record a reading, from the start; the keeper is one recorder among any,
   with no role for it. A reading is an event: asset, tier read, the pools it came from, who
   recorded it. An hour's verdict is the LOWEST reading recorded in it, whoever recorded
   first.
2. **Time at depth** is counted by the chain from readings. An hour counts toward a step when
   it has ended and its verdict cleared that step's size. The hour still running never
   counts, because a lower reading may yet become its verdict. An hour with no reading does not count and does not
   reset. The counted hours must fall within twice the time at depth (2 days; 14 days for the
   top step): older hours drop out of the count. The keeper's runs come at times that cannot
   be predicted inside the hour.
3. **A step up** becomes held when the hours counted reach the time at depth for that step:
   24 hours for the first two steps, 7 days for the top step. Anyone may call the step; the
   chain checks the count. Steps come one at a time.
4. **A failing reading never decides alone.** An hour whose verdict is below the held step
   pauses the clock for that hour. A failure is confirmed only by verdicts below the held
   step in three distinct hours with no clearing verdict among them. Confirmed: the step is
   lost at once, by the least loss any of the confirming verdicts shows, and the count
   restarts from zero. A clearing verdict before the third ends the pause and the count
   carries on. A real withdrawal of liquidity therefore lowers the tier within a morning.
5. **Pools with no time-weighted record** can hold a tier already held but never add an hour
   toward a step up. The top tier is reached only through a pool that keeps one.
6. **The 30 days at the top tier**: the proven tier rises to the top only after the top step
   has been held, with no confirmed failure, across 30 days' worth of ended hours whose
   verdict cleared the top size, all inside 60 days. An hour with no reading adds nothing, so
   the 30 days cannot be earned through silence. The exposure limit reads the proven tier;
   per-loan caps read the held tier.
7. **Off-chain evidence can only hold back.** The keeper keeps a role with one power: to hold
   an asset one or more steps below what the chain has earned, with a published reason code
   (a sale route that does not clear, an outside source's clear negative). Each off-chain
   source has its own switch and key; with every switch off the platform runs on the chain's
   readings alone. A failed or missing answer from a source holds nothing and lifts nothing,
   and a source silent for 7 days counts as off, published, with an operator alert. A hold lapses by
   itself after the confidence age unless renewed, so a stopped keeper holds nothing back.
   Governance's lowering (PRC-543, as today) stands until lifted.
8. **An open loan is never touched.** A hold, a lost step and a step up change what a new
   loan and the exposure limit read. A loan keeps the tier, the liquidation line, the cap and
   the health floor it recorded at its opening (PRC-620, PRC-614), so no reading and no hold
   can make an open loan liquidatable.
9. **The live measurement still caps everything.** At every loan the cap reads the lower of
   the held tier and the measured tier at that block, as today.

What changes for trust: a tier can no longer rise on anyone's word. What a keeper can still do
wrong is hold a tier down, which costs borrowers room and never costs lenders money, and is
visible and lapses.

## 3. What cannot be on the chain, and what cannot be proven anywhere

- Quotes of sale-route services and outside market data are answers of outside systems. They
  enter only through rule 7.
- Depth that is real but placed for the whole period only to earn a tier cannot be told from
  honest depth, on or off the chain. The bounds are the time at depth, the 30 days of rule 6,
  the exposure limit sized from measured depth (PRC-540), concentration, and the step down.

## 4. Cost and who pays

- One reading per asset per hour is a transaction. The keeper pays, as for the hourly price
  checkpoints, and the two can share a call. Assets with no open loan and no open offer need no
  readings: an asset starts counting when someone records for it.
- A reading reads several pools; its gas is bounded by the route search's existing limits. The
  gas suite gets a row per tier.

## 5. Statement changes this would need (price domain; text to the owner with the design)

- PRC-521 to PRC-529 (the keeper's tier, the step up, renewals, lapse, the pass): rewritten around
  readings and the chain's count. The confidence age stays, now on a hold (rule 7).
- New: a reading (who, when, event); the hour rule; the failing reading and its confirmation;
  pools without a time-weighted record; the hold with reason codes.
- PRM-064 (two figures for the time at depth) and PRC-542 (the 30 days).
- Parties: "anyone" records a reading and calls a step; the keeper's role narrows to the hold.

## 6. Tests owed

A step up one hour short and at the hour; a step called on a clearing reading in the hour
still running (refused) and a lower reading later in that hour; the 30 days with empty hours
(they add nothing) and with the clearing hours spread past 60 days; readings in the same hour (one counts); an empty
hour, several empty hours; a failing reading alone (pause, no loss); two failing readings in
one hour, in one block, in one transaction (no loss); failing verdicts in two distinct hours
(no loss) and in three (loss by the least of the three, restart); a clearing verdict between
them; two readings in one hour, the lower recorded second (the lower is the verdict); counted
hours one second inside and outside twice the time at depth; a size that leaves the range
(refused); an open loan across a hold and a lost step (nothing of it moves); a
pool without a time-weighted record (holds, never adds); the top step through such a pool
(refused); a hold placed, renewed, lapsed; the keeper stopped (tiers still rise on anyone's
readings); a reading recorded by a stranger; a reading with the price feed and the pool in
disagreement (no reading); every balance unchanged by a reading.

## 7. Open questions

1. For the builder: how often the two larger sizes leave the range the measurement can
   follow on real pools, and whether following a sale across ranges is worth its gas. Until
   measured, rule 1's refusal stands, and such an asset stays at the tier it can prove.
2. For governance: the hold's reason codes and where they are published.

## 8. Alternatives considered

1. Keeper decides, chain caps it (today). Works; the time
   at depth rests on one operator's word.
2. Chain decides from its own readings, anyone records, off-chain evidence only holds back
   (this design). **Recommended.**
3. Chain decides and off-chain evidence is dropped. Simpler; loses the second opinion that a
   real sale route clears.
4. One failing reading by anyone resets the clock. Refused: too cheap to abuse.

## 9. Recommendation

Alternative 2, built with the refactor.
