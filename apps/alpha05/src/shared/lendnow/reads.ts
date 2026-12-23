/**
 * #4436 — "Lend now": the reads the screen stands on (LenderKitDesign
 * section 18). Two steps:
 *
 * 1. Which borrow requests in the lending asset are waiting, oldest first:
 *    from the index (every page up to a bound), or, with the index down,
 *    from the chain's own book, which covers only its newest offers, so
 *    the list says it is partial.
 * 2. For a batch of those requests, everything the screen shows, read from
 *    the chain at ONE block: the wallet balance, the lending balance and
 *    what the lender's settings have lent now; each request's terms and the
 *    time it was posted; the protocol's preview of a direct accept by this
 *    wallet; the loan-to-value at current prices with the ratio it would be
 *    liquidated at and the network's cap for new loans; and, for each of
 *    the lender's running Auto-lend slots on the request's pair, the
 *    protocol's preview of a fill from it.
 *
 * Every figure that could not be read is reported as unread with its
 * reason, never as zero.
 */
import { erc20Abi, getAddress, type Abi, type PublicClient } from 'viem';
import { CollateralConcentrationFacetABI } from '@vaipakam/contracts/abis';
import { answerOrNull } from '../reads/answer';
import type { IndexerClient } from '../reads/world/indexerClient';
import { refusalFromError } from '../eligibility/refusal';
import type { AtBlock } from '../tx/anchored';
import { roleTerms, ASSET_ERC20, OFFER_LENDER } from '../offers/acceptTerms';
import { gateBlock, notTakeable, offerFit, refinancePayoff, type OfferFit } from '../offers/model';
import {
  OFFER_CANCEL,
  readAcceptGate,
  readCreatorGate,
  readLinkedLoanId,
  readOfferState,
  readPreview,
  storedOfferFrom,
  tokenAcceptsApproval,
} from '../offers/reads';
import { readOpeningClass, type AssetClass } from '../offers/assets';
import type { IntentSummary } from '../offers/intents';
import { readChainBook } from '../offers/chainBook';
import { INTENT_VIEW } from '../autolend/autoLend';
import { autoLendState, readOwnerLendingBalances, MY_AUTOLEND_LIMIT, type MyAutoLend } from '../autolend/myAutoLend';
import { fillFor, previewSlotFill, verdictOk } from '../autolend/whyIntent';
import { readPriceRisk, type PriceRisk } from '../whatIf/whatIf';
import { needFromAcceptCode } from '../risk/riskAccess';
import type { LendFunds, LtvCapRead, SlotVerdict, WaitingRequest, WalletVerdict } from './model';

type Hex = `0x${string}`;

const CONCENTRATION = CollateralConcentrationFacetABI as Abi;

/** Rows one index page returns (the index's own ceiling). */
export const INDEX_PAGE = 200;
/** Index pages one walk reads, newest first. */
export const INDEX_PAGES = 10;
/** Requests read from the chain at once. */
export const LEND_NOW_BATCH = 40;

/** The waiting requests in one lending asset, oldest first. */
export interface RequestList {
  /** `both`: the index answered but may miss records (#3733), so the chain's
   *  own book was read as well. */
  source: 'index' | 'chain' | 'both';
  /** Offer ids, oldest first (by the time posted where the index gives it,
   *  else by offer number). */
  ids: bigint[];
  /** Requests the walk may not have reached. True for every list read from
   *  the chain alone: the chain book covers only its newest offers. */
  partial: boolean;
  /** Why the list came from the chain, when it did. */
  indexError: string | null;
}

type Json = Record<string, unknown>;

function whole(v: unknown): bigint | null {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === 'string' && /^\d+$/.test(v)) return BigInt(v);
  return null;
}

/** One index row as (id, posted time), or null when it is not an ERC-20
 *  borrow request against ERC-20 collateral, or cannot be read. */
export function indexRequest(o: Json): { id: bigint; createdAt: bigint } | null {
  const id = whole(o.offerId);
  const type = whole(o.offerType);
  const asset = whole(o.assetType);
  const coll = whole(o.collateralAssetType);
  const createdAt = whole(o.createdAt);
  if (id === null || type === null || asset === null || coll === null || createdAt === null) return null;
  if (Number(type) === OFFER_LENDER || Number(asset) !== ASSET_ERC20 || Number(coll) !== ASSET_ERC20) return null;
  return { id, createdAt };
}

