// #1129/#1134 + #1130/#1139 post-merge live review — Rate Desk
// phases 1+2 on production app: drive the desk's chain-path
// feature end-to-end as the lender (custom-pair market load → post a
// GTC/Partial lend order → amend it in place → wait out the real
// 300 s protocol cooldown → cancel), with every offer-scoped assert
// verified BOTH in the UI and directly on-chain via viem.
//
// This driver is the "remaining live half" of the COVERAGE.md Rate
// Desk rows: the fork specs (tests/17-rate-desk.spec.ts + phase-2's
// tests/18-rate-desk-chart.spec.ts) own the exact ladder math /
// chart-decision math and time-travel past the cooldown; this drive
// proves the same journey against the deployed site, the real Base
// Sepolia Diamond, and the real indexer. The indexer-backed surfaces
// are ASSERTED healthy: the /offers/markets summary behind the pair
// dropdown (step 1) and the market-scoped /loans/recent tape (step 7)
// must render real data or their honest empty copy. Production has
// carried real market data since D1 migrations 0029–0031 were applied
// (2026-07-10), so a degraded indexer — either surface showing its
// "couldn't load" copy (`copy.desk.marketsUnavailable` /
// `copy.desk.tapeUnavailable`) — now FAILS the drive by design. The
// book itself is a chain read and is asserted healthy regardless.
//
// Phase-2 pass (#1130/#1139) — two new ASSERT steps ride the existing
// drive at its natural points (no new waits, so the ~6-min
// cooldown-bound runtime holds):
//  - step 2b (right after the market loads): the executed-rate chart
//    card must NOT render `copy.desk.chart.unavailable` — a drawn
//    series or either honest empty copy (market-history `empty` /
//    range-scoped `emptyRange`) passes; the driven WETH/tLIQ market is
//    usually fill-free, so which empty copy renders depends on the
//    tape evidence (`chartEmptyKind`) and the step records the state
//    seen. The interval/range chip groups and the TradingView
//    attribution link (structural chrome, rendered in every chart
//    state) are asserted, and the worker wire is probed directly:
//    GET {INDEXER}/loans/rate-candles for the driven market with the
//    UI's default view params (1d × 30d) must 200 with a `buckets`
//    array (empty is fine — the bucket count is recorded).
//  - step 7b (at the bottom tabs, inside the cooldown window): the
//    History tab as the lender must NOT render
//    `copy.desk.history.unavailable` — rows or the honest empty copy
//    pass. NOTE the lender's phase-1 drives (offers #32–36 era) only
//    created offers that were cancelled without ever filling, so an
//    EMPTY history is legitimate unless this wallet has past loans;
//    other wallets' loans on the market don't matter — the surface is
//    wallet-scoped. Wire probe: GET {INDEXER}/loans/by-participant
//    ?chainId=84532&wallet=<lender> must 200 with a `loans` array +
//    `nextBefore`; loan count and roles are recorded, and the UI's
//    emptiness must agree with the wire's. The step restores the Open
//    orders tab afterwards (step 8's cancel asserts live there).
// The deployed layout needs no viewport accommodation: at the
// driver's 1280×900 viewport the desk container measures ~810–930px
// (the shell sidebar eats ~350px), which is the ≥720px container
// branch — chart card full-width above book+ticket, mobile Book|Chart
// toggle hidden — so both new surfaces are directly reachable.
// INDEXER_ORIGIN overrides the probed worker origin (defaults to the
// production indexer, https://indexer.vaipakam.com — the origin the
// deployed app's VITE_INDEXER_ORIGIN points at).
//
// Money discipline: ONE offer, AMOUNT_WETH escrow + gas at risk; the
// cancel refunds the escrow. The cleanup handler ALWAYS sweeps the
// append-only offer-index delta since the pre-post snapshot — even
// when the primary UI cancel succeeded — so a duplicate create from
// the same Post click that mines late can't stay live while the run
// exits green. Before the sweep it waits for the lender's PENDING
// nonce to settle to LATEST (this process's injected wallet is the
// account's only signer, so equal nonces prove no create tx is still
// in flight — the check is instant on the happy path); only then is
// the single enumeration complete. If nonces never settle (~120 s)
// the run exits non-zero as CLEANUP-UNKNOWN rather than claiming
// "cancelled". Any live delta id is cancelled directly on-chain via
// viem (waiting out the cooldown first, verifying the receipt AND the
// zeroed creator) — and failing THAT, it reports the orphaned offer
// id loudly for a manual cancel. An OfferCreated-log count (creator
// is an indexed topic) cross-checks the index delta as a belt; if
// either shows MORE than one create for the single Post click, the
// run exits RED even after every duplicate is cleaned — a
// duplicate-post regression must never be masked by a clean sweep.
//
//   TESTNET_WALLETS_FILE=~/secrets/wallets.json node live-rate-desk.mjs
//
// NB for the batch runner: this script performs real testnet writes
// (approve/permit + create + modify + cancel) and blocks ~5–7 minutes
// on the genuine cancel cooldown. It self-cleans, so batch inclusion
// is safe — just slow. The phase-2 steps are read-only (UI asserts +
// two indexer GETs) and add no waits — the History pass runs inside
// the cooldown window, so the runtime bound is unchanged.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeFunctionResult, pad, parseUnits, toEventSelector } from 'viem';
import {
  addressOf,
  blockedSync,
  chooseMenuValue,
  clientsFor,
  ensureConnected,
  indexerOrigin,
  launch,
  LivePreconditionError,
  requireSiteUrl,
  SITE,
  precondition,
  requireSigningRole,
  visit,
} from './driver.mjs';
import { confirmWriteOrReport } from './writeConfirm.mjs';

// Entry-point guard: this executable reads SITE directly, which can run
// before any guarded driver function. Without it an omitted SITE_URL
// surfaces as an opaque URL/fetch error and the batch runner can
// misclassify a configuration mistake as a product FAIL.
requireSiteUrl();

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---- contracts plumbing — the SAME source files the app ships with
// (packages/contracts/src), mirroring e2e/lib/artifacts.ts so this
// driver can never drift from the app's own address/ABI source. ------
const CONTRACTS_SRC = path.resolve(HERE, '../../../../packages/contracts/src');

// Every read below is a PRECONDITION: the shipped bundle supplies the
// addresses and the event shapes this drive asserts against, so a stale
// or half-exported bundle means the desk went UNREVIEWED — it is not
// evidence the desk regressed. All of it therefore exits BLOCKED, where
// it used to throw and be reported as a Rate Desk FAIL (#1581).
function loadDiamondAbi() {
  const dir = path.join(CONTRACTS_SRC, 'abis');
  const out = [];
  // Per FILE, not just in total (Codex #1621 r1). A whole-bundle
  // emptiness check passes a HALF-exported bundle: one truncated facet
  // JSON among 70 healthy ones still leaves `out.length` large, and the
  // reads that needed that facet then fail inside viem with exit 1 —
  // a stale artifact reported as a desk regression. Every facet in this
  // bundle currently exports at least one entry, so "parses to a
  // non-empty array" is a true invariant rather than a guess.
  const empty = [];
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json') || (f.startsWith('_') && f !== '_shared.json')) continue;
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (!Array.isArray(parsed) || parsed.length === 0) {
        empty.push(f);
        continue;
      }
      out.push(...parsed);
    }
  } catch (err) {
    blockedSync(`cannot read the per-facet ABI bundle\n  dir: ${dir}\n  ${err.message}`);
  }
  if (empty.length) {
    blockedSync(
      `the per-facet ABI bundle is half-exported — ${empty.length} file(s)` +
        ` carry no ABI entries: ${empty.slice(0, 8).join(', ')}` +
        `\n  dir: ${dir}\n  → re-run contracts/script/exportFrontendAbis.sh`,
    );
  }
  if (out.length === 0) {
    blockedSync(
      `the per-facet ABI bundle is empty — nothing to decode this drive's` +
        ` events with.\n  dir: ${dir}\n  → run contracts/script/exportFrontendAbis.sh`,
    );
  }
  return out;
}

const CHAIN_ID = 84532;
function loadDeployment() {
  const file = path.join(CONTRACTS_SRC, 'deployments.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))[String(CHAIN_ID)] ?? {};
  } catch (err) {
    blockedSync(`cannot read the deployments bundle\n  path: ${file}\n  ${err.message}`);
  }
}
const deployment = loadDeployment();
// Validated as ADDRESSES, not merely present (Codex #1621 r1). A
// truthiness check accepts a non-empty but malformed value, and the
// decimals/market reads a few lines below hand it straight to viem —
// which throws at top level with exit 1, so a corrupt bundle was still
// reported as a desk regression. `asAddress` below is the taint barrier
// for outbound probe URLs and runs far too late to be this check.
const DIAMOND = requireAddress(deployment.diamond, 'diamond');
const WETH = requireAddress(deployment.weth, 'weth');
const TLIQ = requireAddress(deployment.testnetMocks?.liquidToken, 'testnetMocks.liquidToken');
function requireAddress(value, field) {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    blockedSync(
      `the deployments bundle's ${field} for chain ${CHAIN_ID} is not a` +
        ` 0x-40-hex address: ${JSON.stringify(value)} — no usable market to` +
        ` drive the desk with.`,
    );
  }
  return value;
}
const ABI = loadDiamondAbi();
const { pub } = clientsFor(CHAIN_ID);

// Minimal ERC-20 read surface — the Diamond bundle carries no token
// ABI, and the escrow/decimals asserts below read the tokens directly.
const ERC20_ABI = [
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'owner', type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'decimals',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'uint8' }],
  },
];
const erc20Read = (token, functionName, args = []) =>
  pub.readContract({ address: token, abi: ERC20_ABI, functionName, args });

