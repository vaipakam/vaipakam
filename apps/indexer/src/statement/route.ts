/**
 * #4103 — `GET /statements/{address}?chainId=&from=&to=&asset=&loan=&format=json|csv&after=`
 *
 * One wallet's activity statement on one network for one period
 * (LenderKitDesign §10): every money event that moved the wallet's holdings,
 * one row per event and side, with its value in the unit of account at the
 * event where the price guard gave one. An app read for the connected
 * wallet: it is not part of the public feed catalogue, and no route lists the
 * wallets that have a statement.
 *
 * WHAT IT READS. The events that name the wallet (the shared participant
 * rule, `walletActivity.ts`), and every event of every loan the wallet held a
 * side of or is named on (the position history, `loan_participants`), so a
 * settlement that names only the loan is found. Rows are then selected by the
 * mapping table (`rowTable.ts`) and built by `build.ts`.
 *
 * LIMITS. A period longer than one year is refused by name
 * (`period-over-one-year`), and so is a period holding more events than one
 * read takes (`period-too-busy`): ask for a shorter period. The JSON is paged
 * by event (`after`, `nextAfter`), with the totals of the whole period on
 * every page; the CSV is the whole period, streamed.
 *
 * WHAT IT SAYS IT DOES NOT KNOW. The response states the block the index has
 * read to, whether the participant index is complete, and from which block
 * unread events are recorded; each becomes a mark on the statement when the
 * period reaches past it. Rows carry their own marks.
 */
import { getDeployment } from '@vaipakam/contracts/deployments';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { slotRefusalStatus, takeCallerSlot } from '@vaipakam/lib/rateLimit';
import { CURSOR_KIND } from '../chainIndexer';
import type { Env } from '../env';
import { chainNotServed, parseChainId } from '../servedChain';
import {
  buildLoanView,
  buildStatement,
  type Acquisition,
  type LoanMark,
  type LoanOpening,
  type StatementEvent,
  type StatementInput,
  type StatementMark,
  type StoredPrice,
} from './build';
import { csvStream } from './csv';
import { LOAN_ARGS_BY_EVENT, SALE_RELEASE_CONTEXT_KINDS } from './rowTable';

/**
 * The kinds read over each loan's whole history for its seller claims: the
 * claim events, the obligation handovers that name a past borrower, and the
 * one shared list a release at a sale is told apart by (so the route never
 * keeps a narrower copy of it).
 */
const SELLER_HISTORY_KINDS_JSON = JSON.stringify([
  ...new Set([
    'SellerInterestClaimRecorded',
    'SellerInterestPaid',
    'SellerInterestClaimClosed',
    'LoanObligationTransferred',
    // With the handovers, every change of the loan record's borrower: the
    // wallet a rental's fees leave from (build.ts recordBorrowerAt).
    'CollateralConsolidated',
    // #4191 — a collateral swap changes the asset later rows name
    // (build.ts openingAt).
    'CollateralSwapped',
    ...SALE_RELEASE_CONTEXT_KINDS,
  ]),
]);

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
/** One year and a day, so a calendar year with a leap day fits. */
export const MAX_PERIOD_SEC = 366 * 86_400;
/** The most events one statement read takes. */
export const MAX_EVENTS = 20_000;
/** Events per JSON page. */
export const PAGE_EVENTS = 500;

export const MARK_INDEX_REACH = (block: number) =>
  `The index has read this network to block ${block}; events after it are not in this statement yet.`;
export const MARK_PARTICIPANTS_INCOMPLETE =
  'The index is still recording which wallets older events name; events that name this wallet but no loan it held may be missing.';
export const MARK_UNREAD_COVERAGE = (block: number) =>
  `Unread events are recorded from block ${block}; an unread event before it would not be marked here.`;

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'X-Statement-Marks',
      'Cache-Control': 'private, no-store',
      ...extra,
    },
  });
}

export function handleStatementPreflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
    },
  });
}

