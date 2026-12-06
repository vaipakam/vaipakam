# VPFI Recycling — Completion Plan (programme of record)

| Field | Value |
| --- | --- |
| **Title** | VPFI Recycling — Completion Plan |
| **Author** | Vaipakam Developer Team |
| **Date** | 2026-07-18 |
| **Status** | **Draft — programme plan + Phase B′ implementation design** for owner review. Single document of record for *everything still required* to complete VPFI recycling, re-verified against `main` (through the RL-4 landing) and reconciled with the 2026-07-18 completeness-scout state (#1346, #1347, the #1222 parked B1–B4/C1–C2 plan + WIP branch — that C1–C2 names the plan AS PARKED IN 2026-07; the Phase-C tail is now C1–C4, see §M4) |
| **Cards** | Umbrella **#1349** · #1222 (Phase B′ mesh + Phase C′) · #1331 (folds into B2) · #1346 (Layer 0) · #1347 (Layer 2 — **D1 DECIDED (b)**, owner 2026-07-18; re-based to the formula doc) · #1218 (metric completion) · #1204 / #1219 (channels 3–4) · M2 card set (cut per §M2) |
| **Substrate (binding)** | [`VpfiRecyclingBalanceGovernorDesign.md`](VpfiRecyclingBalanceGovernorDesign.md) (RATIFIED governor), [`VpfiCrossChainRecyclingDesign.md`](VpfiCrossChainRecyclingDesign.md) (Option-B mesh), [`VpfiRecyclingLoopClosureDesign.md`](VpfiRecyclingLoopClosureDesign.md) (RATIFIED RL-1…6), [`VpfiAbsorptionDistributionFormulaRedesign.md`](VpfiAbsorptionDistributionFormulaRedesign.md) **pinned at rev 15 — the revision the owner's D1 decision (2026-07-18) approved** (adds ack-timed remitted accounting + reward-haircut snapshotting over the rev-8–14 freezes). A later formula-doc rev enters implementation scope ONLY after this completion plan is updated to adopt it (a conscious re-ratification step) — cards must never silently follow a mutable draft past the decided revision |

---

> **Status refresh — 2026-08-31 (verified against the tree, not the cards).**
>
> Closed since the last refresh and reflected below: **#1947**, **#1577**,
> **#1434**, **#1498**, **#1955**, **#1954**, **#1932**, and **#1499**
> (the RL-3 horizon predicate now matches the claim-time backing gate —
> landed as #1970; the card is open only for its arming gate).
>
> Landed in this pass: **#1204**'s absorption channel (`SpendGatedPerk` +
> `PerkFacet`, §M6), **#1944**'s `D*` install on both the replay and the
> V3 clock-backfill paths, and **#1569**'s per-chain keeper allocation
> (§M6) — the owner settled its gate on 2026-08-31 ("configurable by
> admin, later governance"), and it is ARMED, not pending.
>
> **Superseded for #1566 on 2026-10-20 — read this before the paragraph
> below, which is kept as the 2026-09 record.**
>
> - **Code.** #1566's code is complete on `main`. Closure 2, slice 4 and
>   slices 2–3 all landed in the build-first programme (#2459, #2489, #2521);
>   the dated #1956 status of 2026-10-19 lists nothing else on #1566 except the
>   census.
> - **Census.** The census is RETIRED, not certified (owner decision
>   2026-10-20). Every Diamond the programme runs on is a fresh deploy (O1 =
>   A), so the migration half of slices 0–3 has nothing to move. The reasoning
>   and what it does not retire are in the "RETIRED" note at the head of the
>   census in `Vpfi1566CanonicalDeliveredBoundDesign.md`.
> - **Arming.** Arming is still gated per Diamond: deployed code, custody
>   activation, and on an active-mirror mesh the per-day funding property.
>   See `GovernanceRunbook.md`, Gate A.
>
> **#1566 is no longer owner-gated** (ratified 2026-09-07: census first, then
> closure 3's resolver, then closure 2, slice 4 last). The census is DONE and
> read 215 loans across all **twenty retained deployments** (live plus
> archived, five chains — the twentieth an op-sepolia Diamond the quick-loop
> deploy had retired to an uncounted sidecar) and found **zero custody rows in
> any class anywhere rows could be read**, with zero backing shortfall.
> **Eight deployments are PROVEN empty on every class; twelve are
> indeterminate** — six on class 3
> only (the intent getter is unrouted, so `intentCommits` cannot be read),
> one on classes 2 and 3 (arb-sepolia live: its token getter is unrouted, so
> the artifact's token reads rows but cannot certify them), three bare shells
> with no custody getter at all, and two artifact defects
> (`base-sepolia/.archive/2026-07-01T01-03-39Z` records an address that is
> not a Vaipakam Diamond; `arb-sepolia/.archive/2026-07-01T01-36-25Z` names
> the live Diamond without its VPFI token, so its rows cannot be scoped). An earlier revision claimed eighteen proven on two
> bounds since withdrawn (a zero balance proves rows unbacked, not absent; an
> unrouted selector today does not mean it never wrote). What settles the
> nine is a **calibrated storage read of the rows** (not an archive endpoint —
> history can only refute) plus that one artifact correction. Nothing found
> so far is evidence of a row; the MIGRATION half of slices 0–3 is on course
> to be a certified no-op, but the certification is not yet earned — and it can be earned only by a run
> taken after a producer freeze that has finalized, or after isolation is deployed, since a row written
> after the census block and before isolation lands would have no migration path (Codex #2070 r13). **Their prospective producer/consumer
> changes still ship** — the fallback and intent producers are live and can
> create a qualifying row after the scan, so an empty census retires the
> moving, not the isolation. Closure 3's resolver has LANDED — four-state, not three: the
> designed `Detached` fail-closed column would have frozen arb-sepolia and
> bnb-testnet, which sit in the ambiguous state today. Remaining on #1566:
> closure 2, and slice 4 with the canonical column.
>
> **#1219's four owner decisions are RATIFIED** (2026-09-07): fork **C**,
> capacity terms as proposed, unbond option (i), and C's fee as a SHAPE —
> governance-set with a positive floor enforced in code. Its legal glance is
> DISCHARGED for the refundable-deposit shape only, so **C's non-refundable
> arming fee still needs its own glance or recorded owner approval** — the
> mechanism may be built and shipped dark, but the fee may not be ARMED until
> that glance is recorded (see M6).
>
> **#1204 is decided too** (2026-09-07): prices are an arming action, not a
> build input, and the referral half is deferred for Phase 1. Its absorption
> half is already built and crediting, so it no longer gates the programme.
>
> Still genuinely open: the **#1219 fee-shape legal glance**, the **M7
> ceremonies** (owner-sequenced LAST), and **#1949**, which is open
> engineering with a design fork recorded on the card.
>
> **Update 2026-10-18 — the #1219 fee-shape gate is DISCHARGED.** The owner
> recorded approval of the arming fee's shape (fixed bounds of 0.5%–10%,
> intended starting rate 2%; PR #2556), which is the "recorded owner approval"
> limb above. The fee is no longer barred from being armed: setting a rate on a
> chain is now an activation step inside the M7 sequence, still owner-sequenced
> and still behind the deployment prerequisites. The two paragraphs above are
> kept as the record of the gate as it stood.

## 0. Purpose

Four design documents govern VPFI recycling, written at different times
against different code states, plus a completeness scout (2026-07-18) that
filed cards and parked WIP. This plan consolidates all of it into one
verified programme: what is **done** on `main`, what **remains**, in what
**order**, which older checklist items are **superseded**, and the one
genuine **design divergence** that gated the biggest remaining block —
**resolved: D1 decided (b), owner 2026-07-18** (§M2/§7.1). It also carries the Phase B′
mesh implementation design (§M3), aligned to the #1222 parked
decomposition with two corrections.

**Definition of done** is §6: every governor-§4 absorption class live or
explicitly market-era deferred; distribution absorption-coupled on every
deployed chain; recycle-at-source with shortfall-only remittance; loop
health publicly observable; and the system **armed**, not just merged dark.

## 1. State of `main` — DONE (verified 2026-07-18)

| Piece | Landed via | Notes |
| --- | --- | --- |
| Recycle-bucket ledger, `LibVpfiRecycle.credit` chokepoint, `VpfiRecycled` day-bucketed feed, backing check, forfeited-reward re-route | #1217 PR-3a (#1312) | `RecycleSource` enum reserves the currently-designed classes (notification, tariff, LIF/yield/matcher, bond slash, forfeit/expiry); only `ForfeitedReward` + `ExpiredReward` have credit sites today. ~~Not yet reserved: a spend-gated-perk class~~ — **DONE**: `SpendGatedPerk` is appended and has a credit site (`PerkFacet.purchasePerk`), so perk absorption is its own class on the feed rather than folded into another source |
| Governor: absorption-coupled day-pool stamps, commitment accounting, margin knob, `armedFromDay` arming | #1217 PR-3b (#1313) | Ships **unarmed** — schedule-only until the ceremony (§M7) |
| Dual fresh/recycled accumulators, consume-at-claim, pool-composition + arming broadcast (8-word payload) | #1217 PR-3c (#1315) | Composition crosses the mesh already; custody stays Base-side |
| RL-1 claim-to-vault delivery (Diamond-funded credit primitive, `deliverTo`, wrapper carve-outs, broadcast-safe rollup) | #1301 (#1302) | |
| RL-2 retention ledger + `VaultVpfiDebited` + indexer `rewardLoopLedger` | #1303 (#1310) | Dashboard *surface* rebuilt in `apps/app`'s `/analytics` page (§M5; live review pending the end-of-programme deploy) |
| RL-3 claim-horizon sweep (per-entry, grandfathered, split signals) | #1305 (#1317) | **Dark** until the horizon knob is set; mirror routing gap = #1331 |
| RL-4 allocation register (claims-first structural, forward reserve, dormant `[keeper 0, reserve 10000]`) | #1306 (#1344) | Base-only by design |
| RL-6 legal evidence pack + copy-rules release gate | #1304 (#1308) | |
| Read views (`getRecycleBucket`, `getRecycledCreditedByDay`, `getRecycleConfig`, `getRecycleRegisterState`) + EIP-170 lens refactor | #1344 / #1333 | |

**Verified NOT done (as of 2026-07-18 — see §1a for the current state):**
notification-fee custody re-route + flat tariff — #1346; the Layer-2
tariff charger — #1347; the #1294 D1/HoldOnly/settlement-sweep stack;
all Phase B′ mesh fields; Phase C′; the arming ceremonies.

## 1a. Status refresh — verified against `main` 2026-07-27 (through #1435)

The 2026-07-18 baseline above is retained for the record; this section is
the current state. Everything below merged **dark/dormant** — the M7
ceremonies remain the only activation path — **with TWO exceptions
that are LIVE now**:

1. **The M1 notification tariff.** `LibNotificationFee.bill` has no M7
   gate: on any deployment where notification billing runs, the flat
   tariff already moves into Diamond custody and credits the bucket
   (`credit(NotificationFee, …)`) — operators account for those
   credits now, not after the ceremonies.
2. **The #1352 fee changes.** The 0.2% LIF / 2% yield-fee freeze is a
   **compiled constant** (`LOAN_INITIATION_FEE_BPS = 20`) charged at
   accept, and the borrower HoldOnly direct lending-asset fee
   reduction likewise runs at origination — neither waits for
   `feeEntitlementEnabled` or a ceremony. Current borrower charges and
   treasury fee behaviour already reflect them. "Dark" properly covers
   the Full channel, the loan-side reward cap, and their gated
   settlement behaviour.

**Now DONE (all Codex-reviewed, all `Closes` their cards):**

| Milestone | Landed via | Notes |
| --- | --- | --- |
| **M1 complete** (#1346) | #1358 | Flat native tariff + numeraire-rotation removal + Diamond-custody re-route + `credit(NotificationFee, …)` + the #973 restamp tail |
| **M2 — all landed slices** (**#1949 BUILT 2026-10-04** on the stacked branch — the milestone's last open slice — #1947 CLOSED 2026-08-26, verified against the API 2026-09-01) | #1350→#1359 (specs) · #1352→#1363 (HoldOnly + 20/200 freeze + grandfather resolver) · #1347→#1366 (Full tariff, dark) · #1353→#1371 (loan-side cap, dark) · #1354→#1381 (settlement sweep, dark — reopened as #1947 and CLOSED 2026-08-26: #1381 covered the repayment/early-close paths, and #1947 delivered the rest — the five recovery entry points, including partial liquidation's mis-routed payout, and refinance's stored-lender keying, both re-verified in the tree. The prepay-SALE terminals were listed here once and are REMOVED — the borrower's residual bears that fee, not the lender; Codex #1947 r10) · #1355→#1412 (frontend) · #1356→#1411 (deploy asserts + facet-key drift gate) · **#1351 CLOSED** via the slice series #1397/#1399/#1407–#1410 (D1 ShareOfPool claim SM: storage+knob+stamp, `processUserSideDay`, pricing core, chunked claim, preview-parity) with its remit-side prerequisite delivered by B2-d2 | Settlement-sweep long tail closed by follow-up cards #1383 (PR-B2/B3 repay/preclose/swap families), #1384 (extension repricing), #1391 (offset close-out), #1392 (sold-position discount continuity). **ONE condition remains.** It was two until #1947 closed on 2026-08-26; the second is struck through below rather than deleted, because this row is read as an activation checklist and a silently-vanishing condition is indistinguishable from one that was never there. (i) The deferred origination-auth slice — **#1949**, NOT #1369. #1369 CLOSED on 2026-07-30 having delivered the matched-fill half (`OfferMatchFacet:955` carries the lender offer id; `FeeEntitlementFacet.chargeFullTariff` consumes it). The half that did NOT land is signed-offer maker Full authorization, still stated as open at `OfferCreateFacet:1780-1785`, which pointed at the closed card and so had no tracker of its own until #1949 — naming #1369 here would have let M2 close over an untracked slice the moment #1947 landed. (ii) ~~The **REOPENED settlement sweep, #1947**~~ — **DISCHARGED, closed 2026-08-26.** For the record, what it covered: the five recovery entry points (partial ALSO mis-routing the payout itself, no claim record) and refinance's stored-lender keying — all delivered (the prepay-SALE terminals were listed here and are REMOVED — the borrower's residual bears that fee, not the lender; Codex #1947 r10). The M2 milestone must NOT be checked off on the umbrella tracker until **#1949** lands — that is the ONLY remaining condition, #1947 having closed on 2026-08-26. This sentence said "both" through three revisions of the row, outliving the condition it referred to. Two successive revisions of this row got the condition wrong: one named only #1369 (which would have closed M2 over a live fund-loss path), and its correction still named #1369 after that card had closed (which would have closed M2 over the untracked signed-offer slice). Only the listed slices are done |
| **M3 B1 + B2-a…d2** (#1222, in progress) | B1 #1413 · B2-a #1414 (two-pass per-chain funding) · B2-b #1417 (per-destination BROADCAST_V2 — the D1+mesh **union** landed as one 15-word kind-5 evolution, per the wire rule) · B2-c #1422 (Base-side commitment-gate plumbing) · B2-d1 #1425 (per-entry mirror→Base commitment report, kind-6) · B2-d2 #1426 (delivered-backing remit ledger `(remitter, remitId)` + kind-7 ack + Σcommitments remit gate/clamp + operator valves + zeroed-chain manual-budget path) | Keeper passes shipped with d1/d2; **operator prerequisite: D1 migrations `0043_keeper_commitment_scan.sql` + `0044_keeper_remit_ack.sql` before arming** |

**Implementation supersessions of this plan's §M3 text (recorded; the
merged PRs' design records are authoritative):**

1. **B1 consistency clamp** landed as the **AGGREGATE form** — the
   baseline advances only by accepted credit, order-independent,
   `Σattributed ≤ reported` — superseding this plan's
   per-chain-monotonic-cursor / lower-day-snapshot options (Codex r2 on
   #1413 showed the per-report-delta clamp corrupts quiet-day late
   closes).
2. **Gate retiming (§2b of the B2-d design record) — RATIFIED (owner,
   2026-07-27):** finalize-readiness does NOT wait for commitment
   reports (causally circular — the report prices from finalize's own
   outputs); the "never from a partial set / delays never zeroes" rule
   binds at the **remit gate** instead — tokens never leave Base for a
   mirror until that mirror's report is complete — and
   `remitIneligible` marks a silent chain ZEROED out of that day's
   shipment until operator reconciliation. Load-bearing in #1425 +
   #1426. This supersedes this plan's earlier "chunk completeness wired
   into day-finalization readiness" rule (the §M3 text carries the
   in-place supersession note).

**Still REMAINING for complete VPFI recycling:**

| Item | Where |
| --- | --- |
| ~~**M3 B2-d3**~~ **— DONE, merged `bf2b97cc` (#1430).** Mirror commitment-on-arrival (**not** the "consume-on-arrival" this row said while parked — arrival RESERVES the instructed amount into the mirror's `outstandingCommitRecycled`; the bucket is debited later, pro-rata, at claim/remit, per this plan's own "broadcast *commits*" rule. Debiting at arrival would charge the same tokens twice, because claims already debit as they pay — see `LibVpfiRecycle.reserveMirrorCommit`) + two-sided netting + per-chain books (`chainConsumedRecycled` / `chainOutstandingRecycledCommit` become real; `_stampOne` local-vs-top-up split; remittance netting) — makes the per-chain §7 invariants bind | #1222 |
| ~~**M3 B2-d4**~~ **✅ DONE (#1434 P1-b, `83483149e`)** — lift the mirror `_dayPoolHalves` pricing halt (mirror claims WERE halted on armed days until this landed — per the B2-d design record `Vpfi1222B2dDeliveredBackingDesign.md`; `LibInteractionRewards` gated on it. Since #1434 P1-b a mirror prices armed days from its own stamped funding; `_dayPoolHalves` halts only on `!stamped`, while a stamped-but-zeroed day defers separately through `_p2DayDeltas`). **ATTEMPTED 2026-07-27 (PR #1433) and WITHDRAWN; then DELIVERED by #1434 P1-b (`83483149e`) — the halt is GONE.** d5 discharged the precondition this row assumed, and review then found the halt ALSO guarded (a) the FRESH side, which HAD no delivered-funding bound on a mirror and truncated terminally rather than deferring — since fixed by the delivered-fresh bound, whose shortfall DEFERS — and (b) deliberately-zeroed (`remitIneligible`) days, which would have advanced the cursor and retired their entries for zero — and which the manual-compensation path could not reprice, since nothing wrote the mirror's funding stamp — the limitation of the WITHDRAWN attempt. P2-w3's separate zeroed-day pricing ladder makes a compensated day priceable without rewriting that ordinary stamp, which is what discharged it — P1-b supplied the delivered-fresh bound and then lifted the halt. **Both prerequisites, and the retry of this slice, were tracked on #1434, which is CLOSED — nothing on this row is outstanding** (design record §2g). **#1434 ALSO owns R4's mirror→Base FRESH-RETURN — the reverse transport and the stranded-recovery reservation** (§M7's P2 block names it as one of P2's wire paths; §2h ratifies it as a dedicated fresh-return, and it is what §3.6a calls Mode B). This row omitted it until #1578 r3/r6, which let a reader scope #1434 without a return path at all — and I compounded that by cutting a duplicate card on the omission rather than fixing the row. **Its arrival reservation and claim-exclusion slice had to land BEFORE this halt lifted** (§4 `MODEBRES --> SETTLE`), or a post-lapse compensation would have been ordinary fresh backing a claim could spend — it did, and **#1434 is CLOSED (2026-08-20)**, so nothing on this row remains outstanding | #1222 → **#1434 (closed)** |
| ~~**M3 B2-d5**~~ **— DONE, merged `64964e91` (#1432).** The `Ā`-excluded remitted-recycled custody-credit class (`RecycleSource.RemittedCustodyRelocation`) + the #1331 reclassification. The exclusion covers the REPORTED CUMULATIVE as well as the `Ā` day-bucket (the derived floor `bucket + paidOut` would otherwise re-admit it), and the remit payload carries a leading keccak version sentinel (`RemitWire.REMIT_WIRE_TAG_D5`) so an un-upgraded receiver REJECTS rather than silently truncates | #1222 |
| **M2 #1369 — delivered in two halves; the #1949 remainder BUILT 2026-10-04** (the signed artifact carries the maker's Full opt-in; applied at materialization; slices pro-rata). Deferred Full-auth origination paths. **Landed:** matched fills honoring the lender offer's `creatorFull` (`OfferMatchFacet:955` → `FeeEntitlementFacet.chargeFullTariff`); #1369 closed 2026-07-30 on that half. **Open (#1949):** signed-offer maker Full authorization — `OfferCreateFacet:1780-1785` still records that a signed-offer maker cannot express it and always resolves non-Full (safe, but unreachable), plus the frontend maker surface — without it, those makers cannot enter the Full absorption channel even after enablement | #1369 (closed) → **#1949** |
| ~~**M3 B3**~~ **— DONE, merged `4961e9db` (#1435).** Source-scoped netted remittance completion. d3 had shipped the SEND half (shortfall-only remittance); B3 closed the BOOK half — mirrors now report two commitment-retirement cumulatives (total retired, and the release-only subset) on the day-close, so `chainOutstandingRecycledCommit[c]` finally RETIRES (`== instructed − retired`, exact with broadcasts in flight) and a commitment released un-spent restores that chain's availability instead of being lost forever. Both figures are clamped on ingest against Base's own instruction ledger — a mirror is trusted for timing, never magnitude — which forces `avail ≤ reported` and keeps d5's exclusion intact. Report payload 6→8 words (length is a sound discriminator here: flat `uint256` tuple, no dynamic member, so no version sentinel is needed unlike d5's remit payload). Design record `Vpfi1222B3SourceScopedNettingDesign.md` | #1222 |
| **M3 B4** — 3-chain mesh e2e + invariants + watcher per-chain bucket checks + TokenomicsTechSpec §4a. **B4-a DONE, merged `393852d9` (#1437)** (per-chain §7 commitment invariants). **B4-b DONE, merged `48ab772e` (#1439)** (three real diamonds over a queueing `MeshBusMessenger`; surfaced the **#1434-before-`D*` second arming gate** now recorded in §M7 and in the §4 graph's `ARMGATE` node). **B4-c DONE, merged `e77fe3de` (#1443).** `ops/mesh-watcher`, a standalone Cloudflare Worker reading every reward chain's recycled ledger. B4-c SHIPPED with eight CRITICAL checks as real alerts (commit identity, the clamp chain, the §7 #6 consumed cap, attribution ceiling, availability formula, Base self-inertness, Base-never-ahead-of-chain, bucket coverage — the last then CRITICAL on mirrors only, since `releaseRemitReservation` makes a canonical shortfall the intended recovery state; #1448 below supersedes that scoping and takes the total to ELEVEN CRITICAL checks — adding `bucket-composition` (both directions), `reported-derivation` and `role-consistency`); stuck-settlement, report-lag and coverage gaps ship **ADVISORY** and are delivered silently. Nine Codex rounds / ~54 findings drove a source-level restructure: error text is classified rather than forwarded, storage returns failures rather than throwing, and the windowed-signal rules, alert identity, health definition and snapshot freshness each live in one enforced place. 146 tests, 65 mutations at B4-c; 180 tests and a further nine mutation checks after the #1448 follow-up. Code-complete and **undeployed** — D1 creation, secrets and the first deploy are documented operator steps in its README. **B4-c follow-ups #1444 + #1446 DONE, merged via #1448** — the contracts now publish the raw stored counters behind the recycled books (`getRecycleCompositionPosition`) plus the released-remit stranded cumulative, which closed both gaps without the event-stream scanning #1446 had assumed it needed. Bucket coverage became a single strict rule on every chain (the canonical advisory exception is gone, not documented — governor §7 #2 amended to its universal form), and two new CRITICAL checks landed: `bucket-composition` (a counter cannot claim more credit than the bucket received — catches a custody relocation also advancing absorption) and `reported-derivation` (the published cumulative is re-derived off-chain and disagreed with). Neither subsumes the other and the tests assert that. **#1445** (endpoint chain-identity) is CLOSED — every tick verifies `eth_chainId` per target against the id its secret is named for, so a mis-set endpoint can no longer be adopted silently and report a clean tick against the wrong chain. The watcher's remaining untested seam is the `mesh.ts` wiring around that check, recorded as a coverage boundary in its README rather than as a limitation. **B4-d DONE.** TokenomicsTechSpec §4a swept — the funding bullets described the pre-mesh shape (canonical chain funds every slice on demand) long after two-pass self-funding, the commitment-report gate and the zeroed-chain manual path shipped, and §4a's testing requirements now record what a mesh test must establish that a single-deployment test cannot. §7 #2's fresh half driven to its boundary: the invariant is an upper bound the campaign cannot approach (fresh reservations size from the fixed schedule, ~20,164 VPFI on an early day, over **52** finalizable slots — days 0-39 from the general actions plus the 12 even days 40-62 that `instructThenRetire` reserves — so 51 with a non-zero schedule and ~1.03M reachable against 69M: a factor of ~67, **under two orders of magnitude**. Counted twice: the first version of this row said "seven orders", the second "fewer than 40 slots, under ~1M"; both were wrong and the conclusion was unchanged by either), so FIVE deterministic tests place the ledger AT the cap: fresh clamps to exactly the remaining headroom rather than to the day's schedule; at the cap exactly fresh goes to zero while recycled keeps funding (§7 #1's "bounds fresh drawdown only"); value already REMITTED reserves identically — the one term no fixture could otherwise reach, since it needs a mirror sent almost the whole allocation; and TWO combination fixtures, because every single-term fixture is satisfied by a formula that takes the LARGEST reservation instead of summing them (remitted+outstanding together, then all three terms with paid-out non-zero as well). Mutation evidence is recorded as a table in `MeshLedger.invariant.t.sol` beside the fixtures themselves, NOT restated here — three successive reviews caught a stale "and only that fixture" claim in this row and in the release note, each time because a fixture had been added and nothing tied the prose to the fixture set. Exclusivity was the wrong property, and so was the order criterion that briefly replaced it — the measured sets are NOT nested, so "fails while the others pass" establishes nothing either. What earns a fixture its place is pinning a distinct behaviour at the boundary. Both sides also assert the RESERVATION, not just the day's published stamp — publishing the clamped figure while reserving the unclamped one breaks the cap with every stamp assertion green, and the same publish-versus-reserve gap exists on the recycled side (a stamped recycled budget with no reservation behind it lets a later day re-offer the same availability). **Open out of B4, and NOT closed by it: #1460** — a fresh-only claim can spend recycle-bucket backing (mechanism in §M7 step 0). It is a claim-path defect rather than a mesh one, so no B4 slice closes it. **It is BOTH already reachable on an unarmed deployment AND still a hard arming gate** — not alternatives, though r17 wrongly replaced the second with the first before r19/r20 restored both. THREE conditions are needed, not two: `recycleBucket` non-zero (notification-fee absorption, ungated), a scheduled-only claim (the only kind an unarmed deployment serves), **and** the scheduled side short — `balanceOf − recycleBucket < scheduledPayout`. With ample unearmarked funding the first two hold and nothing is corrupted, so they are not sufficient alone; nothing measured the third until #1487 (M5) published the unearmarked backing figure, which makes it readable but does NOT close the defect. Arming does not make it reachable, it makes it VISIBLE, because recycled claims then fail over a shortfall an earlier scheduled claim caused — which is also why `BACKING --> ARM` stays an unconditional hard edge (§4). The edge governs SEQUENCING; reachability governs URGENCY. Full statement in §M7 step 0. An operator reading this row as "B4 done" must not conclude either that the arming path is clear or that this one can wait for the ceremony. Also open: #1452 (the one exclusion variant no bound catches), #1461 (the coverage allowance is GROSS — a released-then-late-delivered remittance still counts as stranded backing, so both post-conditions can pass over a genuinely short bucket; detection-only). **#1331's B4 coverage recorded as discharged** except the mirror half — and that exception NO LONGER HOLDS. It rested on the mirror consumption path being unreachable; #1434 P1-b lifted the halt, so claim, forfeit and expiry pricing on a mirror are live and uncovered. The existing suites simulate that side (`consumeRecycleRaw` and friends) rather than driving it, so nothing currently proves the live path. **Tracked as #1878** — the coverage is owed now, not deferrable. Scope is the CONSUMPTION side only (claim / forfeit / expiry pricing → retirement / release); a mirror's bucket is credited today via `onRewardBudgetReceived` | #1222 |
| **M4 C1–C4 — CODE DONE** (re-verified against the code 2026-10-12) — C1 merged `cc3a973fe` (#1579; surplus knob, read-only, mirror-scoped, dark by default); C2 batched repatriation **Mode A** (#1568, `RepatriationFacet`), C3 local keeper-budget credit (#1569) and #1577's availability/invariant terms are all on `main`; C4's §9 now reads as one story — §9a (the flag), §9b (Mode A) and the keeper earmark — with #2047's per-day attribution cap landing in the #1956 programme's second PR. What remains is OPERATOR: arming Mode A's transport and the keeper allocation. (This row listed C2, C3 and #1577 as remaining after they had merged.) **Mode B is NOT here**: it is #1434's R4 fresh-return | #1222 tail |
| **M5 — REBUILT in `apps/app`'s `/analytics` page after its PUBLIC SURFACE HALF REGRESSED in #1854; DONE once that rebuild passes its live review at the end-of-programme deploy.** Dashboard views (`selfFundingRatio`, `platformRetained`, runway, `netEmission = freshDrawdown`) + public surface. **All four were verified present in BOTH `apps/indexer/src` and `apps/defi/src`, and rendered** — but `apps/defi` was DELETED in #1854 and the rendering half was not ported: the four metrics then existed only in `apps/indexer/src/recycleRoutes.ts`, with no consumer in `apps/app` or `apps/www`. The indexer half stood; the surface has now been rebuilt in `apps/app`, and M5 is done again once that rebuild passes its live review. The last of them, `platformRetained`, shipped in #1532 (`e907e9b0d`, closes #1525). Checked against this row's own list rather than against the PRs, because the FIRST time this row was marked done it was wrong: `platformRetained` had been deferred out of #1524 and the milestone was closed over the gap, since every shipped PR was green and nothing compared them to the definition. The implementation PRs (#1531 is NOT among them — it changed this row and shipped no deliverable): #1487 + #1496 (contract slices — the `GovernorDayPoolStamped` EVENT widened by TWO fields; event arguments are not struct members and shift no storage slot), #1507 (indexer consumer), **#1508** (day-0 — where `recycledCreditedPreLaunch` was appended at the STORAGE struct TAIL, `45dd7880a`), #1513 (schema + read surface; operator capture PASS split to **#1523**), #1524 (the public surface, `c2ff56a16`), #1532 (the retained reserve beside its CAPTURED backing). **The reserve is obtained by a SCHEDULED capture, not a per-request chain read** — that recut removed a whole class of defect (deadline coupling, request amplification, cross-isolate coordination) and is why the surface publishes the moment each reading describes. **Migration 0048 gates the backing block, and the deploy scripts run `wrangler deploy` BEFORE `d1 migrations apply` (`deploy-chain.sh` 8b.1/8b.2, `deploy-testnet.sh` [a]/[b]).** Between those two steps the table does not exist: the capture's insert throws and is caught per-chain, and `readBacking` returns `read-failed`, so the block is WITHHELD rather than wrong — the correct state, and self-healing once the migration lands. If step [b] fails, that withholding persists until an operator applies it. **Do not read a missing backing block as "the migration" in general, though** — the block is also withheld before the first scheduled capture (`not-captured-yet`), after a deployment change (`snapshot-other-deployment`), when the schedule falls behind (`snapshot-stale`), and when the chain stops advancing (`chain-behind`). The response names which, and that name is the diagnostic; the migration is only the answer inside the deploy-to-migrate window. Ratified into TokenomicsTechSpec: publishable ≠ displayable; a caveat only where its condition holds, judged AT DISPLAYED PRECISION; a positive amount never renders as zero and a published share rounds so it cannot overstate; a surface that distrusts an input refuses ITS OWN figures and no more; and a reading at a stated moment, withheld when the schedule stalls OR the chain stops advancing — two faults one clock cannot tell apart. Open M5-adjacent follow-ups, none blocking: #1523 (versioned captures + promote; carries the unfixed post-apply-backup gap), #1515, #1510 | #1218 |
| **M6** — perks (#1204 — all decisions SETTLED 2026-09-07; what remains is per-perk EFFECT work plus arming each price, never a decision) + bonds (#1219 — all FOUR owner decisions RATIFIED 2026-09-07: fork **C**, capacity terms as proposed, unbond option (i), and C's fee as a SHAPE with a code-enforced positive floor. The mechanism is buildable and ships DARK; the only remaining gate was the fee-shape legal glance, which gates ARMING the fee, not building it (**discharged 2026-10-18** by the owner's recorded approval of the fee shape, PR #2556; setting the rate is now an M7 activation step)). **HARD DEPENDENCY: #1566 ships BEFORE any #1219 deposit surface activates** — without the delivered-bound custody isolation, a deposited bond is shared-balance value an already-live reward claim can spend (refundable operator principal paid out as rewards); this is an implementation-and-activation edge on #1219 itself, NOT covered by the M7 governor-arming gate | #1204 / #1219 |
| **M7** — ceremonies, now including the NEW operator steps the mesh added. **Chain-side ORDER is load-bearing (r4):** **(1) enable `feeEntitlementEnabled` FIRST — but only after proving PR-5c (loan-side reward cap) and PR-6 (settlement sweep honouring the lender Full stamp) are LIVE on that Diamond. PR-6 IS discharged (#1947 closed 2026-08-26) — but NO deploy assertion bears on whether THIS Diamond runs the fixed bytecode, which is the part that still needs a manual readback; the only assertion touching this flag pins it OFF on a fresh deploy and observes no settlement path at all, so this whole precondition is a MANUAL readback — of the DEPLOYED bytecode, which is a question about this Diamond and not about a card. TWO families were open and #1947 closed BOTH on 2026-08-26; what follows records what they were, in the past tense, because the readback still has to confirm the fix is on the chain. The FIVE RECOVERY entry points (default, liquidation, DISCOUNTED liquidation, split, partial) used to ignore the stamp — an earlier revision named a sixth, the periodic-interest auto-liquidation leg, which in fact deducts a handling fee on swap PROCEEDS and charges no lender yield fee at all; The collateral prepay-SALE terminals were listed here in an earlier revision and are REMOVED: their treasury leg is an ADDITIVE consideration item paid out of the sale price, with the lender receiving principal + interest GROSS and the BORROWER's residual bearing the fee — so there is no lender discount to deliver, and applying the bump there would subsidise the borrower (Codex #1947 r10). ~~and refinance resolves the stamp against the STORED lender~~ — **BOTH DISCHARGED, verified against the tree 2026-09-01.** The recovery entries resolve through `LibLenderYieldFeeHost.resolve(loanId, ownerOf(loan.lenderTokenId), …)`, and `RefinanceFacet:447` resolves `settlingLender = ownerOf(oldLoan.lenderTokenId)` before charging (Codex #1953 r1 P2). The maintainer warning that stood here — that clearing only the recovery set still leaves refinance debiting the wrong party — no longer describes the code, and is struck rather than deleted because this row is an operator ceremony checklist. ~~**Partial liquidation additionally loses the PAYMENT**~~ — **FIXED (#1954, closed 2026-08-27; re-verified in the tree 2026-09-01).** It no longer pays `loan.lender`: the proceeds go through the #998 S10 Class B host, which resolves `ownerOf` itself, pays a clean holder directly and FREEZES fail-closed for a registry-flagged one. `RiskFacet` now records outright that "paying the stale `loan.lender` instead was the original bug". It still writes no claim record, which is why the host must pay the holder rather than the stored lender — that part of the original analysis stands and is the reason the fix took the shape it did. Discharge requires that payout keyed on or parked for `ownerOf(lenderTokenId)` too. Frozen §F2 is "at every lender-yield settlement", so this WAS a live divergence and a hard precondition — #1383/#1947, both now DISCHARGED (#1947 closed 2026-08-26, re-verified in the tree). What survives is not the card but the readback: confirm the fixed bytecode is on THIS Diamond, since a closed card is evidence about the repository and never about a deployment**, which the setter does not enforce: without the cap a Full loan takes the uncapped reward path, without the sweep a user pays `C*` for a discount settlement ignores, and a partial or stacked upgrade can have M1b live and still be missing either — while it is off, `_fullTariffShouldRun` skips plain canonical originations, so any loan accepted after an unstamped-scan but before enablement re-joins the unstamped class and the readback goes stale; enabling first means every subsequent origination stamps itself and the scan result cannot be invalidated by new loans (this reorders the §M7.4 joint gate — arming becomes the LAST step, see the in-place note there; the alternative is atomically batching enablement + scan + arming with canonical originations paused across the batch). **(2) Zero unstamped reward-eligible canonical loans.** On armed days the legacy #1008 cap retires and the loan-side cap deliberately skips an UNSTAMPED loan (`feeEntitlementByLoanId[loanId].openDays == 0` — the rev-15 unstamped-earns-normally rule), so any reward-eligible canonical loan still open and unstamped at `D*` would earn **uncapped**. Enumerate open reward-eligible canonical loans with `openDays == 0` and resolve each, reading back **zero unresolved** before arming. **There is NO backfill surface**: `_stampEntitlement` runs only at origination and no admin/migration path can stamp an existing loan — the supported resolutions are the enable-first ordering (prevents new members of the class) and **wait-for-close** (or voluntary close/re-open) for existing ones; a true backfill needs a not-yet-filed migration card with snapshot inputs + verification. (Pre-live: enabling + arming at mainnet genesis makes the set empty by construction — but the readback is still the gate, and any testnet-rehearsal or post-launch `D*` DOES have such loans.) **(3) Arm — after confirming every target mirror is still UNARMED (both ingress paths install the incoming `armedFromDay` only while the local value is ZERO, so a mirror holding a stale non-zero value from a rehearsal silently keeps its old `D*` with no revert and no warning), and — ON THE ACTIVE-MIRROR BRANCH ONLY, since nothing propagates on the dark branch and the per-chain readbacks below do not apply there — after reading back that M2 PR-2's D1 share-of-pool cap is LIVE on EVERY Diamond the arm reaches (Base AND every mirror — a partial mirror switches to ShareOfPool uncapped when it installs `D*`) (the setter checks authorization, canonical role, one-shot state and the future day, and nothing else, so a stacked Diamond carrying PR-3c without PR-2 switches to ShareOfPool at `D*` with no `(user, side, day)` cap), and after asserting the #1566 fix is DEPLOYED rather than merely closed — and, on the ACTIVE-MIRROR branch, after establishing the PER-DAY FUNDING PROPERTY itself, since §M7's propagation step forbids propagating while any reachable mirror lacks it and a mirror learns `D*` only through propagation: arming on deployment alone can leave the operator armed with `D*` immutable and the only route to completing the cutover closed — with a propagation buffer, and only after confirming every chain's clock is ACTIVE (`currentDayOrZero()` returns a `(day, active)` pair and day ZERO with `active == true` is the first valid reward day — requiring a non-zero DAY would block genesis activation, which the setter accepts) and SHARES a reward-day clock (`interactionLaunchTimestamp` and current day read back per chain — mirror ingress stores `armedFromDay` without repeating the future-day check, so differing clocks make one numeric `D*` several different instants) and after reading BOTH the outbound and inbound rate-limiter states per lane including present `tokens`, not just configured capacity:** `setGovernorCommitArmedFromDay(D*)` **IS the D\* cutover** — one canonical-only, one-shot, future-day-only Base call; NO per-chain `D*` administration (a mirror-chain or duplicate call reverts). The setter only writes Base storage + emits `GovernorCommitArmed` — it does NOT itself send anything: a mirror learns `D*` when a finalized day's kind-5 broadcast lands after arming — applied or not (**this changed with #1944**: a replay of an already-applied day now DOES install `armedFromDay` when the mirror has none — the old behaviour left a mirror permanently unarmable once a third party had applied its days first. A replay still never RE-chooses a set `D*`, and a retired-era legacy wire still cannot arm). Because the call is **irreversible the moment it lands** while `D*` may legally be `today+1`, choose `D*` with a **multi-day buffer measured from when the call EXECUTES, not from when it is scheduled** — post-handover this is an `ADMIN_ROLE` action through the Timelock (schedule, wait the delay, execute), and the contract evaluates `dayId <= today` **at execution**, so a `D*` counted from the scheduling moment either reverts on execution because the day has arrived or lands with most of its buffer already spent; put it several broadcast cycles beyond the EXPECTED EXECUTION time, require the per-mirror **readback of `governorCommitArmedFromDay`** to succeed on every mirror **well before `D*`**, and have the contingency written down for a mirror that misses the deadline (its claims stay halted until CCIP delivery recovery / manual re-execution — governance cannot postpone `D*`). **ORDERING CORRECTION (see the GovernanceRunbook's M7 section, which is the operative sequence): every keeper-side item below belongs BEFORE step (3), not after it. SCOPE: the post-arm propagation cycle (remit → receipt → broadcast → per-mirror readback) applies on the M3 / active-mirror branch ONLY — on the dark branch arming Base IS the cutover and there is nothing to propagate to; likewise the commitment-report and recycled-ledger items are M3 surfaces and apply on the M3 / active-mirror branch only — on the permitted Base-only / dark-mirror branch they need not exist, and requiring them there makes the ceremony unreachable.** Arming is one-shot and its day cannot be moved, so a prerequisite that fails afterwards leaves the affected mirrors halted with no recovery but repairing the setup. The numbering here reflects how this row grew, not a safe order. **Also missing from this row and required: after arming, an operator must FINALIZE a day **STRICTLY BEFORE `D*` AND FULLY ELAPSED** (it need NOT be unapplied since #1944 — a replay installs `D*` on an unarmed mirror) (`day < currentRewardDay` as well as `day < D*` — `forceFinalizeDay` has no reward-clock check, so "before `D*`" alone admits today or a future day and would freeze a partial denominator before the day's activity is complete), REMIT it to every destination and WAIT FOR EACH MIRROR TO CONFIRM RECEIPT (except a destination whose slice is zero — that close returns without a CCIP send and emits no receipt — and NOT excusing a destination EXCLUDED from the day: `NothingToRemit` means the day carries no budget for it, NOT that opening its gate is safe — before `D*` a mirror prices from its own LOCAL pool, so an excluded mirror holding local entries pays against a day it was never funded for (superseded on the refreshed reward facets, #1944: a mirror now prices every stamped day from Base's stamp, armed or not, so an excluded day prices to zero there; a mirror on older facets still behaves as described). **REQUIRE a day for which every destination has a NON-ZERO remittable slice** (inclusion alone is not enough — a zero-valued report leaves the destination included and its budget zero, which reverts the remit exactly as exclusion does), rather than preferring one), and only then call the payable `broadcastGlobal` / `broadcastGlobalTo` to propagate `D*`. **Both are PERMISSIONLESS with respect to the caller** — `onlyCanonical` checks `isCanonicalRewardChain`, a property of the CHAIN — so the remit-then-broadcast order is a convention the operator keeps and cannot enforce: between finalization and the last `RewardBudgetReceived`, anyone paying the CCIP fee can open every mirror's claim gate against a budget that has not landed. **#1944 consequence 1 (2026-10): on a mirror whose day delivery gate is ARMED this no longer opens claims against an unlanded budget — claims for that day defer by name until its delivery is proven, so there the remit/broadcast order is a liveness preference; the window, and the paused-mesh containment below, still govern every mirror whose gate is dark (arming waits on a keeper proof step that does not exist yet). See the GovernanceRunbook's "day delivery gate" section.** **This window cannot be closed by ORDERING** — `broadcastGlobal`'s only day-state prerequisite is `dailyGlobalFinalized`, so moving the remit ahead of the arm changes nothing; and a broadcast applied on a mirror BEFORE Base arms NO LONGER spends that day (#1944): `_applyBroadcastV2Core`'s replay branch now installs `armedFromDay` when the mirror has none, so rebroadcasting that day after arming DOES install it. This clause said the opposite until 2026-09-01, and reading it still gives an operator an unnecessarily narrow set of usable propagation days and can misclassify a still-armable mirror. What a replay never does is RE-choose a `D*` already set, or install one from a retired era's legacy wire. `_assembleDayV2` stamps the CURRENT `governorCommitArmedFromDay` into every newly assembled payload, so any eligible day installs the same `D*` — and since #1944 that includes an ALREADY-APPLIED one, whose replay installs it on a mirror that has none. Permanent failure needs a rotated-away era or a lane that is gone, not the loss of a day. **While ANY REACHABLE mirror lacks the PER-DAY FUNDING PROPERTY — a claim against a day whose budget has not arrived cannot consume value belonging to anything else — run no propagation procedure at all, keep the reward messenger paused FOR THE WHOLE MESH, and reconcile every outstanding broadcast message — each must end either NOT delivered and provably not re-executable, or DELIVERED AND ITS DAY FUNDED / that destination secured (a successful delivery is terminal too, and it is the one that opens the claim gate, so "terminal" alone labels the continuing loss as safe).** Sequence the pause AFTER report coverage: `onCrossChainMessage` is itself `whenNotPaused`, so pausing rejects inbound mirror reports and `finalizeDay` then stays below coverage or grace-finalizes without that destination. That ordering is BEST-EFFORT and not a gate for the candidate day — the last report landing makes `finalizeDay` permissionless immediately, and the guardian's pause is a separate transaction, so the two cannot be made atomic here. **"#1566 deployed" is NOT that property**: `Vpfi1566CanonicalDeliveredBoundDesign.md` leaves options B-E open and only some deliver it — Option C earmarks the USER-OWNED custody classes, protecting borrower collateral while an early claim can still consume another day's reward funding, payroll custody, set-aside or minted supply. Confirm what the DEPLOYED fix enforces — REACHABLE = a live outbound lane AND (current `getBroadcastDestinations()` membership OR current `getExpectedSourceChainIds()` membership — PROSPECTIVE, since `_finalizeAndWrite` sets `chainDailyIncluded` for every participating chain so the next accepted report grants standing — OR historical day standing on a day that can pass the V3 lapse-clock gate — **and "already applied" is NO LONGER a safety property** (#1944, 2026-09-01): the replay branch and the V3 clock-backfill branch both install `D*` on a mirror that has none, so a permissionless `broadcastGlobalTo` of an APPLIED day can arm it. A removed mirror is excluded only if it is absent from the expected-source list AND **every gate-opening path is exhausted** — era rotated away AND lane gone, so no wire reaches it at all. Neither "already armed" nor "all standing days applied" excludes it: one-shot `D*` stops a second ARMING, not `broadcastGlobalTo`, and a fresh apply of an unapplied day opens that day's claim gate whatever `armedFromDay` holds. Both of those were offered as sufficient in earlier revisions of this row and are not. The exposure is a claim gate opening on a mirror that does not enforce the per-day funding property; arming is one route to it, not the thing itself. The oldest wording — that a mirror whose qualifying days are all applied has spent its finite history — would permit unpausing with that mirror still targetable, and must not block the mesh (`_applyBroadcastV2Core` takes the replay branch before touching any gate) — `broadcastGlobalTo` checks `dayLapseClock[dayId].finalizedAt` FIRST and reverts `DayHasNoLapseClock`, so pre-upgrade-only standing on a REMOVED mirror cannot be targeted at all and must not block the mesh) — both disjuncts, because `broadcastGlobalTo` asserts day standing while `broadcastGlobal` fans out to the CURRENT list with no such assertion, so a dark mirror with no history is reachable by list membership alone. The teardown exemption is keyed to what GOVERNANCE controls: EITHER `chainSelectorOf` or `remoteMessengerOf` cleared (`_resolveDestination` reverts on either alone, and they clear independently — demanding both over-blocks a dead lane) plus absence from BOTH the destination list and the expected-source list — the exemption must negate every disjunct (either cleared mapping makes `_resolveDestination` revert before the router is consulted). `isChainSupported` is the CCIP router's state and must NOT be required — governance cannot clear it, and requiring it would hold the mesh paused over a lane we have fully decommissioned — it cannot be scoped per-mirror: the sender's pause is GLOBAL, and `broadcastGlobalTo` does not consult `getBroadcastDestinations()` (it takes `destChainId`, asserts day standing, and sends), so removing an unfixed mirror from the destination list does not protect it. Everything that follows about pausing applies ONLY to a mirror that ENFORCES THE PER-DAY FUNDING PROPERTY — not merely one carrying #1566 — where the residue of an early broadcast is an empty balance rather than a payout from borrower collateral. On such a mirror the pause IS a usable gate: `VaipakamRewardMessenger` is `GuardianPausable` and every broadcast sender is `whenNotPaused`, while remittance and receipt run over the separate `crossChainMessenger` / `RewardRemittanceReceiver` path — so pause, finalize/remit/confirm receipts, unpause, broadcast closes the window **for the CANDIDATE day only** — `broadcastGlobal` accepts any `dailyGlobalFinalized` day, so on unpause an arbitrary caller can broadcast a DIFFERENT unfunded finalized day into the same #1566 path. Reconciling every broadcastable finalized day before unpausing was tried and is REFUTED (see the dead-end list — `finalizeDay` is permissionless, so the inventory can be invalidated after it is taken); the surviving branch is the mesh-wide pause above. Its costs are real (all reward messaging on that messenger pauses; `unpause` is owner-only and therefore a delayed Timelock action post-handover) and — the sharp edge — `DeployTimelock` defaults `TIMELOCK_EXECUTOR` to `address(0)`, i.e. OPEN execution, so a pre-scheduled unpause becomes publicly executable at delay expiry and leaves operator control: **there is ONE safe branch **MESH-WIDE, not per mirror**: while ANY reachable mirror lacks the per-day funding property, keep the reward messenger PAUSED for the whole mesh and propagate NOWHERE until every such mirror enforces it or a day-scoped gate lands (deployment of #1566 alone does not establish it) (#1944). It cannot be narrowed to the unsafe mirror — the sender's pause is global, and unpausing it to serve the others re-enables `broadcastGlobalTo`, which names its destination directly.** Five procedures built on the pause were each refuted and the runbook keeps them as a DEAD-END LIST — remit-before-arm, pause/fund/unpause, reconcile-every-day, contain-the-claim-path (`AdminFacet.pause()` is one global flag, so pausing claims also blocks `onRewardBudgetReceived` and the wait condition is unreachable), and Safe-only executor (restricts WHO unpauses, does not make reconciliation and unpause atomic, and `finalizeDay` is permissionless so new broadcastable days appear after the inventory). Note also that the pause does not reach a broadcast already IN FLIGHT (each outbound message id must end NOT delivered and provably not re-executable, or DELIVERED AND ITS DAY FUNDED / that destination secured — "terminal" alone admits a successful delivery, which is the outcome that opens the gate), that an applied-but-unfunded day is NOT reconciled (its gate is already open and pausing Base does not close it), and that this runbook's own trade-off section wrongly stated the Timelock default as Safe-only — `DeployTimelock` defaults to `address(0)`, open execution. Alongside it: choose an ELIGIBLE day and keep several candidates. It need NOT be unapplied since #1944 — a replay installs `D*` on an unarmed mirror — so the checks that matter are funding, era, standing and lane, and "exhaustion" means a rotated-away era or a lane that is gone rather than a used-up day set. (`broadcastV2Applied` also HAS an external getter now, `getBroadcastV2Applied`, added by #1944; the log scan is the degraded path for a Diamond that predates that refresh.) **⛔ On any mirror that does not run #1566's deployed fix this is a FUND-LOSS exposure rather than a UX one, whatever the state of the #1566 card**: `backingPosition` derives `unearmarked` without subtracting the other owners of the same balance, which its own enumeration says include a live swap-to-repay intent's `custodialCollateral` and liquidation `fallbackSnapshot` custody, so a claimant reaching an early-opened gate can be paid out of borrower collateral — reachable before the ceremony's deploy-before-arm check. Getter + protocol gate tracked as **#1944**. **The pre-`D*` requirement is a deadlock guard, not a preference**: an armed-day remit is refused until that mirror's commitment report completes, the keeper's report returns early while `armedFromDay` is zero, and the mirror learns `D*` only from this broadcast — so an at-or-after-`D*` day makes remit, report, `D*` and broadcast wait on each other, permanently, after the arm. And source order is not delivery order (`allowOutOfOrderExecution: true`), so a sent-but-undelivered remit does not fund a gate the broadcast has opened — remit first because the broadcast opens the mirror's claim gate independently of the keeper's remit cron, so broadcasting an unfunded day opens claims against absent funding — **a FUND-LOSS path while #1566 is undeployed on that mirror** (see the ⛔ note above), reducing to an empty-balance revert only once that PROPERTY holds there — deployment of #1566 alone does not establish it — no deployed daemon does it, so a readback loop with no broadcast behind it waits until the immutable cutover arrives with mirrors still unarmed.** **Keeper side:** apply D1 migrations 0043/0044; grant the keeper EOA `KEEPER_ROLE` **on EVERY chain — every mirror AND canonical Base** (`submitCommitmentBatch` is mirror-only AND role-gated, so the mirrors are the obvious half; **Base is required too and is easy to miss**, because `KEEPER_ENABLED` starts the liquidity-confidence pass, which iterates every configured chain and submits the `KEEPER_ROLE`-gated `ConfigFacet.setKeeperTier` — without the role on Base those revert and loan-init LTV confidence can go stale during a degradation, a failure unrelated to recycling and caused by this ceremony — granting on Base alone, or missing one mirror, leaves that mirror's commitment pass reverting forever, its report never completes, and the remit gate stalls that chain's funding); **fund the keeper EOA on every mirror AND on Base (canonical)** — mirrors need transaction gas for `submitCommitmentBatch` plus the quoted native CCIP fee for `sendCommitmentReport`/`sendRemitAck`, and **Base needs gas + the CCIP `msg.value` fee for every Base→mirror `remitRewardBudget` send** (`runRewardBudgetRemit` submits from the canonical chain — an unfunded Base EOA lets commitment reports complete while every reward-budget send fails and mirror claims stay unfunded); per-chain balance readback **including the canonical chain** is part of the checklist; **verify per-destination lane capacity before enabling the flags** — the keeper excludes any day whose eligible slice exceeds `REWARD_REMIT_LANE_CAP` — its OWN configured value, and the only limit it reads. It does **not** read the on-chain CCIP token-bucket capacity, so a lane cap set above the live bucket yields no exclusion at all: the oversized send is planned, dispatched, and rejected by the rate limiter on-chain. Raise BOTH together (retries cannot fund the day until they are raised, and the 50,000-VPFI default capacity can be below an early high-concentration daily slice), so the **#918 largest-slice preflight is an M7 activation dependency**: read back that each destination's token-bucket capacity AND the keeper lane cap clear the maximum supported single-day slice — EXCEPT a lane whose bucket is validly DISABLED, which is unlimited rather than zero-capacity and must not be read as failing this test; authorize the remit signing EOA; **read back that the deployed keeper can SEE every reward chain** — its chain list is built from whatever RPC secrets and deployment artifacts resolve and **silently skips** a chain missing either, with no error and no warning, so an omitted mirror never submits its armed-day commitment report, Base's remit gate waits on a report that will never arrive, and nothing anywhere reports a fault; compare resolved chain IDs against the **LIVE on-chain topology** — not against a written-down inventory, which can be missing the same chain the keeper is missing — checking CONTAINMENT in one direction only, AND checking the two getters against EACH OTHER (a mirror in expected-source but absent from broadcast-destinations passes both keeper checks and then never receives `D*`, because the broadcast enumerates only the destination list) — every id in `getExpectedSourceChainIds()` and in `getBroadcastDestinations()` must be PRESENT in the keeper's resolved set, with a matching `eth_chainId`. Equality fails on correct configurations twice over: the two getters cover different sets (broadcast destinations exclude canonical), and the Worker binds both mainnet and testnet RPC families so it legitimately resolves chains outside this mesh. A missing chain is the defect; an extra one is NOT automatically harmless, because 3g's Worker-wide flags start fund-moving and reporting passes against every resolved mesh — scope the Worker or check every mesh the flags reach; and compare each artifact's Diamond ADDRESS against the one governance administers, since an obsolete Diamond on the right chain passes every id-based check; and run a WIRING pass reading back what the contracts actually consult — each Diamond's reward-chain ROLE (`isCanonicalRewardChain`, and `baseChainId` non-zero and correct on mirrors), its OWN stored messenger addresses, **Base's own `getRewardReporterConfig().rewardMessenger`** (a different address from Base's cross-chain messenger, and the one `broadcastGlobal` and the reward-report ingress both dispatch through), each mirror's remittance RECEIVER, **the LOCAL channel-handler bindings in both directions** (`channelOf` per handler and `handlerOf` per channel id, for the reward and reward-budget channels — a rotation that skipped `registerChannel` passes every outward-facing check and then reverts `CallerNotHandler` on the first send after the arm), each live pool via the CCIP registry's `getPool` rather than the address you configured, **every live messenger's `destGasLimit`** (unvalidated by its setter, so a zero or stale value survives every other check and then runs each delivery out of gas), **and every mutable pointer read FROM THE CONTRACT THAT HOLDS IT rather than only from the Diamond outward** — the reward messenger's and receiver's own `messenger()` / `diamond()` (the reciprocal of the channel bindings: the maps can name the new handler while the handler still names the replaced adapter or Diamond), the messenger's own `isCanonical()` / `baseChainId()` (a SEPARATE topology from the Diamond's role fields — disagreement gives `ReportOnMirror` or `BroadcastOnCanonical`, or reports sent to the wrong chain), each receiver's `vpfiToken()` (a rotated token leaves channel, registry and pool healthy while every delivery reverts `TokenMismatch`), and each adapter's `getRouter()` — which is a CONSTRUCTOR immutable, not proxy storage, so an implementation upgrade changes it with every storage readback unchanged; the runbook enumerates each contract's settable state as a table rather than a growing bullet list, because a list of remembered pointers is what kept missing one — plus the PRINCIPALS who can rewrite that state after it is read (`owner() == governance` **AND `pendingOwner() == address(0)`** — a completed transfer clears the pending owner, so a non-zero one is an open handover whose holder can `acceptOwnership()` after `D*` and take every setter plus the UUPS authority, a state "owned by the timelock" is also true of; plus `guardian()` and each proxy's implementation: all three are `Ownable2Step` + `GuardianPausable`, so the handover check on the Diamond and token says nothing about a cross-chain contract REPLACED since — and that check had the same `pendingOwner` omission, now fixed there too — applied to all NINE targets `Handover.s.sol` transfers, not just the GuardianPausable ones, with `vpfiTokenPool` established from its `OwnershipTransferRequested`/`Transferred` log because Chainlink's `Ownable2Step` keeps `s_pendingOwner` private and the OZ call reverts on it; plus the CCT ADMINISTRATOR, a separate two-step transfer no Ownable readback touches — skip its accept and the deployer can still `setPool`; its second leg is `acceptAdminRole(token)` on the REGISTRY and is now scheduled in the runbook's step 5 alongside the `acceptOwnership()` calls, which previously left the step-6 gate detecting a state no step could fix — CONDITIONALLY, since `_transferCctAdmin` skips when the signing EOA is not the current administrator, so scheduling it unconditionally reverts and the current administrator must run `transferAdminRole` first. Also the pool's `getRateLimitAdmin()` against the verified `VpfiPoolRateGovernor` (a SECOND principal on that contract: `setChainRateLimiterConfig` authorises it OR the owner, so a stale EOA there rewrites both limiters with none of the governor's bounds), and `isSupportedChain(selector)` BEFORE the disabled-is-unlimited rule (a missing lane and a validly disabled one return the same zero-initialised bucket, and `_onlyOnRamp` reverts `ChainNotAllowed` on a check the buckets know nothing about). The runbook's pool preflight goes further and the M7 row must not describe a smaller gate than the operative ceremony: `getRemotePools(selector)` on BOTH ends, the POOL's own `getRouter()` (independently mutable from the adapter's), `VpfiPoolRateGovernor.pool()` as the reciprocal of `getRateLimitAdmin()`, the mirror TOKEN's own owner/pendingOwner/guardian/implementation (its owner repoints the sole mint authority), `AdminFacet.paused() == false` on Base and every mirror (`remitRewardBudget` and `onRewardBudgetReceived` are both `whenNotPaused`, so a paused DIAMOND stops propagation while every transport contract reads healthy), `getRmnProxy()` and `getAllowListEnabled()` and `getRemoteToken(selector)` — three CONSTRUCTOR immutables or lane fields no storage readback reveals — the pool-and-governor pair's OWN principals (the reciprocal pointers prove they face each other, not who controls them), and the conditional ownership acceptance: `_transferCrossChainOwnership` SKIPS on a supported path exactly as the CCT leg does, so scheduling `acceptOwnership()` for a skipped target reverts and leaves it outside governance, and the live `pendingOwner()` — not the script's earlier output, since `transferOwnership` REPLACES an outstanding proposal — is what gates the schedule. `test/GovernanceHandover.t.sol` — the runbook's own named pre-mainnet gate — now carries all four authority shapes and asserts each readback plus its before-state), BOTH selector mappings in both directions (`chainSelectorOf[chainId]` and `chainIdOf[selector]` — nothing else in the ceremony reads either, and every id, peer, router and lane check passes with a stale binding), the reward-BUDGET channel's peer on each mirror SEPARATELY from the reward channel's (the remittance arrives on its own channel and `_ccipReceive` rejects Base as an unauthorized peer if it is stale), the REVERSE peer index `channelOfPeer` on every forward peer (appended to `CcipMessenger`, so an upgraded proxy carries it EMPTY until `backfillChannelPeerIndex` runs over a pair list the operator must derive from the `ChannelPeerSet` log — until then the one-peer-one-channel invariant does not hold and a rotation can bind a live peer to a second channel; three deployments are already in that state), and, where anything was rotated, the DRAIN before the readbacks are believed at all — `CcipMessenger` resolves the destination handler at DELIVERY time, so an in-flight message and its tokens are forwarded to the REPLACEMENT, and the contract itself defers that control to this runbook. The drain is stated as a RECONCILIATION, not a wait: every outbound message id since the last known-good point must have EXECUTED at its destination — the only terminal state, since a failed CCIP message stays manually re-executable and `CcipMessenger` carries no cancellation or per-message-id tombstone, so a post-rotation re-execution hands the old message and its tokens to the replacement. "Let in-flight deliveries land" is not a condition an operator can observe, and an abandonment note is not a resolution. **The whole wiring pass is M3 / active-mirror-only**, like the rest of 3e: on the dark branch the reward transport it inspects need not exist, and requiring it makes the ceremony unreachable on a branch Gate B permits. and that the whole path is UNPAUSED — since a partial `ConfigureCcip`/`ConfigureRewardReporter` or a redeployed component leaves every one of those disagreeing with a component that reads back healthy on its own, and the arming setter checks none of it; and each endpoint's `eth_chainId` against the id it is filed under, BEFORE the arm; **deploy `ops/mesh-watcher` before arming rather than after, AND verify it with an authenticated `POST /run` returning clean health** (a Worker deploys fine with a wrong RPC or a bad alert credential, and a cron that has not fired looks identical to one that is broken) (it is code-complete and undeployed — D1 creation, secrets and first deploy are operator steps in its README — and arming is when the invariants it watches start moving); and set the **master flags BEFORE the arm, confirming each by one `wrangler tail` cycle** — `KEEPER_ENABLED` + `REWARD_COMMIT_ENABLED` (commitment reports) + `REWARD_REMIT_ENABLED` (delivery-ack pass). They are secrets and **cannot be read back**, so a mis-cased or malformed value is indistinguishable from a correct one until a pass runs; discovering that after the arm means discovering it when `D*` can no longer be moved. **Complete the set rather than cycling a running one**: on the active-mirror branch these may already be funding ordinary pre-`D*` claims, and switching them off for the span of this ceremony starves live mirrors over a cutover that has not happened — arming the chain without all of these leaves reports/acks inert and stalls multi-chain funding | runbook |
| **M8** — fragment assembly (`1346-*`–`1356-*`, `1383a/b-*`+, and the `1222-b*` mesh family — see §M8 for the exact filename families), #882 | docs |
| ~~Owner ratification — the §2b gate retiming~~ | **DONE — RATIFIED 2026-07-27** (supersession 2 above) |

## 2. Is the cross-chain mesh (#1222) still required? — YES

Re-checked after #1299 and the A′ landings. The mesh substrate was kept
verbatim by every later design; the code state has made the need concrete:

1. **Mirror buckets accumulate with nothing consuming them.**
   `LibVpfiRecycle.credit` is chain-agnostic and the facets are identical
   everywhere, so a mirror's forfeited rewards (LIVE class) credit that
   mirror's local `recycleBucket` — but sizing, commitment reserve, and
   consume paths are all `onlyCanonical`. Mirror-absorbed VPFI is parked,
   invisible to `Ā`, funding nothing.
   ~~*(items 1-3 as written)*~~ **SUPERSEDED by B1 and B2-a — NOT by B2-d5
   (#1457 r21).** Verified in git: `recordChainRecycled` and the mirror-report
   ledger attribution landed in **B1** (`09492a4`, #1413); folding
   `dayMirrorRecycledCredit` into `Ā` and using mirror availability for two-pass
   funding landed in **B2-a** (`a82426d`, #1414). B2-d5 (`64964e9`, #1432) added
   the relocated-custody credit class and resolves item 4 only — r19 attributed
   all four to it because item 4's strike-through was the nearest label to hand. `LibVpfiRecycle.recordChainRecycled` maintains the `Ā`
   attribution headroom and is reached from BOTH report directions, so
   mirror-absorbed VPFI is no longer invisible to `Ā`: the mirror-report
   ingress is `RewardAggregatorFacet._ingestChainReport`
   (`RewardAggregatorFacet.sol:362-386`), and Base's own local report goes
   through `RewardReporterFacet._recordChainReportLocal`
   (`RewardReporterFacet.sol:324-344`). r19 named these the other way round —
   the conclusion held but the citation was reversed, and the function names
   settle the direction (#1457 r20). Only item 4 was struck
   when B2-d5 landed; items 1-3 assert the same pre-mesh state and should have
   been struck with it. What remains gated on #1434 is the CONSUMPTION side, as
   item 4 already says.
2. ~~**Base over-remits while mirror buckets sit full** — #776 remittances
   don't know a mirror holds protocol-owned recycled VPFI locally;
   exactly the round-trip waste Option B exists to remove.~~ See above.
3. ~~**Global `Ā` under-counts**: the coupled term sizes from Base-local
   credits only.~~ See above.
4. ~~**A live, filed drift exists (#1331)**: mirror remitted-recycled
   shares hit a no-op `releaseCommitment` instead of crediting the local
   bucket — benign only *because* B′ is missing.~~ **RESOLVED by B2-d5**
   (merged `64964e91`, #1432), which moved the recycled credit to remit
   ARRIVAL: `onRewardBudgetReceived` now calls `creditCustodyRelocated`,
   so a mirror's local bucket IS credited today. Retained struck-through
   because later text still reasons from it — what remains gated on
   #1434 is the CONSUMPTION side (claim / forfeit / expiry pricing, and
   therefore retirement or release), not the credit.
5. **RL-3's ratified mirror rules presuppose B′.**

Scope nuance (matches the owner's 2026-07-18 parking directive): B′ is
not needed while the reward program ships **dark / Base-only** — it is a
hard prerequisite of the **multi-chain reward rollout** being
economically correct. Parking is sequencing, not obsolescence.

## 3. The remaining programme — eight milestones

### M1 — Layer 0: notification tariff into the loop — card **#1346**

As filed (matches this plan): **M1a** flat-VPFI re-denomination (drop the
`VPFI_PER_ETH_FIXED_PHASE1` conversion — the class §14.2 forbids at
launch; default preserves today's ≈0.5 VPFI typical bill) + **M1b**
custody re-route into Diamond custody with
`credit(NotificationFee, …)`. No deps — the PR-3a chokepoint is live.
Reconcile with **#973 (L26)** in the same PR: the bill path moves vault
VPFI without the mandatory discount/tier restamp; the re-route must run
the standard tracked-balance/rollup tail. First live non-forfeit
absorption class.
> **SUPERSEDED by implementation (see §1a):** this milestone did NOT
> ship dark. `LibNotificationFee.bill` carries no M7 gate — the flat
> tariff is LIVE wherever notification billing runs, moving VPFI into
> Diamond custody and crediting the bucket now. Operators account for
> `NotificationFee` credits from deploy, not after the ceremonies.
**Numeraire-rotation
surface (in scope):** the current code treats the notification fee as a
numeraire-denominated knob — `NumeraireConfigFacet.setNumeraire` writes
`newNotificationFeeInNewNumeraire` into the same storage slot. Once the
slot is reinterpreted as a flat VPFI amount, that rotation path would
clobber it with a fiat-denominated value on the next numeraire change.
M1 therefore also removes the notification fee from the numeraire
rotation (config/event rename included) — the flat VPFI tariff has no
numeraire linkage at all.

### M2 — The absorption formula stack — card **#1347** + the M2 card set

> **D1 DECIDED: (b)** — owner, 2026-07-18. The
> `VpfiAbsorptionDistributionFormulaRedesign.md` LIF·year dual-fee
> package at rev 15 (the D1-approved revision, now carrying two IN-PLACE SUPERSESSION notes — the F2 keying and the C1 gate; see them before implementing from it) governs M2; option (a) is retired
> (the governor §4.2 formula gets its supersession note; the unwired
> `recycleTariffKPer1e18EthDay` knob is deleted once no caller remains).
> The divergence table is retained below for the record.
>
> **As built (#1956):** the ETH·day knob is deleted — setter, event, error,
> constants and the config reader; `getRecycleConfig()` returns the margin
> alone. The storage slot stays, retired (append-only layout).

The launch-era absorption path is the tariff-priced discount entitlement
— on this everything agrees. What the tariff IS diverged between two
documents; the owner resolved it as recorded above (historical table):

| | **(a) Governor §4.2** (RATIFIED 2026-07-15; how #1347 is currently written) | **(b) #1294 rev 8–15** (merged doc, Draft status, but carrying later owner product decisions C1–C6 dated 2026-07-16) |
| --- | --- | --- |
| Formula | `k × loanVolumeETH × durationDays` (ETH·day) | `C* = baseLif_list × tYears × K` (LIF·year; K default 5e18) |
| Knob | `recycleTariffKPer1e18EthDay` (exists, unwired) | **New** `tariffKPerLifYear`; rev 14+ explicitly **forbids** wiring the ETH·day knob and retires it |
| Effect of paying | Buys that loan's LIF + yield-fee **discount entitlement** (applied at settlement) | **Dual-fee Full**: asset fees always charged; +10% own-side discount (CAP 50%); tariff absorbed at init, never a waiver/offset |
| Who pays | Party opting in | **Per-party double absorption** (each Full party pays own `C*`; both ⇒ 2×C*) |
| Coupling | Standalone charger | Drags the **loan-side reward cap** (`½×C*×(1−m_reward)` replaces #1008) + **D1 share cap** + joint `D*` cutover — `feeEntitlementEnabled=true` is forbidden until PR-5c is live |
| List fees | Unchanged (0.1% / 1%) | Frozen **0.2% LIF / 2% yield** with open-loan grandfathering |

**Recommendation: (b)** — it is the later owner decision set, it went
through five Codex design rounds, and its supersession map explicitly
retires (a)'s formula ("do not wire `setRecycleTariffKPer1e18EthDay` for
Phase-1 absorption"). But (b) is materially bigger (it re-prices list
fees and replaces the reward-cap regime), so the choice is the owner's,
made consciously — not defaulted. On (b), #1347's body is re-based to
rev 15 (the D1-approved revision) and the card set below is cut; on (a), the
formula doc's fee/tariff sections get a supersession note instead. **The
formula doc's D1 + messenger content survives either way — with one
non-negotiable coupling under (a) too:** ShareOfPool must never cut over
without a per-loan fee-linked reward cap in force. Under (b) that is
PR-5c; under (a) the equivalent cap must be defined from (a)'s own
tariff (e.g. `½ × kEthDay-tariff × (1−m_reward)` per side) **or** the
D1 ShareOfPool cutover stays blocked (keep #1008) until one exists —
choosing (a) never licenses the documented D1-only thin-book
over-reward path.

Cards to cut on (b) (titles per the #1294 PR plan; PR-3a–3c landed —
**PR-3d, the metrics slice, is NOT landed and lives on as M5/#1218** —
PR-7 = #1346):

| Card | Scope | Hard deps |
| --- | --- | --- |
| PR-1 | Spec supersession (docs; fee defaults 20/200 + grandfather resolver) | D1 decided |
| PR-2 | D1 `(user,side,day)` share cap + joint day SM + broadcast evolution — **scope includes the report/remit side even standalone**: mirror→Base per-loan headroom commitments + ack-timed `loanSideRewardRemitted` attribution (rev-15 freezes) are prerequisites for safe ShareOfPool remittance (`chainRewardBudgetForDay = min(uncappedSlice, Σ commitments)`), with or without the mesh — never broadcast-only. **Broadcast shape rule: the D1 evolution EXTENDS the live PR-3c tuple** — `scheduleFloorHalf`, `recycledHalf`, and `armedFromDay` are load-bearing live fields and must survive (cap field replaced/extended by `capMode`+`capPayload`); the formula doc's older "cap-only v2 minimum" wording is superseded — a cap-only shape would lose the pool composition + arming stamp and stall or misprice armed days on mirrors (coordinate with §M3 wire rule when same-window) | Receiver-first in BOTH directions: mirrors dual-decode the widened broadcast before Base sends it, AND **Base dual-decodes the widened report before any mirror report sender switches** (else day-close reports revert/zero) |
| PR-4 | HoldOnly hybrid borrower LIF + fee-default migration | PR-1 |
| PR-5a/5b | Per-party Full tariff (LIF·year `C*`, `maxCStar` auth, no silent downgrade) + `credit(FullTariff, …)` at init | PR-4; #1347 re-based |
| PR-5c | Loan-side reward cap + `cStar` backfill gate | PR-5b |
| — | **Joint cutover `D*`** (arm ShareOfPool only when 5c live); **Full enablement additionally requires PR-6** (settlement sites must honor the lender Full stamp before anyone pays `C*` for it) | PR-2 + PR-5c (+ PR-6 for `feeEntitlementEnabled`) |
| PR-6 | Settlement sweep honors lender hold + Full stamps | PR-4 + PR-5b |
| PR-8 | Frontend (tariff quote, incidence copy, no purchase-price language) | PR-5b ABIs |
| PR-9 | Deploy asserts (peg unset, fee 20/200, knob states) | before mainnet |

### M3 — Phase B′ mesh — card **#1222** (adopting its parked B1–B4 plan, with two corrections)

The #1222 parked decomposition (B1 ledger+report, B2 broadcast
consume/keeper + commitment-on-arrival absorbing #1331, B3 source-scoped
netted remittance, B4 e2e/invariants/watcher/specs) matches this plan and
is adopted as the implementation cut. Two corrections before B1 resumes:

1. **B1 must carry TWO report fields, not one.** The parked B1 adds only
   the cumulative `chainRecycledVpfi18` (payload 4→5). The ratified
   governor (§6, Codex r2) requires the mirror to report **both** the
   cumulative (availability accounting, self-healing) **and the
   day-bucketed credit total for the closing day** (`Ā`'s per-day
   attribution) — a cumulative delta spanning a missed day cannot be
   split between D and D+1, letting report *timing* rather than receipt
   timing shift budgets. Report payload goes 4→6 in one bump; the WIP
   branch's test updates cover both. **Rollout gate — receiver first:**
   the report flows mirror→Base and Base's messenger pins one strict
   `REPORT_PAYLOAD_SIZE`, so Base MUST ship dual-length decode (4 and 6
   words accepted, nothing else) **before** any mirror sends the 6-word
   shape — otherwise `closeDay` reports revert and the day finalizes
   with that chain zeroed. Mirror senders upgrade only after Base
   dual-decode is live (or behind a sender flag). **Consistency clamp
   (Base-side):** Base rejects or clamps any report whose for-day
   credit exceeds the increase in that chain's cumulative counter since
   the last accepted report — otherwise a mirror sender bug or stale
   replay could feed excess into `Ā` that the cumulative availability
   ledger does not back, making Base fund "absorption" that never
   happened. **Ordering precondition:** the clamp's baseline is only
   sound if reports are accepted in day order per chain — today's flow
   is merely per-day idempotent, so a delayed earlier day accepted
   after a later one would be clamped against the later (higher)
   cumulative and permanently under-credit that chain. B1 therefore
   adds a **per-chain monotonic report cursor** for the recycled
   fields (out-of-order earlier days are held/retried until in order —
   consistent with the existing cumulative self-heal), or clamps
   against the nearest lower-day accepted cumulative snapshot; the
   implementing PR picks one and tests the delayed-day case. **If the
   cursor option is chosen, it MUST advance over grace-finalized-zero
   days**: the aggregator can finalize a missing chain as zero after
   the grace window and then reject that day's late report forever — a
   cursor that simply waits would wedge behind an unacceptable day and
   hold every later report. Rule: a day finalized-zero for the chain
   advances the cursor with zero day credit, keeping the last accepted
   cumulative as baseline (the cumulative self-heal then recovers
   availability on the next accepted report); otherwise use the
   lower-day snapshot approach.
2. **Per-chain two-pass funding resolution** (governor §3.1, Codex
   r5/r6) belongs in B2/B3: global `Ā` sizes the *target*;
   `localFunded_c = min(target_c, availRecycled_c)` — **with a
   deterministic per-side allocation of the shared availability**: a
   chain's `availRecycled_c` is one bucket serving both side halves, so
   the split is computed at ONE allocation point, pro-rata to the two
   side targets (`fundedSide_c = availRecycled_c × targetSide_c /
   (targetLender_c + targetBorrower_c)` when short, rounded down),
   preserving `fundedLenderBudget_c + fundedBorrowerBudget_c ≤ local +
   top-up availability` by construction — computing the sides
   independently against the same availability would spend it twice,
   and split rules chosen per-component would drift between claim caps
   and remittance; Base tops up
   pro-rata (claims-first, keeper residual) **from its REMAINING
   availability only** — Base is itself a chain in the set, so its own
   `localFunded_Base` slice reserves first and the top-up pool is
   `BaseAvail − localFunded_Base` (funding top-ups from total Base
   availability would double-commit the same bucket whenever Base has
   local demand and mirrors have shortfalls); each chain's broadcast
   carries its own funded recycled figures — **and Base is an explicit
   "destination" for stamping purposes**: Base receives no broadcast (it
   stamps its local day record directly at finalization), so that stamp
   MUST be Base's own per-side funded equivalents, never the aggregate
   `Σ recycledBudget_c` (a Base claim against the aggregate would
   compute ≈ `p_Base × Σ funded` instead of Base's reserved slice; the
   aggregate is a metric, not a claimable figure). A chain whose slice
   is unfunded gets a smaller add-on — never a claim against tokens
   parked on another mirror. **Accumulator semantics (load-bearing, PER
   SIDE):** today's `recycledHalf` slot is consumed by the accumulator
   as a numerator over the **global** side denominators — and the
   lender and borrower sides have **separate** global denominators, so
   a chain whose lender and borrower demand weights differ cannot be
   made correct on both sides by one scaled value. The broadcast
   therefore carries **side-specific global-equivalent halves**:
   `recycledLenderHalfEquiv_c = fundedLenderBudget_c / p_c,lender` and
   `recycledBorrowerHalfEquiv_c = fundedBorrowerBudget_c /
   p_c,borrower` (each rounded down), so the existing per-side
   numerator/global-denominator math yields exactly that side's funded
   budget — with the funded budgets remaining the binding caps at
   claim/remit (scaling dust can never over-pay). Alternatives
   rejected: mirrors switching to local denominators (changes claim
   math on every chain); a single scaled value under an
   equal-side-weights invariant (the invariant does not hold in
   general). **Zero-demand guard, per side:** when a side's
   `p_c,side == 0` (no finalized demand on that side/chain for the day
   — quiet or force-finalized days, still-broadcast-configured
   destinations), never divide: send that side's equiv half as 0 /
   skip — the same zero-denominator convention the live remittance
   math already uses. The implementing PR pins the rounding.

Kept from the parked plan verbatim: commitment semantics (broadcast
*commits*; bucket debited pro-rata at claim/remit), whole-day idempotency
stamp covering every bucket-touching field, the per-chain commitment bound
(governor §7 #6, subtraction-first — *not* the bare `consumed ≤ reported`,
which B3's release falsifies), source-scoped netting with commitment-netted
`availRecycled`,
per-destination values with a **replay-stable binding**: alignment to
the mutable `broadcastDestinationChainIds` list alone is NOT stable —
a message built before a list reorder/add/remove would decode against
a different ordering on delayed CCIP delivery or governance replay,
applying another chain's funded halves/consume amounts. Either one
payload per destination, or array fields that embed the destination
chain-ids (with the mirror selecting its element by `block.chainid`),
never positional alignment to the live list,
mirrors-decode-first messenger redeploy. **Backward decodability
(both message kinds, both directions):** the messenger dispatches by
`msgType` then enforces strict payload sizes — every widening therefore
ships **dual-length decode on the receiver first** (old + new sizes
accepted for that kind, nothing else), because delayed CCIP deliveries
and governance replays of pre-upgrade messages MUST keep decoding after
the upgrade: mirrors keep accepting the 8-word kind-2 broadcast
alongside the widened shape, Base keeps accepting the 4-word report
alongside the 6-word one. Only after every receiver dual-decodes do
senders switch. **Wire-format rule, stated as a
field union — never an assumed word count, applied to WHICHEVER
broadcast kind is ACTIVE when M3 lands:** if M2's D1 evolution has
already cut over, Base no longer sends legacy kind-2 for ShareOfPool
days — widening kind-2 then would bolt the recycle fields onto an
inactive shape while post-cutover mirrors receive the D1 kind without
them. M3 therefore widens the **active** kind (kind-2 only if D1 has
not landed; otherwise the D1 successor kind, or a new union kind),
keeping every superseded kind backward-decodable as legacy. **The same
active-shape rule applies to the REPORT direction:** M3 widens
whichever report shape is active when it lands, preserving all
existing fields — if PR-2 landed first, the active report already
carries per-loan headroom commitments + ack-timed remitted accounting,
and M3's recycled fields ADD to that shape (never a regression to the
old 4-word report + recycled fields that would drop the commitment
data ShareOfPool remittance depends on). Standalone
M3 adds the two new fields (`recycleConsume`, `keeperAllocate`) and
the report 4→6 — **and the broadcast build becomes
per-destination**: today's messenger builds ONE payload and loops over
`broadcastDestinationChainIds`, but under the §M3 two-pass funding
correction each chain must receive its OWN funded values —
the per-side `recycledLenderHalfEquiv_c` / `recycledBorrowerHalfEquiv_c`
pair (replacing the today-global `recycledHalf` slot),
`recycleConsume_c`, `keeperAllocate_c` — **and the FRESH component
varies per destination too**: near 69M exhaustion the governor's
ceil-dust trims bind the `scheduleFloor` slice as well, and the
governor's "trim propagates" rule requires the trimmed chain's
broadcast to carry the trimmed figures — so the fresh component is
per-destination **and PER SIDE** whenever a fresh trim binds
(`scheduleFloorLenderHalfEquiv_c` / `scheduleFloorBorrowerHalfEquiv_c`;
global value otherwise): the trims arise from per-side ceil-div sums,
so lender and borrower slices can trim against different demand
weights — one `scheduleFloorHalf_c` would reproduce for the fresh
component exactly the per-side denominator mismatch fixed above for
the recycled halves. Without this, a fresh-trimmed mirror would
accrue/remit against the untrimmed floor and overrun remaining fresh
availability. A single shared
payload would have every mirror accruing against the same halves even
when a chain's slice was trimmed. So the B2 change is per-destination
payload assembly (or explicit per-destination array fields), not merely
"+2 words". If M2's PR-2 D1 evolution lands in the same window, the
combined shape is the **union of both field sets, in BOTH directions** —
Base→mirror: D1's `capMode` + `capPayload` (replacing `capThreshold18`)
*and* the two recycle fields; **mirror→Base: the union likewise covers
the REPORT side** — the recycled cumulative + for-day fields (B1) *and*
rev-15 D1's per-loan headroom commitments, plus the ack-timed remitted
accounting on the remit path (Base must not compute
`chainRewardBudgetForDay = min(uncappedSlice, Σ commitments)` without
the commitment data, nor consume loan headroom on failed bridge
deliveries without the ack timing). **Two hardening rules on those
report/remit fields:** (1) *bounded commitments* — per-loan headroom is
dynamic data, and a busy chain's day-close CCIP report must never
become undeliverable: the report carries a **bounded** scheme
(aggregate per-side headroom + a commitment root with chunked detail,
or paginated commitment chunks), and ShareOfPool remittance for a day
is gated on **all chunks present and verified** — never computed from a
partial set (a missing chunk delays, never zeroes, that chain).
> **SUPERSEDED in part — §2b gate retiming, RATIFIED by the owner
> 2026-07-27 (see §1a supersession 2):** the original rule here wired
> chunk completeness into *day-finalization readiness*; implementation
> (#1425/#1426) proved that causally circular — the commitment report
> prices from finalize's own outputs — so the completeness gate binds
> at the **remit gate** instead: armed days remit to a destination only
> once its report is `.complete`, bounded by the reported liability,
> with `remitIneligible` zeroing a silent chain out of that day's
> shipment until the evidenced operator reconciliation (which the
> B2-d2 zeroed-chain manual-budget path serves). The
> delays-never-zeroes / never-partial-set property is preserved at the
> point where tokens actually move. (2)
*pending-remittance reservation* — ack-timed accounting alone allows
duplicate in-flight allocations (two remits before the first ack both
see the same headroom), while incrementing at send reintroduces the
failed-bridge bug: sends therefore reserve into a separate
`pendingRemitted` ledger at dispatch, finalized into
`loanSideRewardRemitted` on an **authenticated delivery ack** and
released on failure — headroom visible to later remits =
`capEff − paid − remitted − pending`. **Ack-loss recovery (must be
specified before this is implementable):** reservations are bound to
the CCIP message ID; the ack is idempotent and retryable (a
re-delivered ack finalizes the same reservation exactly once); and an
ambiguous outcome (ack delayed/lost while delivery status is unknown)
resolves through a bounded reconciliation path — after a timeout, the
operator finalizes or releases the reservation against the observed
CCIP delivery status (manual, evidenced, Base-ledgered) — so one lost
ack can never permanently suppress remits for a loan/side, and a blind
release can never double-allocate. **Storage width note (every
equivalent-half field):** the global-equivalent numerators scale funded
budgets by `1 / p_c,side`, so a thin chain with a tiny nonzero side
weight legitimately produces values orders of magnitude above the
actual daily pool — the live mirror day-pool stamp's `uint128` casts
are NOT a safe container. Implementing PRs use widened storage/wire
fields (uint256) or an explicitly bounded numerator scheme; a
skewed-demand broadcast must never revert or truncate. One evolution
per direction, one
receiver-dual-decode gate each, with the implementing PR pinning the
exact layouts. Naming a fixed word count
across both upgrades is exactly how a decoder silently drops `capMode`
or a recycle field; the layout is derived from the union at
implementation time. #1331 is absorbed by B2
(remit-ingress labeling + remitted-recycled = local credit vs
locally-committed = pure release, across claim/forfeit/expiry paths).
**`Ā`-feed exclusion for remitted-recycled (consciously supersedes the
governor §4 Codex-r7 "reported like any other receipt" wording):** the
remitted-recycled share of a mirror forfeit/expiry credits the mirror
bucket for **availability/custody labeling only** (bucket balance +
reported cumulative, so netting works and no balance goes unlabelled) —
it is **excluded from the day-bucketed `credited[d]` feed**, because
those tokens were already `Ā`-counted once when first absorbed on Base:
re-crediting them would let one protocol receipt cycle
bucket → budget → expiry → bucket and manufacture repeat reward budget
(geometrically decaying via the margin, but with no new user activity
behind it). A distinct custody-relocation credit class carries this
(e.g. a non-`Ā` flag on `VpfiRecycled` or a sibling event). Fresh-funded
forfeit/expiry shares still credit `Ā` — those tokens enter the
recycled economy for the first time. Phase C′ is **C1–C4** (#1567–#1570), not
the C1–C2 an earlier revision named (Codex #1578 r2 P2), and it stays
**sequenced last** — but it is **no longer "unchanged": read §M4** (r1 P2).
C2 in particular: §3.6a established that repatriation is two modes over one
transport, and that the debit is a **separate repatriation ledger**, never
`consumedCumulative`.

Invariants/tests: the B4 list, plus the governor §7 commitment
invariants per chain and the no-double-count rule across
fresh / remitted-recycled / locally-committed shares.

### M4 — Phase C′ surplus tooling — #1222 tail

This section was an empty stub carrying only "(C1 + C2, unchanged)". C2 is no
longer unchanged, and the reason matters enough that the plan must not send an
implementer to §3.6 alone.

**Design of record:**
[`VpfiCrossChainRecyclingDesign.md`](VpfiCrossChainRecyclingDesign.md) **§3.6a**
(merged via #1574). §3.6 ratified the *planned* case only.

- **C1 — surplus knob + operator flagging → #1567. ✅ DONE, merged
  `cc3a973fe` (#1579); #1567 closed.** Flagging only: **nothing moves** — the
  shipped surface is read-only, mirror-scoped (the canonical chain's own id is
  rejected) and dark by default (`recycleSurplusMultiple == 0` disables). The
  substantive sub-problem — which day series the "trailing average daily
  budget" averages — was **decided as the funded per-chain budget**
  (`ChainDayFunding.fundedLender + fundedBorrower` over a 30-day window,
  zero-padded before launch): it flags against what Base actually delivered
  rather than against consumption or claim demand. Note the per-chain
  `ChainDayFunding.lenderHalfEquiv` / `borrowerHalfEquiv` fields were ruled
  out as candidates: they are global-equivalent numerators scaled by `1/p_c`,
  and the struct's own docs record that a thin chain legitimately produces
  values far above the actual daily pool.
- **C2 — batched repatriation → #1568. Mode A only.** §3.6a establishes that
  repatriation is **two modes over one transport**: Mode A planned surplus
  (Base-initiated, drawn from the mirror's recycle bucket, was in `reported`)
  and Mode B stranded-delivery recovery (mirror-initiated, never in `reported`,
  and it must not touch the claim-side ledger at all). They need an explicit
  **mode discriminator on the wire** — ratified 2026-08-07 as the
  **payload-kind tag itself** on one shared channel, each mode keeping its own
  kind, decoder and rollout ladder (canonical statement in §3.6a; §2h 12a
  agrees).

  ⚠️ **The old one-line scope was wrong.** It read "Base-ledgered into
  `consumedCumulative` before the mirror send". Charging `consumedCumulative`
  for a repatriation breaks the `outstanding + retired == consumed` identity on
  the **first** repatriation. C2 takes a **separate repatriation debit ledger**
  under a releasable pending authorization.

  **#1568 also owns the SHARED return-transport slice** — the channel that is
  cut once (constraint 3's resolution, the mirror-side sender leg, the
  kind-dispatching Base receiver, channel registration, and the shared slice's
  own rollout test). #1434's R4 wire slice is downstream of it and builds Mode
  B's protocol on that channel: its own payload kind, decoder and handler
  **plus its own independently versioned rollout ladder and rollout test**
  (§2h 12a's per-path requirement — the channel is shared, the ladder is not).
  **No M3→M4 cycle**: B2-d4's halt lift (the M3 gate) needs only R4's
  arrival-reservation/claim-exclusion slice on the remit ingress; the return
  WIRE sequences after this shared slice in M4-era order and must be live
  before the M7 arming ceremony (§3.6a's ownership note). The §4 graph
  carries this as `SHAREDWIRE --> MODEBWIRE -.-> ARMGATE` — the return wire
  gates ACTIVE-MIRROR arming only (the mirrors-dark disjunct and unrelated
  M4 work are untouched).

  **Invariants that must move, split by WHICH MODE forces them** — an earlier
  revision lumped these together and would have pulled Mode-B storage into
  Mode A's scope (Codex #1578 r1 P2). All tracked in **#1577**.

  *With or before **Mode A** (#1568) — each fails against correct code
  otherwise:*

  - governor **§7 #6**, the per-chain commitment bound, needs the
    `repatDebited` / `repatReleased` draw ledger, **and
    `LibVpfiRecycle.mirrorAvailRecycled` needs the matching availability
    terms**. This is the one an implementer is most likely to skip and the
    most damaging to skip: a successful Mode-A return leaves claim-side
    `consumed` untouched, so without it **the drained amount is offered again
    to later broadcasts**. **Take the bound's exact form from §7 #6 — it is
    not reproduced here** (Codex #1578 r2 P2): §3.6a designates that and the
    availability formula the only canonical statements and calls any further
    copy a defect, so restating it in the programme plan would have created
    the third one, a single round after that rule was written. What a planner
    needs at this level: the form is **overflow-sensitive** and has drifted
    repeatedly, so it must be copied from §7 #6 rather than reconstructed.
  - governor **§7 #8**, bucket composition, needs `repatriatedOutCumulative`
    in both directions and in the `creditedCumulative` derivation. Mode A
    drains the bucket without advancing `paidOutRecycled`, so the forward
    EXACT direction fails on the **first healthy send** and
    `ops/mesh-watcher` raises a CRITICAL over-credit.

  *With **Mode B** — which is **#1434's R4 fresh-return**, not this card:*

  > **Mode B is #1434 P2 / R4.** §M7's P2 block names R4's mirror→Base
  > fresh-return as one of P2's wire paths, and §2h ratifies it as a
  > **dedicated fresh-return** recovery. Mode B and R4 are the same path.
  >
  > **Correcting my own error** (Codex #1578 r6 P2): r3 reported that
  > #1434's **M3 ROW** names no reverse transport — true of the row — and I
  > wrongly generalised it to "#1434 does not own Mode B", then cut a
  > duplicate card (#1584, since closed). The premise was false in the merge
  > result; I was working a branch cut before #1573 landed and did not check.
  > **The ROW was the real gap**, and it is fixed where it lives rather than
  > by inventing a second owner.
  >
  > **The accounting dependency is INTRA-card, not cross-card:** neither
  > return mode may restore the append-only 69M interaction-pool headroom
  > (ratified by owner 2026-08-07 — §2h records the decision and the
  > recovered tokens' disposition: re-used for platform interaction rewards
  > via a position-bounded re-dispatch that does NOT charge the cap a second
  > time),
  > and a Mode-B return is recorded in a **separate receipt-bound RETURNED
  > cumulative** — never by decrementing `rewardBudgetArmedFreshReceived` or
  > `rewardBudgetFreshUncounted`, which §2h R4 keeps **gross and
  > append-only** because `RewardRemitLedgerTest` asserts their sum
  > reconciles exhaustively. Netting uses the receipt's **effective**
  > classification, since constraint 16 can re-attribute an overtaking
  > receipt uncounted→armed before a return settles; a quarantined or
  > return-pending receipt is ineligible for re-attribution. Without that,
  > armed spendable credit survives for VPFI that has left the mirror
  > (Codex #1578 r6 P1).
  >
  > **⛔ SEQUENCING, the load-bearing part — DISCHARGED** (Codex #1578 r5 P1):
  > R4's **arrival reservation and claim-exclusion slice had to land BEFORE
  > #1434 lifted the mirror settlement halt.** It did — the reservation is
  > written on the remit path and published by the backing view — and P1-b
  > then lifted the halt. Otherwise a compensation arriving
  > after its day irreversibly lapsed has no stranded-recovery reservation
  > and the existing fresh-claim `backingRoom` can spend those tokens — the
  > #1460 shape, a claim spending tokens earmarked for something else with
  > nothing marking them earmarked. Carried in the §4 graph as
  > `MODEBRES --> SETTLE`. Not all of R4 need precede settlement; that slice
  > must.

  - governor **§7 #3**, custody separation, needs the stranded-recovery
    reservation as a **fourth balance owner**, with
    `LibVpfiRecycle.backingPosition` following. Mode B is what introduces
    that reservation, so #1568 must not be blocked on it.
- **C3 — local keeper-budget credit → #1569.** Decide explicitly rather than
  by omission, and **it carries the same ledger defect C2 did** (Codex #1578
  r2 P2). §3.5 directs Base to count `keeperAllocate` into
  `chainConsumedRecycled`. But the watcher enforces
  `outstanding + retired == consumed`, and the paired outstanding/retirement
  books describe **claim commitments** — a keeper-budget credit reserves and
  retires nothing through them. So the **first non-zero keeper allocation
  breaks that CRITICAL identity**, exactly as charging a repatriation to
  `consumedCumulative` would have.

  **And the Base-side identity is only half of it** (Codex #1578 r4 P2).
  Debiting `recycleBucket` for a keeper allocation *also* lowers the right
  side of governor **§7 #8** without advancing `paidOutRecycled` or
  `repatriatedOutCumulative` — so the first non-zero allocation trips the same
  CRITICAL over-credit as an untracked repatriation, on the mirror side, even
  after the commitment identity is repaired.

  **Resolved: C3 needs BOTH an inside-bucket mirror earmark AND a separate
  Base-side keeper ledger.** Not one or the other — I proposed each in turn
  and each alone is insufficient (Codex #1578 r3, r4, r5).

  - **Mirror side — the inside-bucket earmark**, which already exists:
    `recycleKeeperBudget` works that way and the governor design says so —
    `_applyRecycleRegister` *"earmarks part of each day's margin from INSIDE
    the bucket, so the bucket does not move."* Leaving the balance in place is
    what keeps §7 #8's composition undisturbed, since no tokens left.
  - **Base side — a separate keeper debit/release ledger** in the availability
    calculation and in §7 #6. **The inside-bucket earmark does NOT reserve
    anything in Base's per-chain availability** (Codex #1578 r5 P2), and
    `reported` is a lifetime credit cumulative — so if neither
    `chainConsumedRecycled` nor a keeper term advances, **the next
    finalization can allocate the same tokens again as `recycleConsume`**,
    even though the mirror's `_recycleFundable` already excludes
    `recycleKeeperBudget`. That yields `outstandingCommitRecycled +
    recycleKeeperBudget > recycleBucket` — underbacked reward commitments.

  §3.5's "count it into `consumedCumulative`" sentence is superseded by this
  pair. Note the shape, because it is the same one §3.6a reached for
  repatriation: **a new draw needs its own Base-side ledger term**, and where
  the tokens physically sit is a separate question from whether Base has
  reserved them.

  Note the pattern, since it has now appeared three times: `consumedCumulative`
  is **not a general-purpose availability debit**. It is one half of a paired
  identity, and every new draw on the bucket needs its own ledger unless it
  also participates in that pairing.
- **C4 — TokenomicsTechSpec §9 edit for Phase-C surplus tooling → #1570.**
  **C4's scope INCLUDES C1's surplus flag** — do not scope it out on the
  premise that the flag is already documented (Codex #1578 r3 P2). An earlier
  revision here claimed "§9a already carries C1's flag"; at the time that
  section existed only on the unmerged #1579 branch, so from this document's
  branch the claim was **false** — the same unverifiable cross-branch
  dependency §2h's R4a records. **#1579 has since merged (`cc3a973fe`), so
  §9a now exists on `main`** and C4's job for the flag changed shape rather
  than disappearing: C4 integrates the broader Phase-C disposition section
  WITH the landed §9a — one coherent §9 story — instead of writing the flag
  from scratch or duplicating it.

### M5 — #1218 transparency dashboard completion

RL-2 landed the ledger + events + indexer ingestion; remaining: the
derived views — `selfFundingRatio`, commitment-netted `platformRetained`,
`runwayExtensionDays` (`∞ / self-funded` terminal form), and the
net-emission series, which under the governor is **`freshDrawdown[D]`**
(the scheduleFloor actually drawn fresh), not the superseded
`freshMint − recycled` formula — plus the public dashboard surface under
RL-6's copy gate (supply/flow transparency only). Meaningful once
#1346/#1347 give absorption a live feed; global figures sum per-chain
day-bucketed credits after M3.

**Both gates are MET** — #1346 and #1347 are closed, so absorption has a
live feed, and M3 B4 is done, so the global figures can sum per-chain
credits.

> **SHIPPED. The paragraph above is the historical scoping**, kept because
> it records what M5 was asked to produce and why; it is not a statement
> of current status. All four derived views and the public surface are
> live — see the M5 row in the milestone table for the implementation PRs,
> the ratified surface rules, and the one behavioural difference from the
> scoping above: the retained reserve is obtained by a SCHEDULED capture
> rather than a per-request chain read.

**The contract slice is TWO VIEWS, not a storage change (scouted 2026-07-30,
verified against source).** All seven §9 figures are derivable from state
the protocol already persists; nothing new is stored and no NEW event is
emitted (#1218 M5 step 3a widens `GovernorDayPoolStamped` by TWO fields,
`freshDrawdown` **and** `armed` — see the decision record below). The count
matters literally: a consumer deriving the topic from a six-parameter
signature computes the wrong hash and silently matches NOTHING, so an
understated field list does not degrade the series, it empties it
(Codex #1496 r5 P2). Five were already reachable — `scheduleFloor[D]`/`recycledBudget[D]`
from `getDayPoolStamp`, `selfFundingRatio[D]` and `runwayExtensionDays`
derived from that series. `platformRetained` was reachable from
`getRecycleBucket` + `getGovernorCommitState` ONLY while the keeper register
is dark: once `recycleRegisterKeeperBps` is non-zero, `_applyRecycleRegister`
earmarks part of each day's margin into `recycleKeeperBudget` from INSIDE the
bucket (so `recycleBucket` does not move) and `_recycleFundable` nets it
beside the outstanding commitments. The two-term derivation therefore
overstates retained reserve for as long as the register runs, which is why
`getRecycleBackingSnapshot` returns the keeper term as a sixth raw value —
`platformRetained = bucket − outstandingRecycled − keeperBudget`, floored at
zero (Codex #1487 r2/r3). Two figures had no DIRECT read — one lacked an
aggregate and one lacked any getter at all; neither was strictly
unreachable, and the per-bullet detail below says which is which:

- **`absorbed[D]` was HALF-exposed, which is worse than unexposed.** The
  global figure is `recycledCreditedByDay[D] + dayMirrorRecycledCredit[D]`
  — `_stampGovernorDayPool` sums both when it sizes Ā — but only the local
  term had a getter. A dashboard built on it would have published Base-only
  absorption labelled as global, understating exactly the cross-chain
  activity the programme exists to capture, and it would have looked
  plausible. Both terms now publish separately.
- **`freshDrawdown[D]` needs no storage.** It is NOT reconstructible from
  the CLAIM side (`interactionPoolPaidOut` has no day dimension; the claim
  event spans a day RANGE with one fresh-plus-recycled total; a whole-claim
  cap truncation rescales the fresh shares after the per-day walk). The
  first scouting pass read only that side and wrongly concluded a per-day
  accumulator was required. It IS reconstructible from the FINALIZE side:
  `committableForDay` is a pure view over per-day aggregates finalization
  already persists, so day D's fresh commitment is recomputable by anyone
  at any later time — and the published call is the one finalization makes
  to size its own reservation. Earned-day attribution is forced by the
  metric's own definition, not chosen: `freshDrawdown[D]` is only meaningful
  read against `scheduleFloor[D]`, and claim-day attribution would score a
  claim spanning D-30…D against day D's floor alone.

  FIVE bounds ship ON the surface rather than being left to be found:
  EXACT for the armed-day global reservation; an APPROXIMATION pre-arming
  (unarmed claim pricing reads the UNCAPPED `halfPoolForDay` while the stamp
  records `min(schedule, freshAvailable)`); ABOVE actual near the 69M cap
  where claim truncation pays less than was committed; and **BELOW** actual
  on a zeroed-chain day, where `remitManualBudget` later sends an
  operator-sized fresh-only amount that retires no finalize-time commitment
  (none existed), so the recomputation cannot see that drawdown at all.
  And **BELOW** the POOL's view on a released-then-re-sent remittance:
  `releaseRemitReservation` restores the day's fresh commitment but leaves
  `rewardBudgetRemittedGlobal` charged, and the re-send charges it again, so
  two real fresh outflows sit against one finalize-time commitment. Both
  readings are defensible and answer different questions — the stranded first
  outflow reaches no user, so the day's EMISSION is the commitment while its
  POOL CONSUMPTION is larger — and anyone reconciling the published series
  against the allocation counter must expect that gap rather than read it as
  corruption.

  **It is therefore NOT a pure upper bound** — bound 3 pushes one way and
  bounds 4/5 the other. The first three-bound version of this row and of the
  natspec claimed an upper bound outright; Codex #1487 r1 caught that the
  zeroed-chain manual path breaks it, and r2 added the re-remittance case.
  Forfeits are
  deliberately NOT netted — a forfeited fresh share was emitted and then
  absorbed, so it belongs in `freshDrawdown[D]` and reappears in
  `absorbed[D]`; the two are complementary legs of one movement.

**Step 3a decision — the day-pool event carries `freshDrawdown` (#1218 M5,
2026-07-31).** Recorded because it is an architectural choice with a real
trade, not an implementation detail.

The indexer's ingest path (`chainIngestDO`) makes **zero contract reads**. It
is a pure function of the event stream, and that is what makes it replayable
and race-free under the single-writer alarm. Preserving that property was the
constraint the design had to satisfy.

Scouting found the DAILY series derivable from events, and this is the
careful statement of it — an earlier revision said "six of the seven §9
figures", which double-counted absorption's two halves as two figures and
quietly dropped `platformRetained` (Codex #1496 r5 P2). `platformRetained =
bucket − outstandingCommitRecycled − keeperBudget` is one of the seven and is
NOT carried by the three-event recipe; it is a cumulative position read from
`getRecycleBackingSnapshot`, not a per-day flow, and adding `freshDrawdown`
does not change that. What the events do give, completely, is the per-day
series — which is what an indexer accumulates and what the dashboard plots:
`VpfiRecycled` carries `dayId`, so local absorption buckets per day;
`ChainRecycledReported` carries `dayCreditAccepted` per `(chain, day)`, so the
mirror term does too — **but ONLY for chains other than the canonical one**.
`recordChainRecycled` also runs for Base's OWN local close and emits the same
event for that self-report, while the on-chain accumulator deliberately adds
to `dayMirrorRecycledCredit` only when `sourceChainId != block.chainid`. Base's
credit is already counted once via `VpfiRecycled`, so an ingest that consumed
every chain-report event would count canonical absorption TWICE and inflate the
published global figure (Codex #1496 r1 P2). **The ingest recipe must filter
`sourceChainId != <the canonical chain id>` and must have a test that fails if
that filter is removed** — an inflated absorption number is exactly the
plausible-looking wrong figure this milestone exists to prevent, and it would
make the programme look more self-funding than it is; and `GovernorDayPoolStamped` already carried the floor
and the recycled budget, from which `selfFundingRatio[D]` and the runway
series follow. Exactly ONE figure was missing — `freshDrawdown[D]` — and it is
the headline one, `netEmission[D]`.

Three ways to close that, and why the third wins:

- **Read the contract during ingest.** Ends the purity property for one
  figure. Rejected — that property is worth more than the field.
- **Read at query time.** Either fans out one call per displayed day, or needs
  a cache; and a read-through cache would have to write from the read path,
  which breaks the DO's single-writer discipline. It also leaves the HEADLINE
  metric as the one that goes null when RPC is flaky while every other figure
  serves from D1 — an inconsistency users would see first.
- **Carry it in the event.** `commitFresh` is already computed inside
  `_finalizeAndWrite`; it only sat inside the `if (armed)` guard and so was
  out of scope at the emit. Hoisting it is behaviour-neutral (a pure view; the
  guard still gates the only state writes) and costs one view call on an
  unarmed day's once-daily finalize.

The event had **no consumers outside the contract** — declaration and emit
only — so widening it broke nothing.

> **Retired by #2937 (2026-10-27): the pre-cutover backfill below is not
> built and will not be.** Every chain reaches the widened event by a fresh
> deploy (owner decision O1 = A), whose Diamond announces every day in the
> widened shape from its first, so there is no pre-cutover day to recover.
> The operator pass (#1523) never shipped and nothing ever wrote
> `recycle_day_backfill`; #2937 removed its read path, its runway refusal,
> its backup and restore registration, and a follow-up migration drops the
> table. The reasoning below is kept as the record of why a backfill would
> have had to carry arming status and run before any demotion — it describes
> a design that was retired, not current behaviour.

**Cutover, because the natural claim overreaches.** Widening the event changes
its topic, so days finalized BEFORE the upgrade were announced under the old
five-argument signature and cannot supply the field; the indexer's derived
decoder will not match them and its cursor does not rescan. The event stream
therefore carries the series **from the cutover forward**, not for all history.
Pre-cutover days are served by `getRecycleDayMetrics`, which recomputes them on
demand, so the two surfaces are largely complementary — the event pins history
as it happens, the getter reconstructs what predates it. A deployment wanting
the older days in its stored series backfills once from that getter.

**That backfill MUST carry arming status alongside each value** (Codex #1496
r7 P2). `getRecycleDayMetrics` returns the recomputed figure and NO armed
bit. Days before `governorCommitArmedFromDay` are every day of the documented
initial unarmed deployment — most of what a first backfill would cover — so
they come back as non-zero figures that nothing reserved. Storing them as the
record republishes unreserved ESTIMATES as net emission: precisely what the
event's `armed` field was added to prevent, in the flattering direction.

So the backfill reads `armedFromDay` from
`RewardAggregatorFacet.getGovernorCommitState` (or the `GovernorCommitArmed`
event) and, per day, either marks the row an estimate or excludes it — never
stores a bare figure. Post-cutover days need none of this: the event carries
`armed` itself, which is why it exists.

**There IS a residual gap, and an earlier revision wrongly said there was none
(Codex #1496 r2 P2).** The getter is the ONLY pre-cutover source, and it
recomputes from `dayCapThreshold18`, which `setBroadcastDayCapThreshold` can
overwrite for an already-finalized day on a Diamond demoted from the canonical
role. If that overwrite lands BEFORE the backfill runs, the getter reconstructs
a different figure from what the day committed — and because pre-cutover days
carry no widened event, the original is then unrecoverable from anything.

So the backfill is not a convenience that can be deferred; it is **an operator
ordering requirement**: back-fill pre-cutover days BEFORE any demotion or
role migration, and treat the backfilled values as the record from that point.
Post-cutover days do not have this exposure, because the event is immutable and
survives the overwrite. Recorded here rather than only in the runbook, since
the constraint comes from the data model rather than from the ceremony.

**Where the two can disagree, prefer the event.** The getter recomputes from
`dayCapThreshold18`, and `setBroadcastDayCapThreshold` is a second writer of
that slot: a Diamond demoted from the canonical role which later receives its
first V2 broadcast for a day it had already finalized will have that threshold
overwritten while `dailyGlobalFinalized` stays true. The recomputation can then
move; the emitted value cannot. The event is the immutable record of what the
day actually committed. A test binds the emitted value to what
`getRecycleDayMetrics` returns for the same day, so the two copies of that
figure cannot drift; and a second test pins that the hoist did not drag the
reservation with it, since an unarmed day silently consuming commitment
headroom would be a far worse bug than the one being fixed.

**The indexer consumer LANDED (#1349 M5, `apps/indexer`).** Migration 0045
plus a `GovernorDayPoolStamped` / `VpfiRecycled` / `ChainRecycledReported`
ingest and a `GET /metrics/recycling` read surface. Three decisions in it
are load-bearing and should not be re-litigated:

- **The series is keyed on the EVENT's reward day**, never on a
  block-derived one. RL-2's `reward_loop_*` tables key on the UTC epoch
  day — a deliberate, documented choice for that ratio, NOT an oversight
  to be "fixed" — so the database now holds two day axes with different
  origins AND different boundaries (`interactionLaunchTimestamp mod
  86400` vs midnight). Joining or UNIONing them pairs unrelated buckets
  and produces a plausible chart. The 0045 header states this; the read
  surface publishes no calendar date at all, so it cannot become a second
  authority on where a day begins.
- **The canonical chain's own `ChainRecycledReported` is excluded from
  the mirror term.** The event fires for every reporting chain including
  the canonical chain reporting itself, while the contract folds it into
  `dayMirrorRecycledCredit` only when `sourceChainId != block.chainid`.
  Summing all accepted reports and adding the local series double-counts
  the canonical chain in the FLATTERING direction. The two terms are
  stored separately rather than pre-summed so the exclusion is visible at
  rest, and a mutation that removes the filter is killed by a named test.
- **Unarmed days are served as estimates with no `netEmission`, and are
  excluded from the lifetime cumulative.** The per-day `armed` flag has
  nowhere to live inside a running total, so an estimate folded into one
  becomes indistinguishable from a commitment.

**#1504 CLOSED — day 0 now means the first scheduled day.** Pre-launch
credits accumulate in `recycledCreditedPreLaunch` (read via
`getRecycledCreditedPreLaunch`) instead of `recycledCreditedByDay[0]`, so
the published series carries no day-0 caveat and `Ā`'s trailing fold is no
longer inflated by a stock at programme start. Bucket, cumulative and every
backing/availability figure are unchanged — only attribution moved.

The event decision is the part not to re-open: pre-launch credits announce
themselves through a SEPARATE `VpfiRecycledPreLaunch`, not a widened
`VpfiRecycled` and not a sentinel `dayId`. Chosen on FAILURE MODE — an
unrecognised event is omitted, whereas an unread flag is absent and absent
reads as day 0, which is the defect itself. Omission understates;
mis-bucketing inflates. A test asserts the old event is NOT emitted for a
pre-launch credit.

Two siblings (`creditCustodyRelocated`, `consume`) keep the day-0 label
deliberately — neither writes a day-keyed accumulator, so the day is an
informational label rather than an attribution; both now say so in-line.
The mirror side needed no change: a mirror's pre-launch value reports into
the availability cumulative but never into a day figure, which only widens
the already-intended `chainAttributedRecycled ≤ chainReportedRecycled` gap
(`LibVaipakam.sol` — the clamp baseline advances ONLY by accepted credit).

Scope limit, stated because the natural claim overreaches: this cannot
rewrite credits already taken. An in-place-upgraded chain keeps whatever
its day-0 slot holds; on a fresh deploy day 0 is clean by construction.

**The pre-cutover SCHEMA + read surface landed (#1349 M5); the PASS is
SPLIT OUT to #1523.** Migration 0047, the restore-converter registration and
the read-side union ship together and are inert with zero rows — an empty
table serves an empty pre-cutover history, which is truthful until a capture
exists. The operator pass was written and reviewed across three rounds, then
split: `ON CONFLICT DO NOTHING` (chosen to protect the intact-inputs
capture) makes every capture immutable, so a reorged, stale or
wrong-Diamond capture is permanent. `latest` → reorg hazard; `finalized` →
a delayed mirror report records a LOWER total that cannot be repaired; an
unverified `DIAMOND` succeeds emptily against a promoted replacement and
blocks the right capture on the same keys. One root cause, three faces.
#1523 designs versioned captures + an explicit promote instead. **Its
unfixed carry-over: `ARCHIVE_READY` proves a backup ran BEFORE the pass, when
the table was empty — a POST-APPLY backup must be required before demotion.**

Decisions from the shipped half, not to re-litigate:

- The table is **BORN-OFF-CHAIN** — archived and re-imported on restore,
  and deliberately absent from §6's clear-before-replay command. Every
  other `recycle_*` table is a chain-log fold that the replay rebuilds;
  these rows are recomputed from `getRecycleDayMetrics`, whose
  `dayCapThreshold18` input `setBroadcastDayCapThreshold` can overwrite for
  an already-finalized day on a demoted Diamond. After that a re-run yields
  DIFFERENT figures and the original is unrecoverable.
- **Event precedence is READ-TIME**, not a write rule: separate tables mean
  the preference is a property of the lookup, which nothing can violate.
  A shared table with a `source` column would have made it a rule about
  write order.
- **Every row carries `armed`**, resolved once from
  `getGovernorCommitState` and stamped on all of them. The pass FAILS
  CLOSED if it cannot read that — bare figures are the one outcome it
  exists to prevent. It honours the zero sentinel: `armedFromDay == 0`
  means NEVER ARMED, and a bare `day >= armedFromDay` is forbidden.
- `aBar` / `marginBps` are **NULL, not 0** — the getter does not return
  them, and a zero margin is a real, different thing.
- Operator-run rather than a Worker route: it needs chain reads and hand
  sequencing against a demotion, and `apps/indexer` is deliberately
  read-only and operator-key-free. It emits SQL and writes NOTHING on
  failure — but that is NOT enough on its own, and an earlier revision of
  this row said it was (Codex #1513 r7). A shell `>` TRUNCATES the target
  before node starts, so a re-run that then fails destroys the previous
  pre-demotion capture: the one artifact here that cannot be recreated.
  **Use `OUT=<path>`**, which writes a sibling temp file and renames only
  after a complete run. Stdout is for inspection and carries no such
  guarantee. `ON CONFLICT DO
  NOTHING` — the first capture, taken while the inputs were intact, is the
  record.

**TWO operator ordering requirements, and the second was missed until
Codex #1513 r8:**

1. Back-fill BEFORE any demotion or role migration (the getter's inputs).
2. **Deploy `ops/offchain-data-warm` BEFORE running the pass**, and
   confirm a nightly run has included `recycle_day_backfill`. No deploy
   script deploys that Worker — `deploy-{mainnet,testnet,chain}.sh` deploy
   the indexer and apply 0047 and stop — so following the canonical rollout
   creates IRREPLACEABLE rows while the live nightly is still running a
   table list that omits them. After a demotion makes regeneration
   impossible, a D1 loss in that window loses the capture permanently.
   The split-out pass (#1523) carries an `ARCHIVE_READY=1` acknowledgement
   for this, because it cannot observe the answer and a silent default is
   either an obstacle or a trap. **That acknowledgement is NOT sufficient
   on its own** and #1523 must close the gap: it proves a backup ran BEFORE
   the pass, when the table was still empty. Nothing yet requires a
   POST-APPLY backup, and the archive Worker runs only on its nightly
   03:17 UTC schedule — so a demotion inside that window leaves the rows
   unregenerable with their only copy in D1.

**(Historical note — why it was a separate slice, and the restore
classification is why.)** `check-table-classification.mjs` requires every
written table to declare its restore treatment, and the two classes get
OPPOSITE handling: replay-derived tables are CLEARED before the block-zero
replay, born-off-chain tables are IMPORTED from the archive. The event-fed
tables are purely replayable. Backfilled rows are not — they come from
`getRecycleDayMetrics`, whose `dayCapThreshold18` input a demotion can
overwrite, so they must be preserved and never regenerated. A table cannot
be half-cleared and the classification is per-table, so mixing the two
would guarantee one class the wrong treatment during exactly the incident
the classification exists for. The backfill therefore lands as its own
born-off-chain table in its own slice — and "prefer the event where the
two disagree" becomes read-time precedence rather than a write-order rule.
**The operator ordering requirement above is unchanged by this**: backfill
before any demotion or role migration.

**One addition beyond §9, decided rather than asked (delegated call,
recorded here).** M5 also publishes the unearmarked backing figure
(`balanceOf − recycleBucket`). Every other figure on this surface is
computed from stored COUNTERS, and counters cannot notice the tokens behind
them have left — which is exactly **#1460**. Its third condition (the
scheduled side short) is the one that decides whether a deployment
satisfying the other two is corrupted or merely eligible, and nothing
measured it. Publishing `platformRetained` without it would have let M5
absorb #1460's corruption invisibly; a dashboard is the worst place to be
silently wrong. **This MEASURES #1460 and does not close it** — the defect
stays a hard arming prerequisite (§M7 step 0) on its own slice, which is
also where proof that a real claim can REACH the bad state belongs (M5's
test drives the bucket above the balance directly, so it establishes the
view stays readable in the breached state, not reachability).

### M6 — Absorption channels 3–4 (RL-5's four-channel posture)

**E-2 spend-gated perks (#1204)** — ONE spend-gated perk charges
VPFI → `credit(…)` (RL-5's original text named TWO, priority routing and
listing visibility; the visibility boost was DECIDED against on 2026-08-31
and that instruction is SUPERSEDED — see the decision below and
`VpfiUsagePerksAndReferralDesign.md`); ratified (RL-5) to ride M2's release train. The gate
was `legal glance → per-perk build`; **the glance is DISCHARGED (owner,
2026-08-03) and the CHANNEL IS BUILT** — `PerkFacet.purchasePerk` pulls
the spend from the buyer's vault, re-stamps their discount accumulator,
and credits the bucket under the appended `SpendGatedPerk` source, on the
same pull → rollup → credit ordering the notification tariff uses.

What is deliberately NOT built is any perk's EFFECT. **One of the three
open decisions is now settled: the listing-visibility boost does NOT ship
(owner, 2026-08-31) — the neutral-book ethos wins.** A perk may change
what its buyer gets, never what other participants see; position in a
shared view is not purchasable. That leaves **priority solver routing**
as the spend-gated perk, and the remaining decisions (prices, referral
sizing) are pricing rather than shape. The facet sells ENTITLEMENTS and a
consumer reads them when that perk's own behaviour is built. Price zero (the deploy default) means a perk is not
for sale, so the channel ships dark and each perk is armed individually:
those decisions became configuration rather than code, and nothing here
presumes them.

Two governance-vs-buyer edges are closed in the facet rather than left to
operator discipline, because both are cases where the honest-operator
assumption is doing the work. A purchase settles on the terms the BUYER
signed — a stated ceiling on the total charge and the exact entitlement
being bought — so a re-price or a re-shape between signing and mining
fails the purchase instead of substituting terms. And a perk's MODE
(timed vs counted) freezes at its first sale: entitlements are per-holder
records no setter can walk, so flipping the mode would strand holders on
a basis the perk no longer reads, and flipping back would revive expiries
meant to be gone. Price stays adjustable and the perk stays withdrawable
— including while the protocol is PAUSED, which is when withdrawing an
armed channel is most wanted and where a `whenNotPaused` setter would
have taken the lever away. Only the meaning is frozen; a new meaning
takes a new `perkId`, and those are free.

§6 counts perks complete in a DECIDED state, and **as of 2026-09-07 that
state is reached**: the absorption half is built and crediting, and the two
remaining decisions are settled (owner) — **prices need no decision to
SHIP** (price zero is the deploy default and means "not for sale", so
pricing is an ARMING action; **priority solver routing is armed first and
alone**), and the **referral half is DEFERRED for Phase 1**, a recorded
deferral being a decided state rather than an omission. **#1204 therefore
no longer gates this programme.** What remains is per-perk EFFECT work and
the deferred referral, which belong on their own cards outside the
recycling umbrella.

**#1569 C3 keeper allocation — ARMED (2026-08-31).** The per-chain
`keeperAllocate` instruction had ridden the wire since B2 with no
consumer: Base hardcoded it to `0` in `LibMeshFunding._stampOne` and the
mirror stored it on the day record without reading it. It is now set per
destination by `RewardAggregatorFacet.setChainKeeperAllocateBps`
(ADMIN + `onlyCanonical` — a mirror must not grant itself keeper budget,
which is the card's load-bearing qualifier), SIZED from that chain's
REPORTED DAY INFLOW (`chainDailyRecycledCredit[day][chain]`) per the
ratified §3.5 formula — with the local commit acting only as the CAP,
bounding the earmark to the headroom it leaves in the chain's availability
— charged beside the commit through its OWN ledger slot
(`chainKeeperAllocDebited`), and applied on arrival into
`recycleKeeperBudget`.

**Two limits of the shipped behaviour, recorded so a maintainer does not
read more into it** (Codex #2031 r10). First, it only runs on a day that
HAS claim demand: `resolveAndStampDayFunding` returns early when the day's
coupled target or both global interest halves are zero, so a pure-inflow
quiet day stamps nothing at all — the inflow sizing removes the dependence
on the SIZE of demand, not on its existence. Second, the numerator is a
mirror-reported figure, so a mirror can shift unattributed cumulative
headroom into a single day and accelerate its own earmark; the availability
clamp still bounds the total, so this changes the allocation MIX and its
timing rather than letting a chain exceed what it holds. Both are tracked
for the design pass rather than patched unilaterally — the sizing rule has
already moved twice under review. Zero — the deploy default — instructs nothing.

**DECIDED 2026-09-07 (owner) — #2047 takes BOTH fixes, in this shape, and
runs AFTER #1566 with the M4 follow-up rather than on the critical path**
(neither limit is a solvency bug — the availability clamp holds in both —
so this is correctness-of-shape work, not a fund-safety blocker):

- **The demand gate is DECOUPLED, not loosened.**
  `resolveAndStampDayFunding` early-returns when the day has no claim
  demand, and the keeper stamp sits downstream of that return, so a chain
  that absorbed receipts on a quiet day earmarks nothing. That is a
  COUPLING defect rather than a sizing one: §3.5 already establishes the
  earmark as *a separate draw with its own Base-side ledger term*, so it
  gets its own resolution step inside the same finalization and the same
  broadcast. "One authority, one message" is preserved; only the
  dependence on another concern's precondition is removed.
- **The mirror-reported numerator is BOUNDED, and the authority does not
  move.** Base cannot independently observe a mirror's local receipts, so
  demanding a Base-observable numerator would mean either abandoning
  "deep chains fund their own housekeeping from local receipts" — the
  point of §3.5 — or building a new attestation path for a non-solvency
  concern. Instead the per-day ATTRIBUTION is capped, so cumulative
  unattributed headroom cannot be compressed into one day. The quantity
  the finding names as unbounded — the allocation MIX and its TIMING —
  becomes bounded, while the availability clamp continues to bound the
  total.

  ⚠️ **The cap must apply to the WHOLE accepted daily numerator, not to a
  catch-up term beside an uncapped "own reported credit"** — an earlier
  revision of this bullet said "its own reported credit plus a bounded
  catch-up rate", and that split does not bound anything. Base has no
  trusted way to tell the two apart: `LibVpfiRecycle.recordChainRecycled`
  accepts `min(forDayReported, reported - attributed)` and **the mirror
  supplies both terms**, so a mirror holding accumulated headroom simply
  labels all of it as today's own credit and walks around a limit placed
  only on catch-up — reproducing the exact one-day allocation-mix shift
  this decision exists to remove. So: **one Base-independent ceiling on the
  total accepted per day**, or authenticated per-day absorption buckets.
  The design pass picks between those two; it may not reintroduce a
  mirror-supplied split.

**NOT `chainConsumedRecycled`**, which an earlier revision of this line
said and which the implementation deliberately rejects (Codex #2031 r2).
That counter is one half of `outstanding + retired == consumed`, and only
the claim commit enters the retirement lifecycle — so charging the earmark
there breaks the identity on the first non-zero allocation and leaves the
difference as phantom consumption suppressing the chain's availability.
The counter's own storage doc names this trap for the C2 repatriation
draw; the earmark is the same class of non-claim draw. It is also
**bounded by the headroom the commit leaves** (r3), since it is a second
draw on one bucket rather than a haircut on the commit.

Arming it required a facet split first, and that is worth recording:
`RewardAggregatorFacet` had **32 bytes** of EIP-170 headroom, so the ~96
bytes of stamping did not fit. The broadcast cluster moved to
`RewardBroadcastFacet` along the seam the facet's own header already drew
("separated from finalizeDay so finalization stays cheap"), freeing ~5.3KB.
A pure relocation: every code line identical, storage and selectors
unchanged.

**#1219 service bonds** — legal glance DISCHARGED **for the no-yield
refundable-deposit shape** (fork A in full, C's deposit half; **C's
non-refundable arming-fee purchase is a separate legal shape needing
its own bounded glance or recorded owner approval before the FEE IS
ARMED** — the mechanism may be built and shipped dark meanwhile).
**All four owner decisions are RATIFIED (2026-09-07): fork C; the
capacity terms as proposed (4× ceiling per `(role, address)`, no minimum
bond, clamp on any capacity reduction, with the free tier sized per
ACTION CLASS); unbond option (i), immediate; and C's fee as a SHAPE —
governance-set with a positive floor enforced in code, armed only after
the fee-shape glance.** The deciding argument for C was architectural:
its fee is the same pull → rollup → `credit(…)` shape `PerkFacet`
already runs through the recycle chokepoint, so C adds a second CALLER
to a reviewed mechanism rather than inventing one, and it restores the
permanent half of this card's temporal+permanent sink that (A) drops;
slash path →
`credit(ServiceBondSlash, …)` **only if a slash predicate is ever
ratified** — the #1219 design's selectable forks ship with NO slash
path (bonds gate capacity only), which is a done state of the §6 gate,
not a pending one. **The #1219 legal glance IS discharged** (the
ratified no-yield refundable-deposit shape, per the design's owner
decisions — superseding this plan's earlier "NOT discharged" note):
the enum slot stays reserved with no call site because no confiscation
predicate EXISTS, not because legal review is pending. ~~What remains open
on #1219 is the four-decision owner gate~~ — **SUPERSEDED 2026-09-07: all
four are RATIFIED** (fork C, capacity terms as proposed, unbond option (i),
C's fee as a governance-set shape with a positive floor in code). The only
gate then open was the fee-shape legal glance, which gates ARMING the fee
rather than building the mechanism — **discharged 2026-10-18** by the owner's
recorded approval of the fee shape (fixed bounds of 0.5%–10%, PR #2556). **And if
a predicate is ever ratified, EVERY slash settles through the design's
epoch-aware per-token/set-aside settlement path — uniformly; the live
single-token `credit(ServiceBondSlash, …)` API never carries a slash**
(an earlier revision of this instruction excepted the current token,
but adjudication and settlement are separate transactions and a
rotation can land between them — the live API would then check the
replacement token and credit the single live bucket, the exact
corruption the design forbids). `ServiceBondSlash` survives as the
classification the settlement event carries.

### M7 — Activation ceremonies (runbook, not code — nothing is real until this)

GovernanceRunbook gains a recycling section, executed in order:

0. ⛔ **PARTLY resolved — claim-time separation is enforced; the FUND-SAFETY
   half is NOT, and is open as #1566. Do not read this step as discharged.**
   The runbook states the same gate as "NOT yet discharged"; that is the
   operative status. What follows describes the half that DID land.
   `RewardClaimFacet` requires a claim's FRESH components to fit in
   `balanceOf − recycleBucket` before anything transfers, reverting
   `InteractionRewardBackingShort(requiredFresh, backingRoom)` when they do
   not. It REVERTS rather than truncating, and that distinction is
   load-bearing: the 69M cap may truncate because `remaining` is monotone
   non-increasing, so its trimmed remainder is unfundable forever, but
   `backingRoom` RISES when a remit lands while the claim legs have already
   consumed the entitlement — so truncating would delete value that was
   about to become payable, trading a books-corruption defect for a
   value-loss one. Verified rather than reasoned: a probe that truncates,
   restores funding and retries finds nothing left to claim. Reverting is
   also what §4a already promised for an unfunded chain — "recoverable
   back-pressure, never lost value". The recycled component is never capped — it cancels
   out of the invariant algebra, so at fresh exhaustion the recycled term
   still pays, which is the promised steady state.
   `RewardAggregatorFacet`'s enforcement comment is corrected in the same
   change, and `RewardClaimBackingSeparationTest` asserts the post-state
   `balanceOf >= recycleBucket` across a **paying** claim — the assertion
   whose absence let this survive. The imprecision this row used to record —
   per-loan borrower-LIF custody sharing the balance with no running total —
   was **overtaken by #1555 review**. The LIF half is real: #1352 retired the
   peg-custody origination path and every surviving write to
   `borrowerLifRebate[...].vpfiHeld` in `src/` assigns ZERO — scoped to the
   custody storage deliberately, since `MetricsFacet` copies the slot into a
   memory summary where it reads non-zero for a grandfathered loan, so the
   broader "no non-zero `vpfiHeld` assignment anywhere" phrasing fails a
   literal source sweep. So that term is zero on a deployment originated from
   current source (and non-zero on one UPGRADED from pre-#1352, where custody against
   loans open at the upgrade is spendable as reward and the borrower's later
   settlement then reverts or leaves them unpaid).
   **But the headroom is NOT exact even on a fresh deployment.** Review kept
   identifying further owners of the Diamond's VPFI balance — the list grew in
   every round it was declared complete, so no total is quoted here — and only
   `recycleBucket` is subtracted; the others found so far are `treasuryBalances[vpfi]`,
   `rewardEmissionsBudget`, `keeperRewardBudget`, a live swap-to-repay
   intent's `custodialCollateral`, and liquidation `fallbackSnapshot` custody
   funded VPFI payroll streams (plus the grandfathered LIF term; the Full
   tariff's `C*` is covered since it credits the bucket). **Two of those are USER COLLATERAL**, which makes
   this a fund-safety item rather than an accounting one — a reward payout
   drawing on them spends a borrower's collateral. **That half is now #1566. Its code is complete on `main` (#2459, #2489, #2521); the gate is satisfied per Diamond only once that code is deployed there and its reward-custody cutover has run (`GovernanceRunbook.md`, Gate A).**
   #1498 reads `closed / completed` and is NOT evidence of anything: it was
   auto-closed by #1555's `Closes #1498` when #1555 landed only the
   de-duplication half, and #1498's own last comment records that close as wrong
   and re-files the fund-safety half as #1566 — a successor rather than a reopen,
   because #1498's title names a remedy review refuted (a
   `borrowerLifCustodyTotal` aggregate cannot be built; every surviving write to
   `borrowerLifRebate[...].vpfiHeld` assigns zero, so it could only ever count
   zero). Its root is shared with #1434 prerequisite 1 (payout bounded by
   un-earmarked BALANCE rather than by funding DELIVERED FOR REWARDS), and the
   delivered bound closes both. **Anyone checking this gate by opening the card
   this row used to name will read a green label over an open fund-safety
   defect** — which is why the pointer is corrected here rather than left to be
   rediscovered. #1555 landed the other half — collapsing the three
   inlined copies of the headroom arithmetic into the one definition the
   owning library exports, since the copies agreed on the arithmetic and had
   drifted on the prose, which is what produced the stale claim.
   **The `BACKING --> ARM` edge in §4 stays, and it is satisfied only per
   Diamond.** An earlier revision of this line called it "discharged, not
   deleted", which read as permission to arm. The claim-time half is done, and
   the fund-safety half (#1566) is code-complete on `main`. But a merged fix on
   a Diamond that does not run it leaves the edge live for that Diamond.
   Arming such a Diamond lets a reward payout draw on borrower collateral.
   Assert the deployment per chain (`GovernanceRunbook.md`, Gate A).

   > **#1434 P1-a (delivered-fresh RECEIPTS) — design record.** The first
   > attempt built the bound out of two lifetime cumulatives and ONE baseline
   > (a payout snapshot taken at arming) and was **withdrawn**: baselining one
   > side of a subtraction let funding delivered AND spent before arming read
   > as reusable headroom — an OVER-statement, the one direction the design
   > had claimed impossible. What ships instead counts only
   > **armed-attributable, composition-known** deliveries, with no baseline on
   > either side, and publishes an `uncounted` companion so every exclusion is
   > visible rather than silent.
   >
   > Two consequences worth carrying forward:
   >
   > 1. **The wire must eventually carry the per-remit ARMED FRESH DISPATCHED
   >    figure.** `_planDay` decides armedness per day but a remit carries one
   >    summed amount, so a batch straddling `D*` cannot be apportioned at the
   >    receiving end and is refused whole (a deliberate under-count). Put it
   >    on the **§2f.4 tag evolution P2 already requires** — not a second tag.
   >
   >    **This row first said Base "already computes the figure
   >    (`st.armedFresh`) and stores it on the reservation" — that is FALSE**
   >    (Codex #1565 r1). `armedFreshFull` is the PRE-clamp commitment retired
   >    at close, not what shipped: `RewardRemitLedgerTest` asserts
   >    `r.armedFreshFull > r.fresh` directly. The wire needs a NEW
   >    accumulator — the armed subset of the dispatched `p.fresh` — because
   >    `st.fresh` includes unarmed days and `st.armedFresh` is pre-clamp.
   >    Transmitting `armedFreshFull` would over-state a mirror's backing by
   >    the clamp residual. Full correction in the design record's **§2h**
   >    (#1565), which — after three review rounds and SIXTEEN confirmed P1s —
   >    deliberately holds the verified problem statement and a **constraint
   >    set**, NOT a design. P2 is a subsystem whose wire is **at least three**
   >    paths (the day broadcast, the remit, and R4's mirror→Base fresh-return
   >    — independent messengers, decoders and rollouts). **Treat three as a
   >    FLOOR, not a budget** (Codex #1573 r9 P2): §2h re-opened the
   >    conversion's authenticated input, and its leading shape — a
   >    mirror-authenticated quote — likely adds a fourth. Planning that
   >    budgets exactly three would omit that transport.
   >    **The lapse decision that gated it is RATIFIED** (#1571, 2026-08-04):
   >    a mirror-local permissionless lapse, recorded in §2h as R1-R6 — two
   >    authenticated per-side amounts; a permissionless lapse; a dispatch
   >    cutoff strictly earlier than it; a **dedicated fresh-return** recovery
   >    (NOT M4 C2, which cannot reach a fresh-booked compensation); the
   >    per-day schedule authenticated in BOTH domains; and **R6**, a per-chain
   >    bound on how many compensations can be stranded at once.
   >
   >    **How the mirror obtains Δ is NOT settled** (Codex #1573 r9 P1). This
   >    line previously said "with the mirror deriving Δ locally", which was
   >    R1's original mechanism and is now **withdrawn** — dividing the
   >    delivered amount by uncapped local interest prices against an
   >    obligation the mirror will not pay. Two authenticated per-side amounts
   >    remain ratified; the conversion's authenticated input is open in §2h.
   >
   >    **The operative rules of R6 and its sub-rules are NOT summarised here
   >    — read §2h** (Codex #1573 r8 P1 ×2). This summary previously carried
   >    R6's clearing condition and R6a's recording duty in full, and both
   >    were corrected in §2h while these copies stayed as written — so the
   >    summary told an implementer to lock the gate after the first
   >    successful compensation, and to require an exact loss figure that is
   >    unavailable by construction. A summary that restates operative rules
   >    will be wrong one round after the rules move; this one now states
   >    only what R6 is *for*.
   >
   >    Two properties of R6 are worth carrying at this level because they
   >    are routinely misread: it bounds the **STRANDING, not the user
   >    loss** — never cite it as a cap on user harm — and it *suppresses the
   >    very deliveries the counters observe, so the lapse terminal has to
   >    instrument itself* rather than relying on delivery-side counters.
   > 2. **The PAID side is not derivable from the splits today**, which is why
   >    P1-a is receipts-only. A loan-side-capped split keeps `armedFresh`
   >    whole (so the full commitment retires) while `total` sheds the
   >    capped-off part, so no combination of the returned fields is the armed
   >    fresh actually paid. `interactionPoolPaidOut` is not a substitute — it
   >    mixes legacy-schedule and armed payouts, and no baseline separates two
   >    sources inside one cumulative. P1-b lands it at the payment site,
   >    where the figure exists.
   *The forensic account below is retained as the historical record of the
   defect and of how its framing was corrected twice (r17 → r19/r20). It
   describes the PRE-FIX code.*

   ⛔ **#1460 was BOTH already reachable on an unarmed deployment AND a hard
   arming gate. Those are not alternatives, and r17 wrongly replaced the
   second with the first (#1457 r19).** THREE conditions, all satisfiable
   before arming:
   - `recycleBucket` is non-zero — `LibNotificationFee` credits it with no
     arming and no fee-entitlement gate (its own comment: "the first live
     non-forfeit absorption class");
   - the claim is scheduled-only — the only kind an unarmed deployment serves,
     since `_dayPoolHalves` returns a zero recycled half while unarmed;
   - **and the scheduled side is short**: unearmarked balance
     (`balanceOf − recycleBucket`) is less than the scheduled payout. This
     third term is necessary and r17 omitted it — with ample unearmarked
     funding the claim pays and `balanceOf >= recycleBucket` still holds, so
     the books stay covered. A non-zero bucket plus a scheduled-only claim is
     NOT sufficient on its own.
   So it is live on any deployment that has absorbed notification fees AND is
   thin on unearmarked scheduled funding — a condition nothing currently
   measures, which is its own reason not to wait. What arming adds is not
   reachability but VISIBILITY: recycled claims begin, and one fails over a
   shortfall an earlier scheduled claim caused. It remains a hard arming gate
   (`BACKING --> ARM`, §4) because arming over an existing corruption converts
   quiet book damage into user-visible claim failures — but do not read that
   gate as permission to wait for the ceremony.
   The mechanism: `RewardClaimFacet` debits `recycleBucket` by a claim's
   **recycled** component only, then transfers the **aggregate** out of the
   same fungible balance without checking that the non-recycled part fits
   in `balanceOf − recycleBucket`. So a scheduled-only claim on a chain
   holding recycled custody spends the custody backing the recycled pool.
   Nothing is paid to the wrong party and nothing is lost — the books stop
   being true: the bucket then claims more than it holds, and a LATER
   recycled claim fails instead of the scheduled one having failed for want
   of scheduled funding. The un-earmarked-balance shape already exists at
   `InteractionRewardsFacet` (the expiry sweep) and is simply absent from
   the claim path; `RewardAggregatorFacet` currently states the separation
   as enforced, which it is not; no test asserts it across a **paying**
   claim; and `ops/mesh-watcher` reads no `balanceOf`, so it cannot see the
   shortfall either. **Arming does not make the corruption
   reachable — it is reachable now (see the opening of this step). What
   arming adds is a party that NOTICES: recycled claims begin, and one of
   them fails over a shortfall an earlier scheduled claim caused.** This
   sentence claimed reachability until #1457 r18, ten lines below the
   correction, which is the same deferral licence in the same step. It sits
   above the arming step because arming over an existing corruption converts
   quiet book damage into user-visible claim failures, not because arming is
   what creates it. Closing it means the separation
   enforced at claim time AND asserted across a paying claim — not only at
   the credit chokepoint.

1. **Arm the governor** (`armedFromDay`) once M1b gives absorption a
   live feed — **AND only while reward claims are Base-only / dark on
   mirrors, or M3 (Phase B′) is complete AND #1434 has made mirror
   settlement reachable** (the second gate below; the §4 dependency
   graph carries it as the dedicated `ARMGATE` node, so planning derived
   from the graph cannot schedule `D*` straight off M3). Note the
   dark-mirror branch is unchanged and does **not** require #1434 —
   arming with reward claims dark on every mirror was always permitted,
   and `ARMGATE` keeps that disjunct. Only the M3 branch gains the
   settlement-reachability condition.

   **#1460 is a SEPARATE graph node (`BACKING`), not a disjunct of
   `ARMGATE`** — deliberately, because it constrains BOTH branches. A
   dark-mirror arming is not exempt: Base itself pays scheduled and
   recycled claims from one fungible balance, so the corruption is
   reachable there too. Folding it into `ARMGATE` would let the
   dark-mirror disjunct satisfy the gate while the defect stood, which is
   exactly the reading this graph is meant to prevent. `BACKING --> ARM`
   is an unconditional hard edge, and since this plan treats the graph as
   a scheduling source, that is the form that stops a planner arming with
   every graphed predecessor satisfied. **That edge stands, and step 0 now agrees with it
   (#1457 r19/r20):** #1460 is a hard PREREQUISITE for arming *and* already
   reachable without it. (This paragraph referred to "step 0's 'not an arming
   gate' framing" until r20 — but r19 had already rewritten step 0 to state
   both, so the reference described text that no longer existed. The framing
   it was reconciling was r17's, not step 0's.) The edge governs sequencing; reachability
   governs urgency. The error r17 introduced was treating them as mutually
   exclusive — dropping the gate in order to assert the urgency. `RL3KNOB` and `FEE` continue to
   hang off the weaker `GATE`, which #1434 does not affect. Arming with active mirror
   claims and no mesh produces exactly the §2 failure set (mirror
   buckets invisible to global `Ā`, Base over-remitting, the #1331-class
   drift becoming economically real). The runbook entry carries this
   gate as a precondition checklist item, not prose.

   > **SECOND ARMING GATE — #1434 must land first (added by M3 B4-b).**
   > "M3 complete" is necessary but NOT sufficient. Arming is the single
   > switch that starts creating per-chain commitment reservations on
   > mirrors, and while the mirror armed-day pricing halt STOOD
   > (#1434, since CLOSED — the halt was lifted by P1-b), a mirror could
   > RESERVE what Base instructed but had no user-reachable way to
   > RETIRE it — claims, forfeits and expiry all priced through the
   > halted path, so its settlement totals stayed at zero. **This gate is
   > now DISCHARGED**; the paragraph is kept for the reasoning. Base's spare-capacity figure for that chain (the §3.6a
   > availability formula) WOULD then have been **permanently lower, by
   > the accumulating stock of commitments that would have been RELEASED
   > un-spent but could not be** — while the chain's bucket stayed
   > untouched, and the mesh degraded
   > toward "Base funds everything" — precisely the waste B3 removed
   > from Base's own books, re-entering through the mirror end. It was
   > recoverable (the totals are cumulative, so settlements after the
   > halt lifted close the backlog) rather than a permanent wedge, but
   > it silently negated B3 for the whole window, and `D*` is
   > irreversible once set. **So: #1434 had to land before `D*` was
   > chosen — it did, and this gate is discharged.**
   >
   > **State the defect as a SHORTFALL, and scope it to RELEASES** (Codex
   > #1439 r2, r5, r6). Three qualifications, all load-bearing for anyone
   > building monitoring against this paragraph:
   >
   > (a) An armed day only moves the figure if it creates a **nonzero
   > mirror-local instruction** — `resolveAndStampDayFunding` books
   > nothing when the coupled target or both global denominators are
   > zero, and `_stampOne` leaves `chainConsumedRecycled` unchanged for a
   > mirror with no local commitment.
   >
   > (b) The absolute figure **need not fall at all**: a mirror that keeps
   > absorbing ratchets `reported` upward and can offset or exceed the
   > instruction. **An alert keyed on "availability fell" is wrong.**
   >
   > (c) **Only RELEASES restore capacity — not retirement generally.**
   > `LibVpfiRecycle.mirrorAvailRecycled` implements the §3.6a formula and
   > never reads
   > `chainRetiredRecycledCommit`. A claim that CONSUMES its commitment
   > advances retirement while availability stays exactly as low, because
   > those tokens really left the bucket — pinned by
   > `test_E2E_ConsumedCommitmentRetiresWithoutRestoringAvailability`. So
   > what #1434 unblocks, in capacity terms, is the forfeit/expiry
   > **release** path specifically, and a flat-RETIREMENT signal would
   > fire during perfectly healthy paid settlement.
   >
   > **Two DIFFERENT questions, two different signals — do not conflate
   > them** (Codex #1439 r6 + r7; an earlier draft of this paragraph did,
   > and would have produced a permanently-firing alert):
   >
   > - *How much capacity came back?* — the **release** subset, per (c)
   >   above. Only releases restore availability.
   > - *Is settlement STUCK?* — the **outstanding reservation**,
   >   `chainOutstandingRecycledCommit[c]` (B3's `consumed − retired`),
   >   staying positive while `retired` stays flat over a window.
   >
   > `consumed − released` is NOT a backlog measure: a perfectly healthy
   > mirror that pays claims and simply has no forfeits or expiries keeps
   > it positive with `released` flat forever, so an alert keyed on it
   > fires continuously on normal paid settlement. Retirement is what
   > distinguishes settling from stuck; releases quantify how much
   > capacity that settlement gave back.
   >
   > **B4-c's condition**: `outstanding > 0` AND `retired` unchanged
   > across the window — deliberately NOT "outstanding is growing".
   > Growth stops on its own once Base exhausts that mirror's reported
   > capacity and `_stampOne` has nothing left to instruct; the stuck
   > state persists after the backlog plateaus, so a growth-keyed alert
   > would clear precisely when the condition became permanent.
   >
   > **That condition is NECESSARY, not SUFFICIENT** (Codex #1439 r8). A
   > perfectly healthy mirror that simply had no claims, forfeits or
   > expiries fall due in the window satisfies both halves: commitments
   > legitimately stay reserved until a user or horizon event retires
   > them. Alerting on it alone produces persistent false alarms on a
   > quiet chain. **B4-c must add a settlement-EXPECTED qualifier** —
   > either evidence that settlement was eligible or attempted (claimable
   > entries present, or an RL-3 horizon reached) or a deadline tied to
   > when retirement was due. Choosing that qualifier is B4-c design
   > work, not a wording fix, and is tracked on #1442; this paragraph
   > deliberately stops at the necessary condition rather than
   > pre-committing the alarm.
   >
   > *Evidence, stated precisely.* The DECAY is proved end-to-end by
   > `test_E2E_ArmingWithoutMirrorSettlementDecaysBaseAvailability` in
   > `MeshThreeChainE2ETest`: two armed days, strictly growing
   > outstanding, strictly falling availability, zero retirement on both
   > sides of the wire, mirror bucket untouched. The MECHANISM — that
   > every mirror settlement path (claim, forfeit, RL-3 expiry) priced
   > through `_dayPoolHalves`, which THEN returned `halt` on any mirror
   > armed day (P1-b has since narrowed that to `!stamped`), and that
   > `_entryWindowSplit` derives its recycled share from the cumulative
   > accumulator that broke on the same halt — is established by reading
   > those paths, and `RewardRemittanceFacet`'s
   > consume/release are `onlyCanonical` so they do not provide an
   > alternative route. The stronger counterfactual "lift the halt and
   > retirement happens" was NOT constructible when this was written: the
   > armed-day mirror claim path had never been reachable, and #1434's own
   > two prerequisites were what would make it pay. **Both have since landed —
   > the zeroed-day pricing ladder in P2-w3, the delivered-fresh bound in P1-b,
   > which then lifted the halt.** The counterfactual is therefore now
   > CONSTRUCTIBLE, which is not the same as constructed:
   > `ShareOfPoolClaimWalkTest.test_P1b_MirrorArmedDayDefersUntilDelivered`
   > shows an underfunded day DEFERRING and a funded one PRICING, which is the
   > deferral half; it does not drive a mirror claim through the RECYCLED
   > side of retirement, so "lift the halt and the recycled ledger retires"
   > remains unproven. That gap is
   > **#1878**. Its own limits are narrower than the mesh test's and worth
   > stating exactly: it DOES fund — `setArmedFreshLedgerRaw` in the later
   > phases is what separates a clearing deferral from the old halt — but
   > `_armedDay` stamps a fresh half only. The fixture DOES
   > retire the reward entry — the walk claims the funded window, advances the
   > entry's cursor to its end day and marks it processed. What it never
   > retires is the RECYCLED outstanding-commitment ledger: a zero recycled
   > half reserves nothing, so there is no recycled reservation for the walk to
   > draw down or release. Saying "no claim is driven to retirement" overstated
   > that into the entry itself and would send a reader looking for a gap that
   > is not there. The "delivers no funding,
   > cannot tell a halt from a deferral" caveat belongs to the MESH fixture
   > (Codex #1439 r1) and was carried here in error.
2. **RL-3 horizon knob** — `setRewardClaimHorizonDays` is a LOCAL write with no broadcast, so it must be scheduled and read back on EVERY reward chain; Base alone leaves mirrors at the zero/dark default while the ceremony looks complete. And only after BOTH ratified RL-3 UX safeguards
   are verified live: the free-channel pre-expiry notice (in-app
   notification center) **and the claim-center countdown surface**
   (users must see when claimable rewards become terminally sweepable —
   notice alone does not satisfy the ratified safeguard), **AND under
   the same mesh gate as arming: rewards Base-only/dark on mirrors OR
   M3 complete** (mirror expiry credits land in local buckets that Base
   can neither count in `Ā` nor consume until B′ — activating the
   horizon on live mirror reward chains without the mesh reproduces
   the arming failure mode). The ≥90-day grandfather window starts at
   activation.
   ⛔ **AND #1499 closed** — the expiry-horizon predicate
   (`_userClaimFundingNeedView`, shared by the sweep gate and the
   countdown mirror) does NOT apply the #1460 claim-time backing
   condition. Inert while `rewardClaimHorizonDays == 0`, which is why it
   is a knob precondition rather than a merge blocker; setting the knob
   is exactly what makes it live. Armed over the divergence, the horizon
   accrues against claimants whose claims REVERT for want of backing,
   and restored funding lets the next sweep expire them on that stale
   elapsed time — consuming the very notice window the two safeguards
   above exist to guarantee. Deferred out of #1497 after three in-flight
   alignment attempts were each subtly wrong (all with green suites);
   the fix is one shared derivation across the three sites plus a
   property-test matrix, and should land with **#1566** (#1498 is its auto-closed predecessor — see §M7 step 0; sending this matrix to #1498 files it against a closed card).
2b. **RL-3's precondition list includes #1566**, not only #1499 — the horizon knob is separately gated and can be set ad hoc later, so a gate carried only on ARMING (§M7 step 3) does not bind it. While payouts are bounded by un-earmarked BALANCE, the sweep moves more value through a fungible balance whose other claimants include user collateral, so enabling RL-3 ahead of #1566 widens the exposure the arming gate holds shut.
3. **RL-4 weights** — stay `[keeper 0, reserve 10000]` absent a keeper
   funding need.
4. **`feeEntitlementEnabled`** — only at the M2 joint-cutover gate,
   **which includes PR-6 (#1354) as a hard dependency**: with Full
   enabled before the settlement sweep lands, a lender could pay `C*`
   at origination while every yield-fee site still ignores the lender
   Full stamp — collecting the tariff without delivering the purchased
   +10% discount. Gate = PR-2 + PR-5c live + PR-6 live + `D*` armed.
   **NOT asserted by PR-9/#1356** — an earlier revision of this line said it
   was. #1356's deploy-assert pins `feeEntitlementEnabled` OFF on a fresh
   deploy and observes no settlement path; `setFeeEntitlementEnabled` checks
   only the chain role. Every part of this gate is a MANUAL readback on the
   target Diamond (GovernanceRunbook M7 Step 1). **PR-6 IS live**:
   #1354/#1381 delivered the repayment and early-close families, and #1947
   closed the rest on 2026-08-26 — the five recovery entry points and
   refinance's stored-lender keying. (The prepay-SALE terminals were listed
   here once and are REMOVED — the borrower's residual bears that fee, not
   the lender.) This paragraph said "PR-6 is NOT live" until 2026-09-01,
   contradicting the status banner at the top of this document; an operator
   reading the activation section rather than the banner was told the
   settlement-sweep prerequisite was undischarged (Codex #2031 r7).
   > **ORDERING SUPERSEDED (r4, see the §1a M7 row):** with PR-6
   > (#1354/#1381) landed for the repayment and early-close families **and
   > #1947 having closed the rest on 2026-08-26**, the protective intent of
   > "`D*` armed" as an
   > enablement precondition is met differently — the ceremony now runs
   > **enable `feeEntitlementEnabled` → unstamped-scan/readback → arm
   > `D*` LAST** (with a multi-day propagation buffer). Enabling before
   > arming is safe (pre-`D*` days keep the legacy #1008 cap) and
   > closes the scan-staleness window: while enablement is off, plain
   > canonical originations skip stamping, so a loan accepted between
   > the scan and enablement would reach `D*` unstamped and uncapped.
   > **SUPERSEDED by implementation (see §1a):** the original
   > "configure the same `shareOfPoolCutoverDay` on every reward chain
   > before Base arms" step no longer exists as per-chain
   > administration — `RewardAggregatorFacet.setGovernorCommitArmedFromDay(D*)`
   > IS the cutover: one canonical-only, one-shot, future-day-only Base
   > call (a mirror-chain or duplicate call reverts). The setter itself
   > only writes Base storage and emits `GovernorCommitArmed` — it does
   > NOT invoke the messenger. `D*` reaches a mirror in-band with the
   > first application of a finalized day's kind-5 broadcast after arming
   > — **applied or not** (#1944): a replay of an already-applied day takes
   > the idempotency branch, which DOES install `armedFromDay` when the
   > mirror has none, so a pre-arm delivery no longer spends that day for
   > propagation and a not-yet-applied day is a preference rather than a
   > requirement.
   > The all-chains-consistent property this paragraph wanted is
   > delivered by that propagation, gated by a per-mirror **readback of
   > `governorCommitArmedFromDay`** once the next new-day broadcast has
   > applied — the checklist item is that readback, not "configure each
   > chain" and not the setter call alone. **Mesh/dark precondition
   (same as governor arming and RL-3):** Full enablement on
   reward-active mirrors before M3 would strand `FullTariff` credits
   in mirror-local buckets Base can neither count in `Ā` nor fund
   from — so `feeEntitlementEnabled` additionally requires rewards
   Base-only/dark on mirrors OR M3 complete (or Full is explicitly
   limited to Base until B′ lands).
5. Deploy asserts (M2 PR-9) wired into `predeploy-check.sh`.

### M8 — Docs housekeeping

Assemble the pending release-note fragments — the `1217-*`/`130x-*`
families AND the post-plan implementation wave (`1346-*`–`1356-*`,
`1383a-*`/`1383b-*`, `1384-*`, `1391-*`, `1392-*`, and the Phase B′
mesh family `1222-b1-*` through `1222-b2d2-*` — fragments are named by
their **card**, #1222, not by the implementing PR numbers — as present
under `docs/ReleaseNotes/unreleased/`);
TokenomicsTechSpec edits ride each implementing PR; whitepaper
reconciliation (#882) when that copy is next touched.

## 4. Dependency graph

```mermaid
flowchart LR
  D1{{"D1: tariff formulation<br/>(a) §4.2 vs (b) rev 15"}} --> M2
  M1a[#1346 M1a flat tariff] --> M1b[#1346 M1b custody re-route]
  M1b --> ARM[M7.1 arm governor]
  GATE{{"mesh/dark gate:<br/>mirrors dark OR M3 complete"}}
  M3 -.-> GATE
  ARMGATE{{"arming gate:<br/>mirrors dark OR<br/>(M3 complete AND #1434)"}} --> ARM
  M3 -.-> ARMGATE
  SETTLE{{"#1434 mirror settlement<br/>reachable (halt lifted)"}} -.-> ARMGATE
  MODEBRES{{"#1434 R4 arrival reservation<br/>+ claim-exclusion slice"}} --> SETTLE
  SHAREDWIRE{{"#1568 shared return transport<br/>(channel cut once)"}} --> MODEBWIRE{{"#1434 R4 return wire<br/>(Mode B kind + ladder)"}}
  MODEBWIRE -.-> ARMGATE
  BACKING{{"#1460 claim-time separation DONE<br/>#1499 horizon alignment DONE<br/>#1566 fund-safety half CODE COMPLETE<br/>gate: assert deployed per Diamond"}} --> ARM
  GATE --> RL3KNOB[M7.2 RL-3 horizon knob]
  subgraph M2 [M2 — absorption stack]
    PR1[PR-1 specs] --> PR4[PR-4 HoldOnly]
    PR4 --> PR5[#1347 PR-5a/5b Full tariff]
    PR5 --> PR5c[PR-5c loan-side cap]
    PR2[PR-2 D1 share cap] --> ARM
    PR5c --> ARM
  end
  PR5c --> FEE[M7.4 feeEntitlementEnabled]
  FEE --> ARM
  PR6["#1354 PR-6 settlement sweep<br/>repayment + early-close ONLY"] --> PR6R
  PR6R["#1947 PR-6 reopened — CLOSED 2026-08-26<br/>5 recovery entries + refinance"] --> FEE
  GATE --> FEE
  PR2 -. one wire evolution .-> M3[M3 #1222 B1..B4]
  M1b -.-> M3
  M3 --> M4[M4 Phase C' C1..C4 + #1577]
  M3 --> M5g[M5 global metrics]
  PR5 --> E2[M6 #1204 perks]
```

## 5. Card actions

**Umbrella: #1349** mirrors this plan's M1–M8 as a single programme
tracker (checklist per milestone, D1 gate, DoD) — the one card to read;
constituent cards below remain the working tickets.

| Card | Action |
| --- | --- |
| #1349 | Umbrella — keep in lockstep with this plan; tick milestones as constituent cards close |
| #1346 | Keep as filed = M1; add the #973 restamp note (comment posted) |
| #1347 | **D1 decided (b)** — body re-based to the formula doc at rev 15 (LIF·year, dual-fee, per-party double absorption, PR-5a/5b scope) |
| #1222 | Adopt the parked B1–B4 cut with §M3's two corrections (B1 two report fields; two-pass funding in B2/B3); #1331 stays absorbed by B2. **The Phase-C tail is C1–C4, not C1–C2** (#1567–#1570), **plus #1577's code-side changes** which must land with or before Mode A, and **C2's scope changed** with §3.6a — see §M4 |
| #1331 | **CLOSED 2026-07-18 as duplicate of #1222** — its full scope (remit-ingress labeling; remitted-recycled = local credit vs locally-committed = pure release, across claim/forfeit/expiry) is §M3's B2; the B4 tests must cover it. **B4 coverage DISCHARGED as of B4-d, except the mirror half.** Recording the evidence precisely, because the first version of this row credited it to the wrong tests: B4-a's `availRecycled ≤ reported` ceiling does NOT establish the exclusion (it still holds if relocated custody wrongly increments `reported` — the ceiling rises with it), and `MeshThreeChainE2ETest` never delivers a reward remittance through the receive path, so B4-b does not drive remit-ingress labelling either. The exclusion is exercised by the single-diamond `RewardRemitLedgerTest`, which drives the ingress directly, and made externally observable by #1448's composition relation — with the omission case (an arrival never labelled at all) still open as #1452. B4-a and B4-b remain load-bearing for what they DO prove: the per-chain clamp chain and the three-diamond mesh behaviour respectively. The MIRROR half **was unreachable until #1434** (CLOSED 2026-08-20; P1-b lifted the halt, so it is now reachable) — but state it precisely, because "no mirror-side bucket" is FALSE: B2-d5 moved the recycled credit to remit ARRIVAL, so `onRewardBudgetReceived` already calls `creditCustodyRelocated` and a mirror's bucket is live and credited today (exercised by `RewardRemitLedgerTest`). What #1434 gates is claim / forfeit / expiry PRICING on a mirror, and therefore the retirement or release of locally-committed reservations — the consumption side, not the credit side. Recording it as "no bucket exists" would send the follow-up to build something that already ships |
| #1218 | Re-point at §M5 (net-emission = `freshDrawdown` under the governor; dashboard surface) |
| #1204 / #1219 | Keep; note the RL-5 release-train commitment. **All four #1219 decisions are RATIFIED (2026-09-07)** — fork C, capacity terms (4×/no-minimum/clamp), unbond option (i), and C's fee as a SHAPE with a code-enforced positive floor. #1204's decisions are settled too. The ONLY outstanding gate was #1219's fee-shape legal glance, which gates ARMING the fee, not building the mechanism (**discharged 2026-10-18** by the owner's recorded approval of the fee shape, PR #2556; setting the rate is now an M7 activation step) |
| New | Cut the M2 card set (per §M2 table) once D1 is decided; one M7 runbook card |
| #1217 | **CLOSED 2026-07-18 as completed** — tasks 1/4 shipped (governor stack), task 2's conversion-routing superseded (successors: #1346 Layer 0, #1347 Layer 2), task 3 continues as #1218 (§M5); fragment assembly stays tracked by M8, not by the card. #1301–#1306 closed via their PRs |

## 6. Definition of done — "VPFI recycling complete"

1. **Absorption**: notification tariff (M1) + Full tariff (M2) live and
   crediting the bucket — **including the #1949 origination-auth slice**
   (signed-offer maker Full authorization). The matched-fill half of the
   original #1369 card LANDED and that card is CLOSED; naming #1369 here
   would let a maintainer treat a closed card as satisfying this condition
   and close M2 over the signed-offer slice, which is still open at
   `OfferCreateFacet:1780-1785`. The Full channel is not complete while
   whole origination paths cannot enter it; forfeit/expiry classes live
   (already);
   **spend-gated perks (#1204) in a DECIDED state** — legal glance passed
   + built and crediting, or an explicit owner deferral recorded on
   #1204; **service bonds (#1219) in a DECIDED state** — either the
   legal glance passed and the slash path built and live **through the
   epoch-aware per-token/set-aside settlement carrying the
   `ServiceBondSlash` classification — never the live single-token
   `credit(...)` API, which rotation makes wrong-token-unsafe for any
   slash** (an earlier revision of this gate named that exact call,
   contradicting the settlement rule this same plan states above), **or** an explicit owner deferral recorded on #1219
   (the same completed-deferral treatment as the conversion classes),
   **or — per the ratified #1219 design — shipped WITHOUT a slash path**:
   both selectable bond forks carry no confiscation predicate, so bonds
   gate capacity only and `ServiceBondSlash` stays a reserved unused
   enum slot — **and if the shipped fork is C, its done state
   additionally requires the arming-fee legal shape approved** (its own
   bounded glance or a recorded owner approval; the discharged glance
   covers only the refundable-deposit shape). **The no-recycling-flow claim splits by fork**: under A
   nothing enters recycling from bonds; under C the ARMING FEE does —
   every fee enters the recycle chokepoint as
   `RecycleSource.CapacityArmingFee` per the design — so C's done state
   additionally requires that credit path built, validated, and
   accounted in the mesh (declaring M6 complete on the A wording while
   C shipped would skip C's permanent absorption path) —
   "pending" is not a done state; conversion classes (borrower
   LIF-in-VPFI, yield-fee-in-VPFI, matcher remainders) explicitly
   **market-era deferred** behind the single §14 legal item — deferral
   is a completed state, not an omission.
2. **Distribution**: governor armed — which requires **#1460 closed** (the
   bucket/fresh separation enforced at CLAIM time and asserted across a
   PAYING claim rather than only at the credit chokepoint, §M7 step 0)
   **AND #1566's fund-safety fix closed AND DEPLOYED on every Diamond being
   armed**. #1460 alone is NOT the gate: it is closed, so a definition of done
   keyed on it reads as satisfiable while reward payouts can still draw on
   borrower collateral — which is the §4 `BACKING` node's stated position, and
   this clause used to contradict it;
   `dailyPool = scheduleFloor + (1−m)×Ā` live with commitment discipline;
   D1 + loan-side cap cut over jointly; rewards delivered claim-to-vault
   by default.
3. **Cross-chain**: recycle-at-source + netted remittance live on every
   deployed chain (M3), which requires **#1434** so mirror settlement is
   reachable — and **#1434 includes R4's fresh-return**, without which a
   late compensation has no return path; surplus tooling available (M4),
   **including #1577's availability/invariant changes**; watcher **DEPLOYED** and
   invariants green — `ops/mesh-watcher` is code-complete but undeployed,
   so "green" is not yet a statement anything can make; #1445 closed so a
   mis-set endpoint cannot report a clean tick against the wrong chain.
4. **Observability**: #1218 dashboard live (loop-closure,
   self-funding, net-emission), global across chains.
5. **Governance/ops**: all M7 ceremonies executed and recorded; deploy
   asserts green; the retired ETH·day knob removed or documented dormant
   (per D1's outcome).
6. **Docs**: specs current per-PR; release notes assembled; #1217,
   #1222, #1331, #1346, #1347, #1218 closed.

## 7. Decisions asked of the owner

1. **D1 — tariff formulation** (§M2): **DECIDED (b)** — owner,
   2026-07-18: the `VpfiAbsorptionDistributionFormulaRedesign.md`
   LIF·year dual-fee package at its CURRENT revision (rev 15 at time of
   writing, whose later freezes — reward-haircut snapshotting, ack-timed
   remitted accounting — are part of the package). M2 cards scope
   against rev 15 as pinned — a later formula-doc rev enters scope only via a plan update (re-ratification); #1347 re-based;
   option (a) retired with a supersession note.
2. **CONFIRMED (owner, 2026-07-27):** this plan is the **programme of
   record** (supersedes the Phase-B checklist in #1222's body; adopts the
   parked B1–B4/C1–C2 cut with §M3's two corrections — that cut is the
   2026-07 parked plan; the Phase-C tail has since grown to C1–C4 and C2's
   scope changed, see §M4). It had been
   executed against as such since the plan merged — every M1/M2/M3 slice
   in §1a was scoped from it — so this marker records the standing
   practice rather than changing it.
3. **CONFIRMED (owner, 2026-07-27):** the **wire-evolution coordination
   rule** — one messenger widening shared between M2's D1 broadcast and
   M3's mesh fields when they land in the same window. Already applied in
   practice: B2-b (#1417) landed the D1 + mesh field sets as ONE 15-word
   kind-5 evolution rather than two, exactly per this rule.

4. **D2 — #1219 service bonds: DECIDED (2026-09-07)** — **fork C**
   (capacity deposit plus a non-refundable arming fee), the **capacity
   terms as proposed** (4× ceiling per `(role, address)`, no minimum bond,
   clamp on any capacity reduction, free tier sized per action class),
   **unbond option (i)** immediate, and C's **fee as a shape**
   (governance-set, positive floor in code, armed only after the fee-shape
   glance). C was chosen because its fee reuses the `PerkFacet` pull →
   rollup → `credit(…)` shape already running through the chokepoint,
   adding a caller rather than a mechanism, and because (A) would have
   dropped the permanent half of the card's sink. See §M6 and
   `VpfiServiceBondsDesign.md`.
5. **D3 — #1204 perks: DECIDED (2026-09-07)** — prices are an arming
   action, not a build input (priority solver routing armed first and
   alone); the **referral half is deferred for Phase 1** as a recorded
   deferral. #1204 no longer gates this programme.
6. **D4 — #2047 keeper allocation: DECIDED (2026-09-07), BUILT (2026-10-04)** — decouple the
   earmark from the claim-demand gate (its own resolution step, same
   finalization and broadcast) and cap the per-day mirror attribution
   rather than moving the authority; scheduled **after #1566**, with the
   M4 follow-up. See §M6 and `VpfiCrossChainRecyclingDesign.md` §3.5 for
   the built shape (one Base-set absolute per-chain daily ceiling).
7. **D5 — #1566 sequencing: DECIDED (2026-09-07)** — a **read-only
   grandfathered census runs first**, before any migration machinery, and
   its committed artifact decides whether slices 0–3 are live work or a
   certified no-op (and therefore whether the slice-0 shortfall question
   reaches the owner at all). Then closure 3's resolver + `Detached`-only
   behaviour and closure 2 in parallel, with slice 4 last. See
   `Vpfi1566CanonicalDeliveredBoundDesign.md` §Slicing.

> Every decision in this section is now settled: D1 (2026-07-18), the two
> confirmations above (2026-07-27), the §2b gate retiming ratified
> 2026-07-27 (recorded as §1a supersession 2), and D2–D5 (2026-09-07). No
> owner decision is outstanding against this plan. **The remaining gates
> are not decisions:** the operator ceremonies and M7 (the #1219 fee-shape
> legal glance was discharged on 2026-10-18 by the owner's recorded approval of
> the fee shape, PR #2556) — which the owner has sequenced LAST, after the
> engineering above is complete.