// ---- phase-2 wire probes (#1130/#1139) -------------------------------
// The indexer Worker origin the deployed app's VITE_INDEXER_ORIGIN
// points at — override with INDEXER_ORIGIN when probing a staging
// worker. Node's global fetch rides the same optional LIVE_PROXY_SETUP
// dispatcher swap driver.mjs performs at import time, so the probes
// work wherever the page traffic does.
const INDEXER = indexerOrigin();

/** GET an indexer route; returns { status, body } with the body parsed
 *  leniently (null on non-JSON) — status/shape asserts are the
 *  caller's job so each step can throw its own precise message. */
async function indexerGet(url) {
  // Bounded (Codex #1143 round-1 P2): the History probe runs AFTER a
  // real offer is posted — an indefinitely-pending fetch would keep
  // the run from ever reaching the finally-cleanup that cancels the
  // escrow. A hang becomes a thrown AbortError instead.
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

/** Validate an address loaded from a bundle/wallet FILE and rebuild it
 *  numerically before it may enter a probe URL (CodeQL
 *  js/file-data-in-outbound-network-request): the returned string is
 *  derived from the parsed integer value, not the file bytes, so a
 *  corrupted bundle can only stop the run here — never smuggle URL
 *  syntax into an outbound request. The numeric rebuild is the taint
 *  barrier; the shape check only decides how the run ends, and a
 *  corrupt bundle is a missing PRECONDITION, so it ends BLOCKED
 *  (#1581). */
function asAddress(value, label) {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    blockedSync(`${label} is not a 0x-40-hex address: "${value}"`);
  }
  return `0x${BigInt(value).toString(16).padStart(40, '0')}`;
}

// Distinctive rates on purpose — nothing else on the live book quotes
// these, so a UI row showing them is unambiguously THIS run's offer.
const POST = { bps: 843, text: '8.43', pct: '8.43%' };
const AMEND = { bps: 1127, text: '11.27', pct: '11.27%' };
const AMOUNT_WETH = '0.002';
const COLLATERAL_TLIQ = '100';
const CANCEL_COOLDOWN_SECS = 300;
// Same preference order as the fork spec: 365 stays clear of the
// duration cap, 30 goes last (the app-wide default other flows post
// into).
const BUCKET_PREFERENCE = [60, 90, 14, 180, 7, 30];
const ZERO_CREATOR = /^0x0{40}$/i;

// Expected on-chain amounts (Codex round-1 P2 #1) — mirror of the
// ticket's payload mapping (`toCreateOfferPayload` in
// src/lib/offerSchema.ts, used by OrderTicket with fill mode Partial):
//   - amountMax          = the headline lend size,
//   - amount             = minPartialFillAmount = amountMax / 10,
//                          floored at 1 wei (Partial-mode lender),
//   - collateralAmount   = collateralAmountMax (lender collateral is
//                          single-value by contract invariant).
// Decimals are read LIVE from the tokens, exactly like the ticket does
// — a hardcoded 18 would mask the very drift this assert exists for.
// Credential first: this driver signs, so a missing dev-wallet file
// must read as BLOCKED (exit 2) rather than as a failed chain read
// from the live probes below (Codex #1590 r4).
requireSigningRole('lender');

// A PRECONDITION read, like the funding probe below (Codex #1621 r1):
// it resolves the token scale the drive's expected amounts are built
// from, before any browser exists. Left unwrapped it was the FIRST thing
// a dead RPC hit, so wrapping only the later balance probe would have
// fixed the symptom one line past where it actually surfaced.
const [WETH_DECIMALS, TLIQ_DECIMALS] = await precondition(
  'reading the market tokens\u2019 decimals',
  () => Promise.all([erc20Read(WETH, 'decimals'), erc20Read(TLIQ, 'decimals')]),
);
const EXPECTED_AMOUNT_MAX = parseUnits(AMOUNT_WETH, WETH_DECIMALS);
const EXPECTED_AMOUNT_MIN_PARTIAL =
  EXPECTED_AMOUNT_MAX / 10n > 0n ? EXPECTED_AMOUNT_MAX / 10n : 1n;
const EXPECTED_COLLATERAL = parseUnits(COLLATERAL_TLIQ, TLIQ_DECIMALS);
const sameAddr = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// ---- step ledger — PASS/OBSERVED/FAIL per drive step ---------------
const steps = [];
const shotPaths = [];
function record(name, status, detail = '') {
  steps.push({ name, status, detail });
  console.log(`[${status}] ${name}${detail ? ` — ${detail}` : ''}`);
}

// ---- chain read helpers --------------------------------------------
/**
 * The ABI member a call is about to use, or BLOCKED if the bundle does
 * not carry it (Codex #1621 r2).
 *
 * Checked at the POINT OF USE rather than against a list of "functions
 * this driver requires". A list is a second thing to maintain, and one
 * that goes stale exactly when someone adds a read and forgets it —
 * reintroducing the gap it was added to close. This asks the question
 * about whatever the driver actually calls, so it cannot drift.
 *
 * A half-exported bundle is a stale ARTIFACT, not a desk regression:
 * viem's own "function not found" throw exits 1 and reads as a product
 * defect.
 */
function requireAbiMember(name, kind) {
  const found = ABI.some((e) => e.type === kind && e.name === name);
  if (!found) {
    // THROWN, not exited (Codex #1621 r4): this can fire after the
    // drive has posted something, and `process.exit` skips the
    // `finally` that cancels it. The drive maps this type to exit 2
    // at the end, so the verdict is still BLOCKED — but the cleanup
    // runs first and no testnet funds are stranded.
    throw new LivePreconditionError(
      `the bundled ABI has no ${kind} "${name}" — the export is stale or` +
        ` half-written, so this drive cannot reach the surface it reviews.` +
        `\n  → re-run contracts/script/exportFrontendAbis.sh`,
    );
  }
  return ABI.find((e) => e.type === kind && e.name === name);
}

/** Diamond read that fails BLOCKED on a missing ABI member. */
/** #2751 — the ranked pair view is paged; this `limit` asks for the rest
 *  of the bucket in one page (the view compares before it adds). */
const RANKED_PAGE_ALL = 2n ** 256n - 1n;

function diamondRead(functionName, args) {
  requireAbiMember(functionName, 'function');
  return pub.readContract({ address: DIAMOND, abi: ABI, functionName, args });
}

async function getOffer(offerId) {
  return diamondRead('getOffer', [offerId]);
}

/**
 * `getOffer`'s creator is zeroed — confirmed from a node at or after
 * the block the cancel landed in (#2107).
 *
 * An unpinned read straight after a receipt is a race this endpoint
 * loses routinely: the receipt can come from a node that has the block
 * while the call is served by one that has not applied it, and the
 * answer is then EXACTLY the pre-cancel creator — indistinguishable
 * from a cancel that did nothing. `live-signed-book` reported a live
 * fillable order that way on a real batch.
 */
function verifyCancelled(offerId, minBlock) {
  requireAbiMember('getOffer', 'function');
  return confirmWriteOrReport({
    what: `getOffer(${offerId}).creator zeroed`,
    minBlock,
    // `cacheTime: 0` is load-bearing, not tidiness. viem defaults this
    // action's cache to the client's `pollingInterval` (4 s) while the
    // retry below asks every 3 s, so consecutive attempts would reuse
    // ONE head read — and a head cached as behind could still be
    // returned at the deadline after the chain had caught up, failing
    // the confirmation because the last request was never made.
    getBlockNumber: () => pub.getBlockNumber({ cacheTime: 0 }),
    // The RAW reply; `confirmWrite` decodes it. Keeping the two apart
    // is what lets a malformed reply be told from a failure to reach
    // anything — and a malformed one retries, because one backend can
    // serve `0x` where the next serves good data (#2107 round 7).
    // Verified against the live Base Sepolia Diamond that this returns
    // exactly what `readContract` did.
    // `readRaw` applies the answer-shape rule to those bytes first
    // (#2841), so an answer from another build of the facet is refused
    // rather than decoded by position into a zero creator.
    read: (blockNumber) =>
      pub.readRaw({ address: DIAMOND, abi: ABI, functionName: 'getOffer', args: [offerId], blockNumber }),
    decode: (data) => decodeFunctionResult({ abi: ABI, functionName: 'getOffer', data }),
    accept: (offer) => ZERO_CREATOR.test(String(offer.creator)),
    timeoutMs: 90_000,
  });
}

/** Length of `creator`'s LIFETIME offer index. getUserOffersPaginated
 *  (MetricsFacet) returns `(page-slice-at-offset, total)` over the
 *  append-only `userOfferIds[user]` array — a limit-0 read is a cheap
 *  total-only probe. */
async function offerIndexTotal(creator) {
  const [, total] = await diamondRead('getUserOffersPaginated', [creator, 0n, 0n]);
  return total;
}

/** Every offer id appended to `creator`'s index AFTER `beforeTotal` —
 *  pages from the END (Codex round-1 P2 #3: a fixed offset-0/limit-200
 *  read stops seeing new offers once the reused lender has >200
 *  historical ones), looping until the slice is exhausted. Sound
 *  because the index is append-only: `OfferCreateFacet` push is its
 *  only writer and cancel never removes entries, so the delta since
 *  the pre-post snapshot is exactly this run's offers. */
async function offerIdsAppendedSince(creator, beforeTotal) {
  const out = [];
  const PAGE = 200n;
  for (let offset = beforeTotal; ; ) {
    const [ids, total] = await diamondRead('getUserOffersPaginated', [creator, offset, PAGE]);
    out.push(...ids);
    offset += BigInt(ids.length);
    if (ids.length === 0 || offset >= total) return out;
  }
}

