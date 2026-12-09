# Release Notes — 2026-05-08

The post-pivot architectural-optimisation push the user signed
off on at the end of the 7th. Six commits across two calendar
days landed a coherent thread: the dashboard's loans table
moved onto a new server-side bundle reader, the public Cloudflare
staging surface was provisioned end-to-end, the on-chain analytics
layer's walking patterns were swept out in favour of pre-built
per-user indexes, two new analytical getters were added, and the
keeper-driven swap path was hardened to match what 0x and 1inch
actually require off-chain. No frontend-visible feature work
today; this is foundations for the next phase.

## Dashboard loans table — single bundled read

The user dashboard's "your loans" table previously fanned out
into one contract call per loan to assemble its row state (status,
counterparty, principal, collateral, accrued interest, health
factor, side). On a wallet with N loans this was N+1 round trips
and a stair-step render as the rows trickled in. The replacement
reads the entire table from a single getter that returns each
row already tagged with the lender / borrower side, so the
dashboard receives a fully-populated payload in one round trip
and renders the whole table at once. The header subtitle that
used to say "lender stake total" now reflects whichever side the
user has more capital on, and the empty-state copy was refreshed
to match the unified-table framing. No new fields surfaced — the
gain is purely first-paint speed.

## Cloudflare staging surface — five Workers + archive database

The public testnet operator surface is now provisioned end-to-end
on Cloudflare under the chosen names. Five Workers stand at their
own subdomains, each with a clean separation of concern so a
compromise of one doesn't bleed credentials or write authority
into the others:

- **labs.vaipakam.com** — the marketing / docs / overview site.
  Read-only. No chain credentials. Will host the public guides
  + the buy-VPFI page once the consolidated content lands there.
- **defi.vaipakam.com** — the in-app surface (Dashboard, Loans,
  OfferBook, NFT Rentals, Settings). Reads from the chain and
  from the archive database; never writes either. User
  signatures land via the wallet, not via the Worker.
- **agent.vaipakam.com** — the read / index Worker. Hosts the
  diagnostics-drawer endpoints, the indexer status snapshot, the
  cursor-advance heartbeat, plus the per-user offers / loans /
  activity reads that paginate over the archive database. Holds
  read-only API keys for the chain RPC providers and for the
  archive database; no signing keys, no swap-aggregator
  credentials.
- **keeper.vaipakam.com** — the write / act Worker. Owns the
  autonomous keeper that fires liquidations and offer matching.
  Holds a signing key (kept as a Cloudflare secret) and the
  swap-aggregator API keys it needs for off-chain quote fetching.
  Strict least-privilege: it does not read user-side state, does
  not serve any frontend traffic.
- **indexer.vaipakam.com** — the chain-to-archive ingester. Runs
  the cursor walk, decodes events, writes rows into the archive
  database. Holds chain RPC credentials + archive database write
  credentials; doesn't sign chain transactions, doesn't serve
  frontend traffic.

The shared archive database is a Cloudflare D1 instance named
`vaipakam-archive`. Three custom domain bindings are active.
All five Workers currently serve a placeholder 503 from the
bootstrap deploy — actual code lands as the source-tree refactor
to the apps/ + packages/ layout completes in a later pass.
Secrets are loaded for everything except the Blockaid API key
(pending vendor approval) and the Push Channel private key
(provisioned later in the day).

## Walking-list optimisation sweep — every user-keyed view now O(results)

The on-chain analytics layer has two ways to enumerate user-side
state: walk the global active set and filter for matches, or read
a per-user index that's maintained at lifecycle edges. Until this
sweep landed, several read paths were doing the former — including
the four most-trafficked user dashboard views (your active loans,
your active offers, your loan summary, your NFTs in escrow). On a
testnet with ~100 active loans this is invisible; at the scale we
expect on mainnet it would be a chronic gas / latency cliff.

