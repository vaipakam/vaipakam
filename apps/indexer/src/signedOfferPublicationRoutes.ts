/**
 * #4810 ("Scheduled publication: formats and status") — the two routes about
 * one signed order's place in the book, both keyed by its order hash.
 *
 *   POST /signed-offers/withdrawal — the maker withdraws the order from the
 *     book (`WithdrawSignedOfferPublication(bytes32 orderHash)`, signed by the
 *     order's signer under the deployment's signing domain). Final for that
 *     order: the stored order is dropped, only its hash and the time stay,
 *     and the book refuses the order and its consent from then on. It removes
 *     a listing only: anyone who already holds the order can still take it
 *     until the maker cancels it on chain.
 *
 *   GET /signed-offers/status?chainId=&orderHash= — the order's publication
 *     (not held, scheduled with its time, listed since, not listed and why,
 *     withdrawn at) and, for
 *     a held order, its state from indexed events (open, partly filled with
 *     what remains, filled, cancelled, expired). There is no list of a
 *     signer's orders: the hash can only be computed from the whole order,
 *     which before a fill only the maker and the link holders have. The
 *     other orders of a signed set carry it too, so the book never keeps a
 *     reserved order signed in a set (`reservedInSet`). While a
 *     reorg rebuild is re-reading the order's fills and cancels from the
 *     chain, the shared book leaves it out and both answers say so
 *     (`rechecking`, `unknown`): it may already be filled or cancelled. The
 *     answer never carries a taker list, a proof or a taker. For an order the
 *     book does not hold, the app reads the order's state from the chain.
 *
 * `listed` means the shared book (`GET /signed-offers`) lists the order now.
 * Each condition of the book is asked here in the book's own SQL, never
 * restated, so the two cannot disagree (#4944 r5). The book leaves out an
 * expired order by the server's clock, so this does too.
 *
 * Other times are the chain's indexed time (`ingested-before-time`), the clock the
 * hold is released on (`signedOfferPublic.ts`), never the server's.
 */
import { type Address, type Hex } from 'viem';
import { slotRefusalStatus, takeCallerSlot } from '@vaipakam/lib/rateLimit';
import { readJsonBody } from '@vaipakam/lib/requestBody';
import { redactedError } from '@vaipakam/lib/errorDescription';
import {
  approvesOnChain,
  hasDeployedCode,
  type AccountCodeReader,
  type HashSignatureChecker,
} from '@vaipakam/lib/hashSignature';
import { signedOfferCurrentSql, signedTakeableSql, signedUnexpiredSql } from '@vaipakam/lib/offerTermSql';
import { signedOfferEndsAt } from '@vaipakam/lib/signedOfferEnd';
import { type Env } from './env';
import { chainConfig, jsonResponse } from './signedOfferRoutes';
import { checkPublicationSignature } from './signedOfferConsent';
import { ceilingOf } from './signedOfferEip712';
import { marketPairSummaryStatements } from './marketSummary';
import { INGESTED_BEFORE_TIME_KIND } from './rewardLoopLedger';
import { signedOfferPublicSql } from './signedOfferPublic';

const HEX64 = /^0x[0-9a-fA-F]{64}$/;

/** A withdrawal body: the chain, the order hash and one signature. */
const MAX_WITHDRAWAL_BODY_BYTES = 12 * 1024;
const WITHDRAWAL_FIELDS: ReadonlySet<string> = new Set(['chainId', 'orderHash', 'signature']);