/** A period bound: `YYYY-MM-DD` (UTC midnight; as `to`, the end of that day) or unix seconds. */
export function parseBound(raw: string | null, end: boolean): number | null {
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const t = Date.parse(`${raw}T00:00:00Z`);
    if (!Number.isFinite(t)) return null;
    return t / 1000 + (end ? 86_400 : 0);
  }
  if (/^\d{1,12}$/.test(raw)) return Number(raw);
  return null;
}

type Params = {
  chainId: number;
  address: string;
  from: number;
  to: number;
  asset?: string;
  loanId?: number;
  format: 'json' | 'csv';
  after?: { block: number; logIndex: number };
};

/** The request's parameters, or the refusal by name. */
export function parseParams(url: URL, addressRaw: string): Params | { error: string } {
  if (!ADDRESS_RE.test(addressRaw)) return { error: 'bad-address' };
  const chainId = parseChainId(url.searchParams.get('chainId'));
  if (chainId === null) return { error: 'chain-required' };
  const from = parseBound(url.searchParams.get('from'), false);
  const to = parseBound(url.searchParams.get('to'), true);
  if (from === null || to === null) return { error: 'period-required' };
  if (to <= from) return { error: 'period-empty' };
  if (to - from > MAX_PERIOD_SEC) return { error: 'period-over-one-year' };
  const assetRaw = url.searchParams.get('asset');
  if (assetRaw !== null && !ADDRESS_RE.test(assetRaw)) return { error: 'bad-asset' };
  const loanRaw = url.searchParams.get('loan');
  if (loanRaw !== null && !/^\d{1,18}$/.test(loanRaw)) return { error: 'bad-loan' };
  const format = (url.searchParams.get('format') ?? 'json').toLowerCase();
  if (format !== 'json' && format !== 'csv') return { error: 'bad-format' };
  const afterRaw = url.searchParams.get('after');
  let after: Params['after'];
  if (afterRaw !== null) {
    const m = afterRaw.match(/^(\d{1,12}):(\d{1,9})$/);
    if (!m) return { error: 'bad-after' };
    after = { block: Number(m[1]), logIndex: Number(m[2]) };
  }
  return {
    chainId,
    address: addressRaw.toLowerCase(),
    from,
    to,
    asset: assetRaw?.toLowerCase(),
    loanId: loanRaw === null ? undefined : Number(loanRaw),
    format,
    after,
  };
}

type EventRow = {
  block_number: number;
  log_index: number;
  tx_hash: string;
  tx_index: number | null;
  kind: string;
  loan_id: number | null;
  args_json: string | null;
  block_at: number;
};

function toEvent(r: EventRow): StatementEvent | null {
  let args: Record<string, unknown> = {};
  try {
    args = r.args_json ? (JSON.parse(r.args_json) as Record<string, unknown>) : {};
  } catch {
    return null;
  }
  let loanId = r.loan_id;
  if (loanId === null && args.loanId !== undefined) {
    const n = Number(args.loanId);
    loanId = Number.isSafeInteger(n) ? n : null;
  }
  return {
    block: r.block_number,
    logIndex: r.log_index,
    txIndex: r.tx_index,
    txHash: r.tx_hash.toLowerCase(),
    blockAt: r.block_at,
    kind: r.kind,
    loanId,
    args,
  };
}

const str = (v: unknown): string | null => (typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v) ? v.toLowerCase() : null);
const int = (v: unknown): number | null => {
  const n = Number(v);
  return v !== undefined && v !== null && Number.isSafeInteger(n) ? n : null;
};

