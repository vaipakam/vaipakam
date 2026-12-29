// The stand-in for the two Workers alpha05 reads (plain .mjs: global setup
// spawns it with the stock `node`, no TS loader in the child):
//
//  - the indexer's `GET /health/ingest`, hydrated from the local chain on
//    every request (its cursor is the chain's head, scanned "now"), so the
//    freshness stamp reads a real block and a real age, and the posture
//    control lets a spec put the index into `stale` (cursor half an hour
//    behind), `down` (503), `other-diamond` (an index describing a
//    protocol contract this build does not bind to), `schema-pending`
//    (the indexer's schema gate has stopped its scans), `rebuilding` or
//    `behind` (its records are being rebuilt, or are many blocks behind,
//    #3733) or `replay-unsaid` (it states neither) — the states RB-RAILS
//    says the stamp must tell apart;
//  - the indexer's `GET /health/keeper?chainId=` (#4582): an empty report,
//    the indexer's answer for a chain whose keeper has written no row, so
//    every keeper pass reads unknown. Refused with 503 while the posture is
//    `down`;
//  - the indexer's push rail, `GET /ws/chain/:chainId`: refused with 503,
//    the indexer's own answer while push is off, so the stamp's "push
//    unavailable, polling" line is exercised rather than mocked;
//  - the read-only RPC proxy's `POST /rpc/:chainId`, forwarded to Anvil
//    verbatim (alpha05 refuses a per-chain RPC URL, so this is the ONLY
//    way the dev server's reads reach the fixture chain);
//  - the indexer's `GET /activity?actor=…&kind=…`, for the seller-claim and
//    extension-reserve kinds only: read from the chain's own logs of those
//    events, filed under the seller or the reserve's depositor as the
//    indexer files them (topic 2 of each: the loan is topic 1), so Claims
//    discovers a sold position or a reserve the way it does against the
//    real Worker. Refused with 503 while the posture is `down`, as the whole
//    index is;
//  - the indexer's `GET /activity?wallet=…` (#3677): every Diamond event
//    naming the wallet, and every event on a loan it opened, with what a
//    spec adds through `/__stub/activity` (rows with amounts, the pending
//    lane, repaired endings, the completeness flag);
//  - the indexer's `GET /offers/active?chainId&limit&before`, the offer
//    book: every offer the chain's `OfferCreated` logs name, read back from
//    the Diamond and filed `active` while the protocol reports it open or
//    lazily expired (as the indexer files it, expiry being lazy on-chain),
//    newest first, paged by id. The rate desk's market scope is honoured as
//    the indexer honours it (`lendingAsset`, `collateralAsset`,
//    `durationDays`, and the opt-in `excludeExpired`, `excludeSaleVehicles`
//    and `excludeOffsetVehicles`). Also refused while the posture is `down`;
//  - the indexer's `GET /offers/:id/nearest?chainId&limit` (#3623): the
//    other side's open token offers on the offer's pair, ranked as the
//    indexer ranks them. Refused while the posture is `down`;
//  - the indexer's `GET /offers/kept-amounts/:holder?chainId` (#3744): what
//    is set apart now for the position tokens an address holds, from the
//    chain's `OfferRefundHeld` logs and its own reads. Refused while the
//    posture is `down`;
//  - the indexer's `GET /intents/nearest` (#3660): the open borrow requests
//    closest to an Auto-lend slot's terms, ranked as the indexer ranks them.
//    Refused while the posture is `down`;
//  - the indexer's `GET /offers/markets?chainId`, the rate desk's market
//    list: the open token-against-token offers above, unexpired and without
//    the sale and early-close vehicles, grouped by both tokens and the term,
//    with each side's count and best rate (a lender's lowest rate, a
//    borrower's highest ceiling), deepest market first. Signed orders are
//    not counted here: the stand-in's markets are the on-chain book's only.
//    Refused while the posture is `down`;
//  - the indexer's `GET /loans/recent?chainId&limit&lendingAsset&
//    collateralAsset&durationDays&excludeSaleVehicles`, the recent loans the
//    rate warning compares against: every loan the chain's `LoanInitiated`
//    logs name, read back from the Diamond, filtered to the scope asked for
//    and echoing that scope as the indexer does. The agreed rate is the
//    loan's stored rate and amount (the fixture never refinances or part-
//    repays a loan it reads here), filed under the loan's own term.
//    Refused while the posture is `down`;
//  - the indexer's `GET /loans/rate-candles?chainId&lendingAsset&
//    collateralAsset&durationDays&interval&range`, the desk's executed-rate
//    chart: those loans folded per period (first, high, low and last agreed
//    rate, the count and the amounts lent), only periods with a loan, the
//    range counted back from the wall clock as the indexer counts it.
//    Refused while the posture is `down`;
//  - the indexer's `GET /loans/by-participant?chainId&wallet&scope&limit&
//    before`, the desk's history: every loan the wallet was the lender or
//    the borrower of at opening (the fixture never moves a position), the
//    desk scope by default, newest first on the indexer's cursor. Refused
//    while the posture is `down`;
//  - the indexer's `GET /notifications/:address?chainId&limit&before`, the
//    wallet's inbox: a `loan_matched` row for both parties of every
//    `LoanInitiated` and a `loan_repaid` row for both parties of every
//    `LoanRepaid`, from the chain's logs (filed under the loan's parties, as
//    the indexer files them under the position holders when no position has
//    moved), with ids in chain order, plus any rows a spec adds through
//    `POST /__stub/notifications` (kinds the fixture cannot reach by itself,
//    such as health bands, reward deadlines, an unknown kind or an
//    unreadable row), stamped after every chain row. Newest first, paged by
//    the indexer's `block:log:id` cursor, with the `newerThan` count of rows
//    written after an id; refused while the posture is `down`.
//  - the indexer's signed-order book: `POST /signed-offers` takes a gasless
//    order as the indexer does (the 31 fields in wire form, a live expiry,
//    the signature recovered over the protocol's domain for this chain and
//    Diamond, then the chain's own fill and nonce marks), answering 201 on
//    first post, 200 on a re-post and 400 or 409 by the indexer's codes; and
//    `GET /signed-offers?chainId&lendingAsset&collateralAsset&durationDays
//    &signer` serves the stored orders of one market, lenders' then
//    borrowers', best rate first. A row leaves the book once the chain logs
//    its cancel or its nonce's burn, as the indexer's lifecycle handlers
//    retire it, unless a spec holds the book behind the chain
//    (`POST /__stub/signed-offers { lag: true }`) to show what a lagging
//    book looks like. `GET /__stub/signed-offers` lists every held order by
//    hash and signer, in any market (#4204). A spec may also mark orders as held for a re-check
//    after a reorganisation (`{ replay: [orderHash…] }`), as the indexer's
//    rebuild does (#3411): a shared read leaves them out and counts them in
//    `awaitingReplay`; a signer-scoped read lists them with
//    `replayPending: true` and counts them too. Both refused while the
//    posture is `down`;
//  - the alert service (the agent Worker, which alpha05 is pointed at here
//    too): `GET /push/status`, `POST /link/telegram`, `POST /telegram/test`,
//    `POST /unlink/telegram`, `POST /telegram/status` and `PUT /thresholds`, answering as the agent
//    does (codes, refusals and statuses), with each signed request accepted
//    once. It does NOT verify signatures: it records every request
//    (`GET /__stub/agent`), and the spec checks each signature against the
//    shared message builders, which is the stronger claim. A spec drives
//    the bot handshake, the push posture and one forced answer through
//    `POST /__stub/agent`.
//
//  - the indexer's `GET /rewards/claimed?chainId&wallet` (RW-31): the
//    wallet's lifetime claimed rewards, summed from the chain's own claim and
//    vault-delivery logs on the claim-day basis. Refused while `down`;
//
// Everything a world read would need beyond these lands with the route
// that reads it, hydrated from the chain the same way.
import { activityActor } from '@vaipakam/lib/activityActor';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createPublicClient, decodeEventLog, hashStruct, http as viemHttp, keccak256, recoverTypedDataAddress, toEventSelector } from 'viem';
import { canonicalOrderJson, parseStoredOrderJson, SIGNED_OFFER_FIELDS } from '@vaipakam/lib/signedOfferWire';
// The one wire-to-message rule the app and the indexer use (bytes32 fields
// such as the set root stay hex), so the stand-in cannot drift from it.
import { signedOfferMessage } from '@vaipakam/lib/signedOfferSet';

/** How long a slowed agent answer waits (see the agent's `slow` control). */
const SLOW_ANSWER_MS = 6_000;

