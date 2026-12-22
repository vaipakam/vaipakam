/**
 * #4103 — reading the activity statement from the indexer.
 *
 * A statement read is heavier than the feed reads `data/indexer.ts` serves
 * with its 4-second budget (a year of events, priced and totalled), so it has
 * its own longer timeout. It keeps the same contract otherwise: any failure
 * reads as unavailable and the page says so; a refusal the indexer names is
 * passed on by name so the page can word it.
 */
import { indexerOrigin } from '../lib/endpoints';
import {
  isStatementRefusal,
  joinPages,
  readStatementPage,
  statementPath,
  type StatementPage,
  type StatementQuery,
  type StatementRefusal,
} from '../lib/statement';
import { offChainFetch } from '../lib/offChainNetwork';

const TIMEOUT_MS = 20_000;
/** A whole statement is at most this many pages (500 events each). */
export const MAX_PAGES = 40;

export type StatementResult =
  | { ok: true; page: StatementPage }
  | { ok: false; refusal: StatementRefusal }
  | { ok: false; refusal: null };

/** The CSV's address (the indexer streams it as a download), or null when no indexer is configured. */
export function statementCsvUrl(q: StatementQuery): string | null {
  const root = indexerOrigin(import.meta.env);
  return root === null ? null : root + statementPath(q, { format: 'csv' });
}

export async function fetchStatementPage(q: StatementQuery, after?: string): Promise<StatementResult> {
  const root = indexerOrigin(import.meta.env);
  if (root === null) return { ok: false, refusal: null };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await offChainFetch(root + statementPath(q, { after }), {
      headers: { Accept: 'application/json' },
      signal: ac.signal,
    });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const name = (body as { error?: unknown } | null)?.error;
      return { ok: false, refusal: res.status === 400 && isStatementRefusal(name) ? name : null };
    }
    const page = readStatementPage(body);
    return page ? { ok: true, page } : { ok: false, refusal: null };
  } catch {
    return { ok: false, refusal: null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Every page of the statement, joined, for the JSON download. `complete` is
 * false when the page cap stopped the walk; the file then says so.
 */
export async function fetchWholeStatement(
  q: StatementQuery,
): Promise<{ ok: true; statement: StatementPage; complete: boolean } | { ok: false; refusal: StatementRefusal | null }> {
  const pages: StatementPage[] = [];
  let after: string | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    const r = await fetchStatementPage(q, after);
    if (!r.ok) return r;
    pages.push(r.page);
    if (r.page.nextAfter === null) return { ok: true, statement: joinPages(pages)!, complete: true };
    after = r.page.nextAfter;
  }
  return { ok: true, statement: joinPages(pages)!, complete: false };
}
