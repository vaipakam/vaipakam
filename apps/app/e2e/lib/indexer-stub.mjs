// "Instant indexer" for the e2e tier — a tiny HTTP server that
// serves the exact route/response shapes of apps/indexer (the subset
// app reads: src/data/indexer.ts) but hydrates EVERY request live
// from the local chain's own paginated chain views. No ingestion, no lag, no
// database: offers/loans created by a test are visible to the app on
// the next request, and the freshness cursor tracks the fork's latest
// block so time travel never reads as a stalled indexer.
//
// Plain .mjs on purpose: global-setup spawns it with the stock `node`
// binary (no TS loader needed in the child).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { POSITION_ERC721_ABI } from '@vaipakam/lib/positionNft';
import { SIGNED_OFFER_FIELDS } from '@vaipakam/lib/signedOfferWire';
import { signedOfferMessage } from '@vaipakam/lib/signedOfferSet';
import { fileURLToPath } from 'node:url';
import {
  createPublicClient,
  encodeFunctionData,
  hashStruct,
  http as viemHttp,
  recoverTypedDataAddress,
} from 'viem';
import { loopClosureBody, recyclingBody } from './recycling-fixture.mjs';
import { planOwnerNotifications } from '@vaipakam/lib/rewardOwnerNotifications';
import { planTermsAlertNotifications } from '@vaipakam/lib/termsAlertNotifications';
import { activityActor } from '@vaipakam/lib/activityActor';

const CHAIN_ID = 84532;
const ANVIL_URL = process.env.APP_E2E_ANVIL_URL ?? 'http://127.0.0.1:8545';
const PORT = Number(process.env.APP_E2E_STUB_PORT ?? 8788);

// fs-load the app's own contract artifacts (Node ESM refuses the
// workspace barrel's attribute-less JSON imports; vite doesn't mind). The
// facets' shared errors and events are in `_shared.json` (#4443), read too.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONTRACTS_SRC = path.resolve(HERE, '..', '..', '..', '..', 'packages', 'contracts', 'src');
const DIAMOND_ABI_VIEM = fs
  .readdirSync(path.join(CONTRACTS_SRC, 'abis'))
  .filter((f) => f.endsWith('.json') && (!f.startsWith('_') || f === '_shared.json'))
  .flatMap((f) => {
    const parsed = JSON.parse(fs.readFileSync(path.join(CONTRACTS_SRC, 'abis', f), 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  });
// The e2e bundle global setup writes after deploying the fixture chain
// (#2334) — the same file `artifacts.ts` and the app read, never the
// committed one, whose 84532 entry is the live testnet.
const E2E_DEPLOYMENT = JSON.parse(
  fs.readFileSync(path.resolve(HERE, '..', '.state', 'deployments.json'), 'utf8'),
)[String(CHAIN_ID)];
const DIAMOND = E2E_DEPLOYMENT.diamond;
/** #3205 — holders are read at the fixture's PositionNFT; a retired (closed)
 *  token keeps its owner, so the Diamond's `isPositionRetired` answers
 *  "nobody holds it". A fixture record without `positionNFT` is refused
 *  (#3321): the Diamond is never read as the NFT. */
const POSITION_NFT = E2E_DEPLOYMENT.positionNFT;
if (!POSITION_NFT) {
  throw new Error(`e2e fixture deployment (chain ${CHAIN_ID}, Diamond ${DIAMOND}) names no positionNFT (#3321)`);
}
/** The block the fixture Diamond was deployed at — where a log scan starts. */
const DEPLOY_BLOCK = BigInt(E2E_DEPLOYMENT.deployBlock ?? 0);
const pub = createPublicClient({
  chain: {
    id: CHAIN_ID,
    name: 'fork',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [ANVIL_URL] } },
  },
  transport: viemHttp(ANVIL_URL),
});

const read = (functionName, args = []) =>
  pub.readContract({ address: DIAMOND, abi: DIAMOND_ABI_VIEM, functionName, args });

/** The claim-horizon events whose rows are addressed to the reward entry's
 *  owner, by their ABI entries in the compiled Diamond ABI. */
const OWNER_NOTIF_EVENTS = ['RewardEntryExpiryArmed', 'RewardEntryExpiryBegun'].map((name) => {
  const ev = DIAMOND_ABI_VIEM.find((e) => e.type === 'event' && e.name === name);
  if (!ev) throw new Error(`the Diamond ABI carries no ${name} event`);
  return ev;
});

/**
 * #3719 — the protection-lowering event this stub derives rows from: keeper
 * access switched on, which only spec 58 emits (on a wallet no other spec
 * uses). The other #3719 events (offers, slots, illiquid consents, risk
 * access, approvals) are emitted by many specs on the wallets spec 22's
 * synthetic feed is served to, so deriving from them would change that
 * spec's feed behind it. The rows still go through the indexer's own planner.
 */
const TERMS_ALERT_STUB_EVENTS = ['KeeperAccessUpdated'].map((name) => {
  const ev = DIAMOND_ABI_VIEM.find((e) => e.type === 'event' && e.name === name);
  if (!ev) throw new Error(`the Diamond ABI carries no ${name} event`);
  return ev;
});

/**
 * The owner-addressed inbox rows (RL-3, #1956) for `addr`, derived from the
 * chain's real claim-horizon logs exactly as the indexer derives them: the
 * logs are read by their indexed owner, decoded by the compiled ABI, stamped
 * with their blocks' timestamps, and planned by the indexer's own
 * `planOwnerNotifications`. Ids follow chain order (the D1 table's
 * autoincrement does the same for rows inserted in scan order), and the feed
 * is newest first by (block, log index, id), as the route orders it.
 */
async function ownerNotificationsFromChain(addr) {
  const logs = [];
  for (const event of OWNER_NOTIF_EVENTS) {
    const found = await pub.getLogs({
      address: DIAMOND,
      event,
      args: { user: addr },
      fromBlock: DEPLOY_BLOCK,
      toBlock: 'latest',
    });
    logs.push(...found);
  }
  const termsLogs = [];
  for (const event of TERMS_ALERT_STUB_EVENTS) {
    const found = await pub.getLogs({
      address: DIAMOND,
      event,
      args: { user: addr },
      fromBlock: DEPLOY_BLOCK,
      toBlock: 'latest',
    });
    termsLogs.push(...found);
  }
  logs.push(...termsLogs);
  if (logs.length === 0) return [];
  logs.sort((a, b) =>
    a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1,
  );
  const blockTimestamps = new Map();
  for (const l of logs) {
    if (blockTimestamps.has(l.blockNumber)) continue;
    const block = await pub.getBlock({ blockNumber: l.blockNumber });
    blockTimestamps.set(l.blockNumber, Number(block.timestamp));
  }
  const nowSec = Number((await pub.getBlock({ blockTag: 'latest' })).timestamp);
  const sourceLogs = logs.map((l) => ({ eventName: l.eventName, args: l.args, blockNumber: l.blockNumber, logIndex: l.logIndex }));
  const rows = [
    ...planOwnerNotifications(CHAIN_ID, sourceLogs, blockTimestamps, nowSec),
    ...planTermsAlertNotifications(CHAIN_ID, sourceLogs, { platform: new Set([DIAMOND.toLowerCase()]) }, blockTimestamps, nowSec),
  ].sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber - b.blockNumber));
  return rows
    .map((r, i) => ({
      id: i + 1,
      kind: r.kind,
      loanId: r.loanId,
      offerId: null,
      eventKind: r.eventKind,
      data: JSON.parse(r.dataJson),
      createdAt: r.createdAt,
      blockNumber: r.blockNumber,
      logIndex: r.logIndex,
    }))
    .reverse();
}

/**
 * The activity kinds this stub serves from the chain's real logs (#1209):
 * the seller-claim events, which the Claims page reads by actor and kind to
 * find the loans a seller holds a claim on. Every other kind keeps the empty
 * feed the specs were written against; a kind joins this list when a spec
 * needs it, so no existing spec's environment changes behind it.
 */
const CHAIN_DERIVED_ACTIVITY_KINDS = new Set([
  'SellerInterestClaimRecorded',
  'SellerInterestPaid',
  'SellerInterestWithdrawn',
  'SellerInterestClaimClosed',
]);

/**
 * `GET /activity?actor=&kind=` for the kinds above, derived from the chain
 * the way the indexer files them: each log of a requested kind, decoded by
 * the compiled ABI, kept when the indexer's own actor rule
 * (`@vaipakam/lib/activityActor`) files it under `actor`, newest first by
 * (block, log index), paged by the route's `block:logIndex` cursor. Only the
 * fields the route serves are set; what the indexer normalizes and this stub
 * does not (`asset`, `amount`, …) is null, which the route's contract reads
 * as "not established".
 */