const CHAIN_ID = 84532;
const ANVIL_URL = process.env.ALPHA05_E2E_ANVIL_URL ?? 'http://127.0.0.1:8546';
const PORT = Number(process.env.ALPHA05_E2E_STUB_PORT ?? 8789);
const STALE_SECONDS = 30 * 60 + 5;
const OTHER_DIAMOND = '0x00000000000000000000000000000000000000ff';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The e2e bundle global setup writes after deploying the fixture (never the
// committed one, whose 84532 entry is the live testnet).
const DEPLOYMENT = JSON.parse(fs.readFileSync(path.resolve(HERE, '..', '.state', 'deployments.json'), 'utf8'))[String(CHAIN_ID)];

// The activity events the stand-in serves, from the combined Diamond ABI
// (the seller's recorded event is a library's, so it is in no single
// facet's file). Each carries its loan (a reserve kind: its borrowing) as topic 1 and its actor as topic 2.
const DIAMOND_ABI = JSON.parse(fs.readFileSync(path.resolve(HERE, '..', '..', '..', '..', 'packages', 'contracts', 'src', 'diamondAbi.json'), 'utf8'));
const SELLER_KINDS = ['SellerInterestClaimRecorded', 'SellerInterestPaid', 'SellerInterestClaimClosed', 'SellerInterestWithdrawn'];
// The same list the app's reserve discovery asks for (`RESERVE_KINDS` in
// src/shared/claims/reserve.ts): the stand-in refuses a kind it does not
// serve, so a kind the app adds must be added here too. Both carry the
// borrowing as topic 1 and the depositor as topic 2, and no loan: the row
// names the borrowing in its args, as the index's does.
const RESERVE_KINDS = ['BorrowingReserveFunded', 'BorrowingReserveWithdrawn'];
const ACTIVITY_KINDS = [...SELLER_KINDS, ...RESERVE_KINDS];
const ACTIVITY_TOPICS = new Map(
  ACTIVITY_KINDS.map((name) => {
    const item = DIAMOND_ABI.find((e) => e.type === 'event' && e.name === name);
    if (!item) throw new Error(`the Diamond ABI has no ${name} event`);
    return [toEventSelector(item), name];
  }),
);

const LOAN_INITIATED = toEventSelector(DIAMOND_ABI.find((e) => e.type === 'event' && e.name === 'LoanInitiated'));
const LOAN_REPAID = toEventSelector(DIAMOND_ABI.find((e) => e.type === 'event' && e.name === 'LoanRepaid'));
const OFFER_CREATED = toEventSelector(DIAMOND_ABI.find((e) => e.type === 'event' && e.name === 'OfferCreated'));
const REWARDS_CLAIMED = toEventSelector(DIAMOND_ABI.find((e) => e.type === 'event' && e.name === 'InteractionRewardsClaimed'));
const REWARD_TO_VAULT = toEventSelector(DIAMOND_ABI.find((e) => e.type === 'event' && e.name === 'RewardDeliveredToVault'));
const chain = createPublicClient({ transport: viemHttp(ANVIL_URL) });

/** One offer in the indexer's `/offers/active` row shape (amounts as text). */
async function offerRow(id) {
  const read = (functionName) => chain.readContract({ address: DEPLOYMENT.diamond, abi: DIAMOND_ABI, functionName, args: [id] });
  const [o, state, linked] = await Promise.all([read('getOffer'), read('getOfferState'), read('getOfferLinkedLoanId')]);
  // 0 = open, 4 = expired: the indexer keeps a lapsed offer `active`.
  if (Number(state) !== 0 && Number(state) !== 4) return null;
  const lender = Number(o.offerType) === 0;
  return {
    chainId: CHAIN_ID,
    offerId: Number(id),
    status: 'active',
    creator: o.creator.toLowerCase(),
    offerType: Number(o.offerType),
    lendingAsset: o.lendingAsset.toLowerCase(),
    collateralAsset: o.collateralAsset.toLowerCase(),
    assetType: Number(o.assetType),
    collateralAssetType: Number(o.collateralAssetType),
    tokenId: o.tokenId.toString(),
    collateralTokenId: o.collateralTokenId.toString(),
    quantity: o.quantity.toString(),
    collateralQuantity: o.collateralQuantity.toString(),
    amount: o.amount.toString(),
    amountMax: o.amountMax.toString(),
    amountFilled: o.amountFilled.toString(),
    interestRateBps: Number(o.interestRateBps),
    interestRateBpsMax: Number(o.interestRateBpsMax),
    collateralAmount: o.collateralAmount.toString(),
    collateralAmountMax: (o.collateralAmountMax === 0n ? o.collateralAmount : o.collateralAmountMax).toString(),
    collateralAmountFilled: o.collateralAmountFilled.toString(),
    durationDays: Number(o.durationDays),
    // The offer row's due date as the indexer sends it: 0 on an undated offer.
    dueBy: Number(o.dueBy),
    prepayAsset: o.prepayAsset.toLowerCase(),
    expiresAt: Number(o.expiresAt),
    isSaleVehicle: linked !== 0n && !lender,
    isOffsetVehicle: linked !== 0n && lender,
    refinanceTargetLoanId: Number(o.refinanceTargetLoanId),
    positionFlow: linked !== 0n || o.refinanceTargetLoanId !== 0n ? { movedSinceOpened: null } : null,
  };
}

/** Every offer id the chain's `OfferCreated` logs name, newest first. */
async function offerIds() {
  const logs = await anvil('eth_getLogs', [{ address: DEPLOYMENT.diamond, fromBlock: '0x0', toBlock: 'latest', topics: [OFFER_CREATED] }]);
  return [...new Set(logs.map((l) => BigInt(l.topics[1])))].sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
}

const REFUND_HELD_EVENT = DIAMOND_ABI.find((e) => e.type === 'event' && e.name === 'OfferRefundHeld');
const HOLDER_OF = [{ type: 'function', name: 'holderOf', stateMutability: 'view', inputs: [{ name: 'tokenId', type: 'uint256' }], outputs: [{ type: 'address' }] }];
const SUPPORTS = [{ type: 'function', name: 'supportsInterface', stateMutability: 'view', inputs: [{ name: 'id', type: 'bytes4' }], outputs: [{ type: 'bool' }] }];

/** 0 ERC-20, 1 ERC-721, 2 ERC-1155, by what the contract says it supports. */
async function assetKind(asset) {
  const says = (id) => chain.readContract({ address: asset, abi: SUPPORTS, functionName: 'supportsInterface', args: [id] }).catch(() => false);
  return (await says('0x80ac58cd')) ? 1 : (await says('0xd9b67a26')) ? 2 : 0;
}

/** `/offers/kept-amounts/:holder` (#3744): what is set apart now for the
 *  position tokens the address holds now, one line per token, asset and id,
 *  newest first. The whole list fits one page here. */
async function keptAmounts(holder) {
  const logs = await anvil('eth_getLogs', [{ address: DEPLOYMENT.diamond, fromBlock: '0x0', toBlock: 'latest', topics: [toEventSelector(REFUND_HELD_EVENT)] }]);
  const lines = new Map();
  for (const l of logs) {
    const { args } = decodeEventLog({ abi: [REFUND_HELD_EVENT], data: l.data, topics: l.topics });
    const heldSince = Number((await chain.getBlock({ blockNumber: BigInt(l.blockNumber) })).timestamp);
    lines.set(`${args.positionToken}-${args.asset}-${args.tokenId}`, { ...args, heldSince });
  }
  const kept = [];
  for (const a of [...lines.values()].reverse()) {
    const [now, amount] = await Promise.all([
      chain.readContract({ address: DEPLOYMENT.positionNFT, abi: HOLDER_OF, functionName: 'holderOf', args: [a.positionToken] }),
      chain.readContract({ address: DEPLOYMENT.diamond, abi: DIAMOND_ABI, functionName: 'getOfferRefundHeld', args: [a.positionToken, a.asset, a.tokenId] }),
    ]);
    if (now.toLowerCase() !== holder.toLowerCase() || amount === 0n) continue;
    kept.push({
      positionTokenId: a.positionToken.toString(),
      offerId: a.offerId.toString(),
      assetKind: await assetKind(a.asset),
      asset: a.asset.toLowerCase(),
      tokenId: a.tokenId.toString(),
      amount: amount.toString(),
      heldSince: a.heldSince,
    });
  }
  return { chainId: CHAIN_ID, address: holder.toLowerCase(), kept, truncated: false, nextBefore: null };
}

/** The indexer's expiry test: 0 never expires; wall-clock time, as the
 *  Worker reads it. */
const unexpired = (row) => row.expiresAt === 0 || row.expiresAt > Math.floor(Date.now() / 1000);

/** `/offers/active`: the open offers, newest first, `limit` per page, in
 *  the market scope and with the exclusions asked for. */
async function activeOffers(url) {
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? 50)));
  const before = url.searchParams.get('before');
  const lending = url.searchParams.get('lendingAsset')?.toLowerCase() ?? null;
  const collateral = url.searchParams.get('collateralAsset')?.toLowerCase() ?? null;
  const days = url.searchParams.get('durationDays');
  const keep = (row) =>
    (lending === null || row.lendingAsset === lending) &&
    (collateral === null || row.collateralAsset === collateral) &&
    (days === null || row.durationDays === Number(days)) &&
    (url.searchParams.get('excludeExpired') !== '1' || unexpired(row)) &&
    (url.searchParams.get('excludeSaleVehicles') !== '1' || !row.isSaleVehicle) &&
    (url.searchParams.get('excludeOffsetVehicles') !== '1' || !row.isOffsetVehicle);
  const offers = [];
  for (const id of await offerIds()) {
    if (offers.length === limit) break;
    if (before !== null && id >= BigInt(before)) continue;
    const row = await offerRow(id);
    if (row !== null && keep(row)) offers.push(row);
  }
  return { chainId: CHAIN_ID, offers, nextBefore: offers.length === limit ? offers[offers.length - 1].offerId : null };
}

/** `/offers/:id/nearest` (#3623): the other side's open token-against-token
 *  offers on the offer's two assets, unexpired, without the vehicles and the
 *  offer's own wallet, closest rate range first, then closest term, newest
 *  on a tie, as the indexer ranks them. */
async function nearestOffers(id, url) {
  const me = await offerRow(BigInt(id));
  if (me === null) return { status: 200, body: { chainId: CHAIN_ID, offerId: Number(id), eligible: false, reason: 'not-open' } };
  if (!unexpired(me)) return { status: 200, body: { chainId: CHAIN_ID, offerId: Number(id), eligible: false, reason: 'expired' } };
  if (me.assetType !== 0 || me.collateralAssetType !== 0) return { status: 200, body: { chainId: CHAIN_ID, offerId: Number(id), eligible: false, reason: 'not-erc20' } };
  if (me.isSaleVehicle || me.isOffsetVehicle) return { status: 200, body: { chainId: CHAIN_ID, offerId: Number(id), eligible: false, reason: 'loan-bound' } };
  const limit = Math.min(10, Math.max(1, Number(url.searchParams.get('limit') ?? 5)));
  const myMax = Math.max(me.interestRateBps, me.interestRateBpsMax);
  const all = [];
  for (const oid of await offerIds()) {
    const row = await offerRow(oid);
    if (row === null || !unexpired(row) || row.offerType === me.offerType) continue;
    if (row.lendingAsset !== me.lendingAsset || row.collateralAsset !== me.collateralAsset) continue;
    if (row.assetType !== 0 || row.collateralAssetType !== 0 || row.isSaleVehicle || row.isOffsetVehicle || row.creator === me.creator) continue;
    const rateGapBps = Math.max(0, row.interestRateBps - myMax, me.interestRateBps - Math.max(row.interestRateBps, row.interestRateBpsMax));
    all.push({ ...row, rateGapBps });
  }
  all.sort((a, b) => a.rateGapBps - b.rateGapBps || Math.abs(a.durationDays - me.durationDays) - Math.abs(b.durationDays - me.durationDays) || b.offerId - a.offerId);
  return { status: 200, body: { chainId: CHAIN_ID, offerId: Number(id), eligible: true, candidates: all.slice(0, limit), oppositeOpen: all.length } };
}

/** `/intents/nearest` (#3660): the open borrow requests on an Auto-lend
 *  slot's pair, unexpired, without the vehicles and the slot owner's own,
 *  closest rate first (how far a request's ceiling sits below the slot's
 *  lowest rate), then by how far its term runs past the slot's longest,
 *  newest on a tie, as the indexer ranks them. */
async function nearestForIntent(url) {
  const p = url.searchParams;
  const owner = (p.get('owner') ?? '').toLowerCase();
  const lending = (p.get('lending') ?? '').toLowerCase();
  const collateral = (p.get('collateral') ?? '').toLowerCase();
  const minRate = Number(p.get('minRateBps'));
  const maxDays = Number(p.get('maxDurationDays'));
  const limit = Math.min(10, Math.max(1, Number(p.get('limit') ?? 5)));
  const all = [];
  for (const oid of await offerIds()) {
    const row = await offerRow(oid);
    if (row === null || !unexpired(row) || row.offerType !== 1) continue;
    if (row.lendingAsset !== lending || row.collateralAsset !== collateral) continue;
    if (row.assetType !== 0 || row.collateralAssetType !== 0 || row.isSaleVehicle || row.isOffsetVehicle || row.creator === owner) continue;
    const rateGapBps = Math.max(0, minRate - Math.max(row.interestRateBps, row.interestRateBpsMax));
    all.push({ ...row, rateGapBps });
  }
  const over = (r) => Math.max(0, r.durationDays - maxDays);
  all.sort((a, b) => a.rateGapBps - b.rateGapBps || over(a) - over(b) || b.offerId - a.offerId);
  return { chainId: CHAIN_ID, candidates: all.slice(0, limit), oppositeOpen: all.length };
}

