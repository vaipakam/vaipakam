/**
 * #4145 part 2b — `GET /statements/{address}/lender-share?chainId=&from=&to=`
 *
 * A lender's own share of money lent over a statement's period, per lending
 * asset: the inputs read here, the figure made by the pure
 * `buildLenderShare` (`lenderShare.ts`), the answer's shape checked by the
 * shared parser (`@vaipakam/lib/lenderOwnShareAnswer`). An app read for the
 * connected wallet, beside the statement; not part of the public feed
 * catalogue.
 *
 * WHAT IT READS, all before the period's end (a day's sample needs the whole
 * history before it, not only the period's events):
 *  - the loans whose lender side the wallet ever held (`loan_participants`),
 *    every acquisition of their lender side, their opening details, their
 *    principal events and the principal read pinned to each internal match
 *    (`loan_principal_at_match`);
 *  - the lender offers the wallet created or whose position token it received
 *    (their creation details, every event filed under them and every
 *    transfer of their token, the token id from `offer_position_token`, which
 *    outlives the pruned offer rows), its lending balance and Auto-lend slot events,
 *    and the network's Auto-lend switch;
 *  - every transfer of the held loans' lender tokens, which orders a lender
 *    side taken by more than one wallet in one second;
 *  - its signed lender offers (`signed_offers`) and their fill events;
 *  - how far the index has read the chain (the `ingested-before-time`
 *    cursor): a day past it is left out, never sampled.
 *
 * LIMITS. A period longer than one year is refused (`period-over-one-year`),
 * and so is a history holding more events than one read takes
 * (`history-too-busy`). While the index is still recording which wallets
 * older events name, it answers `index-incomplete` and states no figure: the
 * wallet's own offers and balance would be missing from it.
 */
import { redactedError } from '@vaipakam/lib/errorDescription';
import { slotRefusalStatus, takeCallerSlot } from '@vaipakam/lib/rateLimit';
import { INGESTED_BEFORE_TIME_KIND } from '../rewardLoopLedger';
import type { Env } from '../env';
import { chainNotServed, parseChainId } from '../servedChain';
import { buildLenderShare, type ShareAcquisition, type ShareEvent, type ShareSignedOffer } from './lenderShare';
import { MAX_PERIOD_SEC, parseBound } from './route';
import { PRINCIPAL_STEP_KINDS } from '../principalSteps';
import { signedOfferPublicSql } from '../signedOfferPublic';

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
/** The most events one read takes, per query. */
export const MAX_SHARE_EVENTS = 20_000;

/** The wallet's own events the figure reads: its offers, lending balance and slots. */
export const WALLET_KINDS = [
  'OfferCreatedDetails',
  'LendingBalanceSet',
  'LendingBalanceAdded',
  'LendingBalanceWithdrawn',
  'LenderIntentSet',
  'LenderIntentCancelled',
  'BasketSlotSet',
  'BasketSlotCancelled',
  // A position token sent or received: finds the offers the wallet received.
  'Transfer',
] as const;

/** A held loan's events the figure reads: its opening, status and principal. */
export const LOAN_KINDS = [
  'LoanInitiated',
  'LoanStatusChanged',
  'PartialRepaid',
  ...PRINCIPAL_STEP_KINDS,
  'InternalMatchExecuted',
] as const;

/** An offer's events the figure reads, filed under the offer (`offer_id`). */
export const OFFER_KINDS = [
  'OfferModified',
  'OfferAccepted',
  'OfferMatched',
  'OfferCanceled',
  'OfferClosed',
  'OfferConsumedBySale',
  'OffsetOfferCreated',
  'CollectionOfferCreated',
  'CollectionOfferFilled',
  'CollectionOfferReduced',
] as const;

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

export type LenderShareParams = { chainId: number; address: string; from: number; to: number };

