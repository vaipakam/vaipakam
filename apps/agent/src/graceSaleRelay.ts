/**
 * #3334 — handing grace-period sale orders to the order relay.
 *
 * A grace-period sale order (`GraceSaleFacet`) lives on chain: the borrower's
 * vault is its maker (ERC-1271) and the Diamond its receiver. Buyers find it
 * through 1inch's limit-order book, so somebody has to submit it there. This
 * module is the ONLY thing that does (design ruling, #4613 downstream):
 *
 *  - the keeper's fast path, `POST /keeper/intent/posted` (`keeperRoutes.ts`,
 *    bearer `KEEPER_AGENT_TOKEN`), names an order it just posted by
 *    `{loanId, orderHash}` and nothing else. The submission is rebuilt from
 *    the chain (`getGraceSale` binds the live order's hash, `getIntentCommit`
 *    gives the order and its extension), so a caller can name an order but
 *    never shape one.
 *  - the retry pass, `runGraceSaleRelay`, walks the indexer's open orders
 *    (`grace_sale_orders`) whoever posted them (the holder, the keeper or a
 *    stranger), and submits each until the relay acknowledges it or the order
 *    ends.
 *
 * Both go through {@link relayGraceOrder}, which is idempotent by order hash:
 * an order the relay acknowledged, or one that ended, is never sent again,
 * and every attempt is recorded in `grace_sale_relay`:
 *
 *   sent          handed over, no definite answer yet (retried)
 *   acknowledged  the relay accepted it (a 2xx, or 409: it already has it)
 *   failed        the attempt did not land; `last_error` says why (retried)
 *   ended         the order is no longer live on chain; nothing more is sent
 *
 * No funds move here. The 1inch key spends a slot of the shared budget per
 * upstream call, and only for an order the chain confirms live. `attempts`
 * counts calls to the relay and nothing else: a step that stops before the
 * call (no slot, no key, an unreadable chain) adds none.
 */

import { BaseError, ContractFunctionRevertedError, createPublicClient, http, type Address, type Hex, type PublicClient } from 'viem';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { GraceSaleQuoteFacetABI, SwapToRepayIntentFacetABI } from '@vaipakam/contracts/abis';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { isArmed, type Env } from './env';
import { takeCredentialSlot } from './rateLimit';

/** The four recorded states (see the module header). */
export type RelayStatus = 'sent' | 'acknowledged' | 'failed' | 'ended';

/** Why an attempt did not land, stored in `last_error`. */
export type RelayError =
  | 'network_not_served' // the relay does not serve this network
  | 'relay_key_missing' // this Worker holds no relay key
  | 'relay_budget' // the shared 1inch budget refused the call
  | 'chain_unreadable' // the order could not be read from the chain
  | 'order_not_live' // the chain this agent reads does not show the order live (yet, or any more)
  | 'relay_unreachable' // no answer, or a server error, from the relay
  | `relay_refused_${number}`; // the relay refused it (4xx status)

/** The order as the relay takes it, rebuilt from the chain. */
export interface GraceSubmission {
  orderHash: Hex;
  signature: '0x';
  data: {
    maker: Address;
    receiver: Address;
    makerAsset: Address;
    takerAsset: Address;
    makingAmount: string;
    takingAmount: string;
    salt: string;
    makerTraits: string;
    extension: Hex;
  };
}

/** What the chain says about an order. */
export type ChainRead =
  | { kind: 'live'; submission: GraceSubmission }
  /** The chain read does not show this order live. Never an end by itself:
   *  the node may be behind the posting block. Only the indexer's end record
   *  or the order's own end time ends it (the retry pass). */
  | { kind: 'notLive' }
  | { kind: 'unreadable' };

/** What the relay answered. */
export type PostOutcome =
  | { kind: 'acknowledged' }
  | { kind: 'refused'; status: number }
  | { kind: 'unreachable' };