async function chainDerivedActivity(actor, kinds, limit, before) {
  const rows = [];
  for (const kind of kinds) {
    const event = DIAMOND_ABI_VIEM.find((e) => e.type === 'event' && e.name === kind);
    if (!event) throw new Error(`the Diamond ABI carries no ${kind} event`);
    const logs = await pub.getLogs({ address: DIAMOND, event, fromBlock: DEPLOY_BLOCK, toBlock: 'latest' });
    for (const l of logs) {
      const args = Object.fromEntries(
        Object.entries(l.args).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v]),
      );
      const filedUnder = activityActor(kind, l.args);
      if (!filedUnder || filedUnder.toLowerCase() !== actor) continue;
      rows.push({ l, kind, args, actor: filedUnder.toLowerCase() });
    }
  }
  rows.sort((a, b) =>
    a.l.blockNumber === b.l.blockNumber
      ? b.l.logIndex - a.l.logIndex
      : a.l.blockNumber < b.l.blockNumber
        ? 1
        : -1,
  );
  let start = 0;
  if (before) {
    const [bb, bl] = before.split(':').map(Number);
    start = rows.findIndex(
      (r) => Number(r.l.blockNumber) < bb || (Number(r.l.blockNumber) === bb && r.l.logIndex < bl),
    );
    if (start < 0) start = rows.length;
  }
  const page = rows.slice(start, start + limit);
  const blockAt = new Map();
  for (const r of page) {
    if (!blockAt.has(r.l.blockNumber)) {
      blockAt.set(r.l.blockNumber, Number((await pub.getBlock({ blockNumber: r.l.blockNumber })).timestamp));
    }
  }
  const events = page.map((r) => ({
    chainId: CHAIN_ID,
    blockNumber: Number(r.l.blockNumber),
    logIndex: r.l.logIndex,
    txHash: r.l.transactionHash,
    kind: r.kind,
    loanId: r.args.loanId !== undefined ? Number(r.args.loanId) : null,
    offerId: null,
    actor: r.actor,
    args: r.args,
    blockAt: blockAt.get(r.l.blockNumber),
    asset: null,
    assetType: null,
    amount: null,
    amountMax: null,
    tokenId: null,
    quantity: null,
  }));
  const last = page.length === limit ? page[page.length - 1] : null;
  return { events, nextBefore: last ? `${Number(last.l.blockNumber)}:${last.l.logIndex}` : null };
}

// On-chain LoanStatus → indexer row status (apps/app/src/lib/types.ts).
const LOAN_STATUS = ['active', 'repaid', 'defaulted', 'settled', 'fallback_pending', 'internal_matched'];

const s = (v) => (v === undefined || v === null ? '0' : String(v));
const n = (v) => Number(v ?? 0);

// MetricsFacet.OfferState — the CANONICAL lifecycle view. The raw
// getOffer struct cannot express a ConsumedBySale terminal (the row
// still reads open), so status must come from getOfferState, exactly
// like the real indexer's derivation. Unknown enum values throw (500)
// rather than guess.
// Index 4 (Expired) landed with the #1503/#1505 lender-sale listing
// contracts: getOfferState now reports GTT expiry as a first-class
// state, and the LIVE testnet holds offers in it — a map missing it
// 500s /offers/active and empties the whole book (the post-redeploy
// fork-tier outage of 2026-08-03).
//
// The clock overlay below still stays: the chain reports Expired only
// once something writes, while an offer that merely ELAPSED still
// reads Open — very common on a time-travelled fork, where
// evm_increaseTime moves block.timestamp without touching storage.
// Both paths coexist on purpose.
const OFFER_STATE = [
  'active',
  'accepted',
  'cancelled',
  'consumed_by_sale',
  'expired',
];

// The FORK's clock, not the host's: evm_increaseTime moves
// block.timestamp far from wall time, and the facets judge expiry
// against block.timestamp — the stub must use the same clock or a
// time-travelled offer reads active while acceptOffer would revert.
async function forkNowSec() {
  const block = await pub.getBlock({ blockTag: 'latest' });
  return Number(block.timestamp);
}

async function mapOffer(id, chainNowSec) {
  // No catch: a zeroed struct is the legitimate "gone" signal below;
  // an RPC/ABI failure must bubble to the handler's 500 instead of
  // silently dropping the row. getOfferLinkedLoanId backs the worker's
  // `isSaleVehicle` / `isOffsetVehicle` markers (D1 columns,
  // migrations 0029 + 0031) — the stub derives both live, matching
  // production semantics exactly: the worker sets is_sale_vehicle on
  // LoanSaleOfferLinked (always a borrower-style offer) and
  // is_offset_vehicle on OffsetOfferCreated (always a lender-style
  // offer, Codex #1134 round-5), so linked + offerType decides which
  // flag a row carries.
  const [o, stateRaw, linkedLoanId, takeoverLoanId] = await Promise.all([
    read('getOffer', [BigInt(id)]),
    read('getOfferState', [BigInt(id)]),
    read('getOfferLinkedLoanId', [BigInt(id)]),
    // #3845 — the worker's `takeover_loan_id` (migration 0117), read live:
    // the loan a borrower offer was posted to take over, 0 if none.
    read('getTakeoverOfferLoan', [BigInt(id)]),
  ]);
  if (!o) return null;
  if (!o.creator || /^0x0{40}$/i.test(o.creator)) return null; // slot deleted
  const nowSec = Math.floor(Date.now() / 1000);
  let status = OFFER_STATE[n(stateRaw)];
  if (status === undefined) {
    // Drop THIS offer, loudly — do not take the book down with it.
    //
    // This used to throw. The intent was sound (never guess at an
    // unknown state), but the blast radius was not: mapOffer runs
    // inside a Promise.all over the whole book, so one offer in a
    // state this file has not heard of emptied the ENTIRE served book
    // and every spec that needs to find an offer failed on a timeout
    // naming the book, never the cause. That has now happened twice
    // for two different reasons — a widened struct (#1518) and this
    // enum gaining `Expired` — and cost about two weeks each time.
    //
    // Still no guessing: the offer is omitted rather than assigned a
    // status. But the failure is now proportional to the fact, and it
    // says exactly which value it did not recognise.
    console.warn(
      `[indexer-stub] UNKNOWN OfferState ${stateRaw} on offer ${id} — omitting ` +
        `it from the book. This checkout's OFFER_STATE table is behind the ` +
        `deployed contracts' LibMetricsTypes.OfferState enum; add the new ` +
        `value there. Specs that expect this offer will fail; the rest of ` +
        `the book is unaffected.`,
    );
    return null;
  }
  // GTT expiry overlay on an Open row — judged on the FORK's
  // block.timestamp with the facets' own >= boundary
  // (OfferAcceptFacet rejects at block.timestamp >= expiresAt).
  if (status === 'active' && n(o.expiresAt) !== 0 && chainNowSec >= n(o.expiresAt)) {
    status = 'expired';
  }
  return {
    chainId: CHAIN_ID,
    offerId: Number(id),
    status,
    creator: o.creator,
    offerType: n(o.offerType),
    lendingAsset: o.lendingAsset,
    collateralAsset: o.collateralAsset,
    assetType: n(o.assetType),
    collateralAssetType: n(o.collateralAssetType),
    principalLiquidity: n(o.principalLiquidity),
    collateralLiquidity: n(o.collateralLiquidity),
    tokenId: s(o.tokenId),
    collateralTokenId: s(o.collateralTokenId),
    quantity: s(o.quantity),
    collateralQuantity: s(o.collateralQuantity),
    amount: s(o.amount),
    amountMax: s(o.amountMax),
    amountFilled: s(o.amountFilled),
    interestRateBps: n(o.interestRateBps),
    interestRateBpsMax: n(o.interestRateBpsMax),
    collateralAmount: s(o.collateralAmount),
    durationDays: n(o.durationDays),
    positionTokenId: s(o.positionTokenId),
    prepayAsset: o.prepayAsset,
    useFullTermInterest: Boolean(o.useFullTermInterest),
    creatorRiskAndTermsConsent: Boolean(o.creatorRiskAndTermsConsent),
    allowsPartialRepay: Boolean(o.allowsPartialRepay),
    firstSeenBlock: 0,
    firstSeenAt: n(o.createdAt) || nowSec,
    updatedAt: nowSec,
    createdAt: n(o.createdAt) || undefined,
    expiresAt: n(o.expiresAt) || undefined,
    fillMode: n(o.fillMode),
    isSaleVehicle: n(o.offerType) === 1 && n(linkedLoanId) !== 0,
    isOffsetVehicle: n(o.offerType) === 0 && n(linkedLoanId) !== 0,
    // #2528 — the worker's `refinance_target_loan_id` (migration 0068), read
    // live off the same struct: the loan a refinance request is for, 0 if none.
    refinanceTargetLoanId: n(o.refinanceTargetLoanId),
    // Same null-for-none shape the worker serves.
    takeoverLoanId: n(takeoverLoanId) || null,
  };
}