/** The oldest first order of (id, posted time) pairs. */
export function oldestFirst(rows: readonly { id: bigint; createdAt: bigint }[]): bigint[] {
  return [...rows].sort((a, b) => (a.createdAt !== b.createdAt ? (a.createdAt < b.createdAt ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((r) => r.id);
}

async function fromIndex(indexer: IndexerClient, chainId: number, asset: Hex): Promise<{ ids: bigint[]; partial: boolean }> {
  const found: { id: bigint; createdAt: bigint }[] = [];
  let before: string | null = null;
  for (let page = 0; page < INDEX_PAGES; page++) {
    const q = new URLSearchParams({
      chainId: String(chainId),
      lendingAsset: asset.toLowerCase(),
      limit: String(INDEX_PAGE),
      excludeExpired: '1',
      excludeSaleVehicles: '1',
      excludeOffsetVehicles: '1',
      excludeTakeoverOffers: '1',
    });
    if (before !== null) q.set('before', before);
    const res = await indexer.getJson<{ offers?: unknown; nextBefore?: unknown }>(`/offers/active?${q.toString()}`);
    if (!Array.isArray(res.offers)) throw new Error('The index answered without an offer list.');
    for (const o of res.offers) {
      const r = indexRequest(o as Json);
      if (r) found.push(r);
    }
    const next = res.nextBefore;
    if (typeof next !== 'number' && typeof next !== 'string') return { ids: oldestFirst(found), partial: false };
    before = String(next);
  }
  // The walk goes newest first, so what it did not reach is the OLDEST
  // requests: stated, never hidden.
  return { ids: oldestFirst(found), partial: true };
}

/** The waiting borrow requests in `asset`. The index first; when it does
 *  not answer, the chain's own book (partial), and both when the index may
 *  miss records (`mayMiss`). Throws only when neither answers. */
export async function readRequestIds(indexer: IndexerClient | null, chainId: number, c: PublicClient, diamond: Hex, asset: Hex, mayMiss: boolean): Promise<RequestList> {
  let indexError: string | null = indexer === null ? 'no index is set up for this network' : null;
  if (indexer !== null) {
    try {
      const r = await fromIndex(indexer, chainId, asset);
      const chain = mayMiss ? await fromChain(c, diamond, asset).catch(() => null) : null;
      if (chain === null) return { source: 'index', ids: r.ids, partial: r.partial, indexError: null };
      // Offer numbers rise with the time posted, so they order the two lists.
      return { source: 'both', ids: ascending([...new Set([...r.ids, ...chain.ids])]), partial: !chain.whole, indexError: null };
    } catch (e) {
      indexError = e instanceof Error ? e.message : String(e);
    }
  }
  return { source: 'chain', ids: (await fromChain(c, diamond, asset)).ids, partial: true, indexError };
}

const ascending = (ids: bigint[]): bigint[] => ids.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** The requests in the chain's own book, and whether it held every offer. */
async function fromChain(c: PublicClient, diamond: Hex, asset: Hex): Promise<{ ids: bigint[]; whole: boolean }> {
  const book = await readChainBook(c, diamond);
  const ids = book.rows
    .filter((r) => r.offerType !== OFFER_LENDER && r.assetType === ASSET_ERC20 && r.collateralAssetType === ASSET_ERC20 && r.lendingAsset.toLowerCase() === asset.toLowerCase())
    .map((r) => r.id);
  return { ids: ascending(ids), whole: book.notRead === 0n && book.unread === 0 };
}

/** Why a request read from the list is not shown. Each is counted. */
export type SkipReason = Exclude<OfferFit, 'fits'> | 'position-sale' | 'ended' | 'other-asset';

export interface UnreadRequest {
  id: bigint;
  reason: string;
}

/** The lender's Auto-lend slots on the asset, as listed at the block. */
export interface LenderSettings {
  /** Running settings on the asset (active, end date not passed). */
  running: IntentSummary[];
  /** What every setting on the asset, stopped ones included, has lent now. */
  lentNow: bigint;
  /** The protocol lists more settings than one read covers: the figures
   *  above miss some. */
  partial: boolean;
}

export interface LendNowRead {
  block: bigint;
  /** The block's time, which "time waited" is counted to. */
  time: bigint;
  funds: LendFunds;
  /** Null: the settings could not be read (the reason beside it). */
  settings: LenderSettings | null;
  settingsError: string | null;
  /** What the wallet lets the protocol pull now; null when not read. */
  allowance: bigint | null;
  rows: WaitingRequest[];
  skipped: Record<SkipReason, number>;
  unread: UnreadRequest[];
}

function reason(e: unknown): string {
  return refusalFromError(e).reason;
}

async function readSettings(c: PublicClient, diamond: Hex, account: Hex, asset: Hex, b: AtBlock, time: bigint): Promise<LenderSettings> {
  const [rows, total] = (await c.readContract({
    address: diamond,
    abi: INTENT_VIEW,
    functionName: 'getLenderIntentsByOwner',
    args: [account, 0n, BigInt(MY_AUTOLEND_LIMIT)],
    blockNumber: b.blockNumber,
  })) as readonly [readonly MyAutoLend[], bigint];
  const mine = rows.filter((r) => r.intent.lendingAsset.toLowerCase() === asset.toLowerCase());
  return {
    running: mine.filter((r) => autoLendState(r, time) === 'active').map((r) => r.intent),
    lentNow: mine.reduce((sum, r) => sum + r.intent.livePrincipal, 0n),
    partial: total > BigInt(rows.length),
  };
}

async function readCap(c: PublicClient, diamond: Hex, collateral: Hex, b: AtBlock): Promise<LtvCapRead> {
  try {
    const r = await answerOrNull(
      c.readContract({ address: diamond, abi: CONCENTRATION, functionName: 'newLoanInitLtvCapBps', args: [collateral], blockNumber: b.blockNumber }) as Promise<
        readonly [bigint, number, number, boolean]
      >,
    );
    if (r === null) return { kind: 'unread' };
    // A zero cap binds: the opening check refuses any loan-to-value above
    // it, so every loan on this collateral is refused today.
    return { kind: 'bps', bps: r[0] };
  } catch {
    return { kind: 'unread' };
  }
}

type RowOutcome = { kind: 'row'; row: WaitingRequest } | { kind: 'skip'; why: SkipReason } | { kind: 'unread'; reason: string };

async function readRow(
  c: PublicClient,
  diamond: Hex,
  account: Hex,
  asset: Hex,
  id: bigint,
  b: AtBlock,
  running: readonly IntentSummary[],
  classOf: (asset: Hex) => Promise<AssetClass>,
): Promise<RowOutcome> {
  try {
    const raw = (await c.readContract({ address: diamond, abi: OFFER_CANCEL, functionName: 'getOffer', args: [id], blockNumber: b.blockNumber })) as Json;
    const offer = storedOfferFrom(raw);
    if (offer.lendingAsset.toLowerCase() !== asset.toLowerCase()) return { kind: 'skip', why: 'other-asset' };
    const fit = offerFit(offer, account, 'lender');
    if (fit !== 'fits') return { kind: 'skip', why: fit };
    if ((await readLinkedLoanId(c, diamond, id, b)) !== 0n) return { kind: 'skip', why: 'position-sale' };
    const state = await readOfferState(c, diamond, id, b);
    if (state !== 'open') return { kind: 'skip', why: 'ended' };
    const { amount, rateBps } = roleTerms(offer);
    const mine = running.filter((s) => s.collateralAsset.toLowerCase() === offer.collateralAsset.toLowerCase());
    const classes = Promise.all([classOf(offer.lendingAsset), classOf(offer.collateralAsset)]);
    // The loan-to-value of `principal` against `locked`, or unread.
    const risk = (principal: bigint, locked: bigint): Promise<PriceRisk> =>
      classes.then(
        (cl): Promise<PriceRisk> => readPriceRisk(c, diamond, offer.lendingAsset, principal, offer.collateralAsset, locked, cl, b),
        (): PriceRisk => ({ kind: 'unread' }),
      );
    const [wallet, price, ltvCap, slots] = await Promise.all([
      readWalletVerdict(c, diamond, account, id, b, state),
      risk(amount, offer.collateralAmount),
      readCap(c, diamond, offer.collateralAsset, b),
      Promise.all(
        mine.map(async (slot): Promise<SlotVerdict> => {
          const fill = fillFor(offer, slot);
          // Asked as the lender sends it: the lender is the solver and the
          // initiator of its own fill.
          const verdict = await previewSlotFill(c, diamond, account, account, slot, id, fill, b).catch(() => null);
          // A slot fill locks the slot's own requirement for the amount and
          // returns the rest of the posted collateral, so its ratio is read
          // on that, not on the request's whole collateral.
          const ok = verdict !== null && verdictOk(verdict) && verdict.reqCollateral > 0n;
          const price: PriceRisk = ok ? await risk(verdict.matchAmount > 0n ? verdict.matchAmount : fill, verdict.reqCollateral).catch((): PriceRisk => ({ kind: 'unread' })) : { kind: 'unread' };
          return { slot, fill, verdict, price };
        }),
      ),
    ]);
    const createdAt = whole(raw.createdAt) ?? 0n;
    return { kind: 'row', row: { offer, createdAt, amount, rateBps, refinanceLoanId: refinancePayoff(offer), price, ltvCap, wallet, slots } };
  } catch (e) {
    return { kind: 'unread', reason: reason(e) };
  }
}

async function readWalletVerdict(c: PublicClient, diamond: Hex, account: Hex, id: bigint, b: AtBlock, state: 'open'): Promise<WalletVerdict> {
  try {
    const [preview, g] = await Promise.all([readPreview(c, diamond, id, account, b), readAcceptGate(c, diamond, id, account, b)]);
    const gate = gateBlock(g, g === 0 ? 0 : await readCreatorGate(c, diamond, id, b));
    const why = notTakeable(state, preview, null, gate);
    if (why === null) return { kind: 'ok', preview };
    // A risk-access block this wallet clears itself (never the borrower's):
    // the review offers the step and signs only after it, so the wallet
    // stays a source, marked as needing it.
    const need = why.kind === 'gate' && !why.block.creator ? needFromAcceptCode(why.block.code) : null;
    return need !== null ? { kind: 'step', preview, need } : { kind: 'refused', why };
  } catch (e) {
    return { kind: 'refused', why: { kind: 'unread', reason: reason(e) } };
  }
}

/**
 * Everything the screen shows for `ids`, at one block. The funds and the
 * settings are read once; each request on its own, so one that cannot be
 * read is listed as unread with its reason and the rest still show.
 */
export async function readLendNow(c: PublicClient, diamond: Hex, account: Hex, asset: Hex, ids: readonly bigint[]): Promise<LendNowRead> {
  const block = await c.getBlock({ blockTag: 'latest' });
  const b: AtBlock = { blockNumber: block.number };
  const classes = new Map<string, Promise<AssetClass>>();
  const classOf = (a: Hex): Promise<AssetClass> => {
    const k = a.toLowerCase();
    let p = classes.get(k);
    if (!p) {
      p = readOpeningClass(c, diamond, a, b);
      classes.set(k, p);
    }
    return p;
  };
  const [wallet, balance, allowance, settingsRead] = await Promise.all([
    c.readContract({ address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [account], blockNumber: block.number }).catch(() => null),
    readOwnerLendingBalances(c, diamond, account, block.number).then(
      (r) => r.balances.get(asset.toLowerCase()) ?? 0n,
      () => null,
    ),
    c.readContract({ address: asset, abi: erc20Abi, functionName: 'allowance', args: [account, diamond], blockNumber: block.number }).catch(() => null),
    readSettings(c, diamond, account, asset, b, block.timestamp).then(
      (s) => ({ s, e: null }),
      (e: unknown) => ({ s: null, e: reason(e) }),
    ),
  ]);
  const running = settingsRead.s?.running ?? [];
  const outcomes = await Promise.all(ids.map((id) => readRow(c, diamond, account, asset, id, b, running, classOf)));
  const skipped: Record<SkipReason, number> = { own: 0, 'other-side': 0, 'not-erc20': 0, 'position-sale': 0, ended: 0, 'other-asset': 0 };
  const rows: WaitingRequest[] = [];
  const unread: UnreadRequest[] = [];
  outcomes.forEach((o, k) => {
    if (o.kind === 'row') rows.push(o.row);
    else if (o.kind === 'skip') skipped[o.why] += 1;
    else unread.push({ id: ids[k]!, reason: o.reason });
  });
  return {
    block: block.number,
    time: block.timestamp,
    funds: { wallet, balance },
    settings: settingsRead.s,
    settingsError: settingsRead.e,
    allowance,
    rows,
    skipped,
    unread,
  };
}

/**
 * Whether raising the wallet's allowance needs a reset to zero first, for
 * the confirmation count: false with no allowance left; otherwise the
 * token's own dry run of a non-zero to non-zero change (one it cannot
 * answer counts as needing the reset, which states the higher count).
 */
export async function readResetFirst(c: PublicClient, token: Hex, owner: Hex, spender: Hex, allowance: bigint): Promise<boolean> {
  if (allowance === 0n) return false;
  return !(await tokenAcceptsApproval(c, getAddress(token), owner, spender, allowance + 1n));
}
