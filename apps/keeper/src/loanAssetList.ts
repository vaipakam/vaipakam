/**
 * loanAssetList.ts: the ERC-20 assets, lent and pledged, that a network's
 * active loans name, for the confidence-tier pass.
 *
 * Which assets the loans name changes rarely, and reading every loan each
 * minute to learn that it did not is most of what the discovery costs on a
 * full book. So the list is kept in this process's memory. Loan ids are given
 * out in order, so each run asks for the highest one and reads only the loans
 * that are new since the last run. The whole book is read again every
 * FULL_READ_MS, which is also when an asset no loan names any more leaves the
 * list.
 *
 * A NEW LOAN IS NEVER ASSUMED READ. One that did not answer, or that the run
 * had no time for, is asked again on the next run, and an asset leaves the
 * list only on a whole read in which every loan answered. A new Diamond, or a
 * highest id below the last one, starts over.
 *
 * ONLY the confidence pass uses this list. No liquidation, default or
 * repayment may rest on it (`test/loanAssetList.test.ts`): those read the
 * loans themselves, every run.
 */
import { zeroAddress, type Abi, type Address, type PublicClient } from 'viem';
import { BasketFacetABI, LoanFacetABI, MetricsFacetABI } from '@vaipakam/contracts/abis';
import { batchedRead } from './batchRead';
import { pagedWalk } from './rotate';

const LOAN_ABI: Abi = [...(MetricsFacetABI as Abi), ...(LoanFacetABI as Abi), ...(BasketFacetABI as Abi)];

/** How often the whole book is read again. */
export const FULL_READ_MS = 15 * 60_000;
/** Pagination size for `getActiveLoansPaginated`. */
const SCAN_PAGE = 200n;
/** Loans per request. */
const DETAIL_CHUNK = 50;
/** More new loans than this in one run are read with the whole book. */
const MAX_NEW_LOANS = 500;

/** `LibVaipakam.AssetType.ERC20` / `LoanStatus.Active`. */
const ASSET_TYPE_ERC20 = 0;
const LOAN_STATUS_ACTIVE = 0;

/** What is known of a network's loan assets after a run's read. */
export interface LoanAssets {
  /** In address order. */
  readonly assets: Address[];
  /** The read cutoff stopped this run's read; the rest is read next run. */
  readonly cutShort: boolean;
  /** Loans that did not answer: an asset only they name may be missing. */
  readonly unread: number;
}

interface Known {
  readonly diamond: string;
  /** The highest loan id accounted for: read, or in `pending`. */
  highest: bigint;
  assets: Map<string, Address>;
  /** Loans to ask again. */
  pending: bigint[];
  /** When the whole book was last read; null when that read was not finished. */
  fullAt: number | null;
}

const known = new Map<number, Known>();

/** Forget every list (tests). */
export function resetLoanAssetLists(): void {
  known.clear();
}

/** The assets a set of loans names, and the loans that did not answer or were
 *  not reached before `stopAtMs`. */
async function readLoans(
  client: PublicClient,
  diamond: Address,
  ids: readonly bigint[],
  stopAtMs: number,
): Promise<{ assets: Map<string, Address>; unread: bigint[]; left: bigint[] }> {
  const assets = new Map<string, Address>();
  const unread: bigint[] = [];
  const keep = (asset: Address, assetType: number): void => {
    if (assetType === ASSET_TYPE_ERC20 && asset.toLowerCase() !== zeroAddress) assets.set(asset.toLowerCase(), asset);
  };
  const ask = (functionName: string, of: readonly bigint[]) =>
    batchedRead(
      client,
      of.map((id) => ({ address: diamond, abi: LOAN_ABI, functionName, args: [id] })),
      `loan assets ${functionName}`,
    );
  for (let i = 0; i < ids.length; i += DETAIL_CHUNK) {
    if (Date.now() >= stopAtMs) return { assets, unread, left: ids.slice(i) };
    const chunk = ids.slice(i, i + DETAIL_CHUNK);
    // Loans naming no single collateral: a basket's is in its legs (#4537).
    const baskets: bigint[] = [];
    // eslint-disable-next-line no-await-in-loop
    for (const [j, r] of (await ask('getLoanDetails', chunk)).entries()) {
      if (r?.status !== 'success') {
        unread.push(chunk[j]);
        continue;
      }
      const loan = r.result as {
        assetType: number;
        principalAsset: Address;
        collateralAsset: Address;
        collateralAssetType: number;
        status: number;
      };
      if (loan.status !== LOAN_STATUS_ACTIVE) continue;
      keep(loan.principalAsset, loan.assetType);
      if (loan.collateralAssetType === ASSET_TYPE_ERC20 && loan.collateralAsset === zeroAddress) baskets.push(chunk[j]);
      else keep(loan.collateralAsset, loan.collateralAssetType);
    }
    if (baskets.length === 0) continue;
    if (Date.now() >= stopAtMs) return { assets, unread, left: [...baskets, ...ids.slice(i + DETAIL_CHUNK)] };
    // eslint-disable-next-line no-await-in-loop
    for (const [j, r] of (await ask('getLoanCollateral', baskets)).entries()) {
      if (r?.status !== 'success') {
        unread.push(baskets[j]);
        continue;
      }
      for (const leg of (r.result as readonly [number, readonly { asset: Address }[]])[1]) keep(leg.asset, ASSET_TYPE_ERC20);
    }
  }
  return { assets, unread, left: [] };
}

