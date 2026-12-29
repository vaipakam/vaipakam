# Price guard (#3272)

## Why

The Diamond prices every asset in `OracleFacet`, and the pricing config is
Diamond storage that ADMIN sets at once. #3268's close-out checks need a price
that a faulty Diamond cannot influence: if a vault asked `OracleFacet`, a
compromised Diamond would be checking itself. The owner decided on 2026-11-07
that pricing moves into one standalone guard that both the Diamond and the
vaults read.

- **The Diamond** finds it through the Timelock-owned `ProtocolRegistry`
  (pointer `RegistryKeys.PRICE_GUARD`), never from Diamond storage.
- **A vault** never reads a mutable registry (owner decision 2026-11-09,
  #3431: "check outcomes, not identities"). So a vault holds the guard's
  address as a constant in its own code, and a new guard reaches vaults as a
  new vault version under the code delay, which an owner can pin against.
  #3268 builds that read. A pinned vault does not hold back the guard's own
  config, so that config waits at least as long as a vault code change: the
  owner decided on 2026-11-10 that the guard's delay, and the delay of the feed
  registry it reads, are at least 7 days on a production chain, matching the
  vault code delay (#3421). A vault owner therefore sees every price-setting
  change for at least as long as they would see a vault code change.

## What moves, what stays

**Moves to the guard: the whole pricing path, unchanged.**

- The primary read:
  - the asset/PAD feed resolved through `VaipakamFeedRegistry`;
  - the asset/ETH × ETH/PAD fallback;
  - the industrial-fork PAD pivot and per-asset direct feeds;
  - staleness, the stable-peg branch and per-feed overrides;
  - the L2 sequencer check.
- The Pyth cross-check on the ETH anchor.
- The soft 2-of-N secondary quorum (Tellor, API3, DIA), keyed by the
  registered pair identity.
- The status split: **Priced**, **Unavailable** (missing) and **Divergent**
  (distrusted). The existing rules keep their meaning: a missing price takes
  the lender-first in-kind path, and a distrusted price refuses (#666).
  Unavailable means the guard has no source for the asset. An answer that is
  too old, zero or less, or a source whose read fails, is distrusted (owner
  decision 2026-11-22). The freshness rule itself is stated in
  `OraclePolicy.md`.
- The one freshness rule for a Chainlink answer. The liquidity probe still
  needs it for pool-implied reserves, so the guard exposes it as a
  non-reverting view instead of the facet keeping a second copy.

**Stays in the Diamond.**

- The liquidity classification: pool depth probes, tiers and the tier LTV
  cache. The four settings that say where its market data is read (the
  venues, the fee cap of a pool that counts, the list of quote assets and
  the averaging window) are kept on the guard's side, in a record of their
  own, and change under the guard's delay (owner decision 2026-11-22,
  `LiquidityTiersAndExposureDesign.md` section 7). They are no part of a
  price version.
- The daily price snapshots and the numeraire value rule
  (`LibNumeraireValue`).
- Every numeraire-denominated threshold.

`OracleFacet` keeps its price selectors (`getAssetPrice`,
`getAssetPriceStatus`, `tryGetAssetPrice`, `countLiveSecondaryOracleFeeds`,
`sequencerHealthy`) as forwarders to the guard. No consumer facet changes,
and EIP-170 room comes back to `OracleFacet`.

## Trust model

- **Not upgradeable.** A new guard version is a new deploy, swapped in by the
  registry pointer under its delay (min 3 days). The guardian can cancel the
  swap.
- **Config is the guard's own.** Every entry is proposed by the owner (the
  Timelock) and executed by anyone once the guard's delay has passed, for 14
  days from then. After that it has lapsed: it reads as no change, and it can
  be proposed again with a full delay. Raising the delay ends a lower delay
  still waiting. A change of the guard's owner ends every change that waits,
  source removals included: each reads as none, applying it is refused, and the
  new owner may propose the same at once with a full wait (`OwnerEpoch`;
  `waitingChanges` counts what waits, and `OwnerTermEnded` states how many
  ended). An ownership offer that is not accepted
  ends nothing. The
  owner or the guardian (the Pauser Safe) may cancel a pending change. One
  change is pending per entry, and each waits the delay that was set when it
  was proposed.
- **Delay.** On a production chain the delay is 7 to 14 days, 7 by default,
  matching the vault code delay (owner decision 2026-11-10). A testnet may set
  0, as the feed registry allows.
- **Two fast levers, both stop-only.** The first: the guardian may disable a
  secondary source (Tellor, API3 or DIA) at once. The quorum runs on fewer
  sources, and no price can be introduced. A disabled source still counts as
  a source that has a reading, so an answer that needed a confirming reading
  still needs one, and a stop never turns a refused answer into an accepted
  one. Re-enabling a source waits the delay, and a
  stop cancels any re-enable already waiting or due for that source, so an
  approval given before the stop cannot undo it.
- **The second: a bounded stop of one asset's price** (owner decision
  2026-11-22). The guardian may stop one asset's price at once. While the
  stop holds, the guard gives a distrusted price for that asset at every
  price version, so every step that needs the price waits: a liquidation on
  every route, a default by time, a sale of collateral to repay, a
  refinance, a cure that needs a health reading, and every claim or sharing
  of collateral that prices the asset. No step that waits falls to the route
  for an asset with no price: a default during a stop never hands the
  collateral over whole, and no claim reads a stop as a missing price. A
  repayment and a top-up of collateral need no price and stay open, with
  every close-out that needs none: a repayment in full, which cures, and an
  early close the borrower pays. A cure by top-up waits beside the close-out
  it would prevent, so a stop takes nothing from a borrower, and a top-up
  made during it counts when the price returns. The stop names no figure and
  changes no setting, and it is published with its reason. It lapses by
  itself after the stop time (24 hours proposed), and the guardian or
  governance can lift it sooner. Only governance can make it hold longer:
  its extension acts at once, lasts at most one stop time and may be
  renewed. The guardian alone cannot stop the same asset again until one
  stop time has passed since its stop lapsed, and at most a few assets (3
  proposed) are stopped at one time. A stop never gives a price, never
  counts as silence, and never moves a loan onto the route for an asset with
  no price. It is a second line for a price that goes wrong after its entry
  passed the registry's checks (`FeedRegistryDesign.md`, section 4). A wrong
  price that liquidates is worse than a short halt, and the bounds keep the
  stop from becoming a freeze.