/** `/offers/markets`: the open token-against-token offers grouped into
 *  markets, deepest first, ties broken on the market's own terms. */
async function offerMarkets() {
  const by = new Map();
  for (const id of await offerIds()) {
    const row = await offerRow(id);
    if (row === null || row.assetType !== 0 || row.collateralAssetType !== 0 || row.isSaleVehicle || row.isOffsetVehicle || !unexpired(row)) continue;
    const key = `${row.lendingAsset}|${row.collateralAsset}|${row.durationDays}`;
    const m = by.get(key) ?? {
      lendingAsset: row.lendingAsset,
      collateralAsset: row.collateralAsset,
      durationDays: row.durationDays,
      lenderOffers: 0,
      borrowerOffers: 0,
      bestAskBps: null,
      bestBidBps: null,
    };
    if (row.offerType === 0) {
      m.lenderOffers += 1;
      m.bestAskBps = m.bestAskBps === null ? row.interestRateBps : Math.min(m.bestAskBps, row.interestRateBps);
    } else {
      m.borrowerOffers += 1;
      m.bestBidBps = m.bestBidBps === null ? row.interestRateBpsMax : Math.max(m.bestBidBps, row.interestRateBpsMax);
    }
    by.set(key, m);
  }
  const markets = [...by.values()].sort(
    (a, b) =>
      b.lenderOffers + b.borrowerOffers - (a.lenderOffers + a.borrowerOffers) ||
      a.lendingAsset.localeCompare(b.lendingAsset) ||
      a.collateralAsset.localeCompare(b.collateralAsset) ||
      a.durationDays - b.durationDays,
  );
  return { chainId: CHAIN_ID, markets, truncated: false };
}

/** `/loans/recent` in the indexer's scoped shape: newest first, filtered to
 *  the pair and term asked for, the scope echoed back. */
async function recentLoans(url) {
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? 50)));
  const lending = url.searchParams.get('lendingAsset')?.toLowerCase() ?? null;
  const collateral = url.searchParams.get('collateralAsset')?.toLowerCase() ?? null;
  const days = url.searchParams.get('durationDays');
  const durationDays = days === null ? null : Number(days);
  const excludeSaleVehicles = url.searchParams.get('excludeSaleVehicles') === '1';
  const logs = await anvil('eth_getLogs', [{ address: DEPLOYMENT.diamond, fromBlock: '0x0', toBlock: 'latest', topics: [LOAN_INITIATED] }]);
  const ids = [...new Set(logs.map((l) => BigInt(l.topics[1])))].sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
  const loans = [];
  for (const id of ids) {
    if (loans.length === limit) break;
    const l = await chain.readContract({ address: DEPLOYMENT.diamond, abi: DIAMOND_ABI, functionName: 'getLoanDetails', args: [id] });
    if (lending !== null && l.principalAsset.toLowerCase() !== lending) continue;
    if (collateral !== null && l.collateralAsset.toLowerCase() !== collateral) continue;
    if (durationDays !== null && Number(l.durationDays) !== durationDays) continue;
    // A lender-sale vehicle is a borrower offer linked to a loan: the loan it
    // opens is bookkeeping, not a fresh rate.
    const linked = await chain.readContract({ address: DEPLOYMENT.diamond, abi: DIAMOND_ABI, functionName: 'getOfferLinkedLoanId', args: [l.offerId] });
    const offer = await chain.readContract({ address: DEPLOYMENT.diamond, abi: DIAMOND_ABI, functionName: 'getOffer', args: [l.offerId] });
    const isSaleVehicle = linked !== 0n && Number(offer.offerType) !== 0;
    if (excludeSaleVehicles && isSaleVehicle) continue;
    loans.push({
      chainId: CHAIN_ID,
      loanId: Number(id),
      offerId: Number(l.offerId),
      lendingAsset: l.principalAsset.toLowerCase(),
      collateralAsset: l.collateralAsset.toLowerCase(),
      durationDays: Number(l.durationDays),
      interestRateBps: Number(l.interestRateBps),
      initRateBps: Number(l.interestRateBps),
      initPrincipal: l.principal.toString(),
      initDurationDays: Number(l.durationDays),
      // The tenor market the index files the loan under: every fixture
      // loan's terms are the chain's own, so it is the loan's term.
      marketDurationDays: Number(l.durationDays),
      assetType: Number(l.assetType ?? 0),
      collateralAssetType: Number(l.collateralAssetType ?? 0),
      startAt: Number(l.startTime),
      isSaleVehicle,
    });
  }
  return {
    chainId: CHAIN_ID,
    loans,
    nextBefore: loans.length === limit ? loans[loans.length - 1].loanId : null,
    scope: { lendingAsset: lending, collateralAsset: collateral, durationDays, placement: 'e2e stand-in', excludeSaleVehicles },
    // Every fixture loan's terms are the chain's own, so none is unplaced
    // unless a spec sets the count (`/__stub/unplaced`) to drive the
    // disclosure.
    unplaced,
  };
}

/** `/loans/rate-candles` in the indexer's shape: the market's fills (both
 *  legs ERC-20, no sale vehicles) since the range's start by the wall
 *  clock, as the indexer reads it, folded per interval into first, high,
 *  low and last agreed rate, the fill count and the amounts lent; only
 *  periods with a fill, oldest first. All three market parameters are
 *  required, and an interval or range outside the indexer's set is a 400. */
async function rateCandles(url) {
  const intervals = { '1h': 3600, '4h': 14400, '1d': 86400 };
  const ranges = { '7d': 7, '30d': 30, '90d': 90, all: null };
  const lending = url.searchParams.get('lendingAsset');
  const collateral = url.searchParams.get('collateralAsset');
  const days = url.searchParams.get('durationDays');
  if (!lending || !collateral || days === null) return { status: 400, body: { error: 'market-filter-required' } };
  const intervalRaw = url.searchParams.get('interval') ?? '1h';
  const rangeRaw = url.searchParams.get('range') ?? '30d';
  if (!Object.hasOwn(intervals, intervalRaw)) return { status: 400, body: { error: 'bad-interval' } };
  if (!Object.hasOwn(ranges, rangeRaw)) return { status: 400, body: { error: 'bad-range' } };
  const step = intervals[intervalRaw];
  const since = ranges[rangeRaw] === null ? 0 : Math.floor(Date.now() / 1000) - ranges[rangeRaw] * 86400;
  const q = new URLSearchParams({ limit: '200', lendingAsset: lending, collateralAsset: collateral, durationDays: days, excludeSaleVehicles: '1' });
  const { loans } = await recentLoans(new URL(`http://stub/loans/recent?${q.toString()}`));
  const fills = loans.filter((l) => l.assetType === 0 && l.collateralAssetType === 0 && l.startAt >= since).sort((a, b) => a.startAt - b.startAt || a.loanId - b.loanId);
  const buckets = [];
  for (const f of fills) {
    const t = Math.floor(f.startAt / step) * step;
    let b = buckets[buckets.length - 1];
    if (!b || b.t !== t) {
      b = { t, open: f.initRateBps, high: f.initRateBps, low: f.initRateBps, close: f.initRateBps, fills: 0, principalTotal: '0', unrecordedPrincipalFills: 0 };
      buckets.push(b);
    }
    b.high = Math.max(b.high, f.initRateBps);
    b.low = Math.min(b.low, f.initRateBps);
    b.close = f.initRateBps;
    b.fills += 1;
    b.principalTotal = (BigInt(b.principalTotal) + BigInt(f.initPrincipal)).toString();
  }
  return { status: 200, body: { chainId: CHAIN_ID, buckets, unplaced, truncated: false } };
}

/** The loan statuses the indexer records, by the chain's status number. */
const LOAN_STATUS_NAMES = ['active', 'repaid', 'defaulted', 'settled', 'fallback_pending', 'internal_matched'];

/** `/loans/by-participant`: the loans a wallet has held a side of, newest
 *  participation first, on the indexer's `<participatedAt>_<loanId>`
 *  cursor. The fixture never moves a position, so a wallet's side is the
 *  loan's lender or borrower at opening and its participation time is the
 *  opening block's. The desk scope (the default) keeps token loans against
 *  token collateral and leaves out sale vehicles. */
async function byParticipant(url) {
  const raw = url.searchParams.get('wallet');
  if (!raw) return { status: 400, body: { error: 'wallet-required' } };
  const wallet = raw.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(wallet)) return { status: 400, body: { error: 'bad-address' } };
  const scope = url.searchParams.get('scope') ?? 'desk';
  if (scope !== 'desk' && scope !== 'all') return { status: 400, body: { error: 'bad-scope' } };
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? 50)));
  const beforeRaw = url.searchParams.get('before');
  let before = null;
  if (beforeRaw) {
    const m = beforeRaw.match(/^(\d+)_(\d+)$/);
    if (!m) return { status: 400, body: { error: 'bad-before' } };
    before = { t: Number(m[1]), id: Number(m[2]) };
  }
  const logs = await anvil('eth_getLogs', [{ address: DEPLOYMENT.diamond, fromBlock: '0x0', toBlock: 'latest', topics: [LOAN_INITIATED] }]);
  const rows = [];
  for (const log of logs) {
    const { args } = decodeEventLog({ abi: DIAMOND_ABI, data: log.data, topics: log.topics });
    const roles = [];
    if (args.lender.toLowerCase() === wallet) roles.push('lender');
    if (args.borrower.toLowerCase() === wallet) roles.push('borrower');
    if (roles.length === 0) continue;
    const id = BigInt(log.topics[1]);
    const l = await chain.readContract({ address: DEPLOYMENT.diamond, abi: DIAMOND_ABI, functionName: 'getLoanDetails', args: [id] });
    const linked = await chain.readContract({ address: DEPLOYMENT.diamond, abi: DIAMOND_ABI, functionName: 'getOfferLinkedLoanId', args: [l.offerId] });
    const offer = await chain.readContract({ address: DEPLOYMENT.diamond, abi: DIAMOND_ABI, functionName: 'getOffer', args: [l.offerId] });
    const isSaleVehicle = linked !== 0n && Number(offer.offerType) !== 0;
    const assetType = Number(l.assetType ?? 0);
    const collateralAssetType = Number(l.collateralAssetType ?? 0);
    if (scope === 'desk' && (assetType !== 0 || collateralAssetType !== 0 || isSaleVehicle)) continue;
    const block = await anvil('eth_getBlockByNumber', [log.blockNumber, false]);
    rows.push({
      chainId: CHAIN_ID,
      loanId: Number(id),
      offerId: Number(l.offerId),
      status: LOAN_STATUS_NAMES[Number(l.status)] ?? 'unknown',
      lendingAsset: l.principalAsset.toLowerCase(),
      collateralAsset: l.collateralAsset.toLowerCase(),
      durationDays: Number(l.durationDays),
      // The tenor market, as on the recent-loans rows: every fixture loan's
      // terms are the chain's own, so it is the loan's term.
      marketDurationDays: Number(l.durationDays),
      interestRateBps: Number(l.interestRateBps),
      assetType,
      collateralAssetType,
      isSaleVehicle,
      startAt: Number(l.startTime),
      participatedAt: Number(block.timestamp),
      roles: roles.sort(),
    });
  }
  rows.sort((a, b) => b.participatedAt - a.participatedAt || b.loanId - a.loanId);
  const after = before === null ? rows : rows.filter((r) => r.participatedAt < before.t || (r.participatedAt === before.t && r.loanId < before.id));
  const loans = after.slice(0, limit);
  const last = loans[loans.length - 1];
  return { status: 200, body: { chainId: CHAIN_ID, wallet, loans, nextBefore: loans.length === limit ? `${last.participatedAt}_${last.loanId}` : null } };
}