export interface RelayDeps {
  db: D1Database;
  now(): number;
  /** Whether the relay serves `chainId` at all. */
  served(chainId: number): boolean;
  /** Whether this Worker holds the relay key. */
  keyPresent: boolean;
  read(chainId: number, loanId: bigint, orderHash: Hex): Promise<ChainRead>;
  /** Take one slot of the shared 1inch budget for one call; false when the
   *  budget refuses it, and then no call is made. */
  takeSlot(): Promise<boolean>;
  post(chainId: number, submission: GraceSubmission): Promise<PostOutcome>;
}

export interface RelayResult {
  status: RelayStatus;
  lastError: string | null;
  /** Whether this call reached the relay. */
  sent: boolean;
}

/** 1inch's limit-order book (the same endpoint `intentFusionPost.ts` uses). */
const LOP_ORDERBOOK_BASE_URL = 'https://api.1inch.com/orderbook/v4.1';

/** The networks 1inch's order book serves (mainnets only). */
export const RELAY_SERVED_CHAIN_IDS: ReadonlySet<number> = new Set([1, 8453, 42161, 10, 56, 137]);

/** Orders the pass submits per run, at most (the agent runs on a small CPU
 *  allowance; a run that does not reach an order leaves it for the next). */
export const RELAY_PASS_MAX_ORDERS = 8;

// ─── The one submission rule ─────────────────────────────────────────────

/** The stored row for one order, or null. */
async function readRow(
  db: D1Database,
  chainId: number,
  orderHash: string,
): Promise<{ status: RelayStatus; last_error: string | null } | null> {
  return db
    .prepare(`SELECT status, last_error FROM grace_sale_relay WHERE chain_id = ? AND order_hash = ?`)
    .bind(chainId, orderHash)
    .first<{ status: RelayStatus; last_error: string | null }>();
}

/**
 * Record one step. An acknowledged order only ever moves on to ended, and an
 * ended one never moves, so a late or concurrent attempt cannot undo either.
 * `attempted` counts an upstream call.
 */