- **Not configurable by the Diamond.** The Diamond holds no write path into
  the guard.
- **First settings** (owner decision 2026-11-09, "Set at deploy, checked
  once"): the constructor takes the full config. A guard goes live only through the
  registry's delayed pointer swap, which the guardian can cancel, so its
  starting config gets that review window.
- **Numeraire** (owner decision 2026-11-09, "Fix numeraire at deploy"): the guard's
  numeraire identity (its Chainlink denominator and symbol, and the PAD
  identity) is fixed at construction. Live numeraire switching
  (`setNumeraire`, `setPredominantDenominator`) is removed: once prices live
  in the guard and thresholds in the Diamond, a live switch would be a race
  between two contracts. The feeds behind the identity stay replaceable under
  the delay, so a Chainlink deprecation is a delayed replace, not a new guard.
  The owner replaced this decision on 2026-11-22: a change of unit on a live
  deployment is designed in
  [`UnitOfAccountChangeDesign.md`](UnitOfAccountChangeDesign.md). That design
  also puts every replacement of the guard, with the unit kept or changed,
  through one guarded step on the Diamond. Until it is built, the rules here
  are the ones in force.

## Where the deploy builds it

The protocol registry takes the guard as its `PRICE_GUARD` pointer at
construction, the one registry write that does not wait. The registry is built
inside `DeployDiamond` (step 5c-ii), because the vault code is built with the
registry's address. So the guard is built there too, just before the registry,
by `script/lib/PriceGuardDeployment.sol`:

- The chain's feed registry, the guard's feed source, is created in the same
  step (or the recorded one is reused). The later `DeployFeedRegistry` step
  reuses it and sets a testnet's delay, which needs the admin's key.
- The identity is retail USD, keyed by the feed registry's own USD and ETH
  denominators.
- The entries come from the deploy settings the oracle's configure step reads:
  `WETH_ADDRESS`, `ETH_USD_FEED`, `SEQUENCER_UPTIME_FEED` and the
  `VPFI_STABLE_FEED_SYMBOLS` references, chain-prefixed first. The deploy's
  operator entry reads them once and hands them to the deploy body as named
  inputs, with the Pauser Safe (`PAUSER_ADDRESS`) that guards a new feed
  registry on a production chain. The body reads no settings of its own, so a
  test names its inputs without touching settings other tests share.
- On a production chain the feed registry, WETH and the ETH/USD feed are
  required, each with code, so the guard starts complete. On a testnet a
  missing entry is left for the configure step; a mock rig's feeds and WETH
  exist only after the Diamond, and the testnet's zero delay applies them at
  once. The configure steps write the guard through
  `script/lib/PriceGuardConfig.sol` (see below).
- The owner and the guardian start as the admin; the handover moves them to
  the Timelock and the Pauser Safe.

WETH is a delayed entry, not part of the fixed identity: a testnet's WETH can
be a mock created after the Diamond, and which token is WETH is routing config
like a direct asset feed.

## How the Diamond reads it (part 2)

- **Found once, then through the registry.** `DeployDiamond` records the
  protocol registry on the Diamond with `initializeProtocolRegistry`, one
  time only, after the registry already names a guard. The Diamond records
  the guard's numeraire symbol with it, because every numeraire-denominated
  threshold it holds is in that unit. Each price read then resolves the guard
  through the registry's `PRICE_GUARD` pointer at that moment, so a pointer
  swap (delayed, cancellable by the guardian) is the only way the Diamond
  changes guard.
- **A guard in another numeraire is refused.** If the registry ever points at
  a guard whose numeraire differs from the recorded one, every price read
  reverts `PriceGuardNumeraireMismatch`, the status read included. A missing
  or mismatched guard is a deploy defect, never "no price": reading it as
  unavailable would hand a lender the whole collateral on a price nobody
  looked up. Thresholds are never compared against prices in another unit.
- **`OracleFacet` forwards.** Its price selectors keep their signatures and
  their answers; the pricing code and its config left the Diamond. Removed
  with them:
  - the Diamond's pricing setters (feed registry, denominators, WETH, the ETH
    feed, stable references, feed overrides, the sequencer feed, Pyth, the
    secondary sources and their bounds, per-asset direct feeds, the PAD);
  - their getters, since the console reads the same values from the guard;
  - live numeraire switching (`setNumeraire`, `setNumeraireSwapEnabled`,
    `setPredominantDenominator`) and the threshold resets it drove;
  - the Diamond storage those setters wrote (the slots stay in the layout
    under retired names, and nothing reads them).