/** The request's parameters, or the refusal by name. */
export function parseLenderShareParams(url: URL, addressRaw: string): LenderShareParams | { error: string } {
  if (!ADDRESS_RE.test(addressRaw)) return { error: 'bad-address' };
  const chainId = parseChainId(url.searchParams.get('chainId'));
  if (chainId === null) return { error: 'chain-required' };
  const from = parseBound(url.searchParams.get('from'), false);
  const to = parseBound(url.searchParams.get('to'), true);
  if (from === null || to === null) return { error: 'period-required' };
  if (to <= from) return { error: 'period-empty' };
  if (to - from > MAX_PERIOD_SEC) return { error: 'period-over-one-year' };
  return { chainId, address: addressRaw.toLowerCase(), from, to };
}

type EventRow = { block_number: number; log_index: number; kind: string; args_json: string | null; block_at: number };

function toEvent(r: EventRow): ShareEvent | null {
  try {
    const args = r.args_json ? (JSON.parse(r.args_json) as Record<string, unknown>) : {};
    return { block: r.block_number, logIndex: r.log_index, blockAt: r.block_at, kind: r.kind, args };
  } catch {
    return null;
  }
}

const EVENT_COLUMNS = 'e.block_number, e.log_index, e.kind, e.args_json, e.block_at';
const inList = (n: number) => `(SELECT CAST(value AS INTEGER) FROM json_each(?${n}))`;
const textList = (n: number) => `(SELECT value FROM json_each(?${n}))`;
const TOKEN_RE = /^[1-9][0-9]*$/;

type SignedRow = {
  order_hash: string;
  lending_asset: string;
  amount: string;
  amount_max: string;
  created_at: number;
  updated_at: number;
  status: string;
  expires_at: number;
  deadline: number;
  replay_pending_through: number | null;
  ended_block_at: number | null;
};

/** A signed offer as the figure reads it: its end at the chain time of the event that ended it. */
export function signedOfferOf(r: SignedRow): ShareSignedOffer {
  const ended = r.status === 'cancelled' || r.status === 'nonce_burned';
  const pending = r.replay_pending_through !== null;
  return {
    orderHash: r.order_hash.toLowerCase(),
    lendingAsset: r.lending_asset.toLowerCase(),
    amount: r.amount,
    amountMax: r.amount_max,
    createdAt: r.created_at,
    // While a rebuild is pending the row may not be current: its end is not known.
    endedAt: pending ? null : ended ? (r.ended_block_at ?? r.updated_at) : null,
    endKnown: !pending && (!ended || r.ended_block_at !== null),
    expiresAt: r.expires_at,
    deadline: r.deadline,
  };
}