The sweep audited every read in the metrics + dashboard surface
and switched ten sites to read from the per-user index instead.
The on-write hooks that maintain those indexes were already in
place — what was missing was disciplined consumption. As part of
the sweep, the test scaffold helpers used by every metrics test
were patched to mirror the production hooks, so any future
analytic getter added against these indexes is automatically
exercised under the test mutator path. Two helper functions in
the metrics dashboard facet that walked the global active list
became unreachable after the switchover and were deleted.

User-visible effect: identical numbers, but each "list my loans"
or "list my offers" call now scales with the number of rows the
user actually has, not with the protocol's total active set.

## New analytical getter: active offers by asset pair

The OfferBook's two-filter UX (lending asset + collateral asset)
needed a contract-side primitive that returned active offers
filtered by both legs at once. The walking implementation would
have iterated every active offer per page-load — fine for our
testnet's offer count but not for a populated book. A new
per-asset-pair index is now maintained alongside the existing
global active-offers list: every offer creation pushes the
offer's id into the (lendingAsset, collateralAsset) bucket; every
acceptance / cancellation removes it via the same swap-and-pop
discipline as the global list. The new pageable getter reads
that bucket directly, so an OfferBook page-load returns only
matching offers and only the page the user is looking at.

The getter is asymmetric on purpose: there is no "all" sentinel
for either filter. The OfferBook UI will require both legs to be
chosen explicitly (with a per-chain default seeded in the
frontend config), which simplifies the UX and lets the contract
keep the index keying tight.

## New analytical getter: full per-user offers, struct variant

A second getter shipped alongside the asset-pair one: a struct-
returning variant of the existing per-user paginated offers view.
The original returns offer ids only, which forces the frontend to
fan out a per-row detail call to render the row. The new variant
returns each row's full struct in one round trip, eliminating
the multicall fan-out for any per-user offer detail table —
useful for the dashboard's "your offers" tab and for the upcoming
activity-history view. Both variants cohabit; callers pick by
the table they're rendering.

## Aggregator adapter security refactor — allowance target split

The keeper-driven liquidation path forwards opaque calldata that
the keeper bot fetched from 0x or 1inch. The previous adapter
shape used a single pinned router address for both the ERC20
allowance the adapter granted before the swap AND the call
destination the swap was forwarded to. That shape works for
1inch, where the same AggregationRouterV6 address handles both
roles, but it is wrong for 0x v2 by design — and dangerously so.

0x's v2 architecture deliberately separates the two:

- The **AllowanceHolder** is the address you grant ERC20
  approvals to. It is canonical and pinnable per chain — the
  same address on every Cancun-fork chain we deploy to, with one
  alternate on Mantle.
- The **Settler** is the address that actually executes the
  swap. It rotates with each release, varies by route type
  (taker-submitted, metatransaction, intents, bridge), and is
  read out of each individual quote response.
