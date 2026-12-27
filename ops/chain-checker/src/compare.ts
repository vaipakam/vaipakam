/**
 * The comparisons of the chain checker (#4430), as pure functions over what
 * the two sides answered. Each returns findings with stable keys (no amounts
 * in a key), so a difference seen in two runs in a row is recognised as one.
 */
import { decodeEventLog, type Abi, type Hex } from 'viem';
import { DIAMOND_ABI_VIEM, VaultProtectionABI } from '@vaipakam/contracts/abis';
import { POSITION_NFT_INDEXED_EVENTS } from '@vaipakam/lib/positionNft';
import { autoLendRanges, BASKET_SLOT_COLLATERAL, type BookSlot } from '@vaipakam/lib/lendBookAnswer';
import { CHAIN_LOAN_STATUS, type ChainFunded, type ChainLoan, type ChainSlot, type Finding, type IndexActivityRow, type IndexLendBook, type IndexLoan, type ReceiptLog } from './types';

/** The index statuses that state each chain status. The index files an HF
 *  liquidation, which the chain records as Defaulted, as `liquidated`. */
const INDEX_STATUS_FOR: Record<number, readonly string[]> = {
  0: ['active'],
  1: ['repaid'],
  2: ['defaulted', 'liquidated'],
  3: ['settled'],
  4: ['fallback_pending'],
  5: ['internal_matched'],
};

export function chainStatusName(status: number): string {
  return CHAIN_LOAN_STATUS[status] ?? `status ${status}`;
}

export function statusMatches(chainStatus: number, indexStatus: string): boolean {
  return (INDEX_STATUS_FOR[chainStatus] ?? []).includes(indexStatus);
}

const lower = (a: string | null | undefined): string | null => (a ? a.toLowerCase() : null);

/** One open loan as the chain holds it at the pin, with its two token holders
 *  (null when the token does not exist). */
export interface ChainLoanView {
  loan: ChainLoan;
  lenderHolder: string | null;
  borrowerHolder: string | null;
}

export interface LoanInputs {
  chainId: number;
  /** Every loan on the chain's active list at the pin. */
  chainOpen: readonly ChainLoanView[];
  /** The index's active loans. */
  indexActive: readonly IndexLoan[];
  /** The index's row for each chain-open loan the index does not list as
   *  active (null: the index has no such loan). */
  indexById: ReadonlyMap<number, IndexLoan | null>;
  /** The chain's record of each loan the index lists as active that is not
   *  on the chain's active list (null: the chain has no such loan). */
  chainById: ReadonlyMap<number, ChainLoan | null>;
  /** Ids on the chain's own active list for which it holds no loan record. */
  chainListedNoRecord: readonly number[];
}

/** Loans: the open id sets, then each open loan's status, principal, tokens and holders. */
export function compareLoans(i: LoanInputs): Finding[] {
  const out: Finding[] = [];
  const c = i.chainId;
  const indexActive = new Map(i.indexActive.map((l) => [Number(l.loanId), l]));
  const chainOpenIds = new Set(i.chainOpen.map((v) => Number(v.loan.id)));

  for (const v of i.chainOpen) {
    const id = Number(v.loan.id);
    const idx = indexActive.get(id) ?? i.indexById.get(id) ?? null;
    const status = chainStatusName(v.loan.status);
    if (!idx) {
      out.push({ key: `loan:${c}:${id}:missing`, kind: 'loan-missing', text: `loan ${id} is open on the chain (${status}) but the index has no such loan` });
      continue;
    }
    if (!statusMatches(v.loan.status, idx.status)) {
      out.push({ key: `loan:${c}:${id}:status`, kind: 'loan-status', text: `loan ${id}: the chain says ${status}, the index says ${idx.status}` });
    }
    // The active list is an answer of its own: a reader who lists the active
    // loans never asks for this one by id.
    if (v.loan.status === 0 && idx.status === 'active' && !indexActive.has(id)) {
      out.push({ key: `loan:${c}:${id}:not-in-list`, kind: 'loan-missing', text: `loan ${id} is Active on the chain and in its own index record, but missing from the index's active list` });
    }
    if (String(v.loan.principal) !== String(idx.principal)) {
      out.push({ key: `loan:${c}:${id}:principal`, kind: 'loan-principal', text: `loan ${id}: principal on the chain ${v.loan.principal}, in the index ${idx.principal}` });
    }
    for (const side of ['lender', 'borrower'] as const) {
      const chainToken = side === 'lender' ? v.loan.lenderTokenId : v.loan.borrowerTokenId;
      const indexToken = side === 'lender' ? idx.lenderTokenId : idx.borrowerTokenId;
      if (String(chainToken) !== String(indexToken)) {
        out.push({ key: `loan:${c}:${id}:${side}-token`, kind: 'loan-token', text: `loan ${id}: ${side} token on the chain ${chainToken}, in the index ${indexToken}` });
        continue;
      }
      const chainHolder = lower(side === 'lender' ? v.lenderHolder : v.borrowerHolder);
      const indexHolder = lower(side === 'lender' ? idx.lenderCurrentOwner : idx.borrowerCurrentOwner);
      if (chainHolder !== indexHolder) {
        out.push({
          key: `loan:${c}:${id}:${side}-holder`,
          kind: 'loan-holder',
          text: `loan ${id}: ${side} token ${chainToken} is held by ${chainHolder ?? 'no one (no such token)'} on the chain, by ${indexHolder ?? 'no one'} in the index`,
        });
      }
    }
  }

  // The chain disagreeing with itself. An index row for such an id is reported
  // below as well: the chain has no loan behind it.
  for (const id of i.chainListedNoRecord) {
    out.push({ key: `loan:${c}:${id}:no-record`, kind: 'loan-status', text: `loan ${id} is on the chain's own active list but the chain has no such loan` });
  }

  for (const [id] of indexActive) {
    if (chainOpenIds.has(id)) continue;
    const l = i.chainById.get(id) ?? null;
    if (l === null) {
      out.push({ key: `loan:${c}:${id}:not-on-chain`, kind: 'loan-status', text: `loan ${id} is active in the index but the chain has no such loan` });
    } else if (l.status === 0) {
      out.push({ key: `loan:${c}:${id}:not-listed`, kind: 'loan-status', text: `loan ${id} is Active on the chain but missing from the chain's own active list` });
    } else {
      out.push({ key: `loan:${c}:${id}:status`, kind: 'loan-status', text: `loan ${id}: the chain says ${chainStatusName(l.status)}, the index says active` });
    }
  }
  return out;
}

