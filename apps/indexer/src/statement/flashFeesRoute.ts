/**
 * #4547 — `GET /statements/{address}/flash-fees?chainId=`
 *
 * What single-transaction lending has paid the wallet, per lending asset: to
 * date and over the 30 days before the time the index has read the chain to.
 * The figures are the wallet's own `FlashLoanSource` rows (the statement's
 * "Flash loan fee received" lines), summed by the shared rule in
 * `@vaipakam/lib/flashFeesAnswer`, whose parser the app reads the answer with.
 * An app read for the connected wallet, beside its Auto-lend balances; not
 * part of the public feed catalogue.
 *
 * Past facts only. The answer states the time the index has read to (`asOf`)
 * and leaves out anything after it; with no such time it states no 30-day
 * figure. While the index is still recording which wallets older events name
 * it answers `index-incomplete` and states nothing, because older fees would
 * be missing. A history holding more fee events than one read takes is
 * refused (`history-too-busy`), and so is one with an event the rule cannot
 * read (`history-unreadable`): a short sum is never stated as the whole.
 */
import { redactedError } from '@vaipakam/lib/errorDescription';
import {
  FLASH_FEES_NOTICE,
  FLASH_FEES_WINDOW_DAYS,
  flashFeesJson,
  sumFlashFees,
  type FlashFeeEvent,
} from '@vaipakam/lib/flashFeesAnswer';
import { slotRefusalStatus, takeCallerSlot } from '@vaipakam/lib/rateLimit';
import { INGESTED_BEFORE_TIME_KIND } from '../rewardLoopLedger';
import type { Env } from '../env';
import { chainNotServed, parseChainId } from '../servedChain';

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
/** The most fee events one read takes. */
export const MAX_FLASH_FEE_EVENTS = 20_000;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'private, no-store',
    },
  });
}

export type FlashFeesParams = { chainId: number; address: string };

/** The request's parameters, or the refusal by name. */
export function parseFlashFeesParams(url: URL, addressRaw: string): FlashFeesParams | { error: string } {
  if (!ADDRESS_RE.test(addressRaw)) return { error: 'bad-address' };
  const chainId = parseChainId(url.searchParams.get('chainId'));
  if (chainId === null) return { error: 'chain-required' };
  return { chainId, address: addressRaw.toLowerCase() };
}

export type FlashFeeRow = { args_json: string | null; block_at: number };

/** A stored `FlashLoanSource` row as the sum rule reads it. A row naming
 *  another lender (the participant record lists every party) is left out;
 *  an unreadable row becomes an unreadable event, so the sum refuses it. */
export function flashFeeEventOf(row: FlashFeeRow, wallet: string): FlashFeeEvent | null {
  let args: Record<string, unknown>;
  try {
    args = row.args_json ? (JSON.parse(row.args_json) as Record<string, unknown>) : {};
  } catch {
    return { asset: '', lenderPart: '', blockAt: row.block_at };
  }
  if (typeof args.lender === 'string' && args.lender.toLowerCase() !== wallet) return null;
  if (typeof args.lender !== 'string') return { asset: '', lenderPart: '', blockAt: row.block_at };
  const part = args.lenderPart;
  const lenderPart = typeof part === 'string' ? part : typeof part === 'number' && Number.isSafeInteger(part) ? String(part) : '';
  return { asset: typeof args.asset === 'string' ? args.asset : '', lenderPart, blockAt: row.block_at };
}

/** The answer from the rows read, or the refusal by name. Pure. */
export function flashFeesFromRows(
  p: FlashFeesParams,
  rows: readonly FlashFeeRow[],
  readTo: number | null,
): { body: Record<string, unknown>; status: number } {
  if (rows.length > MAX_FLASH_FEE_EVENTS) return { body: { error: 'history-too-busy' }, status: 400 };
  const events = rows.map((r) => flashFeeEventOf(r, p.address)).filter((e): e is FlashFeeEvent => e !== null);
  const asOf = readTo !== null && Number.isSafeInteger(readTo) && readTo > 0 ? readTo : null;
  const { assets, unreadable } = sumFlashFees(events, asOf);
  if (unreadable > 0) return { body: { error: 'history-unreadable' }, status: 500 };
  return {
    body: flashFeesJson({
      chainId: p.chainId,
      address: p.address,
      asOf,
      windowDays: FLASH_FEES_WINDOW_DAYS,
      notice: FLASH_FEES_NOTICE,
      assets,
    }),
    status: 200,
  };
}

/** `GET /statements/{address}/flash-fees` */
export async function handleFlashFees(req: Request, env: Env, addressRaw: string): Promise<Response> {
  // The same caller budget as the statement and the lender share.
  const refusal = slotRefusalStatus(await takeCallerSlot(req, env.STATEMENT_RATELIMIT));
  if (refusal) return json({ error: refusal.error }, refusal.status);
  const p = parseFlashFeesParams(new URL(req.url), addressRaw);
  if ('error' in p) return json({ error: p.error }, 400);
  const notServed = chainNotServed(env, p.chainId);
  if (notServed) return notServed;
  const db = env.DB;
  try {
    const [cursorRes, partStateRes, feeRes] = await db.batch([
      db.prepare(`SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?`).bind(p.chainId, INGESTED_BEFORE_TIME_KIND),
      db.prepare(`SELECT done FROM activity_participants_state WHERE chain_id = ?`).bind(p.chainId),
      db.prepare(
        `SELECT e.args_json, e.block_at
           FROM activity_participants ap
          CROSS JOIN activity_events e
             ON e.chain_id = ap.chain_id AND e.block_number = ap.block_number AND e.log_index = ap.log_index
          WHERE ap.chain_id = ? AND ap.wallet = ? AND e.kind = 'FlashLoanSource'
          LIMIT ?`,
      ).bind(p.chainId, p.address, MAX_FLASH_FEE_EVENTS + 1),
    ]);
    const partDone = (partStateRes!.results as Array<{ done: number }>)[0]?.done === 1;
    if (!partDone) return json({ error: 'index-incomplete' }, 503);
    const readToRaw = (cursorRes!.results as Array<{ last_block: number }>)[0]?.last_block;
    const out = flashFeesFromRows(p, feeRes!.results as FlashFeeRow[], typeof readToRaw === 'number' ? readToRaw : null);
    if (out.status === 500) console.error('[flashFees] an unreadable fee row', p.chainId);
    return json(out.body, out.status);
  } catch (err) {
    console.error('[flashFees] read failed', redactedError(err));
    return json({ error: 'flash-fees-failed' }, 500);
  }
}