/** Inbox rows a spec added (`/__stub/notifications`), each for one wallet. */
let addedNotifications = [];

/** `/notifications/:address`: the wallet's inbox rows, newest first, one
 *  page at a time on the indexer's (block, log, id) cursor. */
async function notifications(url, address) {
  const addr = address.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(addr)) return { status: 400, body: { error: 'bad-address' } };
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? 50)));
  const logs = await anvil('eth_getLogs', [{ address: DEPLOYMENT.diamond, fromBlock: '0x0', toBlock: 'latest', topics: [[LOAN_INITIATED, LOAN_REPAID]] }]);
  const times = new Map();
  const rows = [];
  for (const l of logs) {
    const block = Number(l.blockNumber);
    if (!times.has(block)) times.set(block, Number((await anvil('eth_getBlockByNumber', [l.blockNumber, false])).timestamp));
    const loanId = BigInt(l.topics[1]);
    let kind;
    let parties;
    if (l.topics[0] === LOAN_INITIATED) {
      const { args } = decodeEventLog({ abi: DIAMOND_ABI, data: l.data, topics: l.topics });
      kind = 'loan_matched';
      parties = [args.lender, args.borrower];
    } else {
      const loan = await chain.readContract({ address: DEPLOYMENT.diamond, abi: DIAMOND_ABI, functionName: 'getLoanDetails', args: [loanId] });
      kind = 'loan_repaid';
      parties = [loan.lender, loan.borrower];
    }
    const logIndex = Number(l.logIndex);
    parties.forEach((p, side) => {
      if (p.toLowerCase() !== addr) return;
      rows.push({
        id: block * 10_000 + logIndex * 2 + side,
        kind,
        loanId: Number(loanId),
        offerId: null,
        eventKind: kind === 'loan_matched' ? 'LoanInitiated' : 'LoanRepaid',
        data: null,
        createdAt: times.get(block),
        blockNumber: block,
        logIndex,
      });
    });
  }
  for (const n of addedNotifications) if (n.recipient === addr) rows.push(n.row);
  rows.sort((a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex || b.id - a.id);
  const before = url.searchParams.get('before');
  let page = rows;
  if (before) {
    const [blk, li, id] = before.split(':').map(Number);
    page = rows.filter((r) => r.blockNumber < blk || (r.blockNumber === blk && (r.logIndex < li || (r.logIndex === li && r.id < id))));
  }
  page = page.slice(0, limit);
  const last = page.length === limit ? page[page.length - 1] : null;
  const body = { chainId: CHAIN_ID, address: addr, notifications: page, nextBefore: last ? `${last.blockNumber}:${last.logIndex}:${last.id}` : null };
  // `newerThan=<id>`: how many of the wallet's rows have a larger id, and its
  // newest id, as the indexer counts them (every row, whatever its block).
  const newer = url.searchParams.get('newerThan');
  if (newer !== null) {
    if (!/^\d{1,15}$/.test(newer)) return { status: 400, body: { error: 'bad-newer-than' } };
    const id = Number(newer);
    body.newerThan = { id, count: rows.filter((r) => r.id > id).length, capped: false, newestId: rows.reduce((m, r) => Math.max(m, r.id), 0) };
  }
  return { status: 200, body };
}

/** The `/loans/recent` disclosure of loans whose terms the index has not
 *  confirmed; set by a spec through `/__stub/unplaced`. */
let unplaced = { count: 0, capped: false };

/** @type {'live' | 'stale' | 'down' | 'other-diamond' | 'schema-pending' | 'rebuilding' | 'behind' | 'replay-unsaid'} */
let posture = 'live';
/** What `/assets/rankings` answers, per token chain id: a spec sets a
 *  stored list, or `down` for a 503. Unset, no list is stored, as on the
 *  live test networks the keeper does not rank. */
let rankings = new Map();
let rankingsDown = false;
/** What `/vaults/:chainId/:owner/unrecognised` answers (#3435), by
 *  `chainId:owner` (lowercase): a spec stores an answer in the index's shape,
 *  or `{ status }` for a refusal. Unset, the owner has no vault (404). */
let arrivals = new Map();
/** What `/rates/curve` and `/rates/curve/history` answer (#3751), by
 *  `chainId:asset` (lowercase) and `chainId:asset:days`: a spec stores an
 *  answer in the index's shape, or a refusal status (429 for the request
 *  limit, 503 for an unavailable chain). Unset, the curve is the index's
 *  answer for an asset its pass has never written. */
let rateCurves = new Map();
let rateHistories = new Map();
let rateCurveStatus = null;

/** Signed orders posted to the book, by order hash: the canonical text,
 *  the signature and the post's order (asks and bids keep it as a tie). */
let signedBook = new Map();
/** While true, the book keeps serving a row the chain has retired. */
let signedBookLags = false;
/** Order hashes held for a re-check after a reorganisation. */
let signedReplay = new Set();
/** RW-77 — the settings snapshot `/config/:chainId` answers, per chain; a
 *  chain with none set answers that the index holds no snapshot. */
let configSnapshots = new Map();

const SIGNED_TYPES = { SignedOffer: SIGNED_OFFER_FIELDS };
const SIGNED_CANCELLED = toEventSelector(DIAMOND_ABI.find((e) => e.type === 'event' && e.name === 'SignedOfferCancelled'));
const SIGNED_NONCE_BURNED = toEventSelector(DIAMOND_ABI.find((e) => e.type === 'event' && e.name === 'SignedOfferNonceBurned'));

const signedHashOf = (order) => hashStruct({ data: signedOfferMessage(order), primaryType: 'SignedOffer', types: SIGNED_TYPES });

/** `POST /signed-offers`: the indexer's checks in the indexer's order, with
 *  its answers. */
async function postSignedOrder(raw) {
  let b;
  try {
    b = JSON.parse(raw);
  } catch {
    return { status: 400, body: { error: 'invalid-body' } };
  }
  if (b === null || typeof b !== 'object') return { status: 400, body: { error: 'invalid-body' } };
  if (b.chainId !== CHAIN_ID) return { status: 503, body: { error: 'chain-not-configured' } };
  if (typeof b.signature !== 'string' || !/^0x[0-9a-fA-F]+$/.test(b.signature) || (b.signature.length !== 132 && b.signature.length !== 130)) {
    return { status: 400, body: { error: 'invalid-signature-shape' } };
  }
  if (b.order === null || typeof b.order !== 'object' || Array.isArray(b.order)) return { status: 400, body: { error: 'invalid-order' } };
  if (Object.keys(b.order).length !== SIGNED_OFFER_FIELDS.length) return { status: 400, body: { error: 'invalid-order' } };
  const parsed = parseStoredOrderJson(canonicalOrderJson(b.order));
  if ('error' in parsed) return { status: 400, body: { error: 'invalid-order', detail: parsed.error } };
  const order = parsed.order;
  const now = Math.floor(Date.now() / 1000);
  if (order.expiresAt !== '0' && Number(order.expiresAt) <= now) return { status: 400, body: { error: 'expired' } };
  if (order.deadline !== '0' && Number(order.deadline) <= now) return { status: 400, body: { error: 'deadline-passed' } };
  const orderHash = signedHashOf(order);
  let signer;
  try {
    signer = await recoverTypedDataAddress({
      domain: { name: 'Vaipakam SignedOffer', version: '1', chainId: CHAIN_ID, verifyingContract: DEPLOYMENT.diamond },
      types: SIGNED_TYPES,
      primaryType: 'SignedOffer',
      message: signedOfferMessage(order),
      signature: b.signature,
    });
  } catch {
    signer = null;
  }
  if (signer === null || signer.toLowerCase() !== order.signer) return { status: 400, body: { error: 'bad-signature' } };
  if (signedBook.has(orderHash)) return { status: 200, body: { chainId: CHAIN_ID, orderHash } };
  const read = (functionName, args) => chain.readContract({ address: DEPLOYMENT.diamond, abi: DIAMOND_ABI, functionName, args });
  const [filled, ended, nonceUsed] = await Promise.all([read('signedOfferFilledAmount', [orderHash]), read('isSignedOfferEnded', [orderHash]), read('isSignedOfferNonceUsed', [order.signer, BigInt(order.nonce)])]);
  if (nonceUsed) return { status: 409, body: { error: 'nonce-used' } };
  const ceiling = BigInt(order.amountMax) === 0n ? BigInt(order.amount) : BigInt(order.amountMax);
  if (ended || filled >= ceiling) return { status: 409, body: { error: 'order-consumed' } };
  signedBook.set(orderHash, { json: canonicalOrderJson(order), signature: b.signature, seq: signedBook.size, filled });
  return { status: 201, body: { chainId: CHAIN_ID, orderHash } };
}

/** The book's retirements, from the chain's logs: cancelled hashes and
 *  burned (signer, nonce) pairs, as the indexer's lifecycle handlers read
 *  them. */
async function signedRetirements() {
  const logs = await anvil('eth_getLogs', [{ address: DEPLOYMENT.diamond, fromBlock: '0x0', toBlock: 'latest', topics: [[SIGNED_CANCELLED, SIGNED_NONCE_BURNED]] }]);
  const cancelled = new Set();
  const burned = new Set();
  for (const l of logs) {
    if (l.topics[0] === SIGNED_CANCELLED) cancelled.add(l.topics[1].toLowerCase());
    else burned.add(`0x${l.topics[1].slice(26).toLowerCase()}:${BigInt(l.data).toString()}`);
  }
  return { cancelled, burned };
}

/** `GET /signed-offers`: one market's stored orders, as the indexer serves
 *  them. */