/** A loan's opening, from its stored `LoanInitiatedDetails`. */
export function openingOf(args: Record<string, unknown>, at: number): LoanOpening {
  const d = (args.details ?? {}) as Record<string, unknown>;
  const zero = (a: string | null) => (a === '0x0000000000000000000000000000000000000000' ? null : a);
  return {
    principalAsset: zero(str(d.principalAsset)),
    collateralAsset: zero(str(d.collateralAsset)),
    prepayAsset: zero(str(d.prepayAsset)),
    collateralAmount: d.collateralAmount === undefined ? null : String(d.collateralAmount),
    collateralAssetType: int(d.collateralAssetType),
    collateralQuantity: d.collateralQuantity === undefined ? null : String(d.collateralQuantity),
    assetType: int(d.assetType),
    interestRateBps: int(d.interestRateBps),
    // stored-term: a loan's own term, not an offer's.
    durationDays: int(d.durationDays),
    dueTimestamp: int(d.dueTimestamp),
    openedAt: at,
    lender: str(args.lender),
    borrower: str(args.borrower),
  };
}

const EVENT_COLUMNS = `e.block_number, e.log_index, e.tx_hash, c.tx_index, e.kind, e.loan_id, e.args_json, e.block_at`;

/** `GET /statements/{address}` */
export async function handleStatement(req: Request, env: Env, addressRaw: string): Promise<Response> {
  // #4157 — the caller's budget is taken before any work, like every public read.
  const refusal = slotRefusalStatus(await takeCallerSlot(req, env.STATEMENT_RATELIMIT));
  if (refusal) return json({ error: refusal.error }, refusal.status);
  const url = new URL(req.url);
  const p = parseParams(url, addressRaw);
  if ('error' in p) return json({ error: p.error }, 400);
  const notServed = chainNotServed(env, p.chainId);
  if (notServed) return notServed;
  // The per-loan view needs the loan's events before the period too.
  const eventsFrom = p.loanId !== undefined ? 0 : p.from;
  // A loan filter narrows the wallet's own events BEFORE the busy-period
  // limit, so a wallet busy elsewhere still gets its one loan's statement.
  const namedLoanFilter =
    p.loanId !== undefined
      ? ` AND (e.loan_id = ? OR (e.loan_id IS NULL AND json_valid(e.args_json)
               AND CAST(json_extract(e.args_json, '$.loanId') AS INTEGER) = ?)
             OR (e.kind = 'InternalMatchExecuted' AND json_valid(e.args_json)
               AND (CAST(json_extract(e.args_json, '$.loanIdB') AS INTEGER) = ?
                 OR CAST(json_extract(e.args_json, '$.loanIdC') AS INTEGER) = ?)))`
      : '';
  // An internal match is filed under its first loan, so a match that names
  // the filtered loan second or third is found by those fields.
  const namedLoanBinds = p.loanId !== undefined ? [p.loanId, p.loanId, p.loanId, p.loanId] : [];
  try {
    const [cursorRes, loansRes, namedRes, partStateRes, coverageRes, newestRes, payoutOfRes] = await env.DB.batch([
      env.DB.prepare(`SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?`).bind(p.chainId, CURSOR_KIND),
      env.DB.prepare(
        `SELECT DISTINCT loan_id FROM loan_participants INDEXED BY idx_loan_participants_wallet WHERE chain_id = ? AND wallet = ?`,
      ).bind(p.chainId, p.address),
      env.DB.prepare(
        `SELECT ${EVENT_COLUMNS}
           FROM activity_participants p
          CROSS JOIN activity_events e
             ON e.chain_id = p.chain_id AND e.block_number = p.block_number AND e.log_index = p.log_index
           LEFT JOIN chain_event_log c
             ON c.chain_id = e.chain_id AND c.block_number = e.block_number AND c.log_index = e.log_index
          WHERE p.chain_id = ? AND p.wallet = ? AND e.block_at >= ? AND e.block_at < ?${namedLoanFilter}
          LIMIT ?`,
      ).bind(p.chainId, p.address, eventsFrom, p.to, ...namedLoanBinds, MAX_EVENTS + 1),
      env.DB.prepare(`SELECT done FROM activity_participants_state WHERE chain_id = ?`).bind(p.chainId),
      env.DB.prepare(
        `SELECT block_number AS first_block, block_at AS first_at FROM chain_event_log WHERE chain_id = ? ORDER BY block_number ASC LIMIT 1`,
      ).bind(p.chainId),
      env.DB.prepare(
        `SELECT block_at FROM chain_event_log WHERE chain_id = ? ORDER BY block_number DESC LIMIT 1`,
      ).bind(p.chainId),
      // The integrators this wallet was ever registered as the payout account
      // of: a registration is governance's act, so it is not filed under the
      // wallet, and their shares are filed under the integrator.
      env.DB.prepare(
        `SELECT DISTINCT lower(json_extract(args_json, '$.integrator')) AS integrator
           FROM activity_events INDEXED BY idx_activity_chain_kind
          WHERE chain_id = ? AND kind = 'IntegratorSet' AND json_valid(args_json)
            AND lower(json_extract(args_json, '$.payout')) = ? AND block_at < ?`,
      ).bind(p.chainId, p.address, p.to),
    ]);
    const named = (namedRes!.results as EventRow[]).map(toEvent).filter((e): e is StatementEvent => e !== null);
    if (named.length > MAX_EVENTS) return json({ error: 'period-too-busy' }, 400);
    const loanIds = new Set<number>((loansRes!.results as Array<{ loan_id: number }>).map((r) => r.loan_id));
    for (const e of named) {
      if (e.loanId !== null) loanIds.add(e.loanId);
      // An event that settles several loans (an internal match) names the
      // others in its own fields; a matcher holds none of them, so their
      // openings are read from these.
      for (const f of LOAN_ARGS_BY_EVENT.get(e.kind) ?? []) {
        const id = int(e.args[f]);
        if (id !== null && id > 0) loanIds.add(id);
      }
    }
    if (p.loanId !== undefined) {
      for (const id of [...loanIds]) if (id !== p.loanId) loanIds.delete(id);
    }
    const loansJson = JSON.stringify([...loanIds]);
    const [scopedRes, payloadRes, openingRes, acqRes, matchRes] = await env.DB.batch([
      env.DB.prepare(
        `SELECT ${EVENT_COLUMNS}
           FROM activity_events e INDEXED BY idx_activity_chain_loan
           LEFT JOIN chain_event_log c
             ON c.chain_id = e.chain_id AND c.block_number = e.block_number AND c.log_index = e.log_index
          WHERE e.chain_id = ? AND e.loan_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))
            AND e.block_at >= ? AND e.block_at < ?
          LIMIT ?`,
      ).bind(p.chainId, loansJson, eventsFrom, p.to, MAX_EVENTS + 1),
      env.DB.prepare(
        `SELECT ${EVENT_COLUMNS}
           FROM activity_events e INDEXED BY idx_activity_payload_loan
           LEFT JOIN chain_event_log c
             ON c.chain_id = e.chain_id AND c.block_number = e.block_number AND c.log_index = e.log_index
          WHERE e.chain_id = ? AND e.loan_id IS NULL AND json_valid(e.args_json)
            AND CAST(json_extract(e.args_json, '$.loanId') AS INTEGER) IN (SELECT CAST(value AS INTEGER) FROM json_each(?))
            AND e.block_at >= ? AND e.block_at < ?
          LIMIT ?`,
      ).bind(p.chainId, loansJson, eventsFrom, p.to, MAX_EVENTS + 1),
      env.DB.prepare(
        `SELECT args_json, block_at
           FROM activity_events INDEXED BY idx_activity_payload_loan
          WHERE chain_id = ? AND loan_id IS NULL AND json_valid(args_json)
            AND CAST(json_extract(args_json, '$.loanId') AS INTEGER) IN (SELECT CAST(value AS INTEGER) FROM json_each(?))
            AND kind = 'LoanInitiatedDetails'`,
      ).bind(p.chainId, loansJson),
      env.DB.prepare(
        `SELECT loan_id, wallet, role, from_at, last_event_block, last_event_log_index
           FROM loan_participants
          WHERE chain_id = ? AND loan_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))`,
      ).bind(p.chainId, loansJson),
      // An internal match is filed under its first loan; one that names a
      // wallet's loan second or third is found by those fields.
      env.DB.prepare(
        `SELECT ${EVENT_COLUMNS}
           FROM activity_events e INDEXED BY idx_activity_chain_kind
           LEFT JOIN chain_event_log c
             ON c.chain_id = e.chain_id AND c.block_number = e.block_number AND c.log_index = e.log_index
          WHERE e.chain_id = ? AND e.kind = 'InternalMatchExecuted' AND json_valid(e.args_json)
            AND (CAST(json_extract(e.args_json, '$.loanIdB') AS INTEGER) IN (SELECT CAST(value AS INTEGER) FROM json_each(?))
              OR CAST(json_extract(e.args_json, '$.loanIdC') AS INTEGER) IN (SELECT CAST(value AS INTEGER) FROM json_each(?)))
            AND e.block_at >= ? AND e.block_at < ?
          LIMIT ?`,
      ).bind(p.chainId, loansJson, loansJson, eventsFrom, p.to, MAX_EVENTS + 1),
    ]);
    const periodRows = [
      ...(scopedRes!.results as EventRow[]),
      ...(payloadRes!.results as EventRow[]),
      ...(matchRes!.results as EventRow[]),
    ];
    if (periodRows.length > MAX_EVENTS) return json({ error: 'period-too-busy' }, 400);
    const periodEvents = [...named, ...periodRows.map(toEvent).filter((x): x is StatementEvent => x !== null)];

    // Context from before the period, read only for what the period's events
    // need, so a long history never makes a quiet period too busy:
    //  - the seller claims (opened, paid, closed), obligation handovers and
    //    consolidations of the loans with an event in the period, so a
    //    receipt can say whether a claim opened earlier was still open after
    //    it, a sale knows the collateral was replaced before it, and a rental
    //    fee is placed with the loan record's borrower at the time;
    //  - every registration of the integrators the period's events name, so a
    //    share is placed with the payout account registered when it was paid.
    const historyLoans = new Set<number>();
    const integrators = new Set<string>(
      (payoutOfRes!.results as Array<{ integrator: string | null }>).flatMap((r) => (r.integrator ? [r.integrator] : [])),
    );
    for (const e of periodEvents) {
      if (e.blockAt < p.from) continue;
      if (e.loanId !== null && loanIds.has(e.loanId)) historyLoans.add(e.loanId);
      for (const f of LOAN_ARGS_BY_EVENT.get(e.kind) ?? []) {
        const id = int(e.args[f]);
        if (id !== null && loanIds.has(id)) historyLoans.add(id);
      }
      if ((e.kind === 'IntegratorShareSettled' || e.kind === 'IntegratorSet') && typeof e.args.integrator === 'string') {
        integrators.add(e.args.integrator.toLowerCase());
      }
    }
    // The same-transaction companions outside any loan of every period
    // event: an event outside any loan can be stated only beside them (a
    // payment redirected into a protected account's vault is stated with the
    // vault outflow that sent it), and a loan's settlement states a part of
    // its figures through one (a treasury share parked at a collateral sale).
    // Read for the transactions of the loan events too, so a loan filter,
    // which leaves the wallet's loan-free events out, never changes a figure.
    const companionBlocksJson = JSON.stringify([...new Set(periodEvents.map((e) => e.block))]);
    const companionTxsJson = JSON.stringify([...new Set(periodEvents.map((e) => e.txHash))]);
    const [sellerRes, integratorRes, integratorShareRes, companionRes, replacedRes, loanMarkRes] = await env.DB.batch([
      env.DB.prepare(
        `SELECT ${EVENT_COLUMNS}
           FROM activity_events e INDEXED BY idx_activity_chain_loan
           LEFT JOIN chain_event_log c
             ON c.chain_id = e.chain_id AND c.block_number = e.block_number AND c.log_index = e.log_index
          WHERE e.chain_id = ? AND e.loan_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))
            AND e.kind IN (SELECT value FROM json_each(?))
            AND e.block_at < ?
          LIMIT ?`,
      ).bind(p.chainId, JSON.stringify([...historyLoans]), SELLER_HISTORY_KINDS_JSON, eventsFrom, MAX_EVENTS + 1),
      env.DB.prepare(
        `SELECT ${EVENT_COLUMNS}
           FROM activity_events e INDEXED BY idx_activity_chain_kind
           LEFT JOIN chain_event_log c
             ON c.chain_id = e.chain_id AND c.block_number = e.block_number AND c.log_index = e.log_index
          WHERE e.chain_id = ? AND e.kind = 'IntegratorSet' AND json_valid(e.args_json)
            AND lower(json_extract(e.args_json, '$.integrator')) IN (SELECT value FROM json_each(?))
            AND e.block_at < ?
          LIMIT ?`,
      ).bind(p.chainId, JSON.stringify([...integrators]), p.to, MAX_EVENTS + 1),
      // The shares paid in the period to the integrators whose payout account
      // this wallet was: filed under the integrator, not under the payee.
      env.DB.prepare(
        `SELECT ${EVENT_COLUMNS}
           FROM activity_events e INDEXED BY idx_activity_chain_kind
           LEFT JOIN chain_event_log c
             ON c.chain_id = e.chain_id AND c.block_number = e.block_number AND c.log_index = e.log_index
          WHERE e.chain_id = ? AND e.kind = 'IntegratorShareSettled' AND json_valid(e.args_json)
            AND lower(json_extract(e.args_json, '$.integrator')) IN (SELECT value FROM json_each(?))
            AND e.block_at >= ? AND e.block_at < ?
          LIMIT ?`,
      ).bind(p.chainId, JSON.stringify([...integrators]), eventsFrom, p.to, MAX_EVENTS + 1),
      env.DB.prepare(
        `SELECT ${EVENT_COLUMNS}
           FROM activity_events e
           LEFT JOIN chain_event_log c
             ON c.chain_id = e.chain_id AND c.block_number = e.block_number AND c.log_index = e.log_index
          WHERE e.chain_id = ? AND e.block_number IN (SELECT CAST(value AS INTEGER) FROM json_each(?))
            AND e.tx_hash IN (SELECT value FROM json_each(?)) AND e.loan_id IS NULL
          LIMIT ?`,
      ).bind(p.chainId, companionBlocksJson, companionTxsJson, MAX_EVENTS + 1),
      // Whether the wallet is a protected account a replacement retired, from
      // any time before the period's end: a row placed by holding alone may
      // then be its replacement wallet's, which the index cannot name.
      env.DB.prepare(
        `SELECT ${EVENT_COLUMNS}
           FROM activity_events e INDEXED BY idx_activity_chain_kind
           LEFT JOIN chain_event_log c
             ON c.chain_id = e.chain_id AND c.block_number = e.block_number AND c.log_index = e.log_index
          WHERE e.chain_id = ? AND e.kind = 'ProtectionApplied' AND json_valid(e.args_json)
            AND lower(json_extract(e.args_json, '$.account')) = ? AND e.block_at < ?
          LIMIT ?`,
      ).bind(p.chainId, p.address, p.to, MAX_EVENTS + 1),
      // Where every loan-keyed event of those transactions sits, whatever
      // the loan: only to tell one settlement from another in a transaction
      // that settles several (a share parked by another loan's repayment is
      // never added to this wallet's sale). Never stated as a row.
      env.DB.prepare(
        `SELECT e.block_number, e.log_index, e.tx_hash, e.loan_id
           FROM activity_events e
          WHERE e.chain_id = ? AND e.block_number IN (SELECT CAST(value AS INTEGER) FROM json_each(?))
            AND e.tx_hash IN (SELECT value FROM json_each(?)) AND e.loan_id IS NOT NULL
          LIMIT ?`,
      ).bind(p.chainId, companionBlocksJson, companionTxsJson, MAX_EVENTS + 1),
    ]);
    const loanMarkRows = loanMarkRes!.results as Array<{ block_number: number; log_index: number; tx_hash: string; loan_id: number }>;
    if (loanMarkRows.length > MAX_EVENTS) return json({ error: 'period-too-busy' }, 400);
    const loanMarks: LoanMark[] = loanMarkRows.map((r) => ({
      txHash: r.tx_hash.toLowerCase(),
      block: r.block_number,
      logIndex: r.log_index,
      loanId: r.loan_id,
    }));
    const historyRows = [
      ...(sellerRes!.results as EventRow[]),
      ...(integratorRes!.results as EventRow[]),
      ...(integratorShareRes!.results as EventRow[]),
    ];
    if (historyRows.length > MAX_EVENTS) return json({ error: 'period-too-busy' }, 400);
    if ((companionRes!.results as EventRow[]).length > MAX_EVENTS) return json({ error: 'period-too-busy' }, 400);
    historyRows.push(...(companionRes!.results as EventRow[]));
    if ((replacedRes!.results as EventRow[]).length > MAX_EVENTS) return json({ error: 'period-too-busy' }, 400);
    historyRows.push(...(replacedRes!.results as EventRow[]));
    const byKey = new Map<string, StatementEvent>();
    for (const e of [...periodEvents, ...historyRows.map(toEvent).filter((x): x is StatementEvent => x !== null)]) {
      byKey.set(`${e.block}|${e.logIndex}`, e);
    }
    const events = [...byKey.values()].sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);

    const openings = new Map<number, LoanOpening>();
    for (const r of openingRes!.results as Array<{ args_json: string; block_at: number }>) {
      try {
        const args = JSON.parse(r.args_json) as Record<string, unknown>;
        const id = int(args.loanId);
        if (id !== null) openings.set(id, openingOf(args, r.block_at));
      } catch {
        // An opening that does not parse names nothing; its rows say the asset is unknown.
      }
    }
    const acquisitions: Acquisition[] = (
      acqRes!.results as Array<{
        loan_id: number;
        wallet: string;
        role: 'lender' | 'borrower';
        from_at: number;
        last_event_block: number | null;
        last_event_log_index: number | null;
      }>
    ).map((r) => ({
      loanId: r.loan_id,
      wallet: r.wallet.toLowerCase(),
      role: r.role,
      fromAt: r.from_at,
      block: r.last_event_block,
      logIndex: r.last_event_log_index,
    }));

    const blocks = JSON.stringify([...new Set(events.map((e) => e.block))]);
    const txs = JSON.stringify([...new Set(events.map((e) => e.txHash))]);
    const [priceRes, undecodedRes] = await env.DB.batch([
      env.DB.prepare(
        `SELECT block_number, asset, status, price, price_decimals, asset_decimals, unit, reason
           FROM statement_prices
          WHERE chain_id = ? AND block_number IN (SELECT CAST(value AS INTEGER) FROM json_each(?))`,
      ).bind(p.chainId, blocks),
      env.DB.prepare(
        `SELECT DISTINCT tx_hash FROM chain_event_log INDEXED BY idx_chain_event_log_tx
          WHERE chain_id = ? AND tx_hash IN (SELECT value FROM json_each(?)) AND event_name IS NULL`,
      ).bind(p.chainId, txs),
    ]);
    const prices = new Map<string, StoredPrice>();
    for (const r of priceRes!.results as Array<{
      block_number: number;
      asset: string;
      status: StoredPrice['status'];
      price: string | null;
      price_decimals: number | null;
      asset_decimals: number | null;
      unit: string | null;
      reason: string | null;
    }>) {
      prices.set(`${r.block_number}|${r.asset}`, {
        status: r.status,
        price: r.price,
        priceDecimals: r.price_decimals,
        assetDecimals: r.asset_decimals,
        unit: r.unit,
        reason: r.reason,
      });
    }
    const undecodedTx = new Set((undecodedRes!.results as Array<{ tx_hash: string }>).map((r) => r.tx_hash.toLowerCase()));

    // The statement's own reach.
    const readThrough = (cursorRes!.results[0] as { last_block?: number } | undefined)?.last_block ?? null;
    const participantsDone = (partStateRes!.results[0] as { done?: number } | undefined)?.done === 1;
    const coverageRow = coverageRes!.results[0] as { first_block?: number | null; first_at?: number | null } | undefined;
    const coverage = coverageRow?.first_block ?? null;
    const coverageAt = coverageRow?.first_at ?? null;
    const coverageMarks: StatementMark[] = [];
    // The newest block the index recorded bounds what it can state: a period
    // ending after it is stated only up to it.
    const newestAt = (newestRes!.results[0] as { block_at?: number } | undefined)?.block_at ?? null;
    if (readThrough === null || newestAt === null || p.to > newestAt) {
      coverageMarks.push({ code: 'index-reach', block: readThrough, text: MARK_INDEX_REACH(readThrough ?? 0) });
    }
    if (!participantsDone) coverageMarks.push({ code: 'participants-incomplete', block: null, text: MARK_PARTICIPANTS_INCOMPLETE });
    // Measured against the period asked for (from its start, or from the
    // loan's opening for a loan view, else from the beginning), not against
    // the wallet's first event:
    // an event in a range the full log never read is absent, not early.
    const openedAt = p.loanId !== undefined ? openings.get(p.loanId)?.openedAt ?? null : null;
    const readFrom = p.loanId !== undefined ? (openedAt !== null ? Math.min(p.from, openedAt) : 0) : p.from;
    if (coverage === null || coverageAt === null || readFrom < coverageAt) {
      const block = coverage ?? readThrough ?? 0;
      coverageMarks.push({ code: 'unread-coverage', block, text: MARK_UNREAD_COVERAGE(block) });
    }
    const input: StatementInput = {
      wallet: p.address,
      chainId: p.chainId,
      from: p.from,
      to: p.to,
      asset: p.asset,
      loanId: p.loanId,
      events,
      acquisitions,
      openings,
      prices,
      undecodedTx,
      loanMarks,
      coverageMarks,
    };
    const statement = buildStatement(input, getDeployment(p.chainId)?.vpfiToken);
    const { marks } = statement;
    const marksHeader = { 'X-Statement-Marks': String(marks.length) };

    if (p.format === 'csv') {
      const name = `activity-statement-${p.chainId}-${p.address.slice(2, 10)}-${new Date(p.from * 1000).toISOString().slice(0, 10)}.csv`;
      return new Response(csvStream(statement), {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${name}"`,
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Expose-Headers': 'X-Statement-Marks, Content-Disposition',
          'Cache-Control': 'private, no-store',
          ...marksHeader,
        },
      });
    }

    // JSON: one page of rows by event, the whole period's totals on every page.
    const after = p.after;
    const pageRows: typeof statement.rows = [];
    const pageEvents = new Set<string>();
    let nextAfter: string | null = null;
    for (const r of statement.rows) {
      if (after && (r.block < after.block || (r.block === after.block && r.logIndex <= after.logIndex))) continue;
      const k = `${r.block}:${r.logIndex}`;
      if (!pageEvents.has(k) && pageEvents.size >= PAGE_EVENTS) {
        const last = pageRows[pageRows.length - 1]!;
        nextAfter = `${last.block}:${last.logIndex}`;
        break;
      }
      pageEvents.add(k);
      pageRows.push(r);
    }
    return json(
      {
        address: p.address,
        chainId: p.chainId,
        from: p.from,
        to: p.to,
        asset: p.asset ?? null,
        loan: p.loanId ?? null,
        readThroughBlock: readThrough,
        rows: pageRows,
        nextAfter,
        totals: statement.totals,
        marks,
        loanView: p.loanId !== undefined ? buildLoanView(input, p.loanId) : null,
      },
      200,
      marksHeader,
    );
  } catch (err) {
    console.error('[statement] read failed', redactedError(err));
    return json({ error: 'read-failed' }, 503);
  }
}