async function mapLoan(id) {
  // No catch — same rule as mapOffer: zeroed struct = unknown id,
  // read failure = 500.
  const l = await read('getLoanDetails', [BigInt(id)]);
  if (!l) return null;
  const Z = /^0x0{40}$/i;
  if (Z.test(l.lender) && Z.test(l.borrower)) return null; // unknown id: zeroed struct
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    chainId: CHAIN_ID,
    loanId: Number(id),
    offerId: n(l.offerId),
    // Unknown enum values fail closed (500) — labelling a future
    // status 'active' would exercise actions the app can't represent.
    status:
      LOAN_STATUS[n(l.status)] ??
      (() => {
        throw new Error(`unknown LoanStatus ${l.status} for loan ${id}`);
      })(),
    lender: l.lender,
    borrower: l.borrower,
    principal: s(l.principal),
    collateralAmount: s(l.collateralAmount),
    assetType: n(l.assetType),
    collateralAssetType: n(l.collateralAssetType),
    lendingAsset: l.principalAsset,
    collateralAsset: l.collateralAsset,
    durationDays: n(l.durationDays),
    // #1142 — the tenor market the loan is a fill of. The fork reads terms
    // from chain and its loans are never extended, so the agreed tenor is
    // the live one and every loan is placed.
    marketDurationDays: n(l.durationDays),
    tokenId: s(l.tokenId),
    collateralTokenId: s(l.collateralTokenId),
    lenderTokenId: s(l.lenderTokenId),
    borrowerTokenId: s(l.borrowerTokenId),
    interestRateBps: n(l.interestRateBps),
    startTime: n(l.startTime),
    allowsPartialRepay: Boolean(l.allowsPartialRepay),
    startBlock: 0,
    startAt: n(l.startTime),
    terminalBlock: null,
    terminalAt: n(l.status) === 0 ? null : nowSec,
    updatedAt: nowSec,
    ...(n(l.status) === 0 ? { deadlines: await loanDeadlines(id) } : {}),
  };
}

/**
 * `IndexedLoan.deadlines` for an ACTIVE loan, as the worker's loan routes
 * serve it since #2808. The worker computes them from its loan-clock
 * snapshot; the stub reads the chain's own `getLoanDeadlines` instead, so
 * the fork tier tests the app against the dates the contracts enforce. The
 * getter, the pause flag and the timestamp are read at ONE block, so the
 * credit and "paused now" describe the same moment. No catch, as in
 * mapLoan: a failed read is a 500, never a row without its dates.
 */
async function loanDeadlines(id) {
  const block = await pub.getBlock();
  const at = { address: DIAMOND, abi: DIAMOND_ABI_VIEM, blockNumber: block.number };
  const [[originalMaturity, pauseCredit, maturity, graceEnd], pauseInForce] =
    await Promise.all([
      pub.readContract({ ...at, functionName: 'getLoanDeadlines', args: [BigInt(id)] }),
      pub.readContract({ ...at, functionName: 'paused' }),
    ]);
  return {
    available: true,
    originalMaturity: Number(originalMaturity),
    pauseCredit: Number(pauseCredit),
    maturity: Number(maturity),
    graceEnd: Number(graceEnd),
    pauseInForce: Boolean(pauseInForce),
    asOf: Number(block.timestamp),
  };
}

// Rate Desk phase 2 (#1130) — executed-rate candle enums + fold.
// Small re-implementation of apps/indexer/src/rateCandles.ts (the
// SOURCE OF TRUTH — keep the two in sync; the worker's version is
// unit-tested, this one only mirrors it for the fork tier): fills
// sort chronologically with the loan-id tiebreak, only buckets with
// >= 1 fill are emitted (§5.3 rule 1 — gaps render as gaps, no
// interpolation), and principal folds with BigInt into a decimal
// STRING (18-dec base-unit sums overflow doubles; a JSON number
// would silently lose precision).
const CANDLE_INTERVALS = { '1h': 3600, '4h': 14400, '1d': 86400 };
const CANDLE_RANGES = { '7d': 7, '30d': 30, '90d': 90, all: null };

function foldRateCandles(rows, intervalSec) {
  const sorted = [...rows].sort(
    (x, y) => x.startAt - y.startAt || x.loanId - y.loanId,
  );
  const buckets = new Map();
  for (const row of sorted) {
    const rate = row.rateBps;
    const t = Math.floor(row.startAt / intervalSec) * intervalSec;
    const acc = buckets.get(t);
    if (!acc) {
      buckets.set(t, {
        open: rate,
        high: rate,
        low: rate,
        close: rate,
        fills: 1,
        principalTotal: row.principal,
      });
    } else {
      acc.high = Math.max(acc.high, rate);
      acc.low = Math.min(acc.low, rate);
      acc.close = rate; // rows are chronological — last write wins
      acc.fills += 1;
      acc.principalTotal += row.principal;
    }
  }
  return Array.from(buckets.entries())
    .sort(([a], [b]) => a - b)
    .map(([t, acc]) => ({
      t,
      open: acc.open,
      high: acc.high,
      low: acc.low,
      close: acc.close,
      fills: acc.fills,
      principalTotal: acc.principalTotal.toString(),
      // The fork's terms are read from chain, so every fill here is
      // recorded (#1142) — the worker's provenance fields are all zero.
      unrecordedPrincipalFills: 0,
    }));
}

// A revert is a SEMANTIC answer (e.g. ownerOf on a burned position
// NFT = "nobody holds it"); a transport/ABI failure is not — the
// caller must let those 500. viem wraps read reverts in
// ContractFunctionRevertedError/ZeroData on the cause chain.
function isRevertError(e) {
  if (typeof e?.walk === 'function') {
    return (
      e.walk(
        (x) =>
          x?.name === 'ContractFunctionRevertedError' ||
          x?.name === 'ContractFunctionZeroDataError',
      ) != null
    );
  }
  return /revert/i.test(String(e?.message ?? ''));
}

// Exhaustive id walks. The stub's responses advertise `nextBefore:
// null` (= "this page is complete"), so every page must actually BE
// complete: truncating at one chain page would silently hide rows
// from the app's pagination-following client. Chain-read failures are
// deliberately NOT caught here — they bubble to the handler's 500
// path so the app renders "indexer unavailable" instead of a
// confident empty market (an ABI/RPC break must fail CI, not pass it).
const WALK_CAP = 2000;
const PAGE = 200n;

async function activeOfferIds() {
  const ids = [];
  for (let offset = 0n; ids.length < WALK_CAP; offset += PAGE) {
    const page = await read('getActiveOffersPaginated', [offset, PAGE]);
    ids.push(...page);
    if (page.length < Number(PAGE)) return ids;
  }
  throw new Error(`active-offer walk exceeded the ${WALK_CAP} cap`);
}

// getUserOffersPaginated returns (offerIds slice, total) — walk until
// the collected count reaches the reported total.
async function userOfferIds(addr) {
  const ids = [];
  for (let offset = 0n; ids.length < WALK_CAP; offset += PAGE) {
    const [page, total] = await read('getUserOffersPaginated', [addr, offset, PAGE]);
    ids.push(...page);
    if (ids.length >= Number(total) || page.length === 0) return ids;
  }
  throw new Error(`user-offer walk exceeded the ${WALK_CAP} cap`);
}

// getUserPositionLoansPaginated returns (loanIds, positionTokenIds,
// totalBalance) — loans whose position NFT the wallet HOLDS, both
// roles mixed; `offset` indexes the wallet's NFT inventory and
// totalBalance bounds it. Returns aligned {loanId, tokenId} pairs —
// the HELD token id is what decides which SIDE the wallet occupies
// (production's by-lender/by-borrower routes key on the CURRENT
// position-NFT owner, so a transferred/bought position must surface
// for its new holder, not the original party).
async function userPositionLoans(addr) {
  const rows = [];
  for (let offset = 0n; ; offset += PAGE) {
    const [loanIds, tokenIds, totalBalance] = await read(
      'getUserPositionLoansPaginated',
      [addr, offset, PAGE],
    );
    for (let i = 0; i < loanIds.length; i++) {
      rows.push({ loanId: loanIds[i], tokenId: tokenIds[i] });
    }
    if (offset + PAGE >= totalBalance) return rows;
    if (offset >= BigInt(WALK_CAP)) {
      throw new Error(`position-loan walk exceeded the ${WALK_CAP} cap`);
    }
  }
}

// Cross-status loan-id walk (Rate Desk #1130). getAllLoansPaginated
// reads a bounded window of the id range per call (#2930): it takes a
// cursor and a scan bound and returns (ids, nextCursor, total), where
// the cursor is a position in the id range and `nextCursor` reaching
// `nextLoanId` is the end. Completeness is judged on the cursor making
// no progress, never on page length — pages legitimately come back
// short or empty where ids were skipped.
async function allLoanIds() {
  const ids = [];
  for (let cursor = 0n; ; ) {
    const [page, next] = await read('getAllLoansPaginated', [cursor, PAGE]);
    ids.push(...page);
    if (next === cursor) return ids;
    cursor = next;
    if (ids.length >= WALK_CAP) {
      throw new Error(`all-loan walk exceeded the ${WALK_CAP} cap`);
    }
  }
}

// Every loan the wallet was EVER a party to — the chain's own
// append-only userLoanIds index (LoanFacet pushes BOTH parties at
// init, all statuses, never deletes). getUserLoansPaginated returns
// (ids slice, total) like the sibling user-offer walk. De-duped: a
// self-loan (same wallet both sides) lands in the index twice.
async function userAllLoanIds(addr) {
  const ids = [];
  for (let offset = 0n; ids.length < WALK_CAP; offset += PAGE) {
    const [page, total] = await read('getUserLoansPaginated', [addr, offset, PAGE]);
    ids.push(...page);
    if (ids.length >= Number(total) || page.length === 0) {
      return [...new Set(ids.map((id) => Number(id)))];
    }
  }
  throw new Error(`user-loan walk exceeded the ${WALK_CAP} cap`);
}