- 0x's contracts documentation is explicit that approving the
  Settler instead of the AllowanceHolder is unsafe ("potential
  loss of tokens or exposure to security risks").

The refactor matches that shape. Each adapter now carries the
allowance address as an immutable construction parameter and
holds a separate owner-managed allowlist of permitted swap-call
destinations. Approvals always land on the immutable allowance
address — the keeper cannot redirect them. Each swap call
checks that the keeper-supplied destination is on the allowlist
before forwarding the call, which means a compromised keeper
cannot pivot funds to an arbitrary contract. When 0x ships a
new Settler, the operator pushes the new address to the
allowlist; when an old Settler is deprecated, the operator
removes it. The adapter refuses to remove the last entry to
prevent an accidentally bricked adapter that would have to be
re-seeded by the owner anyway.

The 1inch adapter inherits the same shape even though the
upstream venue currently coalesces both roles. The strict-
equality check on the allowlist still defends against a
compromised keeper injecting a rogue destination, and the shape
is forward-compatible if 1inch ever follows 0x's lead and
splits the two roles in a future major version.

User-visible effect: none today. The adapters are not yet wired
into the deployed liquidation path; this work is preparatory.

## Quote-service repacking — three consumers brought in line

Same-day follow-up to the adapter refactor: every off-chain
consumer that builds a swap-call for the new adapter now packs
the destination address alongside the calldata in the format the
on-chain adapter expects. Three repos touched, plus one doc
correction:

- **Reference keeper bot** — the autonomous liquidation bot's
  quote orchestrator now reads both the destination and the
  calldata from each 0x and 1inch response and bundles them
  together. A small validator rejects responses with a malformed
  destination so a fetcher hiccup can't ship a half-formed
  AdapterCall. The same packer is the single source of truth
  for both venues so they cannot drift on the wire format.
- **Frontend liquidator UI** — the in-app liquidate button's
  quote service got the same treatment. The AdapterCall type's
  jsdoc was updated alongside the implementation so a future
  contributor sees the new shape directly on the type, not
  buried in a separate doc.
- **Cloudflare hf-watcher** — the autonomous keeper inside the
  Worker reads the same shape. Symptoms of a Settler rotation
  that hasn't yet been added to the on-chain allowlist would
  surface in this Worker's logs first, so getting the encoding
  right here is what the Incident Runbook's §6 rotation-lag
  procedure detects against.
- **Quote-proxy doc** — the pass-through proxy that fronts the
  0x and 1inch APIs from the watcher's edge had its response-
  shape comment updated so the next reader doesn't see a stale
  description that says only `transaction.data` is consumed.

User-visible effect: still none. This is the missing wire-format
piece between the on-chain adapter refactor and a deployed
liquidation that uses it. Once the adapters are seeded with the
live Settler set on a chain (per the Deployment Runbook), the
on-chain side, the autonomous keeper, the in-app liquidator, and
the reference bot will all speak the same encoding without any
further changes.

Typecheck clean across all three repos. The watcher will pick up
the new shape on the next Worker deploy; the bot ships at next
release; the frontend rolls in with the next bundle.

## Test coverage delta

Twelve new contract tests landed alongside this thread:

- Three for the asset-pair active-offers getter (single pair,
  pagination across the bucket, empty bucket).
- Three for the struct-returning per-user offers getter (full
  rows in push order, page clipping with stable total, empty
  user).
- Six for the aggregator adapter security refactor (rejection
  of an unallowlisted destination, three constructor-validation
  rejection paths, owner-gated add / remove with a last-entry
  protection, plus a structural proof that approvals land on the
  allowance address and never on the swap destination).

The metrics test suites stayed at 25 / 25 + 12 / 12 after the
walking-list sweep, with the test mutator scaffold updated so
every future analytic getter that reads a user-keyed index is
automatically exercised.

## OfferBook 2-filter UX — required-pair shape with sort across the entire bucket

The OfferBook page now requires the user to pick BOTH a lending
asset and a collateral asset before showing any rows — no more
"all assets" sentinel. Each supported chain ships a sensible
default pair so the page lands non-empty without user input:
USDC × WETH on Base / Ethereum / Arbitrum / Optimism / Sepolia /
Base Sepolia, USDC.e × WETH on Polygon zkEVM, USDT × WBNB on
BNB. Testnets without canonical addresses fold to "user must
pick" rather than show a broken default.

Three architecturally interesting pieces ship behind this UX:

- **Skinny ranking getter on-chain.** A new view function returns
  every active offer in the (lending, collateral) bucket as a
  thin row of the rank-relevant fields only — id, side
  (lender/borrower), principal min/max, rate min/max, duration,
  creation timestamp. Roughly 256 bytes per offer in the encoded
  payload, returned in one round trip. The contract avoids the
  alternative of maintaining sorted indices on-chain (which would
  cost extra gas on every offer create / accept / cancel for what
  is purely a read-side optimisation), instead handing a thin
  fan-out array to the client and letting JavaScript do the
  sorting.

- **Sort across the entire bucket.** Because the skinny call
  surfaces every active offer in the pair without per-offer
  hydration, the frontend can sort by any direction (rate ASC /
  DESC, principal ASC / DESC, duration ASC / DESC, recency) on
  the full data set in JavaScript memory. The user toggling sort
  directions burns zero RPC calls — only the page slice that's
  actually being rendered ever gets hydrated to its full Offer
  shape via a multicall. The both-tab (depth-chart layout that
  shows both lender and borrower offers around the market
  anchor) keeps its existing "top-N per side" rendering and does
  NOT expose a sort UI; sort applies on the lender-only and
  borrower-only tabs where the user is browsing a single side
  sequentially.

- **Configurable hydration cap, env-tunable.** The hydration
  multicall (the per-page-load batch that fetches full Offer
  structs) is now env-tunable via `VITE_OFFER_BOOK_PAGE_SIZE`
  (default 200, clamped to a sane range). Going from 200 to 500
  is NOT an RPC-quota concern — both are exactly one multicall,
  request-priced by every public RPC provider — but bandwidth
  and first-paint latency on slow connections motivate keeping
  the default low. Operators on chains with consistently large
  pair buckets can dial it up without a code change. Documented
  in the frontend env-template alongside the existing knobs.

- **Near-real-time updates across the whole protocol.** When ANY
  user globally creates / accepts / cancels an offer matching
  the current pair, the existing log-index event stream catches
  it within seconds and the OfferBook invalidates the skinny-
  ranking cache so the new row appears on the next render. Same
  near-real-time behaviour the page had before, just now bound
  to the pair filter rather than the global active set.

- **AssetPicker clear behaviour adjusted for the required-pair
  invariant.** The X button on the lending / collateral filter
  pickers used to clear the field to empty; it now resets to the
  chain default. Picking a different non-empty asset still works
  the same way. This keeps the required-pair shape without
  breaking the AssetPicker primitive, which is shared across
  many other surfaces (offer creation, allowance management,
  etc.) where clear-to-empty is the right behaviour.

User-visible effect today: the page lands on a meaningful
default pair on every supported mainnet, sorts across the full
bucket without RPC pressure, and surfaces new offers
near-instantly as they appear. The user-chosen sort UI plumbing
on the single-side tabs is the next chunk; the skinny call
already carries every sort key, so it's a UI-only addition.

## Test coverage delta (additions today)

Three new contract tests for the skinny ranking view:

- Returns the right shape with mixed lender / borrower / range
  offers in one bucket.
- Empty pair returns empty array + zero total.
- Range Orders min/max fields round-trip correctly when an
  offer's max diverges from its min.

Brings the MetricsFacetTest suite to 28 + 3 = 31 passing.

## OfferBook sort UI on single-side tabs

Follow-up to the 2-filter UX. The lender-only and borrower-only
tabs now expose a sort selector with eight choices: most-recent /
oldest first, rate highest / lowest first, principal largest /
smallest first, duration longest / shortest first. The both-tab
deliberately does NOT show the sort UI — that tab uses the
closest-to-anchor depth-chart layout where a user-chosen sort
would bias which offers get hydrated and could leave the
anchor-closest ones un-fetched.

Sort applies across the entire pair bucket end-to-end: the
skinny ranking call already carries every sort key, the
comparator selects the true top-N globally, and the existing
hydration multicall fetches only the page-N slice the user is
viewing. Toggling sort choices burns zero RPC — the contract is
called once per pair, sort flips happen in JavaScript memory.

Range Orders sort uses the legacy single-value fields (rate min,
principal min, duration); for non-range offers these auto-collapse
with their max counterparts. Range-aware sort variants ("show me
offers whose max-rate exceeds X") can ship later if range offers
become common enough to warrant the additional surface.

User-visible effect: a pill-style picker appears alongside the
existing liquidity / duration filters when the user lands on the
lender or borrower tab. Default is "most recent first" which
matches the previous landing state.

## Source-tree refactor — apps/ + packages/ workspace layout

The Cloudflare staging Workers provisioned earlier were named
against a monorepo layout the codebase hadn't actually adopted
yet. Today's refactor shifts the file system to that layout and
sets up a pnpm workspace that future apps can plug into without
copy-pasting code. Four staged commits, each independently
verified:

- **Stage 1a — workspace root + frontend → apps/defi.** The
  top-level `frontend/` directory becomes `apps/defi/`. Git
  tracks every file as a rename, so the diff is mechanical and
  history is preserved. The repo root gains a workspace-
  coordinator `package.json` (with a `dev` / `build` /
  `typecheck` fan-out via pnpm) and a `pnpm-workspace.yaml`
  that lists `apps/*` and `packages/*`. Operational scripts
  (the contract-side ABI export, deployment-export, mainnet
  deploy, admin-knobs sync) had their hard-coded `frontend/`
  paths updated to `apps/defi/`. CLAUDE.md was updated for the
  same paths so future contributor sessions land on the right
  layout.

- **Stage 1b — packages/contracts/ extraction.** The framework-
  agnostic contract artifacts (per-facet ABI JSONs, the
  consolidated per-chain deployments JSON, the typed loader
  over deployments, the provenance stamps) lift out of
  apps/defi/src/contracts/ into a shared `packages/contracts/`
  workspace package named `@vaipakam/contracts`. Future Workers
  (agent / indexer / keeper) and the future labs marketing
  surface consume the same package instead of mirroring per
  app. 32 import sites across apps/defi flipped over via a sed
  sweep. The two contract-side export scripts now write
  directly into the new package, so the existing post-deploy
  workflow continues to work — operators still run the same
  scripts after a redeploy, the ABIs and deployment JSON just
  land at a different path.

- **Stage 2a — packages/lib/ extraction.** Four
  truly-shared utilities (multicall helpers built on viem,
  the contract-error normaliser, the chainId → CoinGecko
  platform-slug map, the per-chain canonical token list)
  move from apps/defi/src/lib/ into a new `@vaipakam/lib`
  workspace package. Two other lib modules (number formatter
  with i18n locale awareness; user-journey diagnostics buffer)
  are deferred — they couple to the Vite-bundled i18n runtime
  and to the chain registry which still lives in apps/defi.
  Those move in a follow-up after their dependencies are
  also extracted.

- **Stage 2b — packages/ui/ initial scope.** A new
  `@vaipakam/ui` workspace package gets created with two
  components: an info-tooltip primitive used across forms and
  tables, plus a token-icon component that renders an asset
  symbol with a graceful fallback. Eleven other candidate
  components were inspected and deferred — each couples to
  app-specific hooks (wallet context, ENS lookup, CoinGecko
  metadata, react-router) or to lib modules that haven't been
  extracted yet. The deferred set is documented in the
  Stage 2b commit message with the exact dep blocking each,
  so a follow-up Stage 2c sweep has a clear roadmap.

What's left of the source-tree thread: Stage 2c (promote more
ui components after their dep chains are also extracted),
Stage 3 (decompose the today-monolithic hf-watcher Worker into
three workers — read/index `agent`, chain → archive `indexer`,
autonomous `keeper`), Stage 4 (carve the marketing pages out of
apps/defi into apps/labs). Each is independent and non-blocking;
nothing on-chain depends on this thread.

User-visible effect today: none. Every commit in the thread is a
rename + path rewrite + workspace plumbing change; the running
application is bit-for-bit identical to the pre-refactor build.
The dev server, the Vite build, the wrangler deploy, the
production build pipeline all work from the new locations after
a one-time `pnpm install` at the new repo root.

## Local toolchain note

The repo now uses pnpm workspaces (`pnpm@10.4.1` declared via
the root `packageManager` field). Operators on a fresh clone
need to install pnpm via `npm install -g pnpm@10.4.1` (or via
corepack if the system node has it set up) before running the
usual install. Documented inline in the workspace setup so a
future contributor doesn't lose time to the same gotcha.

## Source-tree Stage 2c — more shared components extracted

Two preparatory dep extractions unlocked two additional
component moves into the shared UI package:

- The pure address-shortener (the "0xC02a...6Cc2" ellipsis
  helper used everywhere an EVM address renders) lifted out of
  the i18n-coupled formatter module into a new pure-helper
  module at the lib package. The formatter module re-exports it
  so existing callers don't break.
- The chain-config TYPE plus the pure ordering comparator (the
  "mainnets first, Ethereum-family pinned at top, alphabetical
  within each tier" rule) lifted out of the Vite-coupled chain
  registry into the contracts package. The original registry
  re-exports both so existing imports don't break.

With those landed, two more components became unblocked and
moved to the shared UI package:

- **CopyableAddress** — renders an address with a copy-to-
  clipboard affordance.
- **ChainPicker + its CSS** — the dropdown that lists supported
  chains, used in the footer's explorer-link picker and in the
  upcoming labs marketing surface.

The shared CSS file moves with ChainPicker; the still-in-defi
generic Picker primitive (which co-uses the same stylesheet)
imports it via the package's exports map for the duration of
Stage 2c — Stage 2d below resolves that.

## Source-tree Stage 2d — Picker promoted

After Stage 2c put the shared stylesheet inside the UI package,
the generic Picker primitive's last remaining dep blocker (the
cross-package CSS import) reduced to a sibling-relative import.
Picker moved into the UI package, the stylesheet co-located with
both consumers (Picker + ChainPicker) again, and the generic
dropdown is now usable from any future app surface — labs in
particular needs it for the public-read transparency stats UX.

## Cancelled-offer capture in the archive database

The Dashboard's "Cancelled" filter needs a row to render against
— but cancelling an offer on chain deletes its storage slot, so
a fresh on-chain re-read can't disambiguate "cancelled" from
"never existed". The only way to back the filter without re-
implementing client-side log scanning across deployment history
is to keep the cancelled row in the archive database under a
stable retention window.

What landed:

- A schema migration on the offers table adds a nullable
  cancellation-timestamp column plus a partial index covering
  only cancelled rows (so the index stays small even as
  cancellations accumulate over time).
- The chain indexer's two cancel-event handlers (the bare
  cancel event, and the "OfferClosed reason=2 / Cancelled"
  shape) now stamp the cancellation timestamp alongside the
  status flip. Active and accepted rows leave the column
  untouched.
