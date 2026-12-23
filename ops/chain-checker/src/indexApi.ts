/**
 * The index side of the check (#4430): the indexer's PUBLIC routes only, the
 * same answers the app and anyone else read. No database binding, no internal
 * route, nothing imported from apps/indexer: the checker sees what a user sees.
 */
import { StatedFailure } from '@vaipakam/lib/nodeRpc';
import type { IndexActivityRow, IndexApi, IndexChainHealth, IndexLendBook, IndexLoan } from './types';

/** Page size the indexer allows for its list routes. */
const PAGE = 200;
/** The most pages one list read follows before it stops (a loop guard). */
const MAX_PAGES = 100;

export class IndexReadFailure extends StatedFailure {
  /** `answered`: the indexer gave an answer, and it can't be used. False when
   *  none came, so its other routes are not worth asking. */
  constructor(
    message: string,
    readonly answered = true,
  ) {
    super(message);
    this.name = 'IndexReadFailure';
  }
}

export function indexApi(origin: string, opts: { fetch?: typeof fetch; timeoutMs?: number } = {}): IndexApi {
  const f = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 20_000;

  async function get(path: string, params: Record<string, string | number>): Promise<{ status: number; body: unknown }> {
    const url = new URL(path, origin);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    // An answer is one that arrived whole: a body that stalls or breaks off
    // is no answer, the same as a connection that never opened.
    let res: Response;
    let text = '';
    try {
      res = await f(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) text = await res.text();
    } catch {
      throw new IndexReadFailure(`${path}: the indexer did not answer`, false);
    }
    if (res.status === 404) return { status: 404, body: null };
    if (!res.ok) throw new IndexReadFailure(`${path}: HTTP ${res.status}`);
    try {
      return { status: res.status, body: JSON.parse(text) };
    } catch {
      throw new IndexReadFailure(`${path}: not JSON`);
    }
  }

  async function pages<T>(path: string, chainId: number, field: string): Promise<T[]> {
    const out: T[] = [];
    let before: string | number | null = null;
    for (let i = 0; i < MAX_PAGES; i++) {
      const params: Record<string, string | number> = { chainId, limit: PAGE };
      if (before !== null) params.before = before;
      const { status, body } = await get(path, params);
      if (status === 404) throw new IndexReadFailure(`${path}: not served`);
      const b = body as Record<string, unknown>;
      const rows = b[field];
      if (!Array.isArray(rows)) throw new IndexReadFailure(`${path}: no ${field} list`);
      out.push(...(rows as T[]));
      const next = b.nextBefore;
      if (next === null || next === undefined) return out;
      before = next as string | number;
    }
    throw new IndexReadFailure(`${path}: more than ${MAX_PAGES} pages`);
  }

  return {
    async health() {
      const { body } = await get('/health/ingest', {});
      const chains = (body as { chains?: unknown }).chains;
      if (!Array.isArray(chains)) throw new IndexReadFailure('/health/ingest: no chains list');
      return chains.map(
        (c: Record<string, unknown>): IndexChainHealth => ({
          chainId: Number(c.chainId),
          lastBlock: typeof c.lastBlock === 'number' ? c.lastBlock : null,
          // A negative age is a clock that disagrees, which is no age at all.
          ageSeconds: typeof c.ageSeconds === 'number' && c.ageSeconds >= 0 ? c.ageSeconds : null,
        }),
      );
    },
    activeLoans: (chainId) => pages<IndexLoan>('/loans/active', chainId, 'loans'),
    async loan(chainId, loanId) {
      const { status, body } = await get(`/loans/${loanId}`, { chainId });
      if (status === 404) return null;
      // The route answers the loan row itself, at the top level.
      return body as IndexLoan;
    },
    async activeOfferIds(chainId) {
      const rows = await pages<{ offerId: number }>('/offers/active', chainId, 'offers');
      return rows.map((r) => Number(r.offerId));
    },
    async activity(chainId, max) {
      const out: IndexActivityRow[] = [];
      let before: string | null = null;
      while (out.length < max) {
        const params: Record<string, string | number> = { chainId, limit: PAGE };
        if (before) params.before = before;
        const { body } = await get('/activity', params);
        const b = body as { events?: IndexActivityRow[]; nextBefore?: string | null };
        if (!Array.isArray(b.events)) throw new IndexReadFailure('/activity: no events list');
        out.push(...b.events);
        if (!b.nextBefore) break;
        before = b.nextBefore;
      }
      return out.slice(0, max);
    },
    async activityAt(chainId, blockNumber, logIndex) {
      // The route pages strictly before a position, so the row at
      // (block, logIndex) is the first one before (block, logIndex + 1).
      const { body } = await get('/activity', { chainId, limit: 1, before: `${blockNumber}:${logIndex + 1}` });
      const b = body as { events?: IndexActivityRow[] };
      if (!Array.isArray(b.events)) throw new IndexReadFailure('/activity: no events list');
      const row = b.events[0];
      return row && row.blockNumber === blockNumber && row.logIndex === logIndex ? row : null;
    },
    async lendBook(chainId, lendingAsset, collateralAsset) {
      const { status, body } = await get('/market/lend-book', { chainId, lendingAsset, collateralAsset });
      if (status === 404) return 'not-served';
      return body as IndexLendBook;
    },
  };
}