// A loan is the lender-sale TEMP BOOKKEEPING row (never a fresh rate
// print — §7) when the offer that initiated it is a borrower-style
// offer linked to an existing loan: exactly the shape mapOffer flags
// as `isSaleVehicle`, derived live the same way. Production persists
// the flag onto the loan at LoanInitiated (migration 0029); the fork
// stub re-derives per request. A deleted/zeroed originating offer
// reads as not-a-sale — acceptable at fork scale (an accepted sale
// offer persists; only cancelled offers zero out, and those never
// initiated a loan).
async function isSaleVehicleLoan(loan) {
  const [o, linkedLoanId] = await Promise.all([
    read('getOffer', [BigInt(loan.offerId)]),
    read('getOfferLinkedLoanId', [BigInt(loan.offerId)]),
  ]);
  if (!o || !o.creator || /^0x0{40}$/i.test(o.creator)) return false;
  return n(o.offerType) === 1 && n(linkedLoanId) !== 0;
}

// Rate Desk (#1129) — the worker's optional server-side market scope
// (lendingAsset / collateralAsset / durationDays query params) applied
// to a mapped-offer array. The desk's indexer-fallback book relies on
// this being SERVER-side (its client does no pair filtering), so the
// stub must honour the params rather than ignore them — an ignored
// filter would hand the desk every pair's rows wearing one market's
// label.
function applyMarketScope(offers, url) {
  const lend = url.searchParams.get('lendingAsset');
  const coll = url.searchParams.get('collateralAsset');
  const days = url.searchParams.get('durationDays');
  return offers.filter(
    (o) =>
      (!lend || o.lendingAsset.toLowerCase() === lend.toLowerCase()) &&
      (!coll || o.collateralAsset.toLowerCase() === coll.toLowerCase()) &&
      (days === null || o.durationDays === Number(days)),
  );
}

// The worker's opt-in /offers/active drops (Codex #1134 round-3 +
// round-5): `excludeExpired=1` (expires_at = 0 OR expires_at > now —
// judged on the FORK's clock, like everything else here),
// `excludeSaleVehicles=1` (is_sale_vehicle = 0) and
// `excludeOffsetVehicles=1` (is_offset_vehicle = 0). Applied to BOTH
// the live and the pinned path, exactly like production applies its
// SQL predicate to whatever rows the table holds.
function applyOfferFlags(offers, url, chainNowSec) {
  const excludeExpired = url.searchParams.get('excludeExpired') === '1';
  const excludeSaleVehicles = url.searchParams.get('excludeSaleVehicles') === '1';
  const excludeOffsetVehicles =
    url.searchParams.get('excludeOffsetVehicles') === '1';
  // #3845 — `excludeTakeoverOffers=1` (takeover_loan_id = 0).
  const excludeTakeoverOffers =
    url.searchParams.get('excludeTakeoverOffers') === '1';
  return offers.filter(
    (o) =>
      (!excludeExpired || !o.expiresAt || o.expiresAt > chainNowSec) &&
      (!excludeSaleVehicles || o.isSaleVehicle !== true) &&
      (!excludeOffsetVehicles || o.isOffsetVehicle !== true) &&
      (!excludeTakeoverOffers || !o.takeoverLoanId),
  );
}

// Pin mode (#1029): a spec can freeze the ACTIVE-OFFERS view and the
// freshness cursor at "now" while anvil keeps advancing — the only
// way this always-live stub can honestly simulate ingest lag, which
// is the state the book's on-chain catch-up merge exists for. Only
// /offers/active and /offers/stats are frozen; every other route
// stays live. workers=1 (playwright.config) makes the global pin
// race-free across specs.
let pinned = null;

// #3733 — the indexer's replay statement (`ingest`), which the real Worker
// adds to every chain-keyed read. The stub states "not replaying" by
// default, the honest reading for an index that serves the fork live, and
// a spec overrides it with `POST /__ingest` (a JSON object merged over the
// default; an empty POST restores it). Only /offers/stats carries it: that
// is the one answer the app reads it from.
const DEFAULT_INGEST = {
  replaying: false,
  reason: null,
  lagBlocks: 0,
  caughtUpWithinBlocks: 2000,
};
let ingestOverride = null;
const ingestNow = (cursorBlock) => ({
  chainId: CHAIN_ID,
  ...DEFAULT_INGEST,
  cursorBlock,
  safeHead: cursorBlock,
  safeHeadObservedAt: null,
  ...(ingestOverride ?? {}),
});

async function capturePin() {
  const [ids, chainNow, block] = await Promise.all([
    activeOfferIds(),
    forkNowSec(),
    pub.getBlock({ blockTag: 'latest' }),
  ]);
  const offers = (await Promise.all(ids.map((id) => mapOffer(id, chainNow))))
    .filter((o) => o && o.status === 'active')
    .sort((a, b) => b.offerId - a.offerId);
  return {
    active: { chainId: CHAIN_ID, offers, nextBefore: null },
    stats: {
      indexer: { lastBlock: Number(block.number), updatedAt: Number(block.timestamp) },
    },
  };
}

// ---------------------------------------------------------------------------
// Rate Desk phase 3 (#1131) — the GASLESS signed-offer book
// (apps/indexer/src/signedOfferRoutes.ts is the SOURCE OF TRUTH; this
// mirrors the wire contract for the fork tier).
//
// Storage is one in-memory Map (orderHash → row): the stub is per-run
// and the fork is disposable, so no persistence is needed — a suite
// run's whole signed book is a handful of rows.
// ---------------------------------------------------------------------------

/** orderHash → { orderHash, signer, order, signature, createdAt }. */
const signedOffers = new Map();

/** The SignedOffer typed-data description, from the one shared list
 *  (`@vaipakam/lib/signedOfferWire`, struct order EXACTLY as
 *  `LibSignedOffer.SignedOffer` declares it). It was a hand-kept copy until
 *  #3327: #1949 added three fields and #3327 four more, and a stub left on
 *  an older type recovers the wrong signer for EVERY order the app signs. */
const SIGNED_OFFER_TYPES = { SignedOffer: SIGNED_OFFER_FIELDS };

/** Wire shape → the typed message viem's typed-data encoder expects, by the
 *  ONE shared converter (`@vaipakam/lib/signedOfferSet`). This stub kept its
 *  own copy, which sent every bytes32 (the #3328 collection fields) through
 *  `BigInt`, so viem refused every order and the stub answered
 *  `invalid-order`. Throws on malformed numerics; the handler answers 400. */
function signedTypedMessage(o) {
  return signedOfferMessage(o);
}

/** The order hash — the EIP-712 STRUCT hash, matching
 *  `SignedOfferFacet.signedOfferOrderHash` and the worker's D1 key. */
function signedOrderHash(order) {
  return hashStruct({
    data: signedTypedMessage(order),
    primaryType: 'SignedOffer',
    types: SIGNED_OFFER_TYPES,
  });
}

/** Verify the maker's signature EXACTLY like the worker's ingest gate:
 *  recover over the full EIP-712 digest for the fork's Diamond domain
 *  and compare to `order.signer` (EOA-only, like the worker's v1). */
async function verifySignedOfferSignature(order, signature) {
  try {
    const recovered = await recoverTypedDataAddress({
      domain: {
        name: 'Vaipakam SignedOffer',
        version: '1',
        chainId: CHAIN_ID,
        verifyingContract: DIAMOND,
      },
      types: SIGNED_OFFER_TYPES,
      primaryType: 'SignedOffer',
      message: signedTypedMessage(order),
      signature,
    });
    return recovered.toLowerCase() === String(order.signer).toLowerCase();
  } catch {
    return false; // malformed signature bytes — a 400, never a 500
  }
}

/** Buffer a request body (the stub's only POST-with-body route). */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * POST /signed-offers — mirror of the worker's acceptance pipeline,
 * minus the parts that don't exist at fork scale (rate limit, D1):
 * loose shape checks (the desk only sends valid bodies — the worker's
 * strict per-field 400s are ITS unit-tested surface, re-implementing
 * them here would only drift), then the two load-bearing gates kept
 * EXACT: the EIP-712 signature must recover the signer over the fork
 * Diamond's domain, and chain state must not already know the order as
 * consumed / nonce-burned (2 eth_calls — free against the fork).
 * 201 first accept, 200 idempotent re-post, 400/409 like the worker.
 *
 * The worker additionally rejects orders that can never materialize
 * (#1145 round-1 P2: amountMax/rate-range/collateral invariants
 * mirrored from OfferCreateFacet's signed fill path; round-3 P2s:
 * `expiry-above-horizon` — non-zero expiresAt beyond the contract's
 * 365-day create horizon, `LibVaipakam.MAX_OFFER_EXPIRY_HORIZON` — and
 * `ranged-collateral-ratio` — ranged principal whose collateral fails
 * the matcher's constant-ratio vet,
 * `SignedOfferFacet._vetSignedOfferForMatch`; round-4 P2s:
 * `cadence-interval-too-long` / `cadence-required-multiyear` — the two
 * STATIC gates of `OfferCreateFacet._validatePeriodicCadence`: a
 * non-None periodic cadence whose interval (Monthly 30d / Quarterly 90d
 * / SemiAnnual 180d / Annual 365d) is >= durationDays, and
 * durationDays > 365 with cadence None). Those static rejections
 * live under the "loose shape checks" umbrella above — the specs only
 * post ticket-generated orders, which satisfy every invariant (GTT
 * expiries <= 365d, single-value or proportional shapes, and cadence
 * None ('0') on <= 365d tenors — see e2e/lib/desk.ts — so neither
 * cadence gate can fire); if a future spec needs to probe a rejection,
 * drive the WORKER's unit-tested surface, not a stub re-implementation.
 */