- A new retention prune runs alongside the existing diagnostics
  prune in the watcher's 5-minute scheduled tick: drops rows
  past the operator-chosen window, defaulting to 30 days,
  configurable via a new env knob.

User-visible effect today: none. The schema is in place and the
write path stamps the timestamp; what's still missing is the
read route on the agent and the wired-in "Cancelled" filter on
the Dashboard. Those land in a follow-up.

Operator action required: run the new migration against the live
D1 instance after merge (the migration directory is the source
of truth for the wrangler migration command).

## CI deploy plumbing — GitHub Actions matrix workflow

Set up the workflow that lets every commit on main fan out to
the right Cloudflare Worker without a manual deploy step. The
workflow:

- Triggers on push to main + a manual force-deploy entry.
- Runs a path-filter pass first to figure out which Workers
  actually need redeploying for a given commit. Editing only
  the in-app source skips the watcher build, and editing only
  the watcher skips the Vite SPA build. Editing any of the
  shared workspace packages flags both because both consume
  them.
- Builds and deploys each Worker in parallel via wrangler.
- Serialises per-branch with a cancel-in-progress concurrency
  group so two pushes in quick succession don't race.

Today (Stage 1 / 2 of the source-tree refactor) only the
in-app surface and the watcher have real source — those two
deploy jobs are active. The four placeholder Workers
(marketing site, agent, indexer, keeper) have their job
templates ready but commented out; they activate once the
Stage 3 / Stage 4 refactor populates their respective source
trees.

