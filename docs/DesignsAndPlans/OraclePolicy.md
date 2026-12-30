# Oracle policy

Operational playbook for Vaipakam's price-oracle and liquidity-classification
surface. Covers what's configured, what governance can change, what happens
under each failure mode, and how to verify the configured state matches the
policy below. Companion to `GovernanceRunbook.md`; both are pre-mainnet
CI gates.

## Goal

Every price read the protocol consumes must satisfy ALL of:

1. A live Chainlink aggregator returned it.
2. Its age is within the freshness rule below, which a per-feed override can tighten.
3. Its value is above a configured floor — zero by default, per-feed overrideable.
4. The Soft 2-of-N quorum check passes against the configured secondary
   sources (Tellor / API3 / DIA). See "Secondary sources — Soft 2-of-N
   quorum" below.

If any of the four fails, `getAssetPrice` reverts. No silent fall-through
to a single source, no stale-data-as-fresh masking. The facets downstream
(RiskFacet, LoanFacet, DefaultedFacet, RefinanceFacet) all expect a
reverting read and treat its absence as "cannot price this position
right now".

Liquidity classification (`OracleFacet.checkLiquidity`) follows a parallel
1-of-N OR rule across three Uniswap-V3-fork DEX factories — see
"Liquidity classification — 3-V3-clone OR-logic" further down.

## Primary source — Chainlink

Every supported asset must resolve to a Chainlink aggregator, either
directly via Feed Registry `(asset, USD)` or via the `(asset, ETH)` ×
`(ETH, USD)` fallback route. Assets without either route are classified
Illiquid and cannot back a loan.

**Freshness (owner decision 2026-11-22):**

- An answer inside the general limit of 2 hours is fresh.
- Past the general limit, an answer is used up to its feed's own update
  window plus a margin where a secondary source with a fresh reading agrees
  with it. Where no secondary source has a reading for the asset, the
  answer rests on its feed alone, and that fact is disclosed per asset. A
  feed's own update window is recorded with the feed and is never above 24
  hours.
- Past the general limit, a secondary source that disagrees refuses the
  answer, whatever another source says. This is stricter than the quorum
  rule below, which applies as written to an answer inside the general
  limit.
- A stable asset is checked against its peg as the price rules state.
- An answer that is not fresh is a distrusted price. The step that needs it
  refuses. It is never read as an asset with no price.

Many aggregators publish on 24-hour heartbeats by design and only sooner
when their price moves, so a calm price can be hours old and correct. The
rule above lets such an answer be used while something independent still
agrees with it, and says so where nothing does.

**L2 sequencer circuit breaker.** On L2 chains, `getAssetPrice` reads
the Chainlink sequencer-uptime feed first and reverts if the sequencer
is down OR is inside its 1-hour post-recovery grace window. Prevents
stale-price execution on an L2 resumption edge.

## Per-feed overrides (Phase 3.1)

Governance can tighten either bound on a specific feed via
`OracleAdminFacet.setFeedOverride(feed, maxStaleness, minValidAnswer)`:

- `maxStaleness` in seconds. Zero clears the override (both fields
  reset) and the freshness rule above resumes.
- `minValidAnswer` in the aggregator's own decimals. When set, any
  reading below the floor reverts — protects against compromised
  aggregators returning ~zero values during incidents.

An override can only make a feed stricter. Its limit applies beside the
freshness rule above and can only shorten what that rule allows.
Operators who set an override are taking explicit responsibility for the
freshness budget on that feed.

## Secondary sources — Soft 2-of-N quorum (Phase 7b.2)

Three secondary oracles are wired alongside Chainlink:

| Source | Lookup keying | Staleness convention | Decimals returned |
|---|---|---|---|
| **Tellor** | `keccak256(abi.encode("SpotPrice", abi.encode(symbol, "usd")))` | Reporter-driven, dispute-bounded. `getDataBefore(queryId, block.timestamp - TELLOR_DISPUTE_BUFFER)` returns the newest report at least 20 minutes old, so a report nobody has yet had time to dispute is never read (#665). Staleness is still measured from now: with the default one-hour ceiling a report counts while 20–60 minutes old. On a chain younger than the buffer, Tellor is unavailable. The buffer is a constant, not a knob. | 18 |
| **API3** | `keccak256(abi.encodePacked(bytes32("<SYMBOL>/USD")))` | First-party publisher, sub-minute updates typical. | 18 |
| **DIA** | string `"<SYMBOL>/USD"` passed to `getValue(string)` | Daily updates; configurable per feed at the DIA side. | 8 |

All three keys are derived **on-chain** from the asset's registered
price identity (#2745): the base symbol of the Chainlink pair registered
for it in the chain's `VaipakamFeedRegistry` ("LINK" for "LINK / USD"),
read through `pairBase(asset, quote)` under the same quotes, in the same
order, as the primary read (`asset/PAD`, then `asset/ETH`). WETH's identity
is ETH, since it is priced from the ETH anchor feed. The token's own
`symbol()` is never read: a token controls it, and an upgradeable token
could change it to point its own cross-check at another asset's price.
**No second per-asset mapping** — the identity is part of the feed
registration, reviewed and governed with it (delay, guardian veto). The
operator only sets the chain-level oracle address per source, plus the
chain-level deviation tolerance + staleness ceiling.

### When a source reads as unavailable

Cases the policy accepts as silently unavailable rather than reverting:

- The asset has no registered pair (for example one priced by an
  industrial-fork direct-feed override), or its pair's base name does not
  fit in 32 bytes: no secondary is asked, so the price stands on
  Chainlink alone.
- The registry reverts or answers anything but exactly one word.
- The registered name has no reporter on the upstream oracle (very
  long-tail tokens, or a ticker the source spells differently).
- The upstream returned a stale or zero value.

Each "unavailable" path counts as no information from that source —
neither agreement nor disagreement.

### Quorum rule (Soft 2-of-N, Interpretation B)

For each price read:

1. Run all three secondary probes. Each returns one of:
   - **Unavailable** — silent skip (oracle not configured, symbol
     unreadable, no reporter, stale, or read reverted).
   - **Agree** — value within `secondaryOracleMaxDeviationBps` of
     Chainlink.
   - **Disagree** — value outside the deviation band.
2. Decision:
   - **All three Unavailable** → accept Chainlink price (graceful
     fallback; preserves operability on chains / assets with sparse
     secondary coverage).
   - **At least one Agree** (regardless of any Disagree alongside)
     → accept Chainlink price (quorum hit: Chainlink + the agreeing
     secondary form the 2-source majority).
   - **Some Disagree AND no Agree** → revert
     `OraclePriceDivergence`.
3. For a primary answer older than the general limit, the freshness rule
   above decides first: one Disagree refuses it, whatever another probe
   says, and an Agree is what lets it be used up to its feed's window.

That revert is a *distrusted* price, not a missing one, and so is the
Pyth cross-check's `OracleCrossCheckDivergence`. `getAssetPriceStatus`
reports the three outcomes (priced, unavailable, distrusted), and a
forced close-out that would act on a distrusted price refuses with the
read's own error (#666), and so does a missing price, for a loan priced at
opening (#5020).
`tryGetAssetPrice` folds the last two into one `ok = false`, so settlement
code that must tell them apart reads the status view.

**Where the line lies (owner decision 2026-11-22).** "Unavailable" means the
guard has no source for the asset, and nothing else. A primary answer that
is too old, zero or less, or a source whose read fails, is a distrusted
price: the step that needs it refuses, and a loan never takes the route of
an asset with no price because a source went quiet.

Effect: a single secondary source compromise can no longer push a
disagreeing price through the gate; an attacker would have to
compromise (or DoS at the same time) Chainlink AND every secondary
that has data for the asset. A real Chainlink + Tellor + API3 + DIA
agreement is what the protocol relies on whenever the data exists.

### Configuration

| Parameter | Setter | Type | Default |
|---|---|---|---|
| Tellor oracle address | `setTellorOracle(address)` | per-chain | zero (disabled) |
| API3 ServerV1 address | `setApi3ServerV1(address)` | per-chain | zero (disabled) |
| DIA Oracle V2 address | `setDIAOracleV2(address)` | per-chain | zero (disabled) |
| Deviation tolerance | `setSecondaryOracleMaxDeviationBps(uint16)` | per-chain | 500 (5%) |
| Staleness ceiling | `setSecondaryOracleMaxStaleness(uint40)` | per-chain | 3600 (1h) |

All setters are ADMIN_ROLE-gated through `OracleAdminFacet` and
timelock-gated after the Safe-Timelock handover.

### Why Pyth was removed (Phase 7b.2)

The Phase 3.2 Pyth integration required a per-asset `priceId` mapping
in diamond storage — every new collateral asset needed a governance
write to install its priceId before pricing worked. This conflicted
with the no-per-asset-config policy locked in for Phase 7b and was
removed in favor of the symbol-derived alternatives. The two-tx
`useWriteWithPythUpdate` UX flow no longer exists — every secondary
source above is a pure read, no on-chain price-update transactions
are required.

## Liquidity classification — 3-V3-clone OR-logic (Phase 7b.1)

`OracleFacet.checkLiquidity` runs a parallel 1-of-N OR across three
Uniswap-V3-fork DEX factories: **UniswapV3, V3-fork DEX V3, and
V3-fork DEX V3**. All three forks share the identical
`getPool(token0, token1, fee)` factory ABI and
`slot0()` / `liquidity()` pool views, so the same depth-probe code
runs against all three with only the factory address differing.

### Decision rule

An asset is classified Liquid iff:

1. The Chainlink price feed for the asset is fresh (per the price
   policy above), AND
2. **At least one** of the three V3 factories exposes an asset/WETH
   pool whose `liquidity() × ETH/USD` meets the
   `MIN_LIQUIDITY_USD` floor.

The probe iterates fee tiers `[3000, 500, 2500, 10000, 100]` against
each factory — the 2500 entry covers PancakeV3's hallmark mid-tier;
the rest cover UniV3's standard set plus stable-pair tiers.

Threat model addressed: a single venue's outage (factory paused, pool
drained, MEV builder censorship of one DEX) no longer flips the asset
to Illiquid as long as one other clone still meets the floor. **Zero
per-asset governance config** — pool discovery is on-chain via
`factory.getPool`.

### Configuration

| Parameter | Setter | Type | Default |
|---|---|---|---|
| Uniswap V3 factory | `setUniswapV3Factory(address)` | per-chain | zero (disabled) |
| V3-fork DEX V3 factory | `setPancakeswapV3Factory(address)` | per-chain | zero (disabled) |
| V3-fork DEX V3 factory | `setSushiswapV3Factory(address)` | per-chain | zero (disabled) |
| Min liquidity floor | `MIN_LIQUIDITY_USD` constant | global | 1_000_000 × 1e6 ($1M USDC-scaled) |

Setting any factory to zero disables that leg of the OR; the check
collapses to whichever factories are configured.

## Frontend 0x-based pre-flight (Phase 7b.1, UX-only)

Before submitting `acceptOffer` / `createOffer` for ERC-20 collateral
pairs, the frontend posts the (collateral, principal, amount) tuple
to the existing `/quote/0x` Cloudflare Worker proxy and renders an
inline banner classifying the route as Liquid / Thin / No-route.
**This is purely a UX guard** — the on-chain attack surface remains
the V3-clone OR-logic. Anyone calling the diamond directly via
Etherscan bypasses the preflight and falls back on the contract gate.

## Chain matrix — recommended defaults

| Chain | Chainlink | UniV3 | PancakeV3 | SushiV3 | Tellor | API3 | DIA |
|---|---|---|---|---|---|---|---|
| Ethereum L1 | All majors | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Base | Major assets | ✓ | ✓ | (V2 only) | ✓ | ✓ | ✓ |
| Arbitrum | Major assets | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Optimism | Major assets | ✓ | (limited) | ✓ | ✓ | ✓ | ✓ |
| Polygon zkEVM | Limited | ✗ | ✓ | ✓ | (verify) | ✓ | (verify) |
| BNB Chain | Major assets | ✗ | ✓ | ✓ | (verify) | ✓ | ✓ |

Testnet chains: the recommended posture is "Chainlink only, all
secondaries left at zero" — exercises the primary path without
gating every testnet action on upstream oracle coverage.

## Verification

Pre-mainnet, every `(chain, asset)` pair in use must satisfy the
following via on-chain readback:

- `OracleFacet.getAssetPrice(asset)` returns a non-zero price (smoke).
- `OracleAdminFacet.getFeedOverride(feed)` matches the target override
  for feeds the policy tightens (high-value collateral).
- At least 2 of the 3 secondary oracles are configured (non-zero
  `getTellorOracle()` / `getApi3ServerV1()` / `getDIAOracleV2()`)
  on every chain that hosts loans. With < 2 secondaries configured
  the Soft 2-of-N quorum collapses to Chainlink-only (graceful
  fallback semantics) — operationally fine but loses the cross-
  provider redundancy that's the whole point of Phase 7b.2.
- `getSecondaryOracleMaxDeviationBps()` returns a reasonable value
  (500 = 5% default; tighten on stables to 100 = 1%).
- At least 2 of the 3 V3-clone factories are configured on every
  chain that hosts loans.

A Foundry test at `test/OraclePolicyReadback.t.sol` (to be written as
a follow-up alongside `GovernanceHandover.t.sol`) should drive these
readbacks against a forked target chain as a CI gate.

### Off-chain consumers of the oracle / liquidation surface

The Diamond's price + liquidity views are consumed by three distinct
off-chain clients. Each has its own sync mechanism with this
monorepo's contracts; none of them weakens the on-chain oracle
policy — they all just read it.

- **Frontend dApp** (`frontend/`) — renders prices, HFs, and
  liquidity badges in the UI. ABIs hand-maintained per-facet under
  `frontend/src/contracts/abis/`.
- **HF watcher worker** (`ops/hf-watcher/`) — operator-controlled
  Cloudflare Worker that polls HFs, dispatches alerts, and
  optionally submits autonomous `triggerLiquidation` calls under
  the same oracle-derived `minOutputAmount` floor enforced
  on-chain. ABIs hand-maintained as `parseAbi([...])` strings in
  the worker source.
- **Public reference keeper bot** (sibling `vaipakam-keeper-bot`
  repo, Phase 9.A) — third-party-runnable Node.js bot that reads
  the same HF view and submits permissionless liquidations. ABIs
  generated from this monorepo via
  `contracts/script/exportAbis.sh`, stamped with the source
  commit hash, validated in the bot's own CI.

A keeper bot — operator-run or third-party — cannot influence
the oracle gates. It can only submit a `triggerLiquidation` call;
all the safety properties documented above (sequencer healthy
required, oracle fresh required, 2-of-N secondary quorum required,
on-chain `minOutputAmount` enforced per-adapter) apply to the
keeper's submission identically to any other caller's.

## What this policy does NOT cover

- **Multi-source simultaneous outage of every secondary.** If
  Tellor + API3 + DIA all fail to return data for the same asset
  in the same block, the Soft 2-of-N rule degrades to Chainlink-
  only by design (the "graceful fallback" branch). This is
  deliberate — over-eager fail-closed semantics would brick
  pricing on chains with sparse secondary coverage. Monitor
  off-chain for chronic secondary outages.
- **Multi-sig compromise of the Safe or Timelock.** Oracle-layer
  defences do not protect against governance-signer compromise. That
  risk is addressed by the Safe + Timelock + Guardian model
  documented in `GovernanceRunbook.md`.
- **A long-tail asset without either Chainlink coverage or any
  V3-clone pool.** Such assets are classified Illiquid and cannot
  back a loan. The Liquid / Illiquid split is the oracle layer's
  escape hatch for coverage gaps.
- **A bridged variant shares its canonical's identity.** The secondary
  identity is the registered Chainlink pair's base name (#2745), so a
  bridged token bound to the canonical's feed (e.g. `USDC.e` bound to
  `USDC / USD`) is cross-checked against the canonical's price. That is the
  same quantity the primary price reports, so the check is consistent, but
  it does not detect a bridged variant de-pegging from its canonical.
  Whether a bridged token is bound to the canonical feed at all is decided
  in the reviewed bindings, not by the token.