async function handleSignedOfferPost(req, json) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return json(400, { error: 'invalid-json' });
  }
  if (body === null || typeof body !== 'object') {
    return json(400, { error: 'invalid-body' });
  }
  if (Number(body.chainId) !== CHAIN_ID) {
    return json(400, { error: `stub serves chainId ${CHAIN_ID} only` });
  }
  if (typeof body.signature !== 'string' || !/^0x[0-9a-fA-F]+$/.test(body.signature)) {
    return json(400, { error: 'invalid-signature-shape' });
  }
  const order = body.order;
  if (order === null || typeof order !== 'object') {
    return json(400, { error: 'invalid-order' });
  }

  let orderHash;
  try {
    orderHash = signedOrderHash(order);
  } catch {
    return json(400, { error: 'invalid-order' });
  }
  if (!(await verifySignedOfferSignature(order, body.signature))) {
    return json(400, { error: 'bad-signature' });
  }

  // Idempotent re-post — the hash binds every field, so an existing
  // row IS this order (mirrors the worker's no-REPLACE rule).
  if (signedOffers.has(orderHash)) {
    return json(200, { chainId: CHAIN_ID, orderHash });
  }

  // Chain-state ingest gate — same two reads the worker does, but NOT
  // best-effort here: the fork RPC is local, so a read failure is a
  // harness bug and should 500 loudly.
  const [nonceUsed, filled] = await Promise.all([
    read('isSignedOfferNonceUsed', [order.signer, BigInt(order.nonce)]),
    read('signedOfferFilledAmount', [orderHash]),
  ]);
  if (nonceUsed) return json(409, { error: 'nonce-used' });
  if (filled !== 0n) return json(409, { error: 'order-consumed' });

  signedOffers.set(orderHash, {
    orderHash,
    signer: String(order.signer).toLowerCase(),
    order,
    signature: body.signature,
    createdAt: Math.floor(Date.now() / 1000),
  });
  return json(201, { chainId: CHAIN_ID, orderHash });
}

/**
 * GET /signed-offers?chainId=&lendingAsset=&collateralAsset=&durationDays=
 * — the market-scoped ACTIVE book, worker wire shape (all three market
 * params REQUIRED, rows carry the replayable order + signature).
 *
 * Lifecycle at fork scale: production's chainIndexer marks rows
 * filled/cancelled from `SignedOfferFilled`/`SignedOfferCancelled`/
 * `SignedOfferNonceBurned` events; this stub has no event pipeline, so
 * it LIVE-PROBES `signedOfferFilledAmount(orderHash)` (+ the burned
 * nonce) per stored row on every GET and drops consumed rows — the
 * fork-scale substitute for the worker's lifecycle handlers. Same
 * observable contract (a filled order leaves the book), affordable
 * because the per-run Map holds a handful of rows.
 *
 * Expiry windows are judged on the FORK clock (same doctrine as every
 * other route here): the fill path's `_vetSignedOffer` judges them on
 * block.timestamp, and evm_increaseTime moves that far from wall time.
 */
async function handleSignedOffersGet(url, json) {
  const lend = (url.searchParams.get('lendingAsset') ?? '').toLowerCase();
  const coll = (url.searchParams.get('collateralAsset') ?? '').toLowerCase();
  const daysRaw = url.searchParams.get('durationDays');
  if (!/^0x[0-9a-f]{40}$/.test(lend)) {
    return json(400, { error: 'bad-lending-asset' });
  }
  if (!/^0x[0-9a-f]{40}$/.test(coll)) {
    return json(400, { error: 'bad-collateral-asset' });
  }
  const days = daysRaw === null ? NaN : Number(daysRaw);
  if (!Number.isInteger(days) || days < 1 || days > 4385) {
    return json(400, { error: 'bad-duration-days' });
  }

  const chainNow = await forkNowSec();
  const scoped = [...signedOffers.values()].filter(
    (r) =>
      r.order.lendingAsset.toLowerCase() === lend &&
      r.order.collateralAsset.toLowerCase() === coll &&
      Number(r.order.durationDays) === days &&
      (Number(r.order.expiresAt) === 0 || Number(r.order.expiresAt) > chainNow) &&
      (Number(r.order.deadline) === 0 || Number(r.order.deadline) > chainNow),
  );
  // Live lifecycle probe (see the route note) — two reads per
  // market-surviving row, fork-scale only.
  const consumed = await Promise.all(
    scoped.map(async (r) => {
      const [filled, nonceUsed] = await Promise.all([
        read('signedOfferFilledAmount', [r.orderHash]),
        read('isSignedOfferNonceUsed', [r.signer, BigInt(r.order.nonce)]),
      ]);
      return filled !== 0n || nonceUsed;
    }),
  );
  const offers = scoped
    .filter((_, i) => !consumed[i])
    // Ordering: the WORKER now caps per side at 100 BEST-PRICED rows
    // (lender asks by interestRateBps ASC, borrower bids by
    // interestRateBpsMax DESC, ties older-first — Codex #1145 r4). The
    // stub keeps a simple newest-first sort on purpose: a fork run's
    // book holds a handful of rows (never near any cap), and the desk
    // rebuilds its price ladder from row MEMBERSHIP, not array order —
    // re-implementing the per-side SQL here would only drift from the
    // worker's unit-tested surface.
    .sort((a, b) => b.createdAt - a.createdAt || (a.orderHash < b.orderHash ? -1 : 1))
    .map((r) => ({
      orderHash: r.orderHash,
      signer: r.signer,
      order: r.order,
      signature: r.signature,
      status: 'active',
      filledAmount: '0',
      expiresAt: Number(r.order.expiresAt),
      deadline: Number(r.order.deadline),
    }));
  // #2398 — the worker reports `truncated` (per-side cap of 100), and the
  // app treats an UNREPORTED flag as "may be partial", so the stub must
  // send it like the worker does. Computed from the same per-side counts
  // the worker caps on; a fork run's book never approaches the cap, so
  // this is false in practice and the rows above are never clipped.
  const SIDE_CAP = 100;
  const asks = offers.filter((r) => Number(r.order.offerType) === 0).length;
  const bids = offers.length - asks;
  const truncated = asks > SIDE_CAP || bids > SIDE_CAP;
  return json(200, { chainId: CHAIN_ID, offers, truncated });
}