export async function handleSignedOfferWithdrawal(
  req: Request,
  env: Env,
  signatureChecker: HashSignatureChecker = approvesOnChain,
  accountCodeReader: AccountCodeReader = hasDeployedCode,
): Promise<Response> {
  // Metered like the POST: a contract account's signature costs one call.
  const refusal = slotRefusalStatus(await takeCallerSlot(req, env.SIGNED_OFFERS_RATELIMIT));
  if (refusal) return jsonResponse({ error: refusal.error }, refusal.status);
  const read = await readJsonBody(req, MAX_WITHDRAWAL_BODY_BYTES);
  if (!read.ok) return jsonResponse({ error: read.error }, read.status);
  const b = read.value;
  if (b === null || typeof b !== 'object' || Array.isArray(b)) return jsonResponse({ error: 'invalid-body' }, 400);
  const body = b as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!WITHDRAWAL_FIELDS.has(key)) return jsonResponse({ error: 'unexpected-field', field: key }, 400);
  }
  if (typeof body.chainId !== 'number' || !Number.isInteger(body.chainId) || body.chainId <= 0) {
    return jsonResponse({ error: 'bad-chain-id' }, 400);
  }
  const chainId = body.chainId;
  const chain = chainConfig(env, chainId);
  if (!chain) return jsonResponse({ error: 'chain-not-configured' }, 503);
  if (typeof body.orderHash !== 'string' || !HEX64.test(body.orderHash)) return jsonResponse({ error: 'bad-order-hash' }, 400);
  const orderHash = body.orderHash.toLowerCase() as Hex;

  let row: { signer: string; lending_asset: string; collateral_asset: string; duration_days: number; due_by: string | null } | null;
  try {
    const done = await env.DB.prepare(
      `SELECT withdrawn_at FROM signed_offer_withdrawals WHERE chain_id = ? AND order_hash = ?`,
    )
      .bind(chainId, orderHash)
      .first<{ withdrawn_at: number }>();
    // Already withdrawn: the same answer again, nothing changes.
    if (done) return jsonResponse({ chainId, orderHash, withdrawnAt: done.withdrawn_at }, 200);
// signed-offer-read: keyed by the order hash, which only the maker and its
// link holders can compute; the signer is checked against the withdrawal.
// stored-term: read with its date only to name the pair whose figures refresh.
    row = await env.DB.prepare(
      `SELECT signer, lending_asset, collateral_asset, duration_days,
              json_extract(order_json, '$.dueBy') AS due_by
         FROM signed_offers WHERE chain_id = ? AND order_hash = ?`,
    )
      .bind(chainId, orderHash)
      .first();
  } catch (err) {
    console.error('[signedOfferPublication] lookup failed', redactedError(err));
    return jsonResponse({ error: 'lookup-failed' }, 500);
  }
  // Only a held order can be withdrawn: the signer is read from it, never
  // from the request.
  if (!row) return jsonResponse({ error: 'not-held' }, 404);

  const verdict = await checkPublicationSignature(
    'WithdrawSignedOfferPublication',
    body.signature,
    chain.rpc,
    chainId,
    chain.diamond as Address,
    row.signer as Address,
    orderHash,
    signatureChecker,
    accountCodeReader,
  );
  if (!verdict.ok) {
    return jsonResponse(verdict.message === undefined ? { error: verdict.error } : { error: verdict.error, message: verdict.message }, verdict.status);
  }

  const now = Math.floor(Date.now() / 1000);
  try {
    // One batch: the record of the withdrawal, the drop of the order and the
    // recompute of its pair's discovery rows, every tenor, land together or
    // not at all (Codex #4884 r2, r6). A dated order was counted under the
    // term it had when its market was last refreshed, which need not be its
    // term now, so the whole pair is recomputed. And the recompute cannot
    // follow the delete as a step that may fail on its own: the sweep finds a
    // pair only from orders still stored, so once the pair's last order is
    // gone a missed refresh would leave its total standing for good.
    await env.DB.batch([
      env.DB.prepare(
        `INSERT OR IGNORE INTO signed_offer_withdrawals (chain_id, order_hash, withdrawn_at) VALUES (?, ?, ?)`,
      ).bind(chainId, orderHash, now),
      env.DB.prepare(`DELETE FROM signed_offers WHERE chain_id = ? AND order_hash = ?`).bind(chainId, orderHash),
      ...marketPairSummaryStatements(
        env.DB,
        chainId,
        { lendingAsset: row.lending_asset, collateralAsset: row.collateral_asset },
        now,
      ),
    ]);
  } catch (err) {
    console.error('[signedOfferPublication] withdrawal write failed', redactedError(err));
    return jsonResponse({ error: 'write-failed' }, 500);
  }
  return jsonResponse({ chainId, orderHash, withdrawnAt: now }, 201);
}

/** The publication of one order. */
export type PublicationStatus =
  | { publication: 'not-held' }
  | { publication: 'withdrawn'; at: number }
  // `from` is null only for a row stored before the book required an open
  // time: it is never listed.
  | { publication: 'scheduled'; from: number | null }
  // In the shared book now.
  | { publication: 'listed'; since: number }
  // Held, and the shared book will not list it: `state` says how it closed,
  // it expired, it was signed in an earlier release's format, or its due date
  // is now nearer than its interest schedule allows. The last two can never
  // be taken again; withdrawing still removes the stored order.
  | { publication: 'not-listed'; reason: 'closed' | 'expired' | 'earlier-format' | 'term-too-short' }
  // Held, but left out of the shared book until the rebuild has re-read its
  // state from the chain.
  | { publication: 'rechecking' };

/** A held order's state from indexed events. */
export type HeldOrderState =
  | { state: 'open' }
  | { state: 'partly-filled'; remaining: string }
  | { state: 'filled' }
  | { state: 'cancelled' }
  | { state: 'expired'; at: number }
  // Its fills and cancels are being re-read after a reorg.
  | { state: 'unknown' };

/** What the book's own SQL says of the order: each is 1 or 0. */
interface BookVerdict {
  is_current: number;
  is_unexpired: number;
  is_takeable: number | null;
  is_public: number | null;
}

/** The columns both answers are read from. */
interface HeldRow extends BookVerdict {
  status: string;
  filled_amount: string;
  amount: string;
  amount_max: string;
  expires_at: number;
  deadline: number;
  public_from: number | null;
  created_at: number;
  replay_pending_through: number | null;
}