Two GitHub repo secrets needed for the workflow to run:
the Cloudflare API token and the account ID. Other secrets
(per-chain RPC URLs, push-channel keys, alert keys, etc.)
stay set per-Worker via the wrangler secret put flow,
out-of-band of the CI workflow on purpose so a CI compromise
can't exfiltrate them.

## What's queued behind today

Three things, in priority order. Each is its own design call:

1. **Source-tree Stage 2e — promote 7 remaining shared
   components** (the address display, token amount + symbol
   primitives, the asset-picker / asset-link, the card-info
   shell, the error alert). Each requires a prop-injection
   refactor: today they fetch their data via React hooks
   internally; the move requires accepting the data via props
   so the components become pure render primitives consumable
   from any app without dragging the wallet / coingecko / route
   tree along.
2. **Source-tree Stage 3 — decompose the watcher into three
   concern-separated Workers** (read/index agent, chain-to-
   archive indexer, autonomous keeper). Today the watcher is
   a single 6,750-line surface; splitting requires file-by-
   file classification, three separate wrangler configs, and
   independent boot verification of each Worker. Genuinely
   multi-session work.
3. **Source-tree Stage 4 — carve the marketing surfaces out
   of the in-app source** into the labs site. Depends on
   Stage 3 because the chain-picker primitive needs to be
   available without dragging in the wallet runtime.