async function pollChain(label, fn, { timeoutMs = 120_000, intervalMs = 4_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** Deterministic in-flight gate (Codex round-4 P2): true once the
 *  account's PENDING transaction count equals its LATEST count. This
 *  process's injected wallet is the only signer for the account, so
 *  equal nonces prove no unmined tx from this run can still exist —
 *  and therefore that an offer-index enumeration taken AFTER this
 *  point is complete. Instant when nothing is pending (the happy
 *  path adds no fixed sleep); a pending tx makes the gate wait for
 *  it to mine, up to `timeoutMs`. */
async function noncesSettled(address, { timeoutMs = 120_000, intervalMs = 5_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const [pending, latest] = await Promise.all([
      pub.getTransactionCount({ address, blockTag: 'pending' }),
      pub.getTransactionCount({ address, blockTag: 'latest' }),
    ]);
    if (pending === latest) return true;
    if (Date.now() > deadline) return false;
    console.log(
      `cleanup: tx in flight for ${address} (nonce pending=${pending} > latest=${latest}) — waiting…`,
    );
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** A WETH/tLIQ tenor bucket with no live offers on the real book right
 *  now (the ranked view is active-only); falls back to the least-
 *  populated bucket if every one is taken. */
async function pickTenor() {
  const [rankings] = await diamondRead('getActiveOffersByAssetPairRanked', [WETH, TLIQ, 0n, RANKED_PAGE_ALL]);
  const counts = new Map();
  for (const r of rankings) {
    const d = Number(r.durationDays);
    counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  for (const d of BUCKET_PREFERENCE) if (!counts.has(d)) return { days: d, empty: true };
  const least = [...BUCKET_PREFERENCE].sort(
    (a, b) => (counts.get(a) ?? 0) - (counts.get(b) ?? 0),
  )[0];
  return { days: least, empty: false };
}

/** Every Diamond tx this run emitted an offer-lifecycle event for THIS
 *  offer id in — the on-chain evidence trail (create/modify/cancel tx
 *  hashes). Best-effort: a getLogs-limited RPC degrades to the
 *  injected wallet's eth_sendTransaction count. */
async function txEvidence(fromBlock, offerId) {
  const names = {};
  for (const e of ABI) {
    if (e.type !== 'event') continue;
    try {
      names[toEventSelector(e)] = e.name;
    } catch {
      /* unnamed/duplicate — selector map is best-effort */
    }
  }
  const logs = await pub.getLogs({ address: DIAMOND, fromBlock, toBlock: 'latest' });
  const wanted = pad(`0x${offerId.toString(16)}`, { size: 32 }).toLowerCase();
  const out = new Map();
  for (const log of logs) {
    if ((log.topics[1] ?? '').toLowerCase() !== wanted) continue;
    const prior = out.get(log.transactionHash) ?? [];
    out.set(log.transactionHash, [...prior, names[log.topics[0]] ?? log.topics[0]]);
  }
  return [...out.entries()].map(([hash, events]) => ({ hash, events }));
}

// ---- UI helpers -----------------------------------------------------
/** Consent tick + wait-enabled, mirroring e2e/lib/flows.ts: late
 *  disclosures legitimately RESET the checkbox, so keep re-ticking
 *  until every canPost gate clears. */
async function consentAndWaitEnabled(page, button, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    for (const box of await page.locator('input[type="checkbox"]:visible').all()) {
      if (!(await box.isChecked().catch(() => true))) {
        await box.check().catch(() => {});
      }
    }
    if (await button.isEnabled().catch(() => false)) return;
    if (Date.now() > deadline) {
      throw new Error('post button never enabled (consent gates did not clear)');
    }
    await page.waitForTimeout(750);
  }
}

async function selectTenor(page, days) {
  await page
    .getByRole('group', { name: 'Loan length' })
    .getByRole('button', { name: `${days}d`, exact: true })
    .click();
}

// ---------------------------------------------------------------------
const lenderAddr = addressOf('lender');
// Funding preflight — BLOCKED, not FAIL (#1581), and BEFORE the browser
// so an underfunded run wastes nothing.
//
// The create pulls the escrow out of the WALLET, and step 3b asserts the
// balance fell by exactly EXPECTED_AMOUNT_MAX — so that is precisely what
// the drive requires, which is why gating on it cannot block a run that
// would otherwise pass. Without the gate an underfunded wallet failed
// mid-post and the batch reported "top up the lender" as a Rate Desk
// regression. (The mirror check in live-signed-book.mjs reads the VAULT
// free balance instead: the gasless path funds fills from there.)
// The probe itself is a precondition too (Codex #1621 r1): it exists
// only to establish whether the wallet can fund the drive, and runs
// before any browser or product observation, so an RPC that cannot
// answer it must not be reported as a Rate Desk regression.
const walletWeth = await precondition('reading the lender wallet WETH balance', () =>
  erc20Read(WETH, 'balanceOf', [lenderAddr]),
);
if (walletWeth < EXPECTED_AMOUNT_MAX) {
  blockedSync(
    `lender wallet WETH ${walletWeth} < the ${EXPECTED_AMOUNT_MAX} this drive ` +
      'escrows — top up the wallet (or shrink AMOUNT_WETH) before running',
  );
}
// Native gas for the WHOLE mutation arc, before any escrow moves (Codex
// #1621 r15). WETH funds the ESCROW; it does not pay for the transactions.
// This drive posts an offer (escrowing real WETH), amends it, waits out
// the 300s cooldown and cancels — and the `finally` sweep uses the same
// EOA. A wallet that can afford the post but not the cancel therefore
// leaves a LIVE offer with escrow held on a shared testnet, which is the
// same harm as publishing a gasless order that cannot be retracted; the
// verdict is the lesser problem. Read at the PENDING block so an aborted
// earlier run's un-mined spend counts, and refuse outright on a dirty
// mempool, matching live-signed-book.mjs and live-risk-access.mjs.
await precondition('reserving native gas for the post, amend and cancel', async () => {
  const [bal, fees, pendingNonce, latestNonce] = await Promise.all([
    pub.getBalance({ address: lenderAddr, blockTag: 'pending' }),
    pub.estimateFeesPerGas().catch(() => ({})),
    pub.getTransactionCount({ address: lenderAddr, blockTag: 'pending' }),
    pub.getTransactionCount({ address: lenderAddr, blockTag: 'latest' }),
  ]);
  if (pendingNonce !== latestNonce) {
    throw new Error(
      `lender has ${pendingNonce - latestNonce} transaction(s) still pending;` +
        ' their spend is invisible to this reserve check',
    );
  }
  const perGas = fees.maxFeePerGas ?? fees.gasPrice ?? (await pub.getGasPrice());
  if (!perGas) throw new Error('chain returned no usable gas price');
  // approve + post + amend + cancel, plus the finally sweep, at a 2x pad.
  const need = perGas * 250_000n * 5n * 2n;
  if (bal < need) {
    throw new Error(
      `lender native balance ${bal} wei is under the ~${need} wei needed to post,` +
        ' amend AND cancel — refusing to escrow WETH behind an offer this run' +
        ' could not take back',
    );
  }
});

// The rest of the pre-browser preflight, under the same precondition
// (Codex #1621 r2). Wrapping individual reads left a moving target: an
// RPC that answered the balance probe and then failed still exited 1
// here. The whole preflight is setup — nothing has been observed yet —
// so it is one guarded block rather than a growing list of wrapped
// calls.
const { startBlock, tenor, tenorEmpty } = await precondition(
  'reading the pre-drive chain state (head block + tenor selection)',
  async () => {
    const head = await pub.getBlockNumber();
    const picked = await pickTenor();
    return { startBlock: head, tenor: picked.days, tenorEmpty: picked.empty };
  },
);
console.log(
  `run: lender=${lenderAddr} market=WETH/tLIQ tenor=${tenor}d` +
    `${tenorEmpty ? ' (verified live-empty)' : ' (least-populated fallback)'} site=${SITE}` +
    ` indexer=${INDEXER} (phase 1 lifecycle + phase 2 chart/History)`,
);

const { page, shot, done, consoleErrors } = await launch({ role: 'lender' });
const snap = async (name) => shotPaths.push(await shot(name));

let offerId = null;
let offerCreatedAt = 0;
let cancelled = false;
let failed = false;
let driveError = null;
// True once the ticket's Post button has actually been clicked (Codex
// round-2 P2 #1) — from that moment a create tx may exist even if
// unmined, so an empty cleanup sweep no longer proves "nothing
// escrowed"; the cleanup must extend its watch and, failing that,
// report CLEANUP-UNKNOWN instead of "cancelled".
let postAttempted = false;
// Snapshot of the lender's offer-index LENGTH just before the post —
// module scope so the cleanup sweep can find the run's offer(s) even
// if the drive failed before an id was discovered ("Order posted"
// renders at SEND time; the tx can mine after a failure). The index
// is append-only, so every id at offsets >= this total is this run's.
let beforePostTotal = null;
// Block number just before the post — lower bound for the cleanup's
// OfferCreated-log cross-check (Codex round-4 P2: the event count over
// [prePostBlock, latest] filtered by the indexed `creator` topic is a
// belt over the offer-index delta as the authoritative create count).
let prePostBlock = null;
// Lender wallet WETH just before the post (Codex round-1 P2 #2) — the
// escrow-pulled and escrow-refunded asserts both compare against it.
let wethBeforePost = null;

// Open-orders row for THIS run's offer — id-scoped, so reused roles
// and leftover offers can never satisfy (or break) an assert.
const ordersRow = () =>
  page.locator('.row-list > div').filter({ hasText: `#${offerId} ·` }).first();
const ownLadderRow = (pct) =>
  page.locator('.desk-ladder-row.desk-own').filter({ hasText: pct });

try {
  // ---- step 1: initial /desk state — markets summary ASSERTED healthy
  // (Codex round-2 P2 #3: production carries real markets data since
  // the 2026-07-10 D1 migrations, so this is PASS/FAIL, not observed.)
  // BLOCKED if the site never answers (#1581). Safe ahead of the
  // cleanup boundary: nothing is posted yet, so the finally block below
  // has nothing to unwind.
  await visit(page, '/desk');
  await page
    .getByRole('heading', { name: 'Rate Desk', level: 1 })
    .waitFor({ timeout: 30_000 });
  const deskHeader = page.locator('.desk-header');
  // `copy.desk.marketsUnavailable` — the degraded /offers/markets copy.
  const marketsDegraded = deskHeader.getByText(/markets list couldn.t load right now/i);
  // `copy.desk.marketsEmpty` — the honest zero-markets copy.
  const marketsEmptyCopy = deskHeader.getByText(/no live markets right now/i);
  // `copy.desk.pickPair` — the dropdown's no-selection placeholder. A
  // loaded summary auto-selects the most active market (Desk.tsx's
  // default-market effect), so the trigger showing a real pair label
  // proves the dropdown lists at least one market beyond the
  // "Other pair…" escape hatch.
  // The picker's placeholder (copy.desk.pickPair) — matched so a still-
  // loading markets summary is never mistaken for an auto-selected pair.
  const PAIR_PLACEHOLDER = /pick a pair to see its offers/i;
  const pairLabel = async () =>
    (await page.locator('#desk-pair').innerText().catch(() => '')).trim();
  await pollChain(
    'the markets summary to reach a terminal state',
    async () => {
      if (await marketsDegraded.isVisible().catch(() => false)) return true;
      if (await marketsEmptyCopy.isVisible().catch(() => false)) return true;
      const label = await pairLabel();
      return label !== '' && !PAIR_PLACEHOLDER.test(label);
    },
    { timeoutMs: 45_000, intervalMs: 2_000 },
  );
  const pairButton = await pairLabel();
  await snap('rate-desk-01-initial');
  if (await marketsDegraded.isVisible().catch(() => false)) {
    throw new Error(
      'markets summary rendered DEGRADED (`copy.desk.marketsUnavailable`) — ' +
        'the indexer /offers/markets route regressed',
    );
  }
  // Zero markets is a PRECONDITION on a chain where nothing has been posted
  // yet (a fresh Diamond, 2026-11-04), not a regression: the page's honest
  // empty copy is correct there. It is BLOCKED only when the indexer itself
  // reports no markets, read directly; empty copy over a non-empty route is
  // still a FAIL below.
  if (await marketsEmptyCopy.isVisible().catch(() => false)) {
    const marketsProbe = await indexerGet(`${INDEXER}/offers/markets?chainId=${CHAIN_ID}`);
    if (marketsProbe.status === 200 && Array.isArray(marketsProbe.body?.markets) && marketsProbe.body.markets.length === 0) {
      throw new LivePreconditionError(
        `no live market on chain ${CHAIN_ID} yet: /offers/markets returned markets:[] and the desk ` +
          'showed its empty state, so there is no pair to drive.\n  → post one offer on this chain, then re-run',
      );
    }
  }
  if (
    (await marketsEmptyCopy.isVisible().catch(() => false)) ||
    pairButton === '' ||
    PAIR_PLACEHOLDER.test(pairButton)
  ) {
    throw new Error(
      `markets summary loaded no real market — dropdown shows "${pairButton}"; ` +
        'production steady state has live markets (post-2026-07-10 migrations), ' +
        'so an empty summary is a regression',
    );
  }
  record(
    '1. /desk initial — markets summary healthy (indexer-backed)',
    'PASS',
    `dropdown auto-selected "${pairButton}"`,
  );

  // ---- step 2: load WETH/tLIQ via the custom-pair branch ------------
  await chooseMenuValue(page, 'desk-pair', '__custom__');
  await page.locator('#desk-custom-lend').fill(WETH);
  await page.locator('#desk-custom-coll').fill(TLIQ);
  await page.getByRole('button', { name: 'Load market' }).click();
  await selectTenor(page, tenor);
  // The book is the CHAIN-read path — it must resolve to a real state
  // (empty copy or ladder rows), never the unavailable copy.
  const emptyCopy = page.getByText(/no open offers for this pair yet/i);
  const ladder = page.locator('.desk-ladder');
  await Promise.race([
    emptyCopy.waitFor({ timeout: 45_000 }),
    ladder.waitFor({ timeout: 45_000 }),
  ]);
  if (await page.getByText(/couldn.t load the offers/i).isVisible().catch(() => false)) {
    throw new Error('order book rendered UNAVAILABLE — the chain read path is down');
  }
  const bookState = (await emptyCopy.isVisible().catch(() => false))
    ? 'honest empty-market copy'
    : `ladder with ${await ladder.locator('.desk-ladder-row').count()} row(s)`;
  await snap('rate-desk-02-market-loaded');
  // The tenor is a PREFERENCE, not a guarantee: pickTenor falls back to
  // the least-populated bucket when every preferred tenor has live
  // offers, and even a verified-empty bucket can gain a third-party
  // offer between the probe and this load — so the book assert above
  // accepts either the honest empty copy or a populated ladder, and
  // this record states which tenor mode the run actually used.
  record(
    `2. load market WETH/tLIQ @ ${tenor}d (custom pair, chain book, ` +
      `${tenorEmpty ? 'verified live-empty tenor' : 'least-populated tenor fallback'})`,
    'PASS',
    bookState,
  );

  // ---- step 2b (phase 2, #1130): chart panel — ASSERTED healthy ------
  // The executed-rate chart is the desk's third indexer-backed surface
  // (/loans/rate-candles). Same posture as the markets summary + tape:
  // the unavailable copy (`copy.desk.chart.unavailable`) FAILS the
  // drive; acceptable terminal states are a drawn series or one of the
  // two honest empty copies — the driven WETH/tLIQ market is usually
  // fill-free, and `chartEmptyKind` picks market-history `empty` vs
  // range-scoped `emptyRange` from the tape evidence, so BOTH are
  // legitimate here (the record states which was seen). Layout note:
  // at the driver's 1280×900 viewport the desk container is in its
  // ≥720px branch (chart full-width above book+ticket, mobile toggle
  // hidden), so the card is directly visible — waitFor(visible) below
  // fails loudly if that container-query layout ever regresses.
  const chartCard = page.locator('.desk-chart-card');
  await chartCard.waitFor({ timeout: 30_000 });
  const chartUnavailable = chartCard.getByText(
    /couldn.t load the rate history right now/i,
  );
  // `copy.desk.chart.empty` — "No loans agreed yet at this duration — the
  // chart only shows rates people actually agreed." (matched on its distinctive
  // second half so the tape's similar "No loans agreed yet…" copy can't
  // collide even if scoping ever changes).
  const chartEmptyMarket = chartCard.getByText(/chart only shows rates people actually agreed/i);
  // `copy.desk.chart.emptyRange` — "No loans agreed in this period…"
  const chartEmptyRange = chartCard.getByText(/no loans agreed in this period/i);
  // #1142 — `emptyUnplaced` (the pair has loans no tenor holds) and
  // `emptyCatchingUp` (the tape shows a newer loan than the chart) are honest
  // empty states too.
  const chartEmptyOther = chartCard.getByText(
    /no loans with confirmed terms at this duration|has not caught up with the newest loans/i,
  );
  // The wrapper div mounts before lightweight-charts initializes, so a
  // "drawn series" claim must see the library's actual OUTPUT — a
  // <canvas> child — not just the container (Codex #1143 round-1 P2:
  // a chart-init throw would otherwise still record a drawn series).
  const chartCanvas = chartCard.locator('.desk-chart-canvas canvas');
  await pollChain(
    'the chart to resolve out of its loading state',
    async () =>
      (await chartUnavailable.isVisible().catch(() => false)) ||
      (await chartEmptyMarket.isVisible().catch(() => false)) ||
      (await chartEmptyRange.isVisible().catch(() => false)) ||
      (await chartEmptyOther.isVisible().catch(() => false)) ||
      (await chartCanvas.count().catch(() => 0)) > 0,
    { timeoutMs: 45_000, intervalMs: 2_000 },
  );
  if (await chartUnavailable.isVisible().catch(() => false)) {
    throw new Error(
      'chart rendered UNAVAILABLE (`copy.desk.chart.unavailable`) — ' +
        'the indexer /loans/rate-candles route regressed',
    );
  }
  const chartState =
    (await chartCanvas.count()) > 0
      ? `drawn series${
          (await chartCard.locator('.desk-chart-sparse-note').count()) > 0
            ? ' (sparse-tape mode)'
            : ''
        }`
      : (await chartEmptyMarket.isVisible().catch(() => false))
        ? 'honest market-history empty copy ("…chart only shows rates people actually agreed.")'
        : (await chartEmptyOther.isVisible().catch(() => false))
          ? 'honest unplaced or catching-up empty copy (#1142)'
          : 'honest range-scoped empty copy ("No loans agreed in this period…")';
  // The interval/range chip groups render in EVERY chart state (they
  // sit outside the tri-state branch). The Apache-2.0 TradingView
  // attribution link, by contrast, shows ONLY when a chart actually
  // draws (UX-037) — asserted state-aware below.
  for (const [groupName, chips] of [
    ['Each bar covers', ['1h', '4h', '1d']],
    ['Period shown', ['7d', '30d', '90d', 'all']],
  ]) {
    for (const chip of chips) {
      const chipBtn = chartCard
        .getByRole('group', { name: groupName })
        .getByRole('button', { name: chip, exact: true });
      if (!(await chipBtn.isVisible().catch(() => false))) {
        throw new Error(`chart ${groupName} chip "${chip}" missing from the card`);
      }
    }
  }
  // UX-037 — the credit exists to attribute a DRAWN chart, so it shows
  // only when a series is on screen and is absent on the empty states.
  const attribution = chartCard.getByRole('link', { name: 'Charts by TradingView' });
  if ((await chartCanvas.count()) > 0) {
    if (!(await attribution.isVisible().catch(() => false))) {
      throw new Error('TradingView attribution link missing from a DRAWN chart card');
    }
    const attrHref = await attribution.getAttribute('href');
    // Anchored to the URL start (CodeQL js/regex/missing-regexp-anchor):
    // an unanchored host test would also match a hostile origin that
    // embeds the TradingView path later in the URL.
    if (!/^https:\/\/(www\.)?tradingview\.com\/lightweight-charts\/?/.test(attrHref ?? '')) {
      throw new Error(`TradingView attribution href unexpected: "${attrHref}"`);
    }
  } else if ((await attribution.count()) > 0) {
    throw new Error(
      'TradingView attribution present on an EMPTY chart state — UX-037 regression',
    );
  }
  // Wire probe — the exact worker route the chart reads, for the
  // driven market with the UI's default view params (1d × 30d): must
  // 200 with a `buckets` array (empty is fine — the driven market
  // usually has no fills; the count is recorded either way) AND the
  // #1142 disclosures the app requires (the `unplaced` count, each
  // bucket's `unrecordedPrincipalFills`): without them the desk shows
  // the chart as unavailable.
  const candlesProbe = await indexerGet(
    `${INDEXER}/loans/rate-candles?chainId=${CHAIN_ID}` +
      `&lendingAsset=${asAddress(WETH, 'bundle weth')}` +
      `&collateralAsset=${asAddress(TLIQ, 'bundle liquidToken')}` +
      `&durationDays=${tenor}&interval=1d&range=30d`,
  );
  const unplacedOk =
    Number.isInteger(candlesProbe.body?.unplaced?.count) &&
    typeof candlesProbe.body?.unplaced?.capped === 'boolean';
  const bucketsOk =
    Array.isArray(candlesProbe.body?.buckets) &&
    candlesProbe.body.buckets.every((b) => Number.isInteger(b?.unrecordedPrincipalFills));
  if (candlesProbe.status !== 200 || !bucketsOk || !unplacedOk) {
    throw new Error(
      `/loans/rate-candles wire probe failed — status ${candlesProbe.status}, ` +
        `body ${JSON.stringify(candlesProbe.body)?.slice(0, 300)}`,
    );
  }
  await snap('rate-desk-02b-chart');
  record(
    '2b. chart panel healthy (indexer-backed, phase 2)',
    'PASS',
    `${chartState}; interval/range chips + TradingView attribution present; ` +
      `wire probe 200 with ${candlesProbe.body.buckets.length} bucket(s)`,
  );

  // ---- step 3: connect + post the lend order ------------------------
  await ensureConnected(page);
  await page.getByRole('button', { name: 'Lend', exact: true }).click();
  await page.locator('#desk-amount').fill(AMOUNT_WETH);
  await page.locator('#desk-rate').fill(POST.text);
  const collAssetShort = `${TLIQ.slice(0, 6)}…${TLIQ.slice(-4)}`;
  const collAssetText = await page.locator('#desk-collateral-asset').innerText();
  if (!new RegExp(collAssetShort.replace('…', '.'), 'i').test(collAssetText)) {
    throw new Error(
      `read-only collateral asset shows "${collAssetText}", expected ${collAssetShort}`,
    );
  }
  await page.locator('#desk-collateral-amount').fill(COLLATERAL_TLIQ);
  await page
    .getByRole('group', { name: 'How long it stays open' })
    .getByRole('button', { name: 'Until I cancel', exact: true })
    .click();
  await page
    .getByRole('group', { name: 'Can it be taken in parts?' })
    .getByRole('button', { name: 'Yes, in parts', exact: true })
    .click();

  // Block first, index-total second: a create can't mine between the
  // two reads and slip below BOTH baselines.
  prePostBlock = await pub.getBlockNumber();
  beforePostTotal = await offerIndexTotal(lenderAddr);
  // Escrow baseline: the create pulls the WETH escrow out of the
  // WALLET (vault deposit via transferFrom / Permit2 — either way the
  // wallet balance drops), gas is paid in ETH, and the cancel refund
  // withdraws back to the wallet — so this exact value must be
  // restored after cancel.
  wethBeforePost = await erc20Read(WETH, 'balanceOf', [lenderAddr]);

  const post = page.getByRole('button', { name: /^post offer$/i });
  await consentAndWaitEnabled(page, post);
  postAttempted = true; // a create tx may exist from here on, mined or not
  await post.click();
  // Real testnet tx (possibly approve + create, or Permit2 + create).
  // Anchored — the first-visit guide also contains "offer posted".
  await page.getByText(/^Offer posted — /).waitFor({ timeout: 120_000 });
  await snap('rate-desk-03-posted');
  record(
    `3. post lend order (${AMOUNT_WETH} WETH @ ${POST.pct}, ${COLLATERAL_TLIQ} tLIQ, GTC, Partial)`,
    'PASS',
    'ticket confirmed "Order posted"',
  );

  // ---- step 4: on-chain verification of the posted terms ------------
  // "Order posted" renders when the wallet returns the tx HASH — the
  // tx may still be in the mempool. Poll until the lender's offer
  // index grows past the pre-post snapshot, then take a settle beat
  // and recompute the FULL delta: one Post click must have minted
  // EXACTLY one offer (Codex round-1 P2 #4 — a duplicate create
  // otherwise slips through on "first new id wins" and leaves a
  // second escrowed offer behind; the cleanup sweep below cancels
  // every delta id either way).
  await pollChain('the posted offer to mine', async () => {
    const ids = await offerIdsAppendedSince(lenderAddr, beforePostTotal);
    return ids.length > 0;
  });
  await new Promise((r) => setTimeout(r, 8_000)); // let a straggler duplicate mine
  const newIds = await offerIdsAppendedSince(lenderAddr, beforePostTotal);
  if (newIds.length !== 1) {
    throw new Error(
      `one Post click minted ${newIds.length} offers [${newIds.join(', ')}] — ` +
        'expected exactly one; cleanup will cancel every one of them',
    );
  }
  offerId = newIds[0];
  const posted = await getOffer(offerId);
  offerCreatedAt = Number(posted.createdAt);
  // Full-term mismatch list (Codex round-1 P2 #1): assets and amounts
  // included — a custom-pair regression posting the wrong asset or a
  // mis-scaled amount must fail here, not pass on rate/tenor alone.
  const mismatches = [
    Number(posted.offerType) === 0 ? null : `offerType=${posted.offerType}`,
    sameAddr(posted.lendingAsset, WETH) ? null : `lendingAsset=${posted.lendingAsset}`,
    sameAddr(posted.collateralAsset, TLIQ) ? null : `collateralAsset=${posted.collateralAsset}`,
    posted.amountMax === EXPECTED_AMOUNT_MAX ? null : `amountMax=${posted.amountMax}`,
    posted.amount === EXPECTED_AMOUNT_MIN_PARTIAL ? null : `amount=${posted.amount}`,
    posted.collateralAmount === EXPECTED_COLLATERAL
      ? null
      : `collateralAmount=${posted.collateralAmount}`,
    posted.collateralAmountMax === EXPECTED_COLLATERAL
      ? null
      : `collateralAmountMax=${posted.collateralAmountMax}`,
    Number(posted.interestRateBps) === POST.bps ? null : `rate=${posted.interestRateBps}`,
    // Lender rate CEILING left open (Codex round-2 P2 #2): the ticket's
    // payload mapping (`toCreateOfferPayload` in src/lib/offerSchema.ts)
    // sets `interestRateBpsMax = MAX_INTEREST_BPS` (10_000 = 100% APR)
    // for lender offers — no upper limit on rates they'd accept.
    Number(posted.interestRateBpsMax) === 10_000
      ? null
      : `interestRateBpsMax=${posted.interestRateBpsMax}`,
    Number(posted.durationDays) === tenor ? null : `days=${posted.durationDays}`,
    Number(posted.fillMode) === 0 ? null : `fillMode=${posted.fillMode}`,
    Number(posted.expiresAt) === 0 ? null : `expiresAt=${posted.expiresAt}`,
  ].filter(Boolean);
  if (mismatches.length) {
    throw new Error(`offer #${offerId} on-chain terms mismatch: ${mismatches.join(', ')}`);
  }
  // Escrow proof (Codex round-1 P2 #2): the lender ERC-20 create
  // pre-vaults exactly `amountMax` in the lending asset, pulled from
  // the WALLET; gas is ETH and an approve/permit leg moves no WETH —
  // so the wallet's WETH must now read the pre-post snapshot minus
  // the escrow, exactly.
  await pollChain(
    `lender wallet WETH to drop by the ${AMOUNT_WETH} escrow`,
    async () =>
      (await erc20Read(WETH, 'balanceOf', [lenderAddr])) ===
      wethBeforePost - EXPECTED_AMOUNT_MAX,
    { timeoutMs: 60_000 },
  );
  record(
    '4. on-chain terms of the posted offer',
    'PASS',
    `offer #${offerId}: lend ${AMOUNT_WETH} WETH vs ${COLLATERAL_TLIQ} tLIQ, ` +
      `${POST.bps} bps, ${tenor}d, Partial, GTC; single create; ` +
      `wallet WETH down exactly ${EXPECTED_AMOUNT_MAX} wei (escrow pulled)`,
  );

  // ---- step 5: UI — own ladder row + open-orders row + cooldown gate -
  await ownLadderRow(POST.pct).first().waitFor({ timeout: 30_000 });
  await ordersRow().waitFor({ timeout: 30_000 });
  const rowText = await ordersRow().innerText();
  if (!rowText.includes(POST.pct) || !/no expiry/i.test(rowText)) {
    throw new Error(`open-orders row missing rate/no-expiry: "${rowText.replace(/\n/g, ' · ')}"`);
  }
  const cancelBtn = ordersRow().getByRole('button', { name: /^cancel$/i });
  await cancelBtn.waitFor({ timeout: 15_000 });
  const blockedNow = await cancelBtn.isDisabled();
  const cooldownTitle = await cancelBtn.getAttribute('title');
  await snap('rate-desk-04-own-order');
  if (blockedNow && /you can cancel in \d+s/i.test(cooldownTitle ?? '')) {
    record(
      '5. own order in ladder + Open orders; cancel gated by cooldown',
      'PASS',
      `countdown copy: "${cooldownTitle}"`,
    );
  } else {
    // A slow post→verify stretch can legitimately outlive the window;
    // anything else is a real gate failure.
    const now = Number((await pub.getBlock({ blockTag: 'latest' })).timestamp);
    if (now < offerCreatedAt + CANCEL_COOLDOWN_SECS) {
      throw new Error(
        `cancel not cooldown-gated inside the window (disabled=${blockedNow}, title=${cooldownTitle})`,
      );
    }
    record(
      '5. own order in ladder + Open orders; cancel gate',
      'OBSERVED',
      'cooldown already elapsed before the UI check — gate copy not capturable this run',
    );
  }

  // ---- step 6: amend in place (ONE modifyOffer, same offer id) ------
  await ordersRow().getByRole('button', { name: /^change$/i }).click();
  const rateInput = page.locator(`#amend-${offerId}-rate`);
  await pollChain(
    'amend form to seed from the live getOffer read',
    async () => (await rateInput.inputValue()) === POST.text,
    { timeoutMs: 30_000, intervalMs: 1_000 },
  );
  await rateInput.fill(AMEND.text);
  // Block mark just before Save — the single-modifyOffer event count
  // below scans [preSaveBlock, latest].
  const preSaveBlock = await pub.getBlockNumber();
  await page.getByRole('button', { name: /save changes/i }).click();
  await pollChain(
    `offer #${offerId} rate to become ${AMEND.bps} bps`,
    async () => Number((await getOffer(offerId)).interestRateBps) === AMEND.bps,
  );
  const idsAfterAmend = await offerIdsAppendedSince(lenderAddr, beforePostTotal);
  if (idsAfterAmend.length !== 1 || idsAfterAmend[0] !== offerId) {
    throw new Error(
      `amend minted NEW offer(s) — index delta is now [${idsAfterAmend.join(', ')}], ` +
        `expected in-place #${offerId} only`,
    );
  }
  // Exactly ONE OfferModified for this offer since just before Save
  // (Codex round-1 P2 #6) — the event OfferMutateFacet emits on every
  // mutation entry point, with `offerId` as topic1, so getLogs can
  // filter server-side over this short block range.
  const offerModifiedAbi = requireAbiMember('OfferModified', 'event');
  const modLogs = await pollChain(
    `the OfferModified log for offer #${offerId}`,
    async () => {
      const logs = await pub.getLogs({
        address: DIAMOND,
        event: offerModifiedAbi,
        args: { offerId },
        fromBlock: preSaveBlock,
        toBlock: 'latest',
      });
      return logs.length ? logs : undefined; // [] is truthy — gate on length
    },
    { timeoutMs: 60_000 },
  );
  if (modLogs.length !== 1) {
    throw new Error(
      `expected exactly 1 OfferModified for offer #${offerId} since block ` +
        `${preSaveBlock}, saw ${modLogs.length}`,
    );
  }
  // Amend must change interestRateBps and NOTHING else (Codex round-1
  // P2 #5). OfferMutateFacet.modifyOffer writes only the caller-changed
  // clusters (amount/amountMax, interestRateBps/interestRateBpsMax,
  // collateralAmount/collateralAmountMax) and mutates no bookkeeping
  // fields (no updatedAt/nonce — see modifyOffer's storage writes), so
  // every other getOffer field must round-trip identical. The rate
  // cluster does re-write interestRateBpsMax, but to the same value
  // the form seeded from the live read — so it too must compare equal.
  const amended = await getOffer(offerId);
  const changedFields = Object.keys(posted).filter(
    (k) => String(posted[k]) !== String(amended[k]),
  );
  if (changedFields.length !== 1 || changedFields[0] !== 'interestRateBps') {
    throw new Error(
      `amend touched unexpected fields [${changedFields.join(', ')}] — ` +
        'expected only interestRateBps to change',
    );
  }
  await pollChain(
    'open-orders row to show the amended rate',
    async () => (await ordersRow().innerText()).includes(AMEND.pct),
    { timeoutMs: 45_000, intervalMs: 2_000 },
  );
  await ownLadderRow(AMEND.pct).first().waitFor({ timeout: 45_000 });
  await snap('rate-desk-05-amended');
  record(
    '6. amend in place to ' + AMEND.pct,
    'PASS',
    `same offer #${offerId}; exactly 1 OfferModified (tx ${modLogs[0].transactionHash}); ` +
      `chain=${AMEND.bps} bps with every other term unchanged; row + own ladder level updated`,
  );

  // ---- step 7: tape panel — indexer-backed, ASSERTED healthy ---------
  // (Codex round-2 P2 #3.) The market-scoped /loans/recent route is
  // production-healthy post-migration, so the tape must resolve to
  // real fills or an honest empty copy (`copy.desk.tapeEmpty`: "No loans
  // agreed yet at this duration.", or `tapeEmptyUnplaced` when the pair has
  // loans whose tenor is unknown, #1142) — the unavailable copy
  // (`copy.desk.tapeUnavailable`: "We couldn't load recent loans right
  // now.") is a FAIL.
  const tapeCard = page.locator('.card').filter({ hasText: 'Recent loans' }).first();
  await tapeCard.waitFor({ timeout: 30_000 });
  const tapeEmpty = tapeCard.getByText(
    /^No loans (agreed yet|with confirmed terms) at this duration( yet)?\.$/,
  );
  const tapeUnavailable = tapeCard.getByText(/couldn.t load recent loans right now/i);
  const tapeRows = tapeCard.locator('.desk-tape-row');
  await pollChain(
    'the tape to resolve out of its loading state',
    async () =>
      (await tapeEmpty.isVisible().catch(() => false)) ||
      (await tapeUnavailable.isVisible().catch(() => false)) ||
      (await tapeRows.count().catch(() => 0)) > 0,
    { timeoutMs: 45_000, intervalMs: 2_000 },
  );
  if (await tapeUnavailable.isVisible().catch(() => false)) {
    throw new Error(
      'tape rendered UNAVAILABLE (`copy.desk.tapeUnavailable`) — ' +
        'the indexer /loans/recent route regressed',
    );
  }
  const tapeFillCount = await tapeRows.count();
  record(
    '7. tape panel — indexer-backed fills healthy',
    'PASS',
    tapeFillCount > 0
      ? `${tapeFillCount} fill row(s) rendered`
      : 'honest market-scoped empty state',
  );

  // ---- step 7b (phase 2, #1130): History tab — ASSERTED healthy ------
  // The wallet's PERMANENT desk activity via the historical-participant
  // route (/loans/by-participant — persisted loan_participants rows,
  // ALL statuses, market-agnostic). Runs here on purpose: the 300 s
  // cancel cooldown is already ticking, so this step costs no extra
  // wall-clock. The lender's phase-1 drives (offers #32–36 era) only
  // created offers that were cancelled without ever filling — offers
  // never become loans, so an EMPTY history is legitimate unless this
  // wallet has real past loans; the unavailable copy
  // (`copy.desk.history.unavailable`) is a FAIL. Other wallets' loans
  // on the market are irrelevant — the surface is wallet-scoped.
  // The bottom-tab card renders only the ACTIVE panel, so the step
  // restores the Open orders tab before step 8 (whose cancel button +
  // row-exit asserts live there).
  const tabsCard = page
    .locator('.card')
    .filter({ has: page.getByRole('button', { name: 'Positions', exact: true }) });
  await tabsCard.getByRole('button', { name: 'History', exact: true }).click();
  // Gate every History read on a History-SPECIFIC marker (Codex #1143
  // round-1 P2): `.row-list .item-row` also matches the Open orders
  // panel's rows, so if the tab click ever stopped switching panels,
  // this run's own open order could satisfy a bare row count while
  // the History panel never rendered. The caption
  // (`copy.desk.history.caption`) renders in EVERY History state —
  // rows, empty, and unavailable alike — so it proves the panel
  // actually swapped before anything else is trusted.
  const historyCaption = tabsCard.getByText(
    /everything this wallet ever traded on the desk/i,
  );
  await historyCaption.waitFor({ state: 'visible', timeout: 30_000 });
  const historyUnavailable = tabsCard.getByText(
    /couldn.t load your history right now/i,
  );
  const historyEmpty = tabsCard.getByText(/no desk history for this wallet yet/i);
  const historyRows = tabsCard.locator('.row-list .item-row');
  await pollChain(
    'the History tab to resolve out of its loading state',
    async () =>
      (await historyUnavailable.isVisible().catch(() => false)) ||
      (await historyEmpty.isVisible().catch(() => false)) ||
      (await historyRows.count().catch(() => 0)) > 0,
    { timeoutMs: 45_000, intervalMs: 2_000 },
  );
  if (await historyUnavailable.isVisible().catch(() => false)) {
    throw new Error(
      'History tab rendered UNAVAILABLE (`copy.desk.history.unavailable`) — ' +
        'the indexer /loans/by-participant route regressed',
    );
  }
  const historyRowCount = await historyRows.count();
  // Role badges (`badge-info` is the role badge class in HistoryRow;
  // the status badge uses the state's own tone class).
  const historyRoles =
    historyRowCount > 0
      ? [...new Set(await tabsCard.locator('.badge-info').allInnerTexts())]
      : [];
  // Wire probe — the same route, lender-scoped: must 200 with a
  // `loans` array plus a `nextBefore` key (null on a final page).
  const histProbe = await indexerGet(
    `${INDEXER}/loans/by-participant?chainId=${CHAIN_ID}` +
      `&wallet=${asAddress(lenderAddr, 'lender wallet address')}`,
  );
  if (
    histProbe.status !== 200 ||
    !Array.isArray(histProbe.body?.loans) ||
    !('nextBefore' in histProbe.body)
  ) {
    throw new Error(
      `/loans/by-participant wire probe failed — status ${histProbe.status}, ` +
        `body ${JSON.stringify(histProbe.body)?.slice(0, 300)}`,
    );
  }
  const wireRoles = [
    ...new Set(histProbe.body.loans.flatMap((l) => l.roles ?? [])),
  ];
  // UI and wire read the SAME wallet-scoped route (the desk scoping —
  // ERC-20/ERC-20, non-sale-vehicle — lives server-side in the route),
  // so their emptiness must agree; a wire page with loans behind an
  // empty UI tab (or vice versa) is a rendering/decode regression.
  if ((historyRowCount === 0) !== (histProbe.body.loans.length === 0)) {
    throw new Error(
      `History UI/wire emptiness disagree — UI rows=${historyRowCount}, ` +
        `wire loans=${histProbe.body.loans.length}`,
    );
  }
  await snap('rate-desk-05b-history');
  record(
    '7b. History tab healthy (indexer-backed, phase 2)',
    'PASS',
    (historyRowCount > 0
      ? `${historyRowCount} history row(s), role badge(s): ` +
        `${historyRoles.join('/') || '(none)'}`
      : 'honest empty state ("No desk history for this wallet yet.")') +
      `; wire probe 200 with ${histProbe.body.loans.length} loan(s)` +
      (wireRoles.length ? ` (roles: ${wireRoles.join('/')})` : '') +
      `, nextBefore=${histProbe.body.nextBefore}`,
  );
  // Restore the Open orders tab for step 8 and re-anchor on this run's
  // offer row before touching its cancel button.
  await tabsCard.getByRole('button', { name: 'Your open offers', exact: true }).click();
  await ordersRow().waitFor({ timeout: 30_000 });

  // ---- step 8: wait out the REAL cooldown, then cancel ---------------
  const chainNow = Number((await pub.getBlock({ blockTag: 'latest' })).timestamp);
  const remaining = Math.max(0, offerCreatedAt + CANCEL_COOLDOWN_SECS - chainNow);
  console.log(`waiting out the cancel cooldown — ~${remaining}s left on chain time…`);
  await pollChain(
    'cancel button to enable after the cooldown',
    async () => !(await cancelBtn.isDisabled().catch(() => true)),
    { timeoutMs: (remaining + 120) * 1000, intervalMs: 5_000 },
  );
  await cancelBtn.click();
  await pollChain(
    `offer #${offerId} to be cancelled on-chain`,
    async () => ZERO_CREATOR.test(String((await getOffer(offerId)).creator)),
  );
  cancelled = true;
  // Escrow refund proof (Codex round-1 P2 #2): cancel withdraws the
  // unfilled escrow (here: all of it) back to the creator's WALLET,
  // and no WETH was spent on gas — so the balance must return to
  // EXACTLY the pre-post snapshot.
  await pollChain(
    'lender wallet WETH to return exactly to the pre-post snapshot',
    async () => (await erc20Read(WETH, 'balanceOf', [lenderAddr])) === wethBeforePost,
    { timeoutMs: 60_000 },
  );
  await pollChain(
    'cancelled offer to leave Open orders and the ladder',
    async () =>
      (await page
        .locator('.row-list > div')
        .filter({ hasText: `#${offerId} ·` })
        .count()) === 0 && (await ownLadderRow(AMEND.pct).count()) === 0,
    { timeoutMs: 45_000, intervalMs: 2_000 },
  );
  await snap('rate-desk-06-cancelled');
  record(
    '8. cancel after the real 300 s cooldown',
    'PASS',
    `offer #${offerId} creator zeroed on-chain; wallet WETH restored to the exact ` +
      'pre-post balance (escrow refunded); row left Open orders + ladder',
  );
} catch (err) {
  failed = true;
  // Remembered so the exit below can tell a stale-artifact precondition
  // from a product defect — AFTER the finally has unwound anything this
  // run created (Codex #1621 r4).
  driveError = err;
  record('drive', 'FAIL', err.message);
  await snap('rate-desk-99-failure').catch(() => {});
  const body = await page
    .locator('body')
    .innerText()
    .catch(() => '(page text unavailable)');
  console.log('--- page text at failure ---\n' + body.slice(0, 4_000) + '\n---');
} finally {
  // Never leave the lender's WETH escrowed in an orphaned live offer.
  // Once the pre-post snapshot exists, the delta sweep below runs
  // UNCONDITIONALLY — even when the primary offer reached the normal
  // UI cancel (Codex round-3 P2 #2: a second create from the same
  // Post click can mine AFTER step 4's duplicate check, and skipping
  // the sweep on `cancelled` would leave that late duplicate live
  // with WETH escrow while the run exits clean). The sweep covers
  // EVERY id the append-only index gained since the pre-post snapshot
  // — not just the first (round-1 P2 #4) — and pages from the
  // snapshot offset, so >200 historical offers can't hide this run's
  // (round-1 P2 #3). Ids whose creator already reads zero (the
  // UI-cancelled primary) are skipped, so the sweep never
  // double-cancels; every other id is cancelled directly on-chain
  // (waiting out the cooldown first) with the receipt AND post-cancel
  // state verified (round-3 P2 #1). The run may only stay green once
  // the sweep accounts for every delta id.
  if (beforePostTotal !== null) {
    const primaryUiCancelled = cancelled; // step 8 verified creator zeroed
    // Codex round-4 P2 — duplicate-post regressions must exit RED even
    // when the sweep cleans them; set when either the index delta or
    // the OfferCreated-log belt shows >1 create for the one Post click.
    let duplicateCreates = false;
    try {
      // Deterministic settle gate (Codex round-4 P2, replaces the
      // former "extended watch only when the delta is empty"): once
      // Post was clicked, a duplicate create can still sit in the
      // mempool even when the delta is already NON-empty (the primary
      // mined and was UI-cancelled) — so before trusting ANY single
      // enumeration, wait for pending == latest nonce. Instant when
      // nothing is pending; after it holds, the sweep below IS the
      // complete set of this run's creates.
      let settled = true;
      if (postAttempted) {
        settled = await noncesSettled(lenderAddr);
        if (!settled) {
          record(
            'cleanup: CLEANUP-UNKNOWN',
            'FAIL',
            'the lender account still has an in-flight tx after 120 s ' +
              '(pending nonce > latest) — a create from this run may still ' +
              'mine after exit and leave a live offer with ' +
              `${AMOUNT_WETH} WETH escrowed. Check ` +
              `getUserOffersPaginated(${lenderAddr}) on ${DIAMOND}: any id at ` +
              `offset >= ${beforePostTotal} (the pre-post total) is this run's — ` +
              'cancelOffer it manually after the 300 s cooldown.',
          );
        }
      }
      const sweepIds = await offerIdsAppendedSince(lenderAddr, beforePostTotal);
      // Belt: authoritative create count from OfferCreated logs over
      // [prePostBlock, latest]. `creator` is an indexed topic (topic2
      // of OfferCreated(uint256 indexed offerId, address indexed
      // creator, uint8 offerType)), so getLogs filters server-side.
      // Best-effort: a range-limited RPC degrades to the index delta.
      let createLogCount = null;
      if (postAttempted && prePostBlock !== null) {
        try {
          const offerCreatedAbi = requireAbiMember('OfferCreated', 'event');
          const createLogs = await pub.getLogs({
            address: DIAMOND,
            event: offerCreatedAbi,
            args: { creator: lenderAddr },
            // (prePostBlock, latest] — the snapshot block is EXCLUDED
            // (Codex round-5 P3): prePostBlock was already sealed when
            // sampled, so this run's create can only mine in a later
            // block, while an adjacent run's OfferCreated already in
            // that block would otherwise false-trip the belt (the
            // index total was read after it, so the delta excludes it).
            fromBlock: prePostBlock + 1n,
            toBlock: 'latest',
          });
          createLogCount = createLogs.length;
        } catch (logErr) {
          console.log(
            `(cleanup: OfferCreated getLogs degraded — index delta only: ${logErr.message})`,
          );
        }
      }
      if (createLogCount !== null && createLogCount > sweepIds.length) {
        // The event trail proves MORE creates mined than the index
        // delta enumerated — the sweep below cannot cancel what it
        // never saw, so this fails the run on its own.
        record(
          'cleanup: create-count cross-check',
          'FAIL',
          `${createLogCount} OfferCreated log(s) for the lender after block ` +
            `${prePostBlock}, but the offer-index delta enumerated only ` +
            `${sweepIds.length} id(s) — the sweep may have missed a live ` +
            `offer. Check getUserOffersPaginated(${lenderAddr}) on ${DIAMOND} ` +
            'and cancelOffer any live id manually.',
        );
      }
      if (sweepIds.length > 1 || (createLogCount ?? 0) > 1) duplicateCreates = true;
      if (sweepIds.length === 0) {
        if (!postAttempted) {
          cancelled = true; // Post never clicked — nothing could have escrowed
        } else if (settled) {
          // Nonces settled AND the index gained nothing: the create tx
          // was never sent or was dropped from the mempool. Nothing is
          // escrowed NOW, but a dropped tx can in principle be
          // re-broadcast and mine later — stay loud (CLEANUP-UNKNOWN),
          // never claim "cancelled" for an offer that may yet appear.
          record(
            'cleanup: CLEANUP-UNKNOWN',
            'FAIL',
            'Post was clicked but no create ever surfaced in the offer index, ' +
              'and the lender nonces are settled (no tx in flight) — the create ' +
              'was likely dropped. If it is ever re-broadcast and mines, a live ' +
              `offer with ${AMOUNT_WETH} WETH escrowed will exist unwatched. Check ` +
              `getUserOffersPaginated(${lenderAddr}) on ${DIAMOND}: any id at ` +
              `offset >= ${beforePostTotal} (the pre-post total) is this run's — ` +
              'cancelOffer it manually after the 300 s cooldown.',
          );
        }
        // postAttempted && !settled: CLEANUP-UNKNOWN already recorded above.
      } else {
        const stillLive = [];
        // Ids whose cancel MINED SUCCESSFULLY and whose effect no
        // attempt could confirm (#2107). Deliberately not `stillLive`: a
        // receipt with status success is evidence toward the escrow
        // having been released — not proof of it, which is exactly why
        // the getter is read — so calling these live would be as
        // unsupported as calling them clean. They are their own list
        // precisely so the sweep verdict below can decline to claim
        // either.
        const unconfirmedCancels = [];
        for (const id of sweepIds) {
          try {
            const live = await getOffer(id);
            if (ZERO_CREATOR.test(String(live.creator))) continue; // already cancelled
            const now = Number((await pub.getBlock({ blockTag: 'latest' })).timestamp);
            const wait = Math.max(0, Number(live.createdAt) + CANCEL_COOLDOWN_SECS + 5 - now);
            console.log(`cleanup: direct on-chain cancelOffer(#${id}) in ~${wait}s…`);
            await new Promise((r) => setTimeout(r, wait * 1000));
            const hash = await clientsFor(CHAIN_ID)
              .wallet('lender')
              .writeContract({
                address: DIAMOND,
                abi: ABI,
                functionName: 'cancelOffer',
                args: [id],
              });
            // A mined receipt alone is NOT success (Codex round-3 P2
            // #1): the tx can revert after submission (e.g. the offer
            // was accepted while the cooldown wait ran) and
            // waitForTransactionReceipt still resolves. Require
            // status=success AND re-read that the creator was zeroed
            // before treating this id as cleaned.
            const receipt = await pub.waitForTransactionReceipt({ hash });
            if (receipt.status !== 'success') {
              throw new Error(`cancelOffer tx ${hash} mined but REVERTED (status=${receipt.status})`);
            }
            const after = await verifyCancelled(id, receipt.blockNumber);
            if (!after.ok && after.unconfirmed) {
              // NOT thrown: the catch below reports the offer as maybe
              // live with escrow held, and that claim is not available
              // here — the cancel mined with status success.
              unconfirmedCancels.push(id);
              record(
                'cleanup: direct on-chain cancel',
                'FAIL',
                `CANCEL SENT, EFFECT UNCONFIRMED — cancelOffer tx ${hash} for offer #${id} ` +
                  `mined at block ${receipt.blockNumber} with status success, so it was ` +
                  `included and did not revert; whether the offer is actually cancelled is ` +
                  `UNKNOWN — the verification did not complete. ${after.why}. ` +
                  `Re-read getOffer(${id}).creator on ${DIAMOND} against a synced node — ` +
                  `expect the zero address.`,
              );
              continue;
            }
            if (!after.ok) {
              throw new Error(
                `cancelOffer tx ${hash} reported success but offer #${id} creator ` +
                  `still reads ${after.value.creator} at block ${after.blockNumber}, at ` +
                  `or after the cancel's own block ${receipt.blockNumber} — offer NOT ` +
                  `cancelled`,
              );
            }
            record(
              'cleanup: direct on-chain cancel',
              'PASS',
              `offer #${id} — tx ${hash} (receipt success, creator re-read as zero at ` +
                `block ${after.blockNumber})`,
            );
          } catch (idErr) {
            stillLive.push(id);
            record(
              'cleanup: direct on-chain cancel',
              'FAIL',
              `OFFER #${id} MAY STILL BE LIVE WITH ESCROW HELD — cancel it ` +
                `manually (cancelOffer on ${DIAMOND}). ${idErr.message}`,
            );
          }
        }
        if (unconfirmedCancels.length) {
          // The PASS below says every id was "verified cancelled
          // (creator zeroed on-chain)". For these ids that is the one
          // thing that did not happen, so it is not said. Their cancels
          // mined successfully, which is why they are not reported as
          // live either — the per-id FAIL above already carries the
          // re-read instruction and keeps the run red.
          cancelled = false;
          record(
            'cleanup: index delta sweep',
            'OBSERVED',
            `${sweepIds.length} enumerated id(s) swept; ` +
              `${unconfirmedCancels.length} of them (#${unconfirmedCancels.join(', #')}) ` +
              'had a cancel mine successfully whose effect no attempt could confirm, so ' +
              'this sweep does not claim them either way',
          );
        } else if (stillLive.length === 0 && settled) {
          cancelled = true;
          record(
            'cleanup: index delta sweep',
            'PASS',
            `${sweepIds.length} id(s) appended since the pre-post snapshot — ` +
              'every one verified cancelled (creator zeroed on-chain); lender ' +
              'nonces settled before the sweep, so the enumeration is complete',
          );
        } else if (stillLive.length === 0) {
          // Every ENUMERATED id was cleaned, but an in-flight tx may
          // still append to the delta after exit — the CLEANUP-UNKNOWN
          // FAIL above keeps the run red; never report "cancelled".
          cancelled = false;
          record(
            'cleanup: index delta sweep',
            'OBSERVED',
            `${sweepIds.length} enumerated id(s) cancelled, but a lender tx was ` +
              'still in flight when the sweep started — the delta may grow ' +
              'after exit (see the CLEANUP-UNKNOWN step above)',
          );
        } else {
          cancelled = false; // a delta id is (or may be) live with escrow
        }
      }
      if (duplicateCreates) {
        // The cleaning above still happened (money discipline), but a
        // clean sweep must NOT mask the regression: one Post click
        // minted more than one offer, so force a red run regardless.
        record(
          'cleanup: duplicate create detected',
          'FAIL',
          `one Post click produced ${Math.max(sweepIds.length, createLogCount ?? 0)} ` +
            `create(s) (index delta ids: [${sweepIds.join(', ')}]` +
            (createLogCount !== null ? `; OfferCreated logs: ${createLogCount}` : '') +
            ') — duplicates were cancelled where possible (see the per-id steps ' +
            'above), but this duplicate-post regression fails the run by design.',
        );
      }
    } catch (cleanupErr) {
      cancelled = false;
      record(
        'cleanup: offer sweep',
        'FAIL',
        (primaryUiCancelled
          ? `primary offer #${offerId} was verified cancelled via the UI, but the ` +
            'delta sweep for late-mining duplicate creates did not complete — '
          : `could not enumerate this run's offers — offer #${offerId ?? '(unknown)'} ` +
            `may still be live with ${AMOUNT_WETH} WETH escrowed — `) +
          `check getUserOffersPaginated(${lenderAddr}) on ${DIAMOND} for live ids at ` +
          `offset >= ${beforePostTotal} and cancelOffer them manually. ${cleanupErr.message}`,
      );
    }
  }
  await done().catch(() => {});
}

// ---- evidence + structured summary ----------------------------------
let evidence = [];
if (offerId !== null) {
  evidence = await txEvidence(startBlock, offerId).catch((e) => {
    console.log(`(tx-evidence getLogs degraded: ${e.message})`);
    return [];
  });
}

console.log(
  '\n━━━ live-rate-desk summary (phase 1 lifecycle + phase 2 chart/History) ━━━',
);
for (const s of steps) console.log(`${s.status.padEnd(8)} ${s.name}${s.detail ? ` — ${s.detail}` : ''}`);
console.log(`offer id: ${offerId ?? '(none created)'} · cancelled: ${cancelled}`);
for (const t of evidence) console.log(`tx ${t.hash} — ${t.events.join(', ')}`);
console.log(`screenshots: ${shotPaths.join(', ') || '(none)'}`);
if (consoleErrors.length) {
  console.log(`console errors (${consoleErrors.length}):`);
  for (const e of [...new Set(consoleErrors)].slice(0, 20)) console.log(`  ${e}`);
} else {
  console.log('console errors: none');
}

const ok = !failed && steps.every((s) => s.status !== 'FAIL') && (offerId === null || cancelled);
// A precondition that surfaced mid-drive is BLOCKED, not FAIL — but only
// now, once the `finally` above has cancelled whatever this run posted.
// Exiting at the point of discovery would have left it resting (r4).
// BLOCKED only if the precondition is the ONLY thing wrong (Codex #1621
// r5). If the cleanup ALSO failed — the cancel reverted, the RPC dropped,
// a CLEANUP-UNKNOWN was recorded — this run may have left a live offer
// with WETH escrowed, and that is actionable in a way "verified nothing"
// is not. Reporting BLOCKED there buries funds still exposed behind a
// re-run-later verdict.
const onlyDriveFailed = steps.every((s) => s.status !== 'FAIL' || s.name === 'drive');
if (
  !ok &&
  driveError instanceof LivePreconditionError &&
  onlyDriveFailed &&
  (offerId === null || cancelled)
) {
  console.log('BLOCKED — a precondition failed mid-drive; cleanup completed first');
  process.exit(2);
}
console.log(ok ? 'PASS — Rate Desk live review complete' : 'FAIL — see steps above');
process.exit(ok ? 0 : 1);