async function signedOffers(url) {
  const lending = (url.searchParams.get('lendingAsset') ?? '').toLowerCase();
  const collateral = (url.searchParams.get('collateralAsset') ?? '').toLowerCase();
  const days = Number(url.searchParams.get('durationDays'));
  const signerRaw = url.searchParams.get('signer');
  if (!/^0x[0-9a-f]{40}$/.test(lending)) return { status: 400, body: { error: 'bad-lending-asset' } };
  if (!/^0x[0-9a-f]{40}$/.test(collateral)) return { status: 400, body: { error: 'bad-collateral-asset' } };
  if (!Number.isInteger(days) || days < 1 || days > 4385) return { status: 400, body: { error: 'bad-duration-days' } };
  if (signerRaw !== null && !/^0x[0-9a-fA-F]{40}$/.test(signerRaw)) return { status: 400, body: { error: 'bad-signer' } };
  const signer = signerRaw?.toLowerCase() ?? null;
  const { cancelled, burned } = signedBookLags ? { cancelled: new Set(), burned: new Set() } : await signedRetirements();
  const now = Math.floor(Date.now() / 1000);
  const rows = [];
  let awaitingReplay = 0;
  for (const [hash, row] of signedBook) {
    const o = JSON.parse(row.json);
    if (o.lendingAsset !== lending || o.collateralAsset !== collateral || o.durationDays !== String(days)) continue;
    if (signer !== null && o.signer !== signer) continue;
    if ((o.expiresAt !== '0' && Number(o.expiresAt) <= now) || (o.deadline !== '0' && Number(o.deadline) <= now)) continue;
    if (cancelled.has(hash) || burned.has(`${o.signer}:${o.nonce}`)) continue;
    if (signedReplay.has(hash)) {
      awaitingReplay += 1;
      if (signer === null) continue;
    }
    rows.push({ hash, row, o });
  }
  const side = (t, rate) => rows.filter((r) => r.o.offerType === t).sort((a, b) => rate(a.o, b.o) || a.row.seq - b.row.seq);
  const offers = [
    ...side('0', (a, b) => Number(a.interestRateBps) - Number(b.interestRateBps)),
    ...side('1', (a, b) => Number(b.interestRateBpsMax) - Number(a.interestRateBpsMax)),
  ].map(({ hash, row, o }) => ({
    orderHash: hash,
    signer: o.signer,
    order: o,
    signature: row.signature,
    status: 'active',
    filledAmount: row.filled.toString(),
    expiresAt: Number(o.expiresAt),
    deadline: Number(o.deadline),
    ...(signedReplay.has(hash) ? { replayPending: true } : {}),
  }));
  return { status: 200, body: { chainId: CHAIN_ID, offers, truncated: false, awaitingReplay } };
}