## Source-tree Stage 3 + Stage 4 scaffolds

Late-session push committed the directory + tooling
scaffolding for both remaining Stage 3 and Stage 4 work, ahead
of the actual file migrations:

- **Stage 3 scaffold** — three new stub Workers under apps/:
  agent (read/index — agent.vaipakam.com), indexer (chain →
  archive D1 ingester — indexer.vaipakam.com), keeper
  (autonomous keeper — keeper.vaipakam.com). Each ships with a
  package.json declaring workspace deps on the shared contracts
  and lib packages, a wrangler.jsonc with the right Worker name
  and observability flags, a tsconfig matching the standard
  Cloudflare-Worker shape, and a placeholder src/index.ts that
  returns 503 with a clear "stub — Stage 3 will populate this
  from ops/hf-watcher/" message naming the specific source
  files that migrate in. ZERO files moved from the watcher in
  this commit; that population is the next phase of Stage 3.

- **Stage 4 scaffold** — apps/labs as a stub Vite SPA. Mirrors
  the apps/defi shape but with a tighter dependency surface
  (no connectkit, no wagmi, no router-protected paths) since
  the marketing site has no wallet connect — at most a chain
  picker for public-read transparency stats. Cloudflare
  Workers Static Assets binding configured with SPA
  not-found-handling so the placeholder app shell deploys
  cleanly today and the real pages drop in via a subsequent
  migration commit. Custom-domain layout: labs.vaipakam.com
  today; the cutover to www.vaipakam.com + vaipakam.com adds
  additional bindings on the same Worker without a code
  change.