export async function handleSignedOfferStatus(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const chainRaw = url.searchParams.get('chainId');
  const chainId = chainRaw !== null && /^[1-9][0-9]{0,15}$/.test(chainRaw) ? Number(chainRaw) : null;
  if (chainId === null) return jsonResponse({ error: 'bad-chain-id' }, 400);
  const hashRaw = url.searchParams.get('orderHash');
  if (hashRaw === null || !HEX64.test(hashRaw)) return jsonResponse({ error: 'bad-order-hash' }, 400);
  const orderHash = hashRaw.toLowerCase();
  // The book's clock for expiry and term (`GET /signed-offers`).
  const now = Math.floor(Date.now() / 1000);
  try {
    // One batch, so the withdrawal record, the order and the chain's time are
    // one state: a withdrawal landing between separate reads would drop the
    // order after its record was looked for and read as `not-held`.
    const [withdrawals, orders, times] = (await env.DB.batch([
      env.DB.prepare(`SELECT withdrawn_at FROM signed_offer_withdrawals WHERE chain_id = ? AND order_hash = ?`).bind(chainId, orderHash),
// signed-offer-read: keyed by the order hash, which only the maker and its
// link holders can compute (#4810 status route).
// takeable-term: asked as a column, to say why the book leaves the order out.
      env.DB.prepare(
        `SELECT status, filled_amount, amount, amount_max, expires_at, deadline, public_from, created_at,
                replay_pending_through,
                ${signedOfferCurrentSql('signed_offers')} AS is_current,
                ${signedUnexpiredSql('', '?')} AS is_unexpired,
                ${signedTakeableSql('', '?')} AS is_takeable,
                ${signedOfferPublicSql('')} AS is_public
           FROM signed_offers WHERE chain_id = ? AND order_hash = ?`,
      ).bind(now, now, now, chainId, orderHash),
      env.DB.prepare(`SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?`).bind(chainId, INGESTED_BEFORE_TIME_KIND),
    ])) as [D1Result<{ withdrawn_at: number }>, D1Result<HeldRow>, D1Result<{ last_block: number }>];
    // Final, whatever the chain is being re-read for.
    const withdrawn = withdrawals.results[0];
    if (withdrawn) return jsonResponse({ chainId, orderHash, publication: 'withdrawn', at: withdrawn.withdrawn_at });
    const row = orders.results[0];
    if (!row) return jsonResponse({ chainId, orderHash, publication: 'not-held' });
    // The chain's indexed time, or null before the indexer has caught up.
    const time = times.results[0];
    const chainTime = time ? Number(time.last_block) : null;
    return jsonResponse({ chainId, orderHash, chainTime, ...publicationOf(row), ...heldStateOf(row, chainTime) });
  } catch (err) {
    console.error('[signedOfferPublication] status read failed', redactedError(err));
    return jsonResponse({ error: 'lookup-failed' }, 500);
  }
}

/** Where the order stands in the book, by the book's own conditions. Listed
 *  from the open time, or from when the consent arrived (the row's creation)
 *  if that is later. Before the indexer has a chain time, a held order is
 *  scheduled, never listed. */
export function publicationOf(row: Omit<HeldRow, 'filled_amount' | 'amount' | 'amount_max' | 'expires_at' | 'deadline'>): PublicationStatus {
  if (row.replay_pending_through !== null) return { publication: 'rechecking' };
  if (row.is_current !== 1) return { publication: 'not-listed', reason: 'earlier-format' };
  if (row.status !== 'active') return { publication: 'not-listed', reason: 'closed' };
  if (row.is_unexpired !== 1) return { publication: 'not-listed', reason: 'expired' };
  if (row.is_takeable !== 1) return { publication: 'not-listed', reason: 'term-too-short' };
  if (row.public_from === null) return { publication: 'scheduled', from: null };
  const from = Math.max(Number(row.public_from), Number(row.created_at));
  return row.is_public === 1 ? { publication: 'listed', since: from } : { publication: 'scheduled', from };
}

/** The state the indexed events give. An order past its expiry or signature
 *  deadline by the chain's indexed time is expired, from the first second
 *  nobody could take it. */
export function heldStateOf(
  row: Omit<HeldRow, 'public_from' | 'created_at' | keyof BookVerdict>,
  chainTime: number | null,
): HeldOrderState {
  if (row.replay_pending_through !== null) return { state: 'unknown' };
  if (row.status === 'filled') return { state: 'filled' };
  if (row.status === 'cancelled' || row.status === 'nonce_burned') return { state: 'cancelled' };
  const end = signedOfferEndsAt(Number(row.expires_at), Number(row.deadline));
  if (end !== null && chainTime !== null && chainTime >= end) return { state: 'expired', at: end };
  const filled = BigInt(row.filled_amount);
  if (filled > 0n) {
    const remaining = ceilingOf(row.amount, row.amount_max) - filled;
    return { state: 'partly-filled', remaining: (remaining > 0n ? remaining : 0n).toString() };
  }
  return { state: 'open' };
}