- **What `OracleAdminFacet` still sets.** Only what the Diamond's own
  liquidity classification reads: the Uniswap V3 factory, the peer protocol
  addresses and the tier reference assets.
- **Scripts write the guard, never around it.** `PriceGuardConfig.ensure`
  brings one entry to a wanted value: it does nothing when the entry already
  holds it, proposes and executes in one run when the guard's delay is zero
  (a testnet), and otherwise leaves the change pending and says so. The
  launch readiness check reads the guard, so a chain whose entries are still
  pending is refused until they are executed.
- **No in-place crossing.** A Diamond from before the guard prices from its
  own storage and records no registry. Every in-place refresh script refuses
  it (`PredatesPriceGuard`, `script/lib/PriceGuardCrossing.sol`) before it
  sends anything: the crossing is a fresh deploy, like every chain gets at
  the next release.
- **The protocol console reads the guard.** The shared knob reader reads the
  Diamond's settings, then the guard's settings in a second batch at the same
  block. The guard's settings are listed as eventless: the indexer hears only
  the Diamond's events, so it refreshes them on its periodic snapshot, not on
  a guard change. Listening for the guard's own change events, pending
  changes included, is #3453.

## The guard, its reader and its checks (#3437)

With the price versions and the rate pricing added, the guard no longer fit
under the 24,576-byte contract limit. It is split into three:

- **`PriceGuard`** keeps the storage, the owner and guardian, every delayed
  change, the rate records and the config getters. It is the one address the
  Diamond and the vaults call.
- **`PriceGuardReader`** holds the pricing path: the primary feed, the
  cross-checks, the quorum, the sequencer window and the rate price. It
  declares no state of its own and shares the guard's layout through one base
  contract, `PriceGuardState`.
- **`PriceGuardRules`** holds the rule for what a setting may be: the bounds
  of every number, that an address is a contract, that a source answers now in
  the shape the guard reads, and the terms of a rate binding. The guard asks it
  when a change is proposed, when it is executed, and for the settings it
  starts with. It also decides about a price source that has gone silent
  (#3640, below). It shares the same layout and declares no state.

Each price read on the guard makes a static call to itself, and only that
self-call runs the reader's code over the guard's storage. Being static, it
cannot write. The reader refuses to answer a direct call, so its own address
reports nothing. A question to the rules runs the same way, through a static
call of the guard to itself (while a new guard is still being created, where it
cannot call itself yet, by a direct delegate call): no price read passes through it, so no read got longer
or dearer when it was split off. The guard names both parts as constructor
arguments, and its constructor refuses a part built for a different numeraire
or network. What the two parts share is one base contract, `PriceGuardPart`.

Two conditions make the pinned parts safe, and both are held for each:

1. **A part's code can never change.** It has no proxy, no
   `SELFDESTRUCT` and no `DELEGATECALL`, and no instruction that writes,
   logs or creates. `PriceGuardReaderOpcodeTest` walks the compiled code and
   refuses any of them. That test is load-bearing, and its header says so.
2. **The deploy checks both parts before it deploys the guard.** The deploy
   library compares each part's runtime code at its address with this
   tree's compiled artifact, immutables aside, and refuses on any difference.

The guard's own code holds both addresses as immutables, so pinning the
guard's code also pins which reader and which rules it runs. The storage anchor is not
used for either contract: it covers code that can be upgraded in place, and
neither can be.

### What the rules contract decides about a silent source (#3640)

The record of a silent price source, its confirmation and its settings did
not fit in the guard either, so **`PriceGuardRules`** answers for them too. It
only decides and reads: the guard writes and announces what it decides. It is
pinned as the reader is, by the two conditions above.

### How long an approved change stays open

A change that waited can be applied for 14 days after its wait, the last
second included, and then it has lapsed: it reads as none, blocks no new one
and is refused with the moment it lapsed (`LibChangeLapse`, the one rule for
every contract that holds waiting changes). Its last moment is fixed when it
is asked for, so a later change of the delay does not move it. `lapsesAt` and
`secondaryRemovalLapsesAt` answer it from the first day, and still after it
has passed. The rate reference and the feed registry answer the same.

## Build order

1. **Part 1 (done, #3447).**
   - The `PriceGuard` contract, with its own test suite, ported from the
     pricing tests.
   - The deploy creates the guard and seeds it into the registry.
   - Nothing reads it yet.
2. **Part 2, the switch (done).**
   - `OracleFacet` forwards to the guard.
   - The Diamond's pricing setters and storage are retired.
   - Tests and scripts configure the guard.
3. **#3268.** The vaults read the guard, at an address fixed in the vault
   code, for the outflow bound.

Everything ships at the fresh deploy (pre-live). There is nothing to migrate.