- **GitHub Actions matrix workflow** committed earlier in the
  day already has the deploy-agent / deploy-indexer /
  deploy-keeper / deploy-labs job templates ready, just
  commented out behind `if: ...` guards. Each one activates by
  uncommenting that guard the moment its respective stub gets
  populated.

What's still queued (each is its own discrete next-session
piece):

- Population PRs for Stage 3: classify each file in the
  watcher's src/ by responsibility, git mv into the right
  per-Worker apps/*/src/, update imports, verify each Worker
  boots independently via `wrangler dev`. Likely 3-5 commits.
- Population PRs for Stage 4: lift the marketing pages
  (Landing, BuyVPFI marketing, Overview, basic User Guide,
  Whitepaper) plus their supporting components from
  apps/defi/src/ into apps/labs/src/. Set up the labs
  router. Wire i18n. 2-3 commits.
- Stage 2e component refactors: each of the seven deferred
  components needs a prop-injection refactor (accept hook-
  derived data via props rather than calling the hook
  internally) plus an update to every call site — about 42
  call sites combined. 5-7 commits, one per component.

## Stage 3 Worker decomposition — actual file migrations

The earlier commit landed empty stub Workers; today's later
commits populated them by carving the historical hf-watcher
monolith into three single-purpose Workers, then decommissioning
the monolith.

- **apps/keeper** — picked up the per-minute health-factor
  watcher loop, the autonomous-liquidation submission path,
  health-factor-band Telegram + Push alerts, and (after the
  later architectural rebalance — see below) the daily
  oracle-snapshot signer. The keeper is the only Worker in the
  three-way split that holds a signing key, matching the
  least-privilege contract from the staging plan.

- **apps/indexer** — picked up the chain → archive-database
  ingestion loop plus the open-CORS public read API at
  `indexer.vaipakam.com` (the `/offers/*`, `/loans/*`,
  `/activity`, `/claimables/*` endpoints the connected app
  reads from). The indexer is the writer of every shared table;
  the keeper and agent are pure readers.

- **apps/agent** — picked up the proactive-notification
  pipeline, cross-chain monitoring, operator services
  (Frames, Telegram bot, diagnostics record), and the
  frontend-facing settings endpoints. After the architectural
  rebalance below, the agent holds NEITHER a signing key nor
  any cron-triggered chain-write capability.

- **ops/hf-watcher → decommissioned.** With the three Workers
  carrying real source, the historical monolith is removed.
  The frontend's worker-pointer environment variables flip
  from a single `VITE_API_ORIGIN` (the watcher) to two:
  `VITE_INDEXER_ORIGIN` for read-API traffic and
  `VITE_AGENT_ORIGIN` for diagnostics and operator-facing
  endpoints.

## Stage 3 architectural rebalance — oracle snapshot moves to keeper

A late refinement to the three-way split: the daily
oracle-snapshot signer originally lived in apps/agent. That
made the agent the second Worker holding a signing key — a
weak spot for the least-privilege contract. The signer was
moved into apps/keeper (which already holds the keeper EOA's
private key for autonomous liquidations), so the project now
has a single Worker that ever holds a signing key. Same
behaviour, tighter blast radius if any one Worker is breached.

## Stage 3 operator config — archive-database binding + indexer custom domain

The three new Workers were bound to the shared
`vaipakam-archive` D1 database (the indexer is the writer; the
keeper and agent are readers). The indexer was given a custom
domain at `indexer.vaipakam.com` so the connected app can
reach its public read API without going through workers.dev.

## Stage 4 bundle-size pass — route + locale code-splitting

The freshly-cloned apps/labs marketing surface initially
shipped its full English copy plus every locale's translation
bundle in one main JavaScript file. Two changes cut the
critical-path payload roughly in half:

- Each marketing route (Landing, Whitepaper, Overview,
  user-guide variants, Buy-VPFI, legal pages) now lazy-loads
  on first navigation. The first paint only ships the route
  the visitor actually opened.

- Only the English translation bundle is eagerly imported
  (English is the fallback target). Every other locale loads
  via a dynamic import on first language change. Visitors
  who stay in English never download the other bundles.

## Stage 4 polish — real index title + STUB-comment removal

Cleanup pass once apps/labs's actual marketing surface was
populated: the stub `<title>` was replaced with the real
"Vaipakam — Decentralized Lending, Borrowing & NFT Rental" (since reworded)
copy, and every "STUB — Stage 4 will populate this" comment
left over from the scaffold step was removed.

## Connected-app deploy fix — Worker name mismatch

A misdirected deploy earlier in the day (caught + rolled
back) revealed that `apps/defi/wrangler.jsonc` still
identified its Worker as `vaipakam` (the original primary
marketing Worker name) rather than `vaipakam-defi`. A
`wrangler deploy` from the apps/defi directory had pushed the
staging connected-app build to the primary marketing Worker
and overwritten it. The Worker-name field was corrected to
`vaipakam-defi` so future deploys land on the right target.
The legacy `vaipakam` Worker remains the primary marketing
Worker until the production cutover, which the next-day
release notes cover.

## Documentation discipline

Per the user-declared "Document every completed task functionally
under /docs/" rule, this entry continues the daily-cadence
release-notes thread. Plain language, no code blocks or facet /
selector / interface jargon, so a reader on the project's
product or ops side can follow what changed and why without
having to read source.