async function record(
  db: D1Database,
  row: { chainId: number; orderHash: string; loanId: bigint; status: RelayStatus; lastError: string | null; attempted: boolean; at: number },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO grace_sale_relay
         (chain_id, order_hash, loan_id, status, attempts, first_attempt_at,
          last_attempt_at, acknowledged_at, ended_at, last_error, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (chain_id, order_hash) DO UPDATE SET
         status = excluded.status,
         attempts = grace_sale_relay.attempts + excluded.attempts,
         first_attempt_at = COALESCE(grace_sale_relay.first_attempt_at, excluded.first_attempt_at),
         last_attempt_at = COALESCE(excluded.last_attempt_at, grace_sale_relay.last_attempt_at),
         acknowledged_at = COALESCE(grace_sale_relay.acknowledged_at, excluded.acknowledged_at),
         ended_at = COALESCE(grace_sale_relay.ended_at, excluded.ended_at),
         last_error = excluded.last_error,
         updated_at = excluded.updated_at
       WHERE grace_sale_relay.status <> 'ended'
         AND (grace_sale_relay.status <> 'acknowledged' OR excluded.status = 'ended')`,
    )
    .bind(
      row.chainId,
      row.orderHash,
      Number(row.loanId),
      row.status,
      row.attempted ? 1 : 0,
      row.attempted ? row.at : null,
      // A step that sent nothing still dates itself, so the pass's wait runs
      // from it (a network the relay does not serve is not asked again soon).
      row.at,
      row.status === 'acknowledged' ? row.at : null,
      row.status === 'ended' ? row.at : null,
      row.lastError,
      row.at,
    )
    .run();
}

/**
 * Submit one grace-period sale order to the relay, idempotently by order
 * hash. The chain is read before any key is spent; an order the chain does
 * not confirm live is not sent and stays retryable. Only the retry pass
 * records an end, from the indexer's end record or the order's end time.
 */
export async function relayGraceOrder(
  deps: RelayDeps,
  req: { chainId: number; loanId: bigint; orderHash: Hex },
): Promise<RelayResult> {
  const orderHash = req.orderHash.toLowerCase() as Hex;
  const base = { chainId: req.chainId, orderHash, loanId: req.loanId };
  const prior = await readRow(deps.db, req.chainId, orderHash);
  if (prior && (prior.status === 'acknowledged' || prior.status === 'ended')) {
    return { status: prior.status, lastError: prior.last_error, sent: false };
  }
  const at = deps.now();
  const stop = async (status: RelayStatus, lastError: RelayError | null): Promise<RelayResult> => {
    await record(deps.db, { ...base, status, lastError, attempted: false, at });
    const now = await readRow(deps.db, req.chainId, orderHash);
    return { status: now?.status ?? status, lastError: now?.last_error ?? lastError, sent: false };
  };
  if (!deps.served(req.chainId)) return stop('failed', 'network_not_served');
  const read = await deps.read(req.chainId, req.loanId, orderHash);
  if (read.kind === 'notLive') return stop('failed', 'order_not_live');
  if (read.kind === 'unreadable') return stop('failed', 'chain_unreadable');
  if (!deps.keyPresent) return stop('failed', 'relay_key_missing');
  // The slot is taken before the attempt is recorded: a call the budget
  // refuses never reached the relay, so it is no attempt and does not
  // lengthen the wait.
  if (!(await deps.takeSlot())) return stop('failed', 'relay_budget');

  // Handed over: recorded before the call, so an attempt this Worker does
  // not live to answer still reads as sent (and is retried).
  await record(deps.db, { ...base, status: 'sent', lastError: null, attempted: true, at });
  const outcome = await deps.post(req.chainId, read.submission);
  let status: RelayStatus;
  let lastError: RelayError | null;
  switch (outcome.kind) {
    case 'acknowledged':
      [status, lastError] = ['acknowledged', null];
      break;
    case 'refused':
      [status, lastError] = ['failed', `relay_refused_${outcome.status}`];
      break;
    default:
      [status, lastError] = ['sent', 'relay_unreachable'];
  }
  await record(deps.db, { ...base, status, lastError, attempted: false, at: deps.now() });
  const now = await readRow(deps.db, req.chainId, orderHash);
  return { status: now?.status ?? status, lastError: now?.last_error ?? lastError, sent: true };
}

// ─── The retry pass ──────────────────────────────────────────────────────

/**
 * One run over the indexer's open grace-period sale orders: first every
 * recorded order the indexer has seen end (or whose end time passed) is
 * marked ended, then the open orders with no acknowledgement are submitted,
 * the least recently tried first (never tried before any, then the oldest
 * posting), so orders that keep failing on one network rotate behind the
 * rest instead of holding the run's bound; each no sooner than its wait
 * since the last attempt: 5 minutes after the first call to the relay, 10
 * after the second, then 20 and 40, then hourly. `attempts` already counts
 * the call the wait follows, so the n-th call waits 300 s doubled n - 1
 * times. A step that made no call waits as long as the last call did (5
 * minutes when there was none); a network the relay does not serve, a day.
 */
export async function runGraceSaleRelay(
  deps: RelayDeps,
  maxOrders = RELAY_PASS_MAX_ORDERS,
): Promise<{ submitted: number; ended: number }> {
  const now = deps.now();
  const endedRun = await deps.db
    .prepare(
      `UPDATE grace_sale_relay
          SET status = 'ended', ended_at = COALESCE(ended_at, ?), updated_at = ?
        WHERE status <> 'ended'
          AND EXISTS (
            SELECT 1 FROM grace_sale_orders g
             WHERE g.chain_id = grace_sale_relay.chain_id
               AND g.order_hash = grace_sale_relay.order_hash
               AND (g.ended_at IS NOT NULL OR g.end_time < ?))`,
    )
    .bind(now, now, now)
    .run();
  const due = await deps.db
    .prepare(
      `SELECT g.chain_id, g.loan_id, g.order_hash
         FROM grace_sale_orders g
         LEFT JOIN grace_sale_relay r
           ON r.chain_id = g.chain_id AND r.order_hash = g.order_hash
        WHERE g.ended_at IS NULL AND g.end_time >= ?
          AND (r.status IS NULL
               OR (r.status IN ('sent', 'failed')
                   AND (r.last_attempt_at IS NULL
                        OR r.last_attempt_at + CASE
                             WHEN r.last_error = 'network_not_served' THEN 86400
                             ELSE MIN(3600, 300 * (1 << MIN(MAX(r.attempts - 1, 0), 4)))
                           END <= ?)))
        ORDER BY COALESCE(r.last_attempt_at, 0), g.posted_block, g.posted_log_index
        LIMIT ?`,
    )
    .bind(now, now, maxOrders)
    .all<{ chain_id: number; loan_id: number; order_hash: string }>();
  let submitted = 0;
  for (const o of due.results ?? []) {
    try {
      const r = await relayGraceOrder(deps, {
        chainId: o.chain_id,
        loanId: BigInt(o.loan_id),
        orderHash: o.order_hash as Hex,
      });
      if (r.sent) submitted++;
    } catch (err) {
      // One order's failure never stops the others.
      // eslint-disable-next-line no-console
      console.error('[graceSaleRelay] order failed', o.chain_id, o.order_hash, redactedError(err));
    }
  }
  return { submitted, ended: Number(endedRun.meta?.changes ?? 0) };
}

// ─── The chain and the relay, as this Worker reaches them ────────────────

function rpcForChain(env: Env, chainId: number): string | undefined {
  if (chainId === 1) return env.RPC_ETH;
  if (chainId === 8453) return env.RPC_BASE;
  if (chainId === 42161) return env.RPC_ARB;
  if (chainId === 10) return env.RPC_OP;
  if (chainId === 56) return env.RPC_BNB;
  if (chainId === 137) return env.RPC_POLYGON;
  return undefined;
}

/**
 * The custom error a contract read reverted with, when viem decoded one.
 * Only a decoded `IntentNoCommit` proves the order was torn down: any other
 * revert (the price guard out of gas or unreachable inside the quote, for
 * one) is a read that may succeed later, never an end.
 */
export function revertErrorName(err: unknown): string | null {
  if (!(err instanceof BaseError)) return null;
  const r = err.walk((e) => e instanceof ContractFunctionRevertedError);
  return r instanceof ContractFunctionRevertedError ? (r.data?.errorName ?? null) : null;
}

/**
 * Read an order from the chain: live only when the loan's grace-period sale
 * order is live, carries this hash and has not passed its end. The order and
 * extension come from the stored commit; nothing comes from the caller.
 *
 * Both reads name ONE block. The hash is in one view and the contents in
 * another, so two reads at `latest` could straddle an order replaced between
 * them and hand the relay one order's hash over the other's contents. A node
 * that does not hold that block yet fails the read, which is retried.
 */
export async function readGraceOrderFromChain(env: Env, chainId: number, loanId: bigint, orderHash: Hex): Promise<ChainRead> {
  const rpc = rpcForChain(env, chainId);
  const dep = getDeployment(chainId);
  if (!rpc || !dep) return { kind: 'unreadable' };
  return readGraceOrderAt(createPublicClient({ transport: http(rpc) }), dep.diamond as Address, chainId, loanId, orderHash);
}

/** {@link readGraceOrderFromChain} over the client and Diamond given. */
export async function readGraceOrderAt(
  client: Pick<PublicClient, 'readContract' | 'getBlockNumber'>,
  diamond: Address,
  chainId: number,
  loanId: bigint,
  orderHash: Hex,
): Promise<ChainRead> {
  try {
    const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
    const view = (await client.readContract({
      address: diamond,
      abi: GraceSaleQuoteFacetABI,
      functionName: 'getGraceSale',
      args: [loanId],
      blockNumber,
    })) as { live: boolean; orderHash: Hex; endTime: bigint };
    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    if (!view.live || view.orderHash.toLowerCase() !== orderHash.toLowerCase() || view.endTime < nowSec) {
      return { kind: 'notLive' };
    }
    const order = (await client.readContract({
      address: diamond,
      abi: SwapToRepayIntentFacetABI,
      functionName: 'getIntentCommit',
      args: [loanId],
      blockNumber,
    })) as {
      maker: Address;
      receiver: Address;
      makerAsset: Address;
      takerAsset: Address;
      makerAmount: bigint;
      takerAmount: bigint;
      salt: bigint;
      makerTraits: bigint;
      extension: Hex;
    };
    if (order.receiver.toLowerCase() !== diamond.toLowerCase()) return { kind: 'unreadable' };
    return {
      kind: 'live',
      submission: {
        orderHash: orderHash.toLowerCase() as Hex,
        signature: '0x',
        data: {
          maker: order.maker,
          receiver: order.receiver,
          makerAsset: order.makerAsset,
          takerAsset: order.takerAsset,
          makingAmount: order.makerAmount.toString(),
          takingAmount: order.takerAmount.toString(),
          salt: order.salt.toString(),
          makerTraits: order.makerTraits.toString(),
          extension: order.extension,
        },
      },
    };
  } catch (err) {
    // The commit read's own refusal: the order is not live on this node.
    // Every other failure, a quote revert included, is a read to try again.
    if (revertErrorName(err) === 'IntentNoCommit') return { kind: 'notLive' };
    // eslint-disable-next-line no-console
    console.warn('[graceSaleRelay] chain read failed', chainId, redactedError(err));
    return { kind: 'unreadable' };
  }
}

/** One submission to the order book. The caller has taken its slot of the
 *  shared 1inch budget (`RelayDeps.takeSlot`). */
export async function postToRelay(env: Env, chainId: number, submission: GraceSubmission): Promise<PostOutcome> {
  try {
    const res = await fetch(`${LOP_ORDERBOOK_BASE_URL}/${chainId}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.ONEINCH_API_KEY}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(submission),
    });
    if (res.ok || res.status === 409) return { kind: 'acknowledged' };
    if (res.status >= 400 && res.status < 500 && res.status !== 429) return { kind: 'refused', status: res.status };
    return { kind: 'unreachable' };
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[graceSaleRelay] relay unreachable', chainId, redactedError(err));
    return { kind: 'unreachable' };
  }
}