/** Offers: the open id sets. */
export function compareOffers(chainId: number, chainOpen: readonly bigint[], indexOpen: readonly number[]): Finding[] {
  const out: Finding[] = [];
  const chain = new Set(chainOpen.map(Number));
  const index = new Set(indexOpen);
  for (const id of chain) {
    if (!index.has(id)) out.push({ key: `offer:${chainId}:${id}:missing`, kind: 'offer-missing', text: `offer ${id} is open on the chain but not in the index's open offers` });
  }
  for (const id of index) {
    if (!chain.has(id)) out.push({ key: `offer:${chainId}:${id}:not-open`, kind: 'offer-not-open', text: `offer ${id} is open in the index but not on the chain` });
  }
  return out;
}

/** A pair key, lower case. */
export const pairKey = (lendingAsset: string, collateralAsset: string): string => `${lendingAsset.toLowerCase()}/${collateralAsset.toLowerCase()}`;

/** Whether a pair key is a real pair. A basket slot accepts several assets and
 *  has the zero address as its collateral key, which is no pair. */
export const isPair = (key: string): boolean => key.split('/')[1] !== BASKET_SLOT_COLLATERAL;

/**
 * The chain's Auto-lend slots and balances, grouped by pair, as the book's
 * slot shape. A slot whose owner has no fundable balance gives no capital and
 * needs no row (the chain lists only balances that can fund a fill).
 */
export interface PairBook {
  slots: BookSlot[];
  balances: Map<string, bigint>;
}

export function chainBook(slots: readonly ChainSlot[], funded: readonly ChainFunded[]): Map<string, PairBook> {
  const balanceOf = new Map<string, bigint>();
  for (const f of funded) balanceOf.set(`${f.owner.toLowerCase()}|${f.lendingAsset.toLowerCase()}`, f.balance);
  const pairs = new Map<string, PairBook>();
  for (const s of slots) {
    const key = pairKey(s.lendingAsset, s.collateralAsset);
    const p: PairBook = pairs.get(key) ?? { slots: [], balances: new Map() };
    const owner = s.owner.toLowerCase();
    p.slots.push({
      owner,
      slot: s.slot,
      minRateBps: s.minRateBps,
      // Neither changes a range's total, which is what is compared.
      linked: false,
      instant: false,
      maxExposure: s.maxExposure,
      live: s.livePrincipal,
      minFill: s.minFillAmount,
      maxDurationDays: s.maxDurationDays,
      lendUntil: s.lendUntil,
    });
    p.balances.set(owner, balanceOf.get(`${owner}|${s.lendingAsset.toLowerCase()}`) ?? 0n);
    pairs.set(key, p);
  }
  return pairs;
}

/**
 * Auto-lend capital for one pair: each term range's total from the chain's
 * slots and balances, by the book's own allocation rule, against the index's
 * lend book. Judged at the book's own time, so a window or expiry is judged
 * alike on both sides.
 */