/** `GET /statements/{address}/lender-share` */
export async function handleLenderShare(req: Request, env: Env, addressRaw: string): Promise<Response> {
  // #4157 — the same caller budget as the statement it is shown beside.
  const refusal = slotRefusalStatus(await takeCallerSlot(req, env.STATEMENT_RATELIMIT));
  if (refusal) return json({ error: refusal.error }, refusal.status);
  const url = new URL(req.url);
  const p = parseLenderShareParams(url, addressRaw);
  if ('error' in p) return json({ error: p.error }, 400);
  const notServed = chainNotServed(env, p.chainId);
  if (notServed) return notServed;
  const db = env.DB;
  try {
    const [cursorRes, partStateRes, loansRes, walletRes, switchRes, signedRes] = await db.batch([
      db.prepare(`SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?`).bind(p.chainId, INGESTED_BEFORE_TIME_KIND),
      db.prepare(`SELECT done FROM activity_participants_state WHERE chain_id = ?`).bind(p.chainId),
      db.prepare(
        `SELECT DISTINCT loan_id FROM loan_participants INDEXED BY idx_loan_participants_wallet
          WHERE chain_id = ? AND wallet = ? AND role = 'lender' AND from_at < ?`,
      ).bind(p.chainId, p.address, p.to),
      db.prepare(
        `SELECT ${EVENT_COLUMNS}
           FROM activity_participants ap
          CROSS JOIN activity_events e
             ON e.chain_id = ap.chain_id AND e.block_number = ap.block_number AND e.log_index = ap.log_index
          WHERE ap.chain_id = ? AND ap.wallet = ? AND e.block_at < ? AND e.kind IN (SELECT value FROM json_each(?))
          LIMIT ?`,
      ).bind(p.chainId, p.address, p.to, JSON.stringify(WALLET_KINDS), MAX_SHARE_EVENTS + 1),
      // The network's Auto-lend switch: one setting for every slot, so it names no wallet.
      db.prepare(
        `SELECT ${EVENT_COLUMNS} FROM activity_events e INDEXED BY idx_activity_chain_kind
          WHERE e.chain_id = ? AND e.kind = 'LenderIntentEnabledSet' AND e.block_at < ?
          LIMIT ?`,
      ).bind(p.chainId, p.to, MAX_SHARE_EVENTS + 1),
      // The signed book's lender offers of the wallet in an ERC-20, each with
      // the chain time of the event that last changed it (its end, when ended).
      // Codex #4884 r5 — only orders open to anyone: anyone may ask for any
      // address, so a held order (#4810) stays out until it opens.
      db.prepare(
        `SELECT s.order_hash, s.lending_asset, s.amount, s.amount_max, s.created_at, s.updated_at, s.status,
                s.expires_at, s.deadline, s.replay_pending_through, e.block_at AS ended_block_at
           FROM signed_offers s
           LEFT JOIN activity_events e
             ON e.chain_id = s.chain_id AND e.block_number = s.last_event_block AND e.log_index = s.last_event_log_index
          WHERE s.chain_id = ? AND s.signer = ? AND s.offer_type = 0 AND s.asset_type = 0 AND s.created_at < ?
            AND ${signedOfferPublicSql('s')}
          LIMIT ?`,
      ).bind(p.chainId, p.address, p.to, MAX_SHARE_EVENTS + 1),
    ]);
    const partDone = (partStateRes!.results as Array<{ done: number }>)[0]?.done === 1;
    if (!partDone) return json({ error: 'index-incomplete' }, 503);
    const walletRows = walletRes!.results as EventRow[];
    const switchRows = switchRes!.results as EventRow[];
    const signedRows = signedRes!.results as SignedRow[];
    if (walletRows.length > MAX_SHARE_EVENTS || switchRows.length > MAX_SHARE_EVENTS || signedRows.length > MAX_SHARE_EVENTS) {
      return json({ error: 'history-too-busy' }, 400);
    }
    const readToRaw = (cursorRes!.results as Array<{ last_block: number }>)[0]?.last_block;
    const readTo = typeof readToRaw === 'number' ? readToRaw : null;

    const loanIds = (loansRes!.results as Array<{ loan_id: number }>).map((r) => r.loan_id);
    const walletEvents = walletRows.map(toEvent).filter((e): e is ShareEvent => e !== null);
    // The wallet's lender offers, from their creation details.
    const createdIds = new Set<number>();
    // The position tokens the wallet received: an offer among them is one it held.
    const receivedTokens = new Set<string>();
    for (const e of walletEvents) {
      if (e.kind === 'Transfer') {
        const token = String(e.args.tokenId ?? '');
        if (typeof e.args.to === 'string' && e.args.to.toLowerCase() === p.address && TOKEN_RE.test(token)) receivedTokens.add(token);
        continue;
      }
      if (e.kind !== 'OfferCreatedDetails') continue;
      const f = e.args.fields as Record<string, unknown> | undefined;
      const id = Number(e.args.offerId);
      if (f && Number(f.offerType) === 0 && Number.isSafeInteger(id) && id > 0) createdIds.add(id);
    }
    const signed = signedRows.map(signedOfferOf);
    const loansJson = JSON.stringify(loanIds);
    const hashesJson = JSON.stringify(signed.map((s) => s.orderHash));

    // Each offer's position token (created or received), from the record kept
    // after an offer's row is pruned, and each held loan's lender token.
    const [offerTokRes, loanTokRes] = await db.batch([
      db.prepare(
        `SELECT offer_id, token_id AS position_token_id FROM offer_position_token
          WHERE chain_id = ?1 AND (offer_id IN ${inList(2)} OR token_id IN ${textList(3)})`,
      ).bind(p.chainId, JSON.stringify([...createdIds]), JSON.stringify([...receivedTokens])),
      db.prepare(`SELECT loan_id, lender_token_id FROM loans WHERE chain_id = ?1 AND loan_id IN ${inList(2)}`).bind(
        p.chainId,
        loansJson,
      ),
    ]);
    const offerTokens = new Map<number, string>();
    const offerIds = new Set<number>(createdIds);
    for (const r of offerTokRes!.results as Array<{ offer_id: number; position_token_id: string }>) {
      offerIds.add(r.offer_id);
      if (TOKEN_RE.test(r.position_token_id)) offerTokens.set(r.offer_id, r.position_token_id);
    }
    const loanLenderTokens = new Map<number, string>();
    for (const r of loanTokRes!.results as Array<{ loan_id: number; lender_token_id: string }>) {
      if (TOKEN_RE.test(r.lender_token_id)) loanLenderTokens.set(r.loan_id, r.lender_token_id);
    }
    const receivedIds = [...offerIds].filter((id) => !createdIds.has(id));
    const offersJson = JSON.stringify([...offerIds]);
    const tokensJson = JSON.stringify([...new Set([...offerTokens.values(), ...loanLenderTokens.values()])]);

    const [loanEvRes, matchEvRes, openingRes, acqRes, pinnedRes, offerEvRes, signedFillRes, receivedRes, transferRes] = await db.batch([
      db.prepare(
        `SELECT ${EVENT_COLUMNS} FROM activity_events e INDEXED BY idx_activity_chain_loan
          WHERE e.chain_id = ?1 AND e.loan_id IN ${inList(2)} AND e.kind IN (SELECT value FROM json_each(?3)) AND e.block_at < ?4
          LIMIT ?5`,
      ).bind(p.chainId, loansJson, JSON.stringify(LOAN_KINDS), p.to, MAX_SHARE_EVENTS + 1),
      // An internal match is filed under its first loan; one that names a
      // held loan second or third is found by those fields.
      db.prepare(
        `SELECT ${EVENT_COLUMNS} FROM activity_events e INDEXED BY idx_activity_chain_kind
          WHERE e.chain_id = ?1 AND e.kind = 'InternalMatchExecuted' AND json_valid(e.args_json) AND e.block_at < ?3
            AND (CAST(json_extract(e.args_json, '$.loanIdB') AS INTEGER) IN ${inList(2)}
              OR CAST(json_extract(e.args_json, '$.loanIdC') AS INTEGER) IN ${inList(2)})
          LIMIT ?4`,
      ).bind(p.chainId, loansJson, p.to, MAX_SHARE_EVENTS + 1),
      db.prepare(
        `SELECT args_json FROM activity_events INDEXED BY idx_activity_payload_loan
          WHERE chain_id = ?1 AND loan_id IS NULL AND json_valid(args_json)
            AND CAST(json_extract(args_json, '$.loanId') AS INTEGER) IN ${inList(2)}
            AND kind = 'LoanInitiatedDetails'`,
      ).bind(p.chainId, loansJson),
      db.prepare(
        `SELECT loan_id, wallet, from_at, last_event_block, last_event_log_index FROM loan_participants
          WHERE chain_id = ?1 AND role = 'lender' AND loan_id IN ${inList(2)}`,
      ).bind(p.chainId, loansJson),
      db.prepare(
        `SELECT loan_id, block_number, log_index, principal FROM loan_principal_at_match
          WHERE chain_id = ?1 AND loan_id IN ${inList(2)}`,
      ).bind(p.chainId, loansJson),
      db.prepare(
        `SELECT ${EVENT_COLUMNS} FROM activity_events e INDEXED BY idx_activity_chain_offer
          WHERE e.chain_id = ?1 AND e.offer_id IN ${inList(2)} AND e.kind IN (SELECT value FROM json_each(?3)) AND e.block_at < ?4
          LIMIT ?5`,
      ).bind(p.chainId, offersJson, JSON.stringify(OFFER_KINDS), p.to, MAX_SHARE_EVENTS + 1),
      db.prepare(
        `SELECT ${EVENT_COLUMNS} FROM activity_events e INDEXED BY idx_activity_chain_kind
          WHERE e.chain_id = ?1 AND e.kind IN ('SignedOfferFilled', 'SignedOfferMatched') AND json_valid(e.args_json)
            AND lower(json_extract(e.args_json, '$.orderHash')) IN (SELECT value FROM json_each(?2)) AND e.block_at < ?3
          LIMIT ?4`,
      ).bind(p.chainId, hashesJson, p.to, MAX_SHARE_EVENTS + 1),
      // The creation details of the offers the wallet received but did not create.
      db.prepare(
        `SELECT ${EVENT_COLUMNS} FROM activity_events e INDEXED BY idx_activity_chain_kind
          WHERE e.chain_id = ?1 AND e.kind = 'OfferCreatedDetails' AND json_valid(e.args_json)
            AND CAST(json_extract(e.args_json, '$.offerId') AS INTEGER) IN ${inList(2)} AND e.block_at < ?3
          LIMIT ?4`,
      ).bind(p.chainId, JSON.stringify(receivedIds), p.to, MAX_SHARE_EVENTS + 1),
      // Every transfer of those offers' tokens and of the held loans' lender tokens.
      db.prepare(
        `SELECT ${EVENT_COLUMNS} FROM activity_events e INDEXED BY idx_activity_chain_kind
          WHERE e.chain_id = ?1 AND e.kind = 'Transfer' AND json_valid(e.args_json)
            AND json_extract(e.args_json, '$.tokenId') IN ${textList(2)} AND e.block_at < ?3
          LIMIT ?4`,
      ).bind(p.chainId, tokensJson, p.to, MAX_SHARE_EVENTS + 1),
    ]);
    const lists = [loanEvRes, matchEvRes, offerEvRes, signedFillRes, receivedRes, transferRes].map((r) => r!.results as EventRow[]);
    if (lists.some((l) => l.length > MAX_SHARE_EVENTS)) return json({ error: 'history-too-busy' }, 400);

    // Each event once: an internal match can be read by both loan queries.
    const seen = new Set<string>();
    const events: ShareEvent[] = [];
    for (const e of [...walletEvents, ...[...switchRows, ...lists.flat()].map(toEvent)]) {
      if (!e) continue;
      const k = `${e.block}|${e.logIndex}`;
      if (seen.has(k)) continue;
      seen.add(k);
      events.push(e);
    }

    const loanAssets = new Map<number, { asset: string | null; assetType: number | null }>();
    for (const r of openingRes!.results as Array<{ args_json: string }>) {
      try {
        const a = JSON.parse(r.args_json) as Record<string, unknown>;
        const d = (a.details ?? {}) as Record<string, unknown>;
        const id = Number(a.loanId);
        const asset = typeof d.principalAsset === 'string' && ADDRESS_RE.test(d.principalAsset) ? d.principalAsset.toLowerCase() : null;
        const assetType = d.assetType === undefined || d.assetType === null ? null : Number(d.assetType);
        if (Number.isSafeInteger(id)) {
          loanAssets.set(id, { asset, assetType: assetType !== null && Number.isSafeInteger(assetType) ? assetType : null });
        }
      } catch {
        // An unreadable opening leaves the loan's asset unknown.
      }
    }
    const acquisitions: ShareAcquisition[] = (
      acqRes!.results as Array<{
        loan_id: number;
        wallet: string;
        from_at: number;
        last_event_block: number | null;
        last_event_log_index: number | null;
      }>
    ).map((r) => ({
      loanId: r.loan_id,
      wallet: r.wallet,
      fromAt: r.from_at,
      block: r.last_event_block,
      logIndex: r.last_event_log_index,
    }));
    const pinned = new Map<string, bigint>();
    for (const r of pinnedRes!.results as Array<{ loan_id: number; block_number: number; log_index: number; principal: string }>) {
      if (/^(0|[1-9][0-9]*)$/.test(r.principal)) pinned.set(`${r.loan_id}|${r.block_number}|${r.log_index}`, BigInt(r.principal));
    }

    const answer = buildLenderShare({
      chainId: p.chainId,
      wallet: p.address,
      from: p.from,
      to: p.to,
      readTo,
      loanAssets,
      acquisitions,
      events,
      pinned,
      loanLenderTokens,
      offerTokens,
      signedOffers: signed,
    });
    return json(answer);
  } catch (err) {
    console.error('[lenderShare] read failed', redactedError(err));
    return json({ error: 'lender-share-failed' }, 500);
  }
}