async function handler(req, res) {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const parts = url.pathname.split('/').filter(Boolean);
  const json = (status, body) => {
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(JSON.stringify(body));
  };

  try {
    // CORS preflight — required for the browser's cross-origin JSON
    // POST to /signed-offers (the app runs on :4173, the stub on
    // :8788; a Content-Type: application/json POST always preflights).
    // Mirrors the worker's handleSignedOffersPreflight.
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        // #3922 — the app's writes carry a request reference, as the Worker allows.
        'Access-Control-Allow-Headers': 'Content-Type, x-request-ref',
        'Access-Control-Max-Age': '86400',
      });
      return res.end();
    }

    // Signed-offer book (#1131) — POST carries chainId in the BODY, so
    // it dispatches before the query-param chain guard below.
    if (req.method === 'POST' && parts[0] === 'signed-offers') {
      return await handleSignedOfferPost(req, json);
    }
    // Test-control routes (POST) — see the pin-mode note above.
    if (req.method === 'POST' && parts[0] === '__pin') {
      pinned = await capturePin();
      return json(200, { pinnedBlock: pinned.stats.indexer.lastBlock });
    }
    if (req.method === 'POST' && parts[0] === '__unpin') {
      pinned = null;
      return json(200, { ok: true });
    }
    if (req.method === 'POST' && parts[0] === '__ingest') {
      const raw = await readBody(req);
      if (raw.trim() === '') {
        ingestOverride = null;
        return json(200, { ok: true });
      }
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return json(400, { error: 'invalid-json' });
      }
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        return json(400, { error: 'invalid-body' });
      }
      ingestOverride = body;
      return json(200, { ok: true });
    }

    // The stub serves exactly ONE chain (the fork). An explicit
    // chainId for anything else must be a loud error, not Base
    // Sepolia data wearing the wrong label.
    const chainParam = url.searchParams.get('chainId');
    if (chainParam !== null && Number(chainParam) !== CHAIN_ID) {
      return json(400, { error: `stub serves chainId ${CHAIN_ID} only` });
    }

    // GET /signed-offers?chainId=&lendingAsset=&collateralAsset=
    //   &durationDays= — the market-scoped signed book (#1131).
    if (parts[0] === 'signed-offers') {
      return await handleSignedOffersGet(url, json);
    }

    // GET /offers/stats?chainId= — freshness piggyback. Report the
    // FORK's latest block/timestamp so evm_increaseTime never reads
    // as a stalled cursor (pin mode: the captured cursor instead).
    if (parts[0] === 'offers' && parts[1] === 'stats') {
      if (pinned) {
        return json(200, { ...pinned.stats, ingest: ingestNow(pinned.stats.indexer.lastBlock) });
      }
      const block = await pub.getBlock({ blockTag: 'latest' });
      return json(200, {
        indexer: { lastBlock: Number(block.number), updatedAt: Number(block.timestamp) },
        ingest: ingestNow(Number(block.number)),
      });
    }

    // GET /offers/active?chainId=&limit= — the full book in one page
    // (`limit` deliberately ignored: nextBefore null promises
    // completeness, see activeOfferIds). Pin mode serves the frozen
    // snapshot. The optional market params (Rate Desk #1129 —
    // lendingAsset / collateralAsset / durationDays) scope the page
    // exactly like the worker's server-side filter; the pinned
    // snapshot gets the same scope applied so pin mode stays honest
    // for a market-scoped consumer too.
    if (parts[0] === 'offers' && parts[1] === 'active') {
      if (pinned) {
        return json(200, {
          ...pinned.active,
          offers: applyOfferFlags(
            applyMarketScope(pinned.active.offers, url),
            url,
            await forkNowSec(),
          ),
        });
      }
      const [ids, chainNow] = await Promise.all([activeOfferIds(), forkNowSec()]);
      const offers = (await Promise.all(ids.map((id) => mapOffer(id, chainNow))))
        .filter((o) => o && o.status === 'active')
        // Production serves ORDER BY offer_id DESC; the contract's
        // swap-and-pop active list is unordered — restore the shape.
        .sort((a, b) => b.offerId - a.offerId);
      return json(200, {
        chainId: CHAIN_ID,
        offers: applyOfferFlags(applyMarketScope(offers, url), url, chainNow),
        nextBefore: null,
      });
    }

    // GET /offers/markets?chainId= — Rate Desk market discovery
    // (#1129). Mirrors the worker's SQL aggregation: every DISTINCT
    // (lendingAsset, collateralAsset, durationDays) triple with live
    // ERC-20/ERC-20 offers, per-side counts + best headline rates,
    // most-active first. Not frozen by pin mode (production pins only
    // the active feed + freshness cursor). NB the desk's tape route
    // (/loans/recent) is deliberately still NOT stubbed: nothing in
    // the suite asserts on the tape, so the app's honest "couldn't
    // load recent fills" state stands in — the phase-2 chart/History
    // routes below cover the cross-status reads the specs DO assert.
    if (parts[0] === 'offers' && parts[1] === 'markets') {
      const [ids, chainNow] = await Promise.all([activeOfferIds(), forkNowSec()]);
      const rows = (await Promise.all(ids.map((id) => mapOffer(id, chainNow)))).filter(
        (o) =>
          o &&
          o.status === 'active' &&
          o.assetType === 0 &&
          o.collateralAssetType === 0 &&
          // Production excludes BOTH vehicle kinds unconditionally
          // (is_sale_vehicle = 0 AND is_offset_vehicle = 0): sale /
          // offset bookkeeping rows must never advertise a market
          // (Codex #1134 round-5 P2 — an offset-only "market" would
          // be auto-selected and then render an empty book).
          o.isSaleVehicle !== true &&
          o.isOffsetVehicle !== true,
      );
      const byKey = new Map();
      for (const o of rows) {
        const key = `${o.lendingAsset.toLowerCase()}:${o.collateralAsset.toLowerCase()}:${o.durationDays}`;
        let m = byKey.get(key);
        if (!m) {
          m = {
            lendingAsset: o.lendingAsset,
            collateralAsset: o.collateralAsset,
            durationDays: o.durationDays,
            lenderOffers: 0,
            borrowerOffers: 0,
            bestAskBps: null,
            bestBidBps: null,
          };
          byKey.set(key, m);
        }
        if (o.offerType === 0) {
          m.lenderOffers += 1;
          m.bestAskBps =
            m.bestAskBps === null
              ? o.interestRateBps
              : Math.min(m.bestAskBps, o.interestRateBps);
        } else {
          m.borrowerOffers += 1;
          m.bestBidBps =
            m.bestBidBps === null
              ? o.interestRateBpsMax
              : Math.max(m.bestBidBps, o.interestRateBpsMax);
        }
      }
      const markets = [...byKey.values()].sort(
        (a, b) =>
          b.lenderOffers + b.borrowerOffers - (a.lenderOffers + a.borrowerOffers),
      );
      return json(200, { chainId: CHAIN_ID, markets });
    }

    // GET /offers/by-creator/:addr — exhaustive walk (see userOfferIds).
    if (parts[0] === 'offers' && parts[1] === 'by-creator' && parts[2]) {
      const creator = parts[2].toLowerCase();
      const [ids, chainNow] = await Promise.all([userOfferIds(creator), forkNowSec()]);
      const offers = (
        await Promise.all([...ids].map((id) => mapOffer(id, chainNow)))
      ).filter(Boolean);
      return json(200, { chainId: CHAIN_ID, creator, offers, nextBefore: null });
    }

    // GET /offers/by-current-holder/:addr — active offers whose
    // position NFT the wallet currently holds.
    if (parts[0] === 'offers' && parts[1] === 'by-current-holder' && parts[2]) {
      const holder = parts[2].toLowerCase();
      const [ids, chainNow] = await Promise.all([activeOfferIds(), forkNowSec()]);
      const offers = [];
      for (const id of ids) {
        const o = await mapOffer(id, chainNow);
        if (!o || o.status !== 'active') continue;
        // ownerOf REVERTING is the semantic "NFT burned / nobody
        // holds it" answer; any other failure (ABI/RPC) must 500.
        let owner = null;
        try {
          const tokenId = BigInt(o.positionTokenId);
          const retired = POSITION_NFT !== DIAMOND && (await read('isPositionRetired', [tokenId]));
          if (!retired) {
            owner = await pub.readContract({ address: POSITION_NFT, abi: POSITION_ERC721_ABI, functionName: 'ownerOf', args: [tokenId] });
          }
        } catch (e) {
          if (!isRevertError(e)) throw e;
        }
        if (owner && owner.toLowerCase() === holder) offers.push(o);
      }
      offers.sort((a, b) => b.offerId - a.offerId);
      return json(200, { chainId: CHAIN_ID, offers, nextBefore: null });
    }

    // GET /offers/:id?chainId=
    if (parts[0] === 'offers' && parts[1] && /^\d+$/.test(parts[1])) {
      const offer = await mapOffer(Number(parts[1]), await forkNowSec());
      return offer ? json(200, offer) : json(404, { error: 'not found' });
    }

    // GET /loans/by-lender/:addr | /loans/by-borrower/:addr. Side is
    // decided by WHICH position NFT the wallet holds (held tokenId ==
    // loan.lenderTokenId → lender side; == borrowerTokenId → borrower
    // side), matching production's current-owner columns — the
    // immutable lender/borrower fields would hide a transferred or
    // bought position from its new holder.
    if (
      parts[0] === 'loans' &&
      (parts[1] === 'by-lender' || parts[1] === 'by-borrower') &&
      parts[2]
    ) {
      const side = parts[1] === 'by-lender' ? 'lender' : 'borrower';
      const addr = parts[2].toLowerCase();
      const held = await userPositionLoans(addr);
      const loans = (
        await Promise.all(
          held.map(async ({ loanId, tokenId }) => {
            const l = await mapLoan(loanId);
            if (!l) return null;
            const sideTokenId =
              side === 'lender' ? l.lenderTokenId : l.borrowerTokenId;
            return String(tokenId) === sideTokenId ? l : null;
          }),
        )
      ).filter(Boolean);
      return json(200, { chainId: CHAIN_ID, side, address: addr, loans, nextBefore: null });
    }

    // GET /loans/by-current-holder/:addr — #4358: every loan where the wallet
    // holds either position NFT, with the current-owner columns production
    // serves (the public NFT checker reads them to pick the held side).
    if (parts[0] === 'loans' && parts[1] === 'by-current-holder' && parts[2]) {
      const addr = parts[2].toLowerCase();
      const held = await userPositionLoans(addr);
      const byLoan = new Map();
      for (const { loanId, tokenId } of held) {
        const l = byLoan.get(String(loanId)) ?? (await mapLoan(loanId));
        if (!l) continue;
        if (String(tokenId) === l.lenderTokenId) l.lenderCurrentOwner = addr;
        if (String(tokenId) === l.borrowerTokenId) l.borrowerCurrentOwner = addr;
        byLoan.set(String(loanId), l);
      }
      const loans = [...byLoan.values()].sort((a, b) => b.loanId - a.loanId);
      return json(200, { chainId: CHAIN_ID, address: addr, loans, nextBefore: null });
    }

    // GET /loans/rate-candles?chainId=&lendingAsset=&collateralAsset=
    //   &durationDays=&interval=&range= — Rate Desk phase 2 (#1130).
    // Mirrors the worker's handleLoansRateCandles (loanRoutes.ts): all
    // three market params REQUIRED (a candle series is per-market by
    // definition), interval/range default 1h/30d and 400 outside the
    // enums; the 400 mirroring is deliberately loose — the desk only
    // ever sends valid params. Fill scope matches production exactly:
    // cross-status loans for the market, ERC-20 both legs, sale
    // vehicles excluded (see isSaleVehicleLoan). The range lower bound
    // is judged on the FORK's clock — evm_increaseTime moves fills far
    // from wall time, and a wall-clock bound would drop every
    // time-travelled fill from a "30d" window.
    //
    // KNOWN DIVERGENCE — mutable vs init fill terms (Codex #1139
    // round-5 P2): production candles read the IMMUTABLE init_*
    // snapshot columns (COALESCE(init_rate_bps, interest_rate_bps),
    // init_principal, and the init tenor for market scoping —
    // migration 0032 §2), while this stub hydrates from live
    // getLoanDetails, i.e. CURRENT loan state. A fill whose terms
    // mutate mid-suite (partial repay shrinks principal + resets
    // startTime — which also feeds startAt here, extendLoanInPlace
    // rewrites rate/duration and would move the loan across tenor
    // markets) would fold post-mutation terms into the candles.
    // Acceptable for the current suite: spec 18 seeds fills and runs
    // every candle assert BEFORE any repay (the History test's
    // repayLoanInFull happens after all candle asserts, in its own
    // freshMarketTenor — never a candle-asserted market), and no spec
    // drives partial repays or extensions against a market whose
    // candles are asserted. If a future spec needs mutation-proof
    // candles, hydrate the init terms from the fork's LoanInitiated /
    // LoanInitiatedDetails logs instead of getLoanDetails.
    if (parts[0] === 'loans' && parts[1] === 'rate-candles') {
      const lend = url.searchParams.get('lendingAsset');
      const coll = url.searchParams.get('collateralAsset');
      const daysRaw = url.searchParams.get('durationDays');
      const days = daysRaw === null ? null : Number(daysRaw);
      if (
        (lend !== null && !/^0x[0-9a-f]{40}$/i.test(lend)) ||
        (coll !== null && !/^0x[0-9a-f]{40}$/i.test(coll)) ||
        (days !== null && (!Number.isInteger(days) || days < 1 || days > 4385))
      ) {
        return json(400, { error: 'bad-market-filter' });
      }
      if (lend === null || coll === null || days === null) {
        return json(400, { error: 'market-filter-required' });
      }
      // Own-property lookups only, mirroring the worker (Codex #1139
      // round-1 P3): a raw `interval=toString` must 400, never resolve
      // an inherited Object.prototype member.
      const intervalRaw = url.searchParams.get('interval') ?? '1h';
      const intervalSec = Object.hasOwn(CANDLE_INTERVALS, intervalRaw)
        ? CANDLE_INTERVALS[intervalRaw]
        : undefined;
      if (intervalSec === undefined) return json(400, { error: 'bad-interval' });
      const rangeRaw = url.searchParams.get('range') ?? '30d';
      const rangeDays = Object.hasOwn(CANDLE_RANGES, rangeRaw)
        ? CANDLE_RANGES[rangeRaw]
        : undefined;
      if (rangeDays === undefined) return json(400, { error: 'bad-range' });

      const [ids, chainNow] = await Promise.all([allLoanIds(), forkNowSec()]);
      const loans = (await Promise.all(ids.map((id) => mapLoan(Number(id))))).filter(
        (l) =>
          l &&
          l.lendingAsset.toLowerCase() === lend.toLowerCase() &&
          l.collateralAsset.toLowerCase() === coll.toLowerCase() &&
          l.durationDays === days &&
          l.assetType === 0 &&
          l.collateralAssetType === 0 &&
          (rangeDays === null || l.startAt >= chainNow - rangeDays * 86400),
      );
      // Sale-vehicle probe only for rows that already match the market
      // — two extra reads per surviving loan, not per loan on the fork.
      const saleFlags = await Promise.all(loans.map((l) => isSaleVehicleLoan(l)));
      const fills = loans
        .filter((_, i) => !saleFlags[i])
        .map((l) => ({
          loanId: l.loanId,
          startAt: l.startAt,
          rateBps: l.interestRateBps,
          principal: BigInt(l.principal || '0'),
        }));
      return json(200, {
        chainId: CHAIN_ID,
        buckets: foldRateCandles(fills, intervalSec),
        // Fork terms are read from chain, so every loan is placed (#1142).
        unplaced: { count: 0, capped: false },
      });
    }

    // GET /loans/by-participant?chainId=&wallet=&limit=&before= — Rate
    // Desk phase 2 (#1130), the History tab's persisted-participation
    // view: every loan the wallet ever participated in, ALL statuses,
    // roles[] aggregated. Production reads the append-only
    // `loan_participants` table (seeded at LoanInitiated, appended on
    // every position-NFT transfer, never deleted). SIMPLIFICATION: the
    // fork tier's data has no position-NFT-transfer history to replay,
    // so a loan's CURRENT parties ARE its participants — the chain's
    // own userLoanIds index (both sides at init, append-only, all
    // statuses) is exactly that projection, roles derive from which
    // side(s) the wallet occupies on the loan struct, and the loan's
    // startAt stands in for the worker's MAX(from_at) participation
    // time (participation began at init — there are no transfers).
    //
    // Mirrors the worker's round-3 shape (Codex #1139): desk scoping
    // (ERC-20 both legs, sale vehicles excluded — the participants
    // SOURCE stays append-everything, the desk ROUTE scopes), ordering
    // by newest participation with loan-id tiebreak, and the composite
    // `before=<participatedAt>_<loanId>` cursor with `nextBefore` in
    // the same encoding.
    //
    // NO mirror of the worker's round-4 stub-shape guard (placeholder
    // '0x' assets / duration_days = 0 from the D1 fallback-B insert):
    // this stub hydrates every row from live getLoanDetails chain
    // reads, so a loan here always carries real asset addresses and a
    // real term — the stub-row window the worker guards against cannot
    // occur on the fork tier.
    if (parts[0] === 'loans' && parts[1] === 'by-participant') {
      const walletRaw = url.searchParams.get('wallet');
      if (!walletRaw) return json(400, { error: 'wallet-required' });
      const wallet = walletRaw.toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(wallet)) {
        return json(400, { error: 'bad-address' });
      }
      // #1023 — `fields=ids` (Activity's participation leg): the raw
      // all-scope loan-id set in one response. The fork tier has no
      // transfer history, so the chain's own userLoanIds index IS the
      // participation set; never truncated at fixture scale. The
      // `loanIds` shape matters — the client fails closed without it.
      if (url.searchParams.get('fields') === 'ids') {
        const allIds = await userAllLoanIds(wallet);
        return json(200, {
          chainId: CHAIN_ID,
          wallet,
          loanIds: allIds.map((id) => Number(id)).sort((a, b) => b - a),
          truncated: false,
        });
      }
      const limitRaw = Number(url.searchParams.get('limit'));
      const limit =
        Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 50;
      const beforeRaw = url.searchParams.get('before');
      const beforeMatch =
        beforeRaw === null ? null : /^(\d+)_(\d+)$/.exec(beforeRaw);
      const before = beforeMatch
        ? { at: Number(beforeMatch[1]), loanId: Number(beforeMatch[2]) }
        : null;

      const ids = await userAllLoanIds(wallet);
      const mapped = (await Promise.all(ids.map((id) => mapLoan(id)))).filter(
        (l) => l && l.assetType === 0 && l.collateralAssetType === 0,
      );
      // Sale-vehicle probe only for rows that already passed the cheap
      // ERC-20 scope check — same idiom as the rate-candles route above.
      const saleFlags = await Promise.all(mapped.map((l) => isSaleVehicleLoan(l)));
      const rows = mapped
        .filter((_, i) => !saleFlags[i])
        .map((l) => ({ l, at: l.startAt }))
        .filter(
          ({ l, at }) =>
            before === null ||
            at < before.at ||
            (at === before.at && l.loanId < before.loanId),
        )
        .sort((a, b) => b.at - a.at || b.l.loanId - a.l.loanId);
      const page = rows.slice(0, limit);
      const loans = page.map(({ l, at }) => {
        const roles = [];
        if (l.borrower.toLowerCase() === wallet) roles.push('borrower');
        if (l.lender.toLowerCase() === wallet) roles.push('lender');
        // Sorted, like the worker's deterministic wire shape.
        return { ...l, participatedAt: at, roles: roles.sort() };
      });
      const nextBefore =
        page.length === limit && page.length > 0
          ? `${page[page.length - 1].at}_${page[page.length - 1].l.loanId}`
          : null;
      return json(200, { chainId: CHAIN_ID, wallet, loans, nextBefore });
    }

    // GET /loans/:id?chainId=
    if (parts[0] === 'loans' && parts[1] && /^\d+$/.test(parts[1])) {
      const loan = await mapLoan(Number(parts[1]));
      return loan ? json(200, loan) : json(404, { error: 'not found' });
    }

    // GET /notifications/:addr — the in-app inbox feed (#1213).
    //
    // CHAIN-DERIVED FIRST (#3207). A wallet the local chain has addressed a
    // claim-horizon event to (RewardEntryExpiryArmed / RewardEntryExpiryBegun,
    // owner in the indexed `user` topic) gets the rows the INDEXER would
    // materialize from those real logs — through the indexer's own planner,
    // shared from @vaipakam/lib/rewardOwnerNotifications — serialized the way
    // the route serializes them (apps/indexer/src/loanRoutes.ts
    // `notificationToJson`), newest first. Nothing in those rows is written
    // here: spec 54 proves the RL-3 pre-expiry notice from them.
    //
    // Every other wallet keeps the synthetic feed below, which spec 22 reads.
    // A small
    // deterministic synthetic feed is enough for the frontend spec:
    // read/unread is CLIENT-side, so the spec drives the whole flow
    // (badge count → open → mark-read → deep-link) off these rows without
    // any server read-state. Newest-first by chain order; a `before`
    // cursor returns the empty second page (single-page fixture).
    if (parts[0] === 'notifications' && parts[1]) {
      const addr = parts[1].toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(addr)) {
        return json(400, { error: 'bad-address' });
      }
      const before = url.searchParams.get('before');
      const derived = await ownerNotificationsFromChain(addr);
      if (derived.length > 0) {
        return json(200, {
          chainId: CHAIN_ID,
          address: addr,
          notifications: before ? [] : derived,
          nextBefore: null,
        });
      }
      const notifications = before
        ? []
        : [
            // A keeper HF-band row (#1213 PR 2b): cron-shaped (eventKind
            // null, sentinel logIndex) like the calendar rows, written by
            // apps/keeper's liquidator piggyback.
            {
              id: 4,
              kind: 'hf_alert',
              loanId: 3,
              offerId: null,
              eventKind: null,
              data: null,
              createdAt: 1_700_000_400,
              blockNumber: 400,
              logIndex: 1_000_000,
            },
            // A CRON calendar row (#1213 PR 2): event-less (eventKind null)
            // but block-stamped at the sweep's head so it sorts as current.
            {
              id: 3,
              kind: 'maturity_7d',
              loanId: 3,
              offerId: null,
              eventKind: null,
              data: null,
              createdAt: 1_700_000_300,
              blockNumber: 300,
              logIndex: 1_000_000, // cron sentinel — above real logs
            },
            {
              id: 2,
              kind: 'loan_repaid',
              loanId: 2,
              offerId: null,
              eventKind: 'LoanRepaid',
              data: null,
              createdAt: 1_700_000_200,
              blockNumber: 200,
              logIndex: 1,
            },
            {
              id: 1,
              kind: 'loan_matched',
              loanId: 1,
              offerId: null,
              eventKind: 'LoanInitiated',
              data: null,
              createdAt: 1_700_000_100,
              blockNumber: 100,
              logIndex: 0,
            },
            // RL-3 (#1956) — the free pre-expiry notice: addressed to a
            // reward entry's OWNER, so it names a reward entry (in `data`),
            // never a loan. Oldest in the feed so the rows above keep their
            // order.
            {
              id: 5,
              kind: 'reward_final_notice',
              loanId: null,
              offerId: null,
              eventKind: 'RewardEntryExpiryArmed',
              data: { entryId: '9', finalNoticeFrom: 1_700_000_000 },
              createdAt: 1_700_000_050,
              blockNumber: 50,
              logIndex: 0,
            },
          ];
      return json(200, { chainId: CHAIN_ID, address: addr, notifications, nextBefore: null });
    }

    // GET /metrics/recycling?chainId=&days=[&recyclingFixture=] and
    // GET /metrics/loop-closure?chainId=&days= — the recycling
    // transparency reads (#1218 / #1349 M5). FIXTURE-served, not
    // chain-hydrated: production derives them from a cron-captured D1
    // history a fresh e2e chain has none of, and the page's job is the
    // non-empty postures. See recycling-fixture.mjs for the shape rules and
    // the variant switch. An unknown variant is a loud 400, never the
    // default — a typo in a spec must not silently assert the wrong state.
    if (parts[0] === 'metrics' && parts[1] === 'recycling') {
      const body = recyclingBody(url, CHAIN_ID, DIAMOND, Date.now());
      return body ? json(200, body) : json(400, { error: 'unknown recyclingFixture variant' });
    }
    if (parts[0] === 'metrics' && parts[1] === 'loop-closure') {
      return json(200, loopClosureBody(url, CHAIN_ID, Date.now()));
    }

    // GET /activity — the Home feed degrades honestly on empty.
    // A request by actor for chain-derived kinds only (the Claims page's
    // seller-claim discovery) is served from the chain; see
    // `chainDerivedActivity`.
    if (parts[0] === 'activity') {
      const actor = url.searchParams.get('actor')?.toLowerCase();
      const kinds = (url.searchParams.get('kind') ?? '').split(',').filter(Boolean);
      if (actor && kinds.length > 0 && kinds.every((k) => CHAIN_DERIVED_ACTIVITY_KINDS.has(k))) {
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 50) || 50, 1), 200);
        const page = await chainDerivedActivity(actor, kinds, limit, url.searchParams.get('before'));
        return json(200, { chainId: CHAIN_ID, ...page });
      }
      return json(200, { chainId: CHAIN_ID, events: [], nextBefore: null });
    }

    return json(404, { error: 'no such route in the e2e indexer stub' });
  } catch (e) {
    // Server-side log only — even a localhost test stub shouldn't echo
    // exception internals in a response body (CodeQL js/stack-trace-exposure).
    console.error('[indexer-stub]', e);
    return json(500, { error: 'internal stub error' });
  }
}