export function compareAutoLend(
  chainId: number,
  pair: string,
  chain: PairBook,
  book: IndexLendBook,
): { findings: Finding[]; unchecked: string | null } {
  if (book.autoLend.state !== 'shown' || !('ranges' in book.autoLend)) {
    return { findings: [], unchecked: `Auto-lend ${pair}: the index does not show the book (${book.autoLend.state})` };
  }
  const expected = new Map<string, string>(autoLendRanges(chain.slots, chain.balances, book.judgedAt).map((r) => [r.key, r.total]));
  const shown = new Map(book.autoLend.ranges.map((r) => [r.key, r.total]));
  const findings: Finding[] = [];
  // Every range either side names: a range only the index shows is capital
  // the chain does not have.
  for (const key of new Set([...expected.keys(), ...shown.keys()])) {
    const want = norm(expected.get(key) ?? '0');
    const got = norm(shown.get(key) ?? '0');
    if (got !== want) {
      findings.push({
        key: `autolend:${chainId}:${pair}:${key}`,
        kind: 'autolend-capital',
        text: `Auto-lend ${pair}, terms ${key}: capital on the chain ${want}, in the index ${got}`,
      });
    }
  }
  return { findings, unchecked: null };
}

/** A value as a comparable string: numbers and bigints in base 10, text in lower case. */
export function norm(v: unknown): string {
  if (typeof v === 'bigint' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'string') return /^-?\d+$/.test(v) ? BigInt(v).toString() : v.toLowerCase();
  if (v === null || v === undefined) return 'null';
  return JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : typeof x === 'string' ? x.toLowerCase() : x));
}

export type ActivityVerdict = { finding: Finding } | { unchecked: string } | { ok: true };

/** Who may emit platform activity, as the indexer itself accepts it. */
export interface ActivityEmitters {
  diamond: string;
  positionNft: string;
  /**
   * The vault the Diamond's factory records for the account the log names
   * (its first indexed topic), read only when the emitter is neither
   * platform contract; null when there is none or it was not read.
   */
  accountVault: string | null;
}

/** The key an activity row's difference is recognised by from run to run. */
export const activityKey = (chainId: number, row: Pick<IndexActivityRow, 'txHash' | 'logIndex'>): string => `activity:${chainId}:${row.txHash.toLowerCase()}:${row.logIndex}`;

/**
 * One sampled activity row against its transaction's receipt: the log at that
 * log index must be in the same block, come from a contract the indexer reads
 * (the Diamond, the position token, or the account's own recorded vault for a
 * vault event), decode as the same event and carry the same values for every
 * field the row and the event share. A row may carry fields the index adds
 * for its own readers; only shared fields are compared.
 */
export function compareActivityRow(chainId: number, row: IndexActivityRow, log: ReceiptLog | null | 'no-receipt', emitters: ActivityEmitters): ActivityVerdict {
  const key = activityKey(chainId, row);
  const where = `activity row ${row.kind} at ${row.txHash}#${row.logIndex}`;
  if (log === 'no-receipt') return { finding: { key, kind: 'activity', text: `${where}: the chain has no such transaction` } };
  if (log === null) return { finding: { key, kind: 'activity', text: `${where}: the transaction has no log at that index` } };
  if (Number(log.blockNumber) !== row.blockNumber) {
    return { finding: { key, kind: 'activity', text: `${where}: in block ${log.blockNumber} on the chain, ${row.blockNumber} in the index` } };
  }
  // The emitter first: the same event from any other contract (another
  // Diamond, a copy of a vault's events) is not this deployment's activity.
  const emitter = log.address.toLowerCase();
  const from: { who: string; abi: Abi } | null =
    emitter === emitters.diamond.toLowerCase()
      ? { who: 'the Diamond', abi: DIAMOND_ABI_VIEM as Abi }
      : emitter === emitters.positionNft.toLowerCase()
        ? { who: 'the position token', abi: POSITION_NFT_INDEXED_EVENTS as Abi }
        : emitters.accountVault !== null && emitter === emitters.accountVault.toLowerCase()
          ? { who: "the account's vault", abi: VaultProtectionABI as Abi }
          : null;
  if (from === null) {
    return { finding: { key, kind: 'activity', text: `${where}: the log was emitted by ${emitter}, not by the Diamond, the position token or the account's recorded vault` } };
  }
  const { who, abi } = from;
  let decoded: { eventName: string; args: Record<string, unknown> };
  try {
    const d = decodeEventLog({ abi, topics: log.topics as [Hex, ...Hex[]], data: log.data as Hex, strict: false });
    decoded = { eventName: String(d.eventName), args: (d.args ?? {}) as Record<string, unknown> };
  } catch {
    // The log is from a contract the indexer reads but is not an event this
    // build compiles: the emitter runs other code (an older Diamond). The row
    // cannot be judged by this build, which is not the same as a wrong row.
    return { unchecked: `${where}: the log from ${who} does not decode with this build's ABI` };
  }
  if (decoded.eventName !== row.kind) {
    return { finding: { key, kind: 'activity', text: `${where}: the chain's log is ${decoded.eventName}` } };
  }
  const differ: string[] = [];
  for (const [k, v] of Object.entries(row.args ?? {})) {
    if (!(k in decoded.args)) continue;
    if (norm(v) !== norm(decoded.args[k])) differ.push(k);
  }
  if (differ.length > 0) {
    return { finding: { key, kind: 'activity', text: `${where}: ${differ.join(', ')} differ from the chain's log` } };
  }
  return { ok: true };
}

