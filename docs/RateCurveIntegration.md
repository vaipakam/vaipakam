# Reading the term average: integration note

This note is for anyone who reads Vaipakam's term average from another
contract, a wallet or a data page. It covers the on-chain read, its units,
the states a reader must refuse to act on, how the weight table can change,
and the public history the indexer keeps of it.

The design behind the figure is
[`DesignsAndPlans/TermAverageAndLinkGuardsDesign.md`](DesignsAndPlans/TermAverageAndLinkGuardsDesign.md)
(sections 5 and 6) and
[`DesignsAndPlans/RateReferenceDesign.md`](DesignsAndPlans/RateReferenceDesign.md).

## What the figure is, and what it is not

The term average is an average of floating rates already observed on outside
lending markets, weighted by the length of the term asked about. It is a
record of what those markets did.

- It is **not** a rate this platform offers, sets or guarantees. Every loan's
  rate is the one its lender and borrower agreed.
- It adds **no premium for the term**. Nothing on chain measures one
  honestly, so none is added.
- It **prices nothing on this platform** by itself. A maker may choose to
  link an offer's limit to it; a loan filled through such a link is marked
  and left out of every figure built from the platform's own loans.
- It is never advice, a forecast or an offer. A page that shows it should
  say so.

## The on-chain read

The rate reference is a standalone contract. Find it from the Diamond, then
find its read side from the reference:

```
reference = Diamond.getRateReference()          // address(0): none on this network
reads     = RateReference(reference).READS()
ta        = RateReferenceReads(reads).termAverage(asset, termDays)
u         = RateReferenceReads(reads).unusual(asset)
```

`termAverage` returns one struct:

| Field | Meaning |
| --- | --- |
| `available` | True when every average the figure needs could be read. |
| `rate1e18` | The term average, an annual rate at the 1e18 scale (`1e18` = 100%). Zero when not available. |
| `average24h` | The 24-hour average, same scale. |
| `averageLong` | The long average, same scale: the 90-day average, or else the longest available of 60 and 30 days. Zero when none was read. |
| `longWindow` | The long average's window **in seconds** (`90 days`, `60 days` or `30 days`); zero when none was read. |
| `weightBps` | The weight on the 24-hour average, in basis points of one (`10000` = 100%). |

The figure is `(weightBps × average24h + (10000 − weightBps) × averageLong) / 10000`.
When `weightBps` is `10000` (terms of 7 days or less with the shipped table),
no long average is read and `averageLong` and `longWindow` are zero.

To convert a rate to basis points of annual rate, divide by `1e14`. The
indexer rounds down when it does.

Do not label `averageLong` as a 90-day figure without checking `longWindow`:
on a series younger than 90 days it is the 60- or 30-day average.

`unusual(asset)` returns `0` not known, `1` calm, `2` unusual.

## When a reader must not act

A contract or a page that uses the figure to decide anything must refuse
when either holds:

- **`available` is false.** There is no figure. Never fall back to
  `average24h`, `averageLong`, a stored earlier value or zero. An average
  is unavailable when the asset has no series, when the series is stale
  (not updated within its staleness limit), when it has no checkpoint old
  enough for the window yet (a new series), or when it held its figure for
  too much of the window; each means the number is not to be relied on
  now.
- **`unusual(asset)` is not calm.** Unusual means the 24-hour average sits
  further from the 30-day average than the reference's unusual distance
  (5 percentage points of annual rate at launch, a setting bounded between
  2 and 15).
  Not known means one of those averages is missing. The platform itself
  fills no linked limit for a term over 30 days in either state; an
  integrator should apply at least the same rule.

A reader should also refuse a reference address of zero (the network has no
rate reference) and treat a reverted read as "no figure", never as zero.

## The weight table and how it changes

The weight on the 24-hour average depends on the term, with straight-line
steps between the rows and the first row below 7 days, the last beyond 365:

| Term | Weight on the 24-hour average, at launch |
| --- | --- |
| up to 7 days | 100% |
| 30 days | 75% |
| 90 days | 50% |
| 180 days | 25% |
| 365 days and over | 10% |

`RateReferenceReads.weightBps(termDays)` returns the weight in force.

The table and the unusual distance are settings of the rate reference (the
term average's own windows, 24 hours and 90, 60 or 30 days, are fixed in
the read contract). Each setting changes **only by a delayed change**: the owner
proposes it (`ChangeProposed(kind, subject, value, executableAt)`), anyone
can see it for the whole delay, and it takes effect only when executed after
`executableAt` (`ChangeExecuted`). The delay is at least 7 and at most 14
days on a mainnet (`MIN_DELAY`, `MAX_DELAY`, and the current `delay()`); a
testnet may run a shorter one. A new table is refused unless every weight
is at most 100%, the 7-day row is 100% and no row is above the one before
it. An integrator that depends on the figure should watch
`ChangeProposed` on the reference.

## The public history the indexer keeps

The indexer reads the term average once an hour for every asset the
reference follows, at the five curve points (7, 30, 90, 180 and 365 days),
all at one settled block, and keeps each day's latest reading. Two public
reads serve it, next to the platform's own repaid-loan rates and labelled
apart from them:

```
GET https://<indexer origin>/rates/curve?chainId=<id>&asset=0x...
GET https://<indexer origin>/rates/curve/history?chainId=<id>&asset=0x...&days=30&range=90d
```

Each point's `reference` half carries:

| Field | Meaning |
| --- | --- |
| `state` | One of the states below. |
| `valueBps` | The term average in basis points, only when `available`. |
| `a24Bps` | The 24-hour average it used. |
| `a90Bps` | The 90-day average it used, only when its long window was 90 days. |
| `longBps`, `longWindowDays` | The long average it used, whatever its window, and the window in days. |
| `weightBps` | The weight on the 24-hour average. |
| `unusual` | `calm`, `unusual` or `not-known` at the reading. |
| `readAt`, `block` | The read block's time (unix seconds) and number. |

The states:

| State | Meaning |
| --- | --- |
| `available` | The reference answered a term average; the figures are set. |
| `unavailable` | The reference follows the asset but had no term average for the point. Only the weight setting is given. |
| `no-series` | The reference follows no series for the asset, known from a listing of every series. |
| `not-published` | The network has no rate reference. |
| `unread` | The indexer could not read the reference that day: the node did not answer, named no settled block, or did not list every series. |
| `not-recorded` | No reading was taken for that day (before the reading existed, or a day the indexer backfilled). |

Every figure other than `available` comes with no rate. The same refusal
rules apply to a reader of these responses as to a reader of the contract:
act on `available` with `unusual` = `calm` only, and never fill a gap with
another day's figure.

The reads are keyless and rate limited per caller. Packages in this
repository parse them with `parseRateCurveAnswer` and
`parseRateCurveHistoryAnswer` from `@vaipakam/lib/rateCurveAnswer`.