/**
 * Startup guard: do the committed ABIs match the contracts the e2e chain
 * was built from? (#1518, reshaped by #2334)
 *
 * This guard was written when the chain was a fork of live Base Sepolia
 * and the ABIs came from this checkout, so the two could drift for weeks:
 * #1392 appended three fields to the Offer struct on 2026-07-21 and
 * re-exported the ABIs in the same commit, but was never deployed. After
 * that, `getOffer` returned 39 words where the ABI expected 42, the served
 * offer book came back empty, and four specs timed out for ~2 weeks on
 * messages that named the book and never the cause. Back then a mismatch
 * was an environment fact (deploy lag), so it only warned.
 *
 * Since #2334 the chain is deployed from THIS checkout's contracts, so
 * deploy lag is gone. A mismatch can now mean only that the committed ABI
 * JSONs disagree with the contract source in the same tree: a defect in
 * the tree, fixed by re-exporting the ABIs. It therefore fails startup
 * with that remedy, rather than letting specs time out on empty data.
 */
async function assertAbiMatchesChain() {
  // Static-head width the committed ABI expects, vs what the chain
  // returns. Only fully-static structs can be checked this way, which
  // is exactly the shape these paginated/detail reads have.
  const probes = [
    { fn: 'getOffer', args: [1n] },
    { fn: 'getLoanDetails', args: [1n] },
  ];
  // Every way the probe can fail to CHECK is fatal as well (#2351 r1): a
  // missing ABI entry, a struct this width test cannot measure, a revert,
  // an empty return. With the chain built from this checkout none of those
  // is environmental, and a guard that skips when it cannot look reads as
  // green while guarding nothing.
  const fail = (msg) => {
    console.error(`[indexer-stub] ABI guard: ${msg}`);
    process.exit(1);
  };
  for (const { fn, args } of probes) {
    const entry = DIAMOND_ABI_VIEM.find((e) => e.name === fn && e.type === 'function');
    const components = entry?.outputs?.[0]?.components;
    if (!components) {
      fail(
        `the committed ABI has no struct-returning ${fn}. Re-export the ABIs ` +
          `(contracts/script/exportFrontendAbis.sh); if ${fn} was renamed or ` +
          `removed on purpose, update this probe list.`,
      );
    }
    if (components.some((c) => /\[\]$|^string$|^bytes$/.test(c.type))) {
      fail(
        `${fn} now returns a struct with a dynamic member, so its width is no ` +
          `longer a fixed number of words and this check cannot measure it. ` +
          `Replace the width test for ${fn} with a decode check.`,
      );
    }
    let data;
    try {
      ({ data } = await pub.call({
        to: DIAMOND,
        data: encodeFunctionData({ abi: DIAMOND_ABI_VIEM, functionName: fn, args }),
      }));
    } catch (e) {
      fail(
        `${fn} could not be called on the e2e chain (${e?.shortMessage ?? e?.message ?? e}). ` +
          `The chain runs this checkout's contracts, so a committed selector ` +
          `that reverts means the ABI JSONs are stale: run ` +
          `contracts/script/exportFrontendAbis.sh and commit the result. See #1518.`,
      );
    }
    const words = ((data?.length ?? 2) - 2) / 64;
    if (words !== components.length) {
      fail(
        `ABI DRIFT — ${fn} returns ${words} words on the e2e chain, but the ` +
          `committed ABI expects ${components.length}. The chain was deployed ` +
          `from this checkout's contracts, so the committed ABI JSONs are out ` +
          `of sync with the source: run contracts/script/exportFrontendAbis.sh ` +
          `and commit the result. See #1518.`,
      );
    }
  }
}

http.createServer(handler).listen(PORT, '127.0.0.1', async () => {
  await assertAbiMatchesChain();
  console.log(`[indexer-stub] serving chain-hydrated indexer on :${PORT}`);
});