/** Every active loan, page by page from a start that moves each run, so a read
 *  the cutoff stops leaves out a different part of the book each time.
 *  `whole` is false when a page or the count did not answer, or the cutoff
 *  came first. */
async function readBook(client: PublicClient, diamond: Address, run: number, stopAtMs: number) {
  const read = <T>(functionName: string, args: readonly unknown[] = []): Promise<T | null> =>
    client.readContract({ address: diamond, abi: LOAN_ABI, functionName, args }).then(
      (v) => v as T,
      () => null,
    );
  const assets = new Map<string, Address>();
  const unread: bigint[] = [];
  const total = await read<bigint>('getActiveLoansCount');
  if (total === null) return { assets, unread, whole: false, cutShort: false };
  let whole = true;
  for (const { cursor, limit } of pagedWalk(total, SCAN_PAGE, run)) {
    if (Date.now() >= stopAtMs) return { assets, unread, whole: false, cutShort: true };
    // eslint-disable-next-line no-await-in-loop
    const ids = await read<readonly bigint[]>('getActiveLoansPaginated', [cursor, limit]);
    if (ids === null) {
      whole = false;
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const page = await readLoans(client, diamond, ids, stopAtMs);
    page.assets.forEach((v, k) => assets.set(k, v));
    unread.push(...page.unread);
    if (page.left.length > 0) return { assets, unread, whole: false, cutShort: true };
  }
  return { assets, unread, whole, cutShort: false };
}

/** The network's loan assets now: new loans read this run, the whole book when
 *  it is due. */
export async function loanAssetsNow(
  client: PublicClient,
  chainId: number,
  diamond: Address,
  run = 0,
  stopAtMs: number = Number.POSITIVE_INFINITY,
): Promise<LoanAssets> {
  // Asked before the book, so a loan opened during the read is new next run.
  const highest = await client
    .readContract({ address: diamond, abi: LOAN_ABI, functionName: 'getGlobalCounts' })
    .then((r) => (r as readonly [bigint, bigint])[0], () => null);
  let k = known.get(chainId);
  if (k === undefined || k.diamond !== diamond.toLowerCase() || (highest !== null && highest < k.highest)) {
    k = { diamond: diamond.toLowerCase(), highest: 0n, assets: new Map(), pending: [], fullAt: null };
    known.set(chainId, k);
  }
  const answer = (cutShort: boolean, unread: number): LoanAssets => ({
    assets: [...k.assets.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, v]) => v),
    cutShort,
    unread,
  });

  const fresh = highest === null ? 0n : highest - k.highest;
  if (k.fullAt === null || Date.now() - k.fullAt >= FULL_READ_MS || fresh > BigInt(MAX_NEW_LOANS)) {
    const at = Date.now();
    const book = await readBook(client, diamond, run, stopAtMs);
    if (book.whole && book.unread.length === 0) k.assets = book.assets;
    else book.assets.forEach((v, key) => k.assets.set(key, v));
    // An unfinished read accounts for no loan: the next run reads it all again.
    k.fullAt = book.whole && highest !== null ? at : null;
    if (k.fullAt !== null) {
      k.highest = highest!;
      k.pending = book.unread;
    }
    return answer(book.cutShort, book.unread.length);
  }
  const ids = [...k.pending, ...Array.from({ length: Number(fresh) }, (_, i) => k.highest + BigInt(i) + 1n)];
  if (highest !== null) k.highest = highest;
  const got = await readLoans(client, diamond, ids, stopAtMs);
  got.assets.forEach((v, key) => k.assets.set(key, v));
  k.pending = [...got.left, ...got.unread];
  return answer(got.left.length > 0, got.unread.length);
}