/** The deps as this Worker runs them. */
export function relayDeps(env: Env): RelayDeps {
  return {
    db: env.DB,
    now: () => Math.floor(Date.now() / 1000),
    served: (chainId) => RELAY_SERVED_CHAIN_IDS.has(chainId),
    keyPresent: Boolean(env.ONEINCH_API_KEY),
    read: (chainId, loanId, orderHash) => readGraceOrderFromChain(env, chainId, loanId, orderHash),
    takeSlot: async () => (await takeCredentialSlot(env, 'oneinch')) === 'taken',
    post: (chainId, submission) => postToRelay(env, chainId, submission),
  };
}

/** What `GET /intent/grace/relay-posture` answers: whether this service
 *  sends grace orders to the order relay on its own (the retry pass is
 *  armed), whether it holds the relay key, and the networks the relay
 *  serves. The app states it beside an order's relay status, so an order
 *  nobody will send never reads as merely "not yet". Spends nothing. */
export function graceRelayPosture(env: Pick<Env, 'GRACE_SALE_RELAY_ENABLED' | 'ONEINCH_API_KEY'>): {
  retryPassArmed: boolean;
  relayKey: boolean;
  servedChainIds: number[];
} {
  return {
    retryPassArmed: isArmed(env.GRACE_SALE_RELAY_ENABLED),
    relayKey: Boolean(env.ONEINCH_API_KEY),
    servedChainIds: [...RELAY_SERVED_CHAIN_IDS],
  };
}

export function handleGraceRelayPosture(
  env: Pick<Env, 'GRACE_SALE_RELAY_ENABLED' | 'ONEINCH_API_KEY'>,
  corsOrigin: string,
): Response {
  return new Response(JSON.stringify(graceRelayPosture(env)), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': corsOrigin,
      'Cache-Control': 'no-store',
    },
  });
}