async function anvil(method, params = []) {
  const res = await fetch(ANVIL_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}

/** How many blocks behind the `rebuilding` and `behind` postures say. */
const LAG_BLOCKS = 48_000;

function replayStatement(head, now) {
  const lagging = posture === 'rebuilding' || posture === 'behind';
  return {
    replaying: posture === 'rebuilding',
    reason: posture === 'rebuilding' ? 'deployment' : null,
    cursorBlock: head,
    safeHead: lagging ? head + LAG_BLOCKS : head,
    safeHeadObservedAt: now,
    lagBlocks: lagging ? LAG_BLOCKS : 0,
    caughtUpWithinBlocks: 2000,
  };
}

async function ingestHealth() {
  const head = Number(await anvil('eth_blockNumber'));
  const now = Math.floor(Date.now() / 1000);
  const scannedAt = posture === 'stale' ? now - STALE_SECONDS : now;
  return {
    checkedAt: now,
    schema: posture === 'schema-pending' ? { state: 'pending', missing: ['9999_e2e_stand_in.sql'] } : { state: 'current' },
    chains: [
      {
        chainId: CHAIN_ID,
        deployment: {
          diamond: posture === 'other-diamond' ? OTHER_DIAMOND : DEPLOYMENT.diamond,
          deployBlock: DEPLOYMENT.deployBlock ?? 0,
          adoptedAt: now - 3600,
          resetPending: false,
          adoptedBlind: false,
        },
        lastBlock: head,
        scannedAt,
        ageSeconds: now - scannedAt,
        // #3733: the real Worker states this per chain; `replay-unsaid`
        // answers as an indexer that does not.
        ...(posture === 'replay-unsaid' ? {} : { replay: replayStatement(head, now) }),
      },
    ],
    configured: { chains: [CHAIN_ID], basis: 'e2e stand-in: the fixture chain' },
    lifecycle: null,
  };
}

/** `/activity` for the served kinds: every such event filed under `actor`,
 *  newest first, in one page (a test chain never needs a second). */
/** What a spec added to `/activity?wallet=` (`/__stub/activity`), per wallet:
 *  events the fixture cannot reach (with what they moved, which the stand-in
 *  does not work out itself), the pending lane, repaired endings and the
 *  index's completeness flag. */
let walletActivityExtra = new Map();
const blockTimes = new Map();

function namesWallet(value, wallet) {
  if (typeof value === 'string') return value.toLowerCase() === wallet;
  if (Array.isArray(value)) return value.some((v) => namesWallet(v, wallet));
  if (value && typeof value === 'object') return Object.values(value).some((v) => namesWallet(v, wallet));
  return false;
}

function idOrNull(v) {
  if (typeof v !== 'bigint' && typeof v !== 'number') return null;
  const n = Number(v);
  return n > 0 ? n : null;
}

/** `/activity?wallet=` (#3677): every Diamond event that names the wallet in
 *  any argument, plus every event on a loan it opened as lender or borrower
 *  (the fixture never moves a position), newest first on the indexer's
 *  `block:logIndex` cursor. The actor is the shared rule's filed wallet
 *  (`@vaipakam/lib/activityActor`), as the index files it, not the
 *  transaction's sender. What an
 *  event moved is left unrecorded, as the index leaves it for an event it
 *  does not normalise; a spec adds rows that carry an amount. */
async function walletActivity(url) {
  const wallet = (url.searchParams.get('wallet') ?? '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(wallet)) return { status: 400, body: { error: 'bad-wallet' } };
  if (['actor', 'loanId', 'offerId', 'kind'].some((k) => url.searchParams.has(k))) return { status: 400, body: { error: 'wallet-filter-alone' } };
  const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') ?? 50)));
  const extra = walletActivityExtra.get(wallet) ?? {};
  const logs = await anvil('eth_getLogs', [{ address: DEPLOYMENT.diamond, fromBlock: '0x0', toBlock: 'latest' }]);
  const decoded = [];
  const loans = new Set();
  for (const l of logs) {
    let ev;
    try {
      ev = decodeEventLog({ abi: DIAMOND_ABI, data: l.data, topics: l.topics });
    } catch {
      continue;
    }
    decoded.push({ l, ev });
    if (ev.eventName === 'LoanInitiated' && (String(ev.args.lender).toLowerCase() === wallet || String(ev.args.borrower).toLowerCase() === wallet)) {
      loans.add(idOrNull(ev.args.loanId));
    }
  }
  const rows = [];
  for (const { l, ev } of decoded) {
    const loanId = idOrNull(ev.args?.loanId);
    if (!namesWallet(ev.args ?? {}, wallet) && !(loanId !== null && loans.has(loanId))) continue;
    if (!blockTimes.has(l.blockNumber)) blockTimes.set(l.blockNumber, Number((await anvil('eth_getBlockByNumber', [l.blockNumber, false])).timestamp));
    rows.push({
      chainId: CHAIN_ID,
      blockNumber: Number(l.blockNumber),
      logIndex: Number(l.logIndex),
      txHash: l.transactionHash,
      kind: ev.eventName,
      loanId,
      offerId: idOrNull(ev.args?.offerId),
      actor: activityActor(ev.eventName, Object.fromEntries(Object.entries(ev.args ?? {}).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v]))),
      args: {},
      blockAt: blockTimes.get(l.blockNumber),
      asset: null,
      assetType: null,
      amount: null,
      amountMax: null,
      tokenId: null,
      quantity: null,
    });
  }
  rows.push(...(extra.events ?? []));
  rows.sort((a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex);
  const before = url.searchParams.get('before');
  let page = rows;
  if (before) {
    const [blk, li] = before.split(':').map(Number);
    page = rows.filter((r) => r.blockNumber < blk || (r.blockNumber === blk && r.logIndex < li));
  }
  const more = page.length > limit;
  page = page.slice(0, limit);
  const last = page[page.length - 1];
  const body = { chainId: CHAIN_ID, wallet, events: page, walletComplete: extra.walletComplete === undefined ? true : extra.walletComplete, nextBefore: more ? `${last.blockNumber}:${last.logIndex}` : null };
  if (url.searchParams.get('repairObservations') === '1') body.repairObservations = before ? [] : extra.repairs === undefined ? [] : extra.repairs;
  if (url.searchParams.get('pending') === '1' && !before) {
    const head = Number(await anvil('eth_blockNumber'));
    body.pending = extra.pending === undefined ? { events: [], finalThrough: head, throughBlock: head, latestBlock: head, readAt: Math.floor(Date.now() / 1000), complete: true } : extra.pending;
  }
  return { status: 200, body };
}

async function actorActivity(url) {
  const actor = (url.searchParams.get('actor') ?? '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(actor)) return { status: 400, body: { error: 'actor must be an address' } };
  const kinds = (url.searchParams.get('kind') ?? '').split(',').filter(Boolean);
  if (kinds.length === 0 || kinds.some((k) => !ACTIVITY_KINDS.includes(k))) return { status: 400, body: { error: 'the stand-in serves the seller and reserve kinds only' } };
  const topics = [...ACTIVITY_TOPICS].filter(([, name]) => kinds.includes(name)).map(([t]) => t);
  const logs = await anvil('eth_getLogs', [{ address: DEPLOYMENT.diamond, fromBlock: '0x0', toBlock: 'latest', topics: [topics, null, `0x${actor.slice(2).padStart(64, '0')}`] }]);
  const events = logs
    .map((l) => ({
      chainId: CHAIN_ID,
      kind: ACTIVITY_TOPICS.get(l.topics[0]),
      actor,
      ...(RESERVE_KINDS.includes(ACTIVITY_TOPICS.get(l.topics[0]))
        ? { loanId: null, args: { borrowingId: BigInt(l.topics[1]).toString() } }
        : { loanId: Number(BigInt(l.topics[1])) }),
      blockNumber: Number(l.blockNumber),
      logIndex: Number(l.logIndex),
      txHash: l.transactionHash,
    }))
    .sort((a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex);
  return { status: 200, body: { chainId: CHAIN_ID, events, nextBefore: null } };
}

/** `/rewards/claimed?chainId&wallet` (RW-31): the wallet's lifetime
 *  claimed rewards, summed from the chain's own `InteractionRewardsClaimed`
 *  and `RewardDeliveredToVault` logs as the indexer's ledger sums them, on
 *  the claim-day basis (the UTC day of the block). Recorded through now. */
async function rewardsClaimed(url) {
  const wallet = (url.searchParams.get('wallet') ?? '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(wallet)) return { status: 400, body: { error: 'wallet must be a 0x-prefixed 20-byte address' } };
  const logs = await anvil('eth_getLogs', [
    { address: DEPLOYMENT.diamond, fromBlock: '0x0', toBlock: 'latest', topics: [[REWARDS_CLAIMED, REWARD_TO_VAULT], `0x${wallet.slice(2).padStart(64, '0')}`] },
  ]);
  let claimed = 0n;
  let vaultDelivered = 0n;
  const days = new Set();
  const blockDay = new Map();
  for (const l of logs) {
    // Both events carry the amount as their first data word.
    const amount = BigInt(`0x${l.data.slice(2 + (l.topics[0] === REWARDS_CLAIMED ? 128 : 0), 2 + (l.topics[0] === REWARDS_CLAIMED ? 192 : 64))}`);
    if (l.topics[0] === REWARD_TO_VAULT) {
      vaultDelivered += amount;
      continue;
    }
    claimed += amount;
    if (amount === 0n) continue;
    if (!blockDay.has(l.blockNumber)) {
      const block = await anvil('eth_getBlockByNumber', [l.blockNumber, false]);
      blockDay.set(l.blockNumber, Math.floor(Number(block.timestamp) / 86_400));
    }
    days.add(blockDay.get(l.blockNumber));
  }
  const sorted = [...days].sort((a, b) => a - b);
  const date = (d) => (d === undefined ? null : new Date(d * 86_400_000).toISOString().slice(0, 10));
  return {
    status: 200,
    body: {
      chainId: CHAIN_ID,
      wallet,
      recordedBefore: new Date().toISOString(),
      pending: null,
      totals: {
        claimed: claimed.toString(),
        vaultDelivered: vaultDelivered.toString(),
        claimDays: sorted.length,
        firstClaimDay: date(sorted[0]),
        lastClaimDay: date(sorted[sorted.length - 1]),
      },
    },
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'origin');
  }
  res.setHeader('access-control-allow-methods', 'GET, POST, PUT, OPTIONS');
  // #3922 — as the real services do: the app's write carries its request
  // reference, and the answer returns it (exposed, so the page can read it).
  res.setHeader('access-control-allow-headers', 'content-type, x-request-ref');
  res.setHeader('access-control-expose-headers', 'x-request-ref');
  const ref = req.headers['x-request-ref'];
  if (typeof ref === 'string' && /^[0-9A-HJKMNP-TV-Z]{10}$/.test(ref)) res.setHeader('x-request-ref', ref);
  res.setHeader('cache-control', 'no-store');
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** The alert service's routes, by method. */
const AGENT_ROUTES = {
  '/link/telegram': 'POST',
  '/telegram/test': 'POST',
  '/unlink/telegram': 'POST',
  // #3573 — the owner's signed read of the Telegram link.
  '/telegram/status': 'POST',
  '/thresholds': 'PUT',
  // #4207 — read-only links: the signed create, list and withdraw.
  '/view-links': 'POST',
  '/view-links/list': 'POST',
  '/view-links/withdraw': 'POST',
};

function freshAgent() {
  return {
    push: 'available',
    /** The passkey sign-up switch the stand-in answers: 'open' (the
     *  default, as an unset var), 'switched-off', 'misconfigured', or
     *  'down' (no answer the app can use). */
    passkeySignup: 'open',
    /** The networks the stand-in says it bills paid push on. */
    billed: [],
    requests: [],
    used: new Set(),
    codes: new Map(),
    linked: new Set(),
    lastTest: new Map(),
    thresholds: new Map(),
    next: new Map(),
    slow: new Set(),
    /** #4207 — read-only links by id (the hash of the secret): the agent keeps no secret. */
    viewLinks: new Map(),
  };
}
/** The alert service's state: every request, the issued codes, the linked
 *  wallets, the stored settings and the push posture. */
let agent = freshAgent();

const server = http.createServer(async (req, res) => {
  cors(req, res);
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (url.pathname === '/') {
      json(res, 200, {
        service: 'alpha05 e2e stand-in',
        routes: [
          '/health/ingest',
          '/health/keeper (no keeper: every pass unknown)',
          '/activity (seller and reserve kinds)',
          '/offers/active',
          '/offers/markets',
          '/offers/kept-amounts/:holder',
          '/offers/:id/nearest',
          '/intents/nearest',
          '/loans/recent',
          '/loans/rate-candles',
          '/loans/by-participant',
          '/notifications/:address',
          '/ws/chain/:chainId (503)',
          '/rpc/:chainId',
          '/__stub/reset',
          '/__stub/index-posture',
          '/__stub/unplaced',
          '/__stub/notifications',
          '/activity?wallet=, /__stub/activity',
          '/assets/rankings, /__stub/rankings',
          '/vaults/:chainId/:owner/unrecognised, /__stub/arrivals',
          '/rates/curve, /rates/curve/history, /__stub/rates',
          '/signed-offers, /__stub/signed-offers',
          '/push/status, /link/telegram, /telegram/test, /unlink/telegram, /telegram/status, /thresholds',
          '/__stub/agent',
          '/config/:chainId, /__stub/config',
        ],
      });
      return;
    }
    if (url.pathname === '/__stub/reset' && req.method === 'POST') {
      // Every setting a spec can change, back to how the stand-in started:
      // the suite calls this after every test, as it reverts the chain.
      posture = 'live';
      unplaced = { count: 0, capped: false };
      addedNotifications = [];
      walletActivityExtra = new Map();
      agent = freshAgent();
      rankings = new Map();
      rankingsDown = false;
      arrivals = new Map();
      rateCurves = new Map();
      rateHistories = new Map();
      rateCurveStatus = null;
      signedBook = new Map();
      signedBookLags = false;
      signedReplay = new Set();
      configSnapshots = new Map();
      json(res, 200, { reset: true });
      return;
    }
    if (url.pathname === '/__stub/index-posture' && req.method === 'POST') {
      const { posture: next } = JSON.parse(await readBody(req));
      if (!['live', 'stale', 'down', 'other-diamond', 'schema-pending', 'rebuilding', 'behind', 'replay-unsaid'].includes(next)) {
        json(res, 400, { error: `unknown posture ${String(next)}` });
        return;
      }
      posture = next;
      json(res, 200, { posture });
      return;
    }
    if (url.pathname === '/__stub/unplaced' && req.method === 'POST') {
      const next = JSON.parse(await readBody(req));
      if (!Number.isSafeInteger(next.count) || next.count < 0 || typeof next.capped !== 'boolean') {
        json(res, 400, { error: 'unplaced needs { count, capped }' });
        return;
      }
      unplaced = { count: next.count, capped: next.capped };
      json(res, 200, { unplaced });
      return;
    }
    if (url.pathname === '/__stub/rankings' && req.method === 'POST') {
      // { chainId, sources, assets } stores a list; { down: true } answers 503.
      const next = JSON.parse(await readBody(req));
      if (next.down === true) rankingsDown = true;
      else if (Number.isSafeInteger(next.chainId) && next.sources && Array.isArray(next.assets)) {
        rankingsDown = false;
        rankings.set(next.chainId, { chainId: next.chainId, sources: next.sources, assets: next.assets });
      } else {
        json(res, 400, { error: 'rankings needs { chainId, sources, assets } or { down: true }' });
        return;
      }
      json(res, 200, { ok: true });
      return;
    }
    if (url.pathname === '/__stub/arrivals' && req.method === 'POST') {
      // { chainId, owner, answer } stores the route's answer; { chainId, owner, status } a refusal.
      const next = JSON.parse(await readBody(req));
      if (!Number.isSafeInteger(next.chainId) || typeof next.owner !== 'string' || (next.answer === undefined && !Number.isSafeInteger(next.status))) {
        json(res, 400, { error: 'arrivals needs { chainId, owner, answer } or { chainId, owner, status }' });
        return;
      }
      arrivals.set(`${next.chainId}:${next.owner.toLowerCase()}`, next.answer !== undefined ? { answer: next.answer } : { status: next.status });
      json(res, 200, { ok: true });
      return;
    }
    const arrivalsPath = url.pathname.match(/^\/vaults\/(\d+)\/(0x[0-9a-fA-F]{40})\/unrecognised$/);
    if (arrivalsPath && req.method === 'GET') {
      const stored = arrivals.get(`${arrivalsPath[1]}:${arrivalsPath[2].toLowerCase()}`);
      if (!stored) json(res, 404, { error: 'no-vault' });
      else if (stored.status !== undefined) json(res, stored.status, { error: 'refused' });
      else json(res, 200, stored.answer);
      return;
    }
    if (url.pathname === '/__stub/rates' && req.method === 'POST') {
      // { curve } stores a /rates/curve answer, { history } a history
      // answer (keyed by its own chainId, asset and days), { status } makes
      // both routes refuse with that status, { status: null } lifts it.
      const next = JSON.parse(await readBody(req));
      if (next.curve) rateCurves.set(`${next.curve.chainId}:${String(next.curve.asset).toLowerCase()}`, next.curve);
      if (next.history) rateHistories.set(`${next.history.chainId}:${String(next.history.asset).toLowerCase()}:${next.history.days}`, next.history);
      if ('status' in next) rateCurveStatus = next.status;
      json(res, 200, { ok: true });
      return;
    }
    if (url.pathname === '/__stub/config' && req.method === 'POST') {
      // The whole answer `/config/:chainId` gives for that chain, as the
      // index writes it ({ chainId, available, values, ... }).
      const next = JSON.parse(await readBody(req));
      if (!Number.isSafeInteger(next.chainId) || typeof next.available !== 'boolean') {
        json(res, 400, { error: 'config needs { chainId, available, ... }' });
        return;
      }
      configSnapshots.set(next.chainId, next);
      json(res, 200, { ok: true });
      return;
    }
    const configPath = /^\/config\/(\d+)$/.exec(url.pathname);
    if (configPath && req.method === 'GET') {
      if (posture === 'down') {
        json(res, 503, { error: 'e2e stand-in: index posture is down' });
        return;
      }
      const chainId = Number(configPath[1]);
      json(res, 200, configSnapshots.get(chainId) ?? { chainId, available: false });
      return;
    }
    if ((url.pathname === '/rates/curve' || url.pathname === '/rates/curve/history') && req.method === 'GET') {
      // An answer nothing was stored for is the index's own uncomputed
      // answer: the full rule and every point's range, no figure (the
      // shared reader, @vaipakam/lib/rateCurveAnswer, refuses anything less).
      const points = [
        { days: 7, termRange: [1, 14], lookbackDays: 90 },
        { days: 30, termRange: [15, 60], lookbackDays: 90 },
        { days: 90, termRange: [61, 135], lookbackDays: 180 },
        { days: 180, termRange: [136, 270], lookbackDays: 360 },
        { days: 365, termRange: [271, null], lookbackDays: 730 },
      ];
      const rule = {
        lookbackMinDays: 90,
        lookbackTermMultiple: 2,
        minAgeDays: 3,
        walletShareCapBps: 2000,
        minLenders: 5,
        minBorrowers: 5,
        loans: 'closed-by-repayment',
        weight: 'interest-paid',
        figure: 'weighted-quartiles',
        provisional: true,
        excludes: ['open-loans', 'linked-rate-loans', 'one-address-at-opening', 'opening-parties-unknown'],
        interestSources: ['LoanInterestPaid'],
        interestNotYetCounted: ['refinance-payoff', 'swap-to-repay', 'partial-repayment'],
        withheldReasons: ['not-enough-loans', 'history-incomplete', 'wallet-cap-not-met'],
        points,
      };
      if (rateCurveStatus !== null) {
        json(res, rateCurveStatus, { error: rateCurveStatus === 429 ? 'rate-limited' : 'unavailable' });
        return;
      }
      const chainId = Number(url.searchParams.get('chainId'));
      const asset = (url.searchParams.get('asset') ?? '').toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(asset)) {
        json(res, 400, { error: 'bad-asset' });
        return;
      }
      if (url.pathname === '/rates/curve/history') {
        const days = Number(url.searchParams.get('days') ?? '30');
        const stored = rateHistories.get(`${chainId}:${asset}:${days}`);
        const point = points.find((p) => p.days === days) ?? points[1];
        json(res, 200, stored ?? { chainId, asset, days, termRange: point.termRange, lookbackDays: point.lookbackDays, notice: 'observed-averages-not-advice-forecast-or-offer', rule, rows: [] });
        return;
      }
      const stored = rateCurves.get(`${chainId}:${asset}`);
      json(
        res,
        200,
        stored ?? {
          chainId,
          asset,
          notice: 'observed-averages-not-advice-forecast-or-offer',
          computed: false,
          day: null,
          asOf: null,
          reference: { source: 'outside-rate-reference', terms: points.map(({ days }) => ({ days, state: 'not-published', valueBps: null, a24Bps: null, a90Bps: null, weightBps: null })) },
          ownLoans: {
            source: 'platform-repaid-loans',
            rule,
            terms: points.map((p) => ({ ...p, state: 'not-computed', reason: null, p25Bps: null, medianBps: null, p75Bps: null, loans: 0, lenders: 0, borrowers: 0, leftOut: null })),
          },
        },
      );
      return;
    }
    if (url.pathname === '/assets/rankings' && req.method === 'GET') {
      if (rankingsDown) {
        json(res, 503, { error: 'unavailable' });
        return;
      }
      const chainId = Number(url.searchParams.get('chainId'));
      const none = { listFetchedAt: null, lastRun: null };
      json(res, 200, rankings.get(chainId) ?? { chainId, sources: { cg: none, cp: none }, assets: [] });
      return;
    }
    if (url.pathname === '/__stub/activity' && req.method === 'POST') {
      // { wallet, events?, pending?, repairs?, walletComplete? } sets what
      // `/activity?wallet=` adds for that wallet; { reset: true } clears all.
      const body = JSON.parse(await readBody(req));
      if (body.reset === true) {
        walletActivityExtra = new Map();
        json(res, 200, { reset: true });
        return;
      }
      if (typeof body.wallet !== 'string') {
        json(res, 400, { error: 'activity needs { wallet, … } or { reset: true }' });
        return;
      }
      const { wallet, ...rest } = body;
      walletActivityExtra.set(wallet.toLowerCase(), rest);
      json(res, 200, { set: true });
      return;
    }
    if (url.pathname === '/__stub/notifications' && req.method === 'POST') {
      // { recipient, rows: [partial row] } adds rows stamped after every chain
      // row; { reset: true } removes every added row.
      const body = JSON.parse(await readBody(req));
      if (body.reset === true) {
        addedNotifications = [];
        json(res, 200, { added: 0 });
        return;
      }
      if (typeof body.recipient !== 'string' || !Array.isArray(body.rows)) {
        json(res, 400, { error: 'notifications needs { recipient, rows } or { reset: true }' });
        return;
      }
      const head = Number(await anvil('eth_blockNumber'));
      const now = Math.floor(Date.now() / 1000);
      // Added rows take ids above every chain row's (block × 10,000 + …) and
      // within the 15 digits the route accepts for `newerThan`, as the
      // index's own ids are: written after, so numbered after.
      for (const r of body.rows) {
        const seq = addedNotifications.length + 1;
        addedNotifications.push({
          recipient: body.recipient.toLowerCase(),
          row: { id: 900_000_000_000_000 + seq, offerId: null, eventKind: null, data: null, createdAt: now, blockNumber: head, logIndex: 1_000_000 + seq, ...r },
        });
      }
      json(res, 200, { added: addedNotifications.length });
      return;
    }
    if (url.pathname === '/__stub/agent') {
      if (req.method === 'GET') {
        json(res, 200, { requests: agent.requests, thresholds: Object.fromEntries(agent.thresholds), linked: [...agent.linked] });
        return;
      }
      // { reset }, { push: 'available' | 'agent-only' | 'unavailable' | 'not-offered' | 'down' },
      // { billed: [chainId, ...] } (the networks push status says it bills),
      // { handshake: wallet } (the bot received that wallet's latest code),
      // { next: { path, status, body } } (the next request to that path gets it).
      // { slow: { path } } (the next request to that path is answered SLOW_ANSWER_MS later).
      // { passkeySignup: 'open' | 'switched-off' | 'misconfigured' | 'down' } (the sign-up switch).
      const body = JSON.parse(await readBody(req));
      if (body.reset === true) agent = freshAgent();
      if (body.passkeySignup !== undefined) {
        if (!['open', 'switched-off', 'misconfigured', 'down'].includes(body.passkeySignup)) {
          json(res, 400, { error: `unknown passkey sign-up posture ${String(body.passkeySignup)}` });
          return;
        }
        agent.passkeySignup = body.passkeySignup;
      }
      if (body.push !== undefined) {
        if (!['available', 'agent-only', 'unavailable', 'not-offered', 'down'].includes(body.push)) {
          json(res, 400, { error: `unknown push posture ${String(body.push)}` });
          return;
        }
        agent.push = body.push;
      }
      if (body.billed !== undefined) {
        if (!Array.isArray(body.billed) || !body.billed.every((n) => Number.isSafeInteger(n))) {
          json(res, 400, { error: 'billed must be a list of chain ids' });
          return;
        }
        agent.billed = body.billed;
      }
      if (typeof body.handshake === 'string') {
        const w = body.handshake.toLowerCase();
        if (![...agent.codes.values()].includes(w)) {
          json(res, 409, { error: 'no code was issued for that wallet' });
          return;
        }
        agent.linked.add(w);
      }
      if (body.next !== undefined) agent.next.set(body.next.path, { status: body.next.status, body: body.next.body });
      if (body.slow !== undefined) agent.slow.add(body.slow.path);
      json(res, 200, { ok: true });
      return;
    }
    // The passkey sign-up switch (`GET /passkey/signup`), as the agent answers it.
    if (url.pathname === '/passkey/signup' && req.method === 'GET') {
      if (agent.passkeySignup === 'down') {
        json(res, 503, { error: 'e2e stand-in: alert service down' });
        return;
      }
      json(res, 200, { open: agent.passkeySignup === 'open', reason: agent.passkeySignup });
      return;
    }
    if (url.pathname === '/push/status' && req.method === 'GET') {
      if (agent.push === 'down') {
        json(res, 503, { error: 'e2e stand-in: alert service down' });
        return;
      }
      const channel = '0x00000000000000000000000000000000000e2e01';
      json(
        res,
        200,
        agent.push === 'not-offered'
          ? { available: false, reason: 'not-offered', scope: 'service', billedChainIds: agent.billed }
          : agent.push === 'unavailable'
          ? { available: false, reason: 'signer-unset', rail: 'agent', scope: 'service', billedChainIds: agent.billed }
          : { available: true, channel, scope: agent.push === 'agent-only' ? 'agent' : 'service', billedChainIds: agent.billed },
      );
      return;
    }
    // #4207 — opening a read-only link: unsigned, the secret hashed to find
    // the row; withdrawn, expired and unknown all answer the same.
    if (url.pathname === '/view-links/open' && req.method === 'POST') {
      let body;
      try {
        body = JSON.parse(await readBody(req));
      } catch {
        json(res, 400, { error: 'invalid-json' });
        return;
      }
      agent.requests.push({ path: url.pathname, body: { secret: '(redacted)' } });
      const forced = agent.next.get(url.pathname);
      if (forced) {
        agent.next.delete(url.pathname);
        json(res, forced.status, forced.body);
        return;
      }
      if (typeof body.secret !== 'string' || !/^0x[0-9a-f]{64}$/.test(body.secret)) {
        json(res, 400, { error: 'invalid-payload' });
        return;
      }
      const row = agent.viewLinks.get(keccak256(body.secret));
      const now = Math.floor(Date.now() / 1000);
      if (!row || row.expiresAt <= now) {
        json(res, 200, { active: false });
        return;
      }
      row.lastOpenedAt = now;
      json(res, 200, { active: true, wallet: row.wallet, chainId: row.chainId, expiresAt: row.expiresAt });
      return;
    }
    if (AGENT_ROUTES[url.pathname] === req.method) {
      const raw = await readBody(req);
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        json(res, 400, { error: 'invalid-json' });
        return;
      }
      agent.requests.push({ path: url.pathname, body });
      if (agent.slow.delete(url.pathname)) {
        // A fixed delay: the request names which answer to slow, never how long.
        await new Promise((r) => setTimeout(r, SLOW_ANSWER_MS));
      }
      const forced = agent.next.get(url.pathname);
      if (forced) {
        agent.next.delete(url.pathname);
        json(res, forced.status, forced.body);
        return;
      }
      if (
        typeof body.wallet !== 'string' ||
        !/^0x[0-9a-fA-F]{40}$/.test(body.wallet) ||
        typeof body.signature !== 'string' ||
        !Number.isSafeInteger(body.issuedAt) ||
        body.chain_id !== CHAIN_ID
      ) {
        json(res, 400, { error: 'invalid-payload' });
        return;
      }
      // The agent's one-time ledger is keyed on the signed message; the
      // signature stands in for it here (one message, one signature).
      if (agent.used.has(body.signature)) {
        json(res, 409, { error: 'request-already-used', reason: 'this signed request was already used — sign again' });
        return;
      }
      agent.used.add(body.signature);
      const w = body.wallet.toLowerCase();
      if (url.pathname === '/view-links') {
        if (typeof body.id !== 'string' || !/^0x[0-9a-f]{64}$/.test(body.id) || typeof body.label !== 'string' || !Number.isSafeInteger(body.expiresAt)) {
          json(res, 400, { error: 'invalid-payload' });
          return;
        }
        if ('secret' in body) {
          // The app never sends the secret; a body carrying one is a defect.
          json(res, 400, { error: 'invalid-payload', reason: 'a create carries the hash only' });
          return;
        }
        agent.viewLinks.set(body.id, { wallet: w, chainId: body.chain_id, label: body.label, createdAt: body.issuedAt, expiresAt: body.expiresAt, lastOpenedAt: null });
        json(res, 200, { ok: true, id: body.id, chainId: body.chain_id, expiresAt: body.expiresAt });
        return;
      }
      if (url.pathname === '/view-links/list') {
        const links = [...agent.viewLinks].filter(([, r]) => r.wallet === w).map(([id, r]) => ({ id, chainId: r.chainId, label: r.label, createdAt: r.createdAt, expiresAt: r.expiresAt, lastOpenedAt: r.lastOpenedAt }));
        json(res, 200, { ok: true, scope: 'wallet', links });
        return;
      }
      if (url.pathname === '/view-links/withdraw') {
        let withdrawn = 0;
        for (const [id, r] of [...agent.viewLinks]) {
          if (r.wallet === w && (body.all === true || id === body.id)) {
            agent.viewLinks.delete(id);
            withdrawn++;
          }
        }
        json(res, 200, { ok: true, withdrawn, scope: 'wallet' });
        return;
      }
      if (url.pathname === '/link/telegram') {
        const code = `E2E${String(agent.codes.size + 1).padStart(5, '0')}`;
        agent.codes.set(code, w);
        json(res, 200, { ok: true, code, bot_url: `https://t.me/vaipakam_e2e_bot?start=${code}` });
        return;
      }
      if (url.pathname === '/telegram/test') {
        if (!agent.linked.has(w)) {
          json(res, 404, { error: 'not-linked' });
          return;
        }
        const now = Math.floor(Date.now() / 1000);
        if ((agent.lastTest.get(w) ?? 0) > now - 60) {
          // The agent names this limit apart from `rate-limited` (#3836):
          // it applies after the request was recorded as used.
          json(res, 429, { error: 'test-alert-cooldown' });
          return;
        }
        agent.lastTest.set(w, now);
        json(res, 200, { ok: true });
        return;
      }
      if (url.pathname === '/telegram/status') {
        // The agent's answer shape (#3573): never a chat id.
        const linked = agent.linked.has(w);
        json(res, 200, { ok: true, chain_id: body.chain_id, linked, linked_at: linked ? Math.floor(Date.now() / 1000) : null, pending: null });
        return;
      }
      if (url.pathname === '/unlink/telegram') {
        agent.linked.delete(w);
        json(res, 200, { ok: true, scope: 'wallet' });
        return;
      }
      // PUT /thresholds
      if (body.push_channel === 'subscribed' && agent.push !== 'available' && agent.push !== 'agent-only') {
        const stored = agent.thresholds.get(w)?.push_channel === 'subscribed';
        if (!stored) {
          json(res, 409, { error: 'push-unavailable', push: 'unavailable' });
          return;
        }
      }
      const prev = agent.thresholds.get(w) ?? {};
      const next = { ...prev };
      for (const k of ['warn_hf', 'alert_hf', 'critical_hf', 'notify_maturity_approaching']) if (body[k] !== undefined) next[k] = body[k];
      if (body.push_channel === 'subscribed') next.push_channel = 'subscribed';
      agent.thresholds.set(w, next);
      const push = body.push_channel !== 'subscribed' ? 'not-requested' : agent.push === 'available' || agent.push === 'agent-only' ? 'stored' : 'kept';
      json(res, 200, { ok: true, push });
      return;
    }
    if (url.pathname === '/__stub/signed-offers' && req.method === 'GET') {
      // Every order the book holds, by hash and signer, whatever its market:
      // a spec proves an order never reached the book (#4204).
      json(res, 200, { orders: [...signedBook].map(([orderHash, row]) => ({ orderHash, signer: JSON.parse(row.json).signer })) });
      return;
    }
    if (url.pathname === '/__stub/signed-offers' && req.method === 'POST') {
      // { lag: true } keeps serving rows the chain has retired; { lag: false }
      // follows the chain again. { replay: [hash…] } holds those orders for
      // a re-check after a reorganisation; [] releases them.
      const next = JSON.parse(await readBody(req));
      const replayOk = next.replay === undefined || (Array.isArray(next.replay) && next.replay.every((h) => typeof h === 'string' && /^0x[0-9a-f]{64}$/.test(h)));
      if ((next.lag === undefined && next.replay === undefined) || (next.lag !== undefined && typeof next.lag !== 'boolean') || !replayOk) {
        json(res, 400, { error: 'signed-offers needs { lag } or { replay: [orderHash] }' });
        return;
      }
      if (next.lag !== undefined) signedBookLags = next.lag;
      if (next.replay !== undefined) signedReplay = new Set(next.replay);
      json(res, 200, { lag: signedBookLags, replay: signedReplay.size, stored: signedBook.size });
      return;
    }
    if (url.pathname === '/signed-offers' && (req.method === 'GET' || req.method === 'POST')) {
      if (posture === 'down') {
        json(res, 503, { error: 'e2e stand-in: index posture is down' });
        return;
      }
      const out = req.method === 'GET' ? await signedOffers(url) : await postSignedOrder(await readBody(req));
      json(res, out.status, out.body);
      return;
    }
    if (url.pathname === '/health/keeper') {
      // #4582 — the keeper's report of which passes are on. The stand-in runs
      // no keeper, so it answers as the indexer does for a chain whose keeper
      // has written no row: an empty list, which the app reads as every pass
      // unknown. Refused with 503 while the posture is `down`, as the whole
      // index is.
      if (posture === 'down') {
        json(res, 503, { error: 'e2e stand-in: index posture is down' });
        return;
      }
      const chainId = Number(url.searchParams.get('chainId'));
      if (!Number.isSafeInteger(chainId) || chainId <= 0) {
        json(res, 400, { error: 'chainId required' });
        return;
      }
      json(res, 200, { chainId, reportedAt: null, rows: [] });
      return;
    }
    if (url.pathname === '/health/ingest') {
      if (posture === 'down') {
        json(res, 503, { error: 'e2e stand-in: index posture is down' });
        return;
      }
      json(res, 200, await ingestHealth());
      return;
    }
    if (url.pathname === '/activity' && req.method === 'GET') {
      if (posture === 'down') {
        json(res, 503, { error: 'e2e stand-in: index posture is down' });
        return;
      }
      const out = url.searchParams.has('wallet') ? await walletActivity(url) : await actorActivity(url);
      json(res, out.status, out.body);
      return;
    }
    if (url.pathname === '/offers/markets' && req.method === 'GET') {
      if (posture === 'down') {
        json(res, 503, { error: 'e2e stand-in: index posture is down' });
        return;
      }
      json(res, 200, await offerMarkets());
      return;
    }
    if (url.pathname === '/intents/nearest' && req.method === 'GET') {
      if (posture === 'down') {
        json(res, 503, { error: 'e2e stand-in: index posture is down' });
        return;
      }
      json(res, 200, await nearestForIntent(url));
      return;
    }
    const nearestPath = url.pathname.match(/^\/offers\/(\d+)\/nearest$/);
    if (nearestPath && req.method === 'GET') {
      if (posture === 'down') {
        json(res, 503, { error: 'e2e stand-in: index posture is down' });
        return;
      }
      const out = await nearestOffers(nearestPath[1], url);
      json(res, out.status, out.body);
      return;
    }
    if (url.pathname === '/offers/active' && req.method === 'GET') {
      if (posture === 'down') {
        json(res, 503, { error: 'e2e stand-in: index posture is down' });
        return;
      }
      json(res, 200, await activeOffers(url));
      return;
    }
    if (url.pathname === '/loans/recent' && req.method === 'GET') {
      if (posture === 'down') {
        json(res, 503, { error: 'e2e stand-in: index posture is down' });
        return;
      }
      json(res, 200, await recentLoans(url));
      return;
    }
    if (url.pathname === '/loans/rate-candles' && req.method === 'GET') {
      if (posture === 'down') {
        json(res, 503, { error: 'e2e stand-in: index posture is down' });
        return;
      }
      const r = await rateCandles(url);
      json(res, r.status, r.body);
      return;
    }
    if (url.pathname === '/rewards/claimed' && req.method === 'GET') {
      if (posture === 'down') {
        json(res, 503, { error: 'e2e stand-in: index posture is down' });
        return;
      }
      const r = await rewardsClaimed(url);
      json(res, r.status, r.body);
      return;
    }
    // #4547 — single-transaction fees received: none on the test chain, and
    // the stand-in keeps no reach, so it states no 30-day figure.
    const flashFees = url.pathname.match(/^\/statements\/(0x[0-9a-fA-F]{40})\/flash-fees$/);
    if (flashFees && req.method === 'GET') {
      if (posture === 'down') {
        json(res, 503, { error: 'e2e stand-in: index posture is down' });
        return;
      }
      json(res, 200, {
        chainId: Number(url.searchParams.get('chainId')),
        address: flashFees[1].toLowerCase(),
        asOf: null,
        windowDays: 30,
        notice: 'past-facts-not-a-forecast',
        assets: [],
      });
      return;
    }
    if (url.pathname === '/loans/by-participant' && req.method === 'GET') {
      if (posture === 'down') {
        json(res, 503, { error: 'e2e stand-in: index posture is down' });
        return;
      }
      const r = await byParticipant(url);
      json(res, r.status, r.body);
      return;
    }
    const keptFor = url.pathname.match(/^\/offers\/kept-amounts\/(0x[0-9a-fA-F]{40})$/);
    if (keptFor && req.method === 'GET') {
      if (posture === 'down') {
        json(res, 503, { error: 'e2e stand-in: index posture is down' });
        return;
      }
      json(res, 200, await keptAmounts(keptFor[1]));
      return;
    }
    const inbox = url.pathname.match(/^\/notifications\/([^/]+)$/);
    if (inbox && req.method === 'GET') {
      if (posture === 'down') {
        json(res, 503, { error: 'e2e stand-in: index posture is down' });
        return;
      }
      const r = await notifications(url, inbox[1]);
      json(res, r.status, r.body);
      return;
    }
    const rpc = url.pathname.match(/^\/rpc\/(\d+)$/);
    if (rpc && req.method === 'POST') {
      // The proxy serves the chains it is bound to; every other id is a 404,
      // as the real Worker answers, so a read for another chain fails loudly
      // here instead of landing on Anvil's single chain.
      if (Number(rpc[1]) !== CHAIN_ID) {
        json(res, 404, { error: `chain ${rpc[1]} is not served` });
        return;
      }
      const body = await readBody(req);
      const upstream = await fetch(ANVIL_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      res.writeHead(upstream.status, { 'content-type': 'application/json' });
      res.end(await upstream.text());
      return;
    }
    json(res, 404, { error: `no route ${req.method} ${url.pathname}` });
  } catch (e) {
    // The cause goes to the e2e log (stderr is inherited by the Playwright
    // run); the page gets a fixed text, never the error's own.
    console.error('[e2e] stand-in request failed:', req.method, url.pathname, e);
    json(res, 500, { error: 'stand-in request failed; see the e2e log' });
  }
});

// The push rail: an upgrade request is refused the way the indexer refuses
// one while push is off. The app's rail then reports unavailable and keeps
// polling, which is the degradable-by-construction behaviour under test.
//
// The upgrade hands over a RAW socket, which has no error listener of its
// own: a browser that resets it (the page navigates, the context closes)
// would raise an unhandled 'error' and kill this process, and every later
// spec would then meet a refused connection instead of its posture. A reset
// of a refused socket is expected, so it is swallowed here; the body length
// is computed, so the declared length can never disagree with it.
const PUSH_OFF = JSON.stringify({ error: 'e2e stand-in: push rail is off' });
server.on('upgrade', (req, socket) => {
  socket.on('error', () => {});
  socket.end('HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\nConnection: close\r\n' + `Content-Length: ${Buffer.byteLength(PUSH_OFF)}\r\n\r\n${PUSH_OFF}`);
});

// A client that drops an ordinary request mid-way is not this process's
// failure either: close that socket and keep serving.
server.on('clientError', (err, socket) => {
  if (!socket.destroyed) socket.destroy();
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[e2e] stand-in Worker on http://127.0.0.1:${PORT} (indexer health + push refusal, proxy route → ${ANVIL_URL})`);
});
