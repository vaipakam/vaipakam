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

import { createPublicClient, decodeErrorResult, http, isHex, type Abi, type Address, type Hex, type PublicClient } from 'viem';
import { getDeployment } from '@vaipakam/contracts/deployments';
import {
  GraceSaleQuoteFacetABI,
  LoanFacetABI,
  SwapToRepayIntentFacetABI,
  VaipakamNFTFacetABI,
} from '@vaipakam/contracts/abis';
import {
  gracePublicBlock,
  graceWillRetry,
  type GraceHandoff,
  type GraceRelayError,
  type GraceRelayPosture,
  type GraceRelayStatus,
  type GraceStandingBlock,
} from '@vaipakam/lib/graceRelay';
import { aggregateReads, MULTICALL3_ADDRESS } from '@vaipakam/lib/multicall';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { isArmed, type Env } from './env';
import { CREDENTIAL_BUDGETS, takeCredentialSlot } from './rateLimit';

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
  /** The chain read does not show this order live and fillable: not this
   *  order, past its end, or its position moved. Never an end by itself:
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
  /** What stops this service sending `chainId`'s orders for good; empty when
   *  nothing does ({@link graceRelayBlocks}). */
  blocks(chainId: number): GraceStandingBlock[];
  /** Both calls out of one submission end when `signal` does. */
  read(chainId: number, loanId: bigint, orderHash: Hex, signal: AbortSignal): Promise<ChainRead>;
  /** Take one slot of the shared 1inch budget for one call; false when the
   *  budget refuses it, and then no call is made. */
  takeSlot(): Promise<boolean>;
  post(chainId: number, submission: GraceSubmission, signal: AbortSignal): Promise<PostOutcome>;
}

export interface RelayResult {
  status: GraceRelayStatus;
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

/** How long the pass keeps starting orders, in seconds; those it does not
 *  reach wait for the next run. */
export const RELAY_PASS_SECONDS = 120;

/** How long one submission may spend on its calls out, the chain read and the
 *  relay together: one deadline for both, inside the 10 seconds the keeper
 *  waits for the hand-off's answer, with room left to record it. A call this
 *  ends is recorded for what it was: a chain not read, or a relay that gave no
 *  answer. */
export const RELAY_CALLS_MS = 8_000;

/** The most of {@link RELAY_CALLS_MS} the chain read may use, however many
 *  requests it makes, so the relay always has the rest. */
export const RELAY_READ_MS = 4_000;

/** `LibPositionNFT.RouteReason.SwapToRepayIntent`, the route every grace
 *  sale order is bound to. */
const ROUTE_SWAP_TO_REPAY_INTENT = 4;

// ─── The one submission rule ─────────────────────────────────────────────

/** The stored row for one order, or null. */
async function readRow(
  db: D1Database,
  chainId: number,
  orderHash: string,
): Promise<{ status: GraceRelayStatus; last_error: string | null } | null> {
  return db
    .prepare(`SELECT status, last_error FROM grace_sale_relay WHERE chain_id = ? AND order_hash = ?`)
    .bind(chainId, orderHash)
    .first<{ status: GraceRelayStatus; last_error: string | null }>();
}

/** How long one submission owns its order, in seconds. The claim is renewed
 *  right before the relay is called and the call ends within
 *  {@link RELAY_CALLS_MS}, so a second submission never overlaps a live one,
 *  and one this Worker did not live to finish is taken over. */
export const RELAY_CLAIM_SECONDS = 60;

/** A row a submission owns now: handed over, not answered, and recent. */
const IN_FLIGHT = `(grace_sale_relay.status = 'sent' AND grace_sale_relay.last_error IS NULL
         AND grace_sale_relay.last_attempt_at > ?)`;

type OrderKey = { chainId: number; orderHash: string; loanId: bigint };

/**
 * Record a step that stopped before the relay was called. It dates itself, so
 * the pass's wait runs from it, counts no attempt, and changes neither an
 * order that is acknowledged or ended nor one another submission owns.
 */
async function recordStop(db: D1Database, o: OrderKey, lastError: GraceRelayError, at: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO grace_sale_relay
         (chain_id, order_hash, loan_id, status, attempts, last_attempt_at, last_error, updated_at)
       VALUES (?, ?, ?, 'failed', 0, ?, ?, ?)
       ON CONFLICT (chain_id, order_hash) DO UPDATE SET
         status = excluded.status,
         last_attempt_at = excluded.last_attempt_at,
         last_error = excluded.last_error,
         updated_at = excluded.updated_at
       WHERE grace_sale_relay.status NOT IN ('acknowledged', 'ended') AND NOT ${IN_FLIGHT}`,
    )
    .bind(o.chainId, o.orderHash, Number(o.loanId), at, lastError, at, at - RELAY_CLAIM_SECONDS)
    .run();
}

/**
 * Take the order for one submission, in one conditional write: true for the
 * one caller that may spend a slot and call the relay, false for every other
 * until the claim ends or its owner records an outcome.
 */
async function claim(db: D1Database, o: OrderKey, at: number): Promise<boolean> {
  const r = await db
    .prepare(
      `INSERT INTO grace_sale_relay
         (chain_id, order_hash, loan_id, status, attempts, last_attempt_at, last_error, updated_at)
       VALUES (?, ?, ?, 'sent', 0, ?, NULL, ?)
       ON CONFLICT (chain_id, order_hash) DO UPDATE SET
         status = excluded.status,
         last_attempt_at = excluded.last_attempt_at,
         last_error = NULL,
         updated_at = excluded.updated_at
       WHERE grace_sale_relay.status NOT IN ('acknowledged', 'ended') AND NOT ${IN_FLIGHT}`,
    )
    .bind(o.chainId, o.orderHash, Number(o.loanId), at, at, at - RELAY_CLAIM_SECONDS)
    .run();
  return Number(r.meta?.changes ?? 0) > 0;
}

/** The claim taken at `at` is still this submission's. */
const OWNED = `chain_id = ? AND order_hash = ? AND status = 'sent' AND last_error IS NULL AND last_attempt_at = ?`;

/** Count the call about to be made and renew the claim to `now`, so the whole
 *  call runs inside it however long the slot took. False when the claim taken
 *  at `at` is no longer ours, and then no call is made. */
async function countAttempt(db: D1Database, o: OrderKey, at: number, now: number): Promise<boolean> {
  const r = await db
    .prepare(
      `UPDATE grace_sale_relay
          SET attempts = attempts + 1, first_attempt_at = COALESCE(first_attempt_at, ?), last_attempt_at = ?, updated_at = ?
        WHERE ${OWNED}`,
    )
    .bind(at, now, now, o.chainId, o.orderHash, at)
    .run();
  return Number(r.meta?.changes ?? 0) > 0;
}

/** Record how the claimed submission went. The relay's acknowledgement is a
 *  fact about the order whoever got it, so it stands even when the claim
 *  passed on; anything else is recorded only by the claim's owner. */
async function finish(
  db: D1Database,
  o: OrderKey,
  at: number,
  outcome: { status: 'acknowledged' } | { status: 'sent' | 'failed'; lastError: GraceRelayError },
  now: number,
): Promise<void> {
  if (outcome.status === 'acknowledged') {
    await db
      .prepare(
        `UPDATE grace_sale_relay
            SET status = 'acknowledged', last_error = NULL, acknowledged_at = COALESCE(acknowledged_at, ?), updated_at = ?
          WHERE chain_id = ? AND order_hash = ? AND status <> 'ended'`,
      )
      .bind(now, now, o.chainId, o.orderHash)
      .run();
    return;
  }
  await db
    .prepare(`UPDATE grace_sale_relay SET status = ?, last_error = ?, updated_at = ? WHERE ${OWNED}`)
    .bind(outcome.status, outcome.lastError, now, o.chainId, o.orderHash, at)
    .run();
}

/**
 * Submit one grace-period sale order to the relay, idempotently by order
 * hash. What stops the network for good is asked first, then the chain, and
 * only then is the order claimed and a slot spent; an order the chain does
 * not confirm fillable is not sent and stays retryable. Only the retry pass
 * records an end, from the indexer's end record or the order's end time.
 */
export async function relayGraceOrder(
  deps: RelayDeps,
  req: { chainId: number; loanId: bigint; orderHash: Hex },
): Promise<RelayResult> {
  const orderHash = req.orderHash.toLowerCase() as Hex;
  const o: OrderKey = { chainId: req.chainId, orderHash, loanId: req.loanId };
  const prior = await readRow(deps.db, req.chainId, orderHash);
  if (prior && (prior.status === 'acknowledged' || prior.status === 'ended')) {
    return { status: prior.status, lastError: prior.last_error, sent: false };
  }
  /** The recorded row, which another submission may have written since. */
  const recorded = async (sent: boolean): Promise<RelayResult> => {
    const row = await readRow(deps.db, req.chainId, orderHash);
    return { status: row?.status ?? 'failed', lastError: row?.last_error ?? null, sent };
  };
  const stop = async (lastError: GraceRelayError): Promise<RelayResult> => {
    await recordStop(deps.db, o, lastError, deps.now());
    return recorded(false);
  };
  const [standing] = deps.blocks(req.chainId);
  if (standing) return stop(standing);
  const deadline = AbortSignal.timeout(RELAY_CALLS_MS);
  const read = await deps.read(req.chainId, req.loanId, orderHash, AbortSignal.any([deadline, AbortSignal.timeout(RELAY_READ_MS)]));
  if (read.kind === 'notLive') return stop('order_not_live');
  if (read.kind === 'unreadable') return stop('chain_unreadable');

  const at = deps.now();
  if (!(await claim(deps.db, o, at))) return recorded(false);
  // A call the budget refuses never reached the relay, so it is no attempt
  // and does not lengthen the wait.
  if (!(await deps.takeSlot())) {
    await finish(deps.db, o, at, { status: 'failed', lastError: 'relay_budget' }, deps.now());
    return recorded(false);
  }
  if (deadline.aborted) {
    await finish(deps.db, o, at, { status: 'failed', lastError: 'time_ran_out' }, deps.now());
    return recorded(false);
  }
  // Counted before the call, so an attempt this Worker does not live to
  // answer still reads as sent (and is retried).
  const sentAt = deps.now();
  if (!(await countAttempt(deps.db, o, at, sentAt))) return recorded(false);
  const outcome = await deps.post(req.chainId, read.submission, deadline);
  await finish(
    deps.db,
    o,
    sentAt,
    outcome.kind === 'acknowledged'
      ? { status: 'acknowledged' }
      : outcome.kind === 'refused'
        ? { status: 'failed', lastError: `relay_refused_${outcome.status}` }
        : { status: 'sent', lastError: 'relay_unreachable' },
    deps.now(),
  );
  return recorded(true);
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
    if (deps.now() >= now + RELAY_PASS_SECONDS) break;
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

/** The custom error in a refused commit read's return data, when the facet's
 *  ABI names it. */
function revertName(data: unknown): string | null {
  if (!isHex(data) || data === '0x') return null;
  try {
    return decodeErrorResult({ abi: SwapToRepayIntentFacetABI as Abi, data }).errorName;
  } catch {
    return null;
  }
}

/** {@link readGraceOrderAt} with this Worker's connection to `chainId`. */
export async function readGraceOrderFromChain(
  env: Env,
  chainId: number,
  loanId: bigint,
  orderHash: Hex,
  signal: AbortSignal,
): Promise<ChainRead> {
  const rpc = rpcForChain(env, chainId);
  const dep = getDeployment(chainId);
  if (!rpc || !dep) return { kind: 'unreadable' };
  const client = createPublicClient({ transport: http(rpc, { fetchOptions: { signal }, retryCount: 0 }) });
  return readGraceOrderAt(client, dep.diamond as Address, chainId, loanId, orderHash);
}

/**
 * Read an order from the chain: live only when the loan's grace-period sale
 * order is live, carries this hash, has not passed its end, and the borrower
 * position it is bound to has not moved since. The order and extension come
 * from the stored commit; nothing comes from the caller.
 *
 * The hash, the contents and the position's state are answered by ONE call,
 * so they describe one state of one block whatever node or fork answers it.
 * The position's token is needed to ask, so it is read just before and asked
 * for again inside the call. A node that does not hold the block yet fails
 * the read, which is retried.
 */
export async function readGraceOrderAt(
  client: Pick<PublicClient, 'readContract' | 'getBlockNumber'>,
  diamond: Address,
  chainId: number,
  loanId: bigint,
  orderHash: Hex,
): Promise<ChainRead> {
  const call = (abi: unknown, functionName: string, args: readonly unknown[]) => ({
    address: diamond,
    abi: abi as Abi,
    functionName,
    args,
  });
  try {
    const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
    const loan = call(LoanFacetABI, 'getLoanDetails', [loanId]);
    const { borrowerTokenId } = (await client.readContract({ ...loan, blockNumber } as never)) as { borrowerTokenId: bigint };
    const [sale, commit, again, moved] = await aggregateReads(
      client,
      MULTICALL3_ADDRESS,
      [
        call(GraceSaleQuoteFacetABI, 'getGraceSale', [loanId]),
        call(SwapToRepayIntentFacetABI, 'getIntentCommit', [loanId]),
        loan,
        call(VaipakamNFTFacetABI, 'isPositionRouteDead', [borrowerTokenId, ROUTE_SWAP_TO_REPAY_INTENT]),
      ],
      blockNumber,
    );
    // A quote the chain refuses (its price could not be read, for one) may
    // answer later, so it is a read to try again.
    if (sale.status !== 'success') return { kind: 'unreadable' };
    const view = sale.result as { live: boolean; orderHash: Hex; endTime: bigint };
    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    if (!view.live || view.orderHash.toLowerCase() !== orderHash.toLowerCase() || view.endTime < nowSec) {
      return { kind: 'notLive' };
    }
    if (commit.status !== 'success') {
      return { kind: revertName(commit.error) === 'IntentNoCommit' ? 'notLive' : 'unreadable' };
    }
    if (again.status !== 'success' || moved.status !== 'success') return { kind: 'unreadable' };
    if ((again.result as { borrowerTokenId: bigint }).borrowerTokenId !== borrowerTokenId) return { kind: 'unreadable' };
    if (moved.result === true) return { kind: 'notLive' };
    const order = commit.result as {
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
    // eslint-disable-next-line no-console
    console.warn('[graceSaleRelay] chain read failed', chainId, redactedError(err));
    return { kind: 'unreadable' };
  }
}

/** One submission to the order book. The caller has taken its slot of the
 *  shared 1inch budget (`RelayDeps.takeSlot`). */
export async function postToRelay(
  env: Env,
  chainId: number,
  submission: GraceSubmission,
  signal: AbortSignal,
): Promise<PostOutcome> {
  try {
    const res = await fetch(`${LOP_ORDERBOOK_BASE_URL}/${chainId}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.ONEINCH_API_KEY}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(submission),
      signal,
    });
    if (res.ok || res.status === 409) return { kind: 'acknowledged' };
    if (res.status >= 400 && res.status < 500) return { kind: 'refused', status: res.status };
    return { kind: 'unreachable' };
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[graceSaleRelay] relay unreachable', chainId, redactedError(err));
    return { kind: 'unreachable' };
  }
}

/**
 * What stops this service sending `chainId`'s orders for good, asked by both
 * the submission rule and the posture it states, so neither can claim what
 * the other refuses. A network the relay does not serve has that one reason.
 */
export function graceRelayBlocks(env: Env, chainId: number): GraceStandingBlock[] {
  if (!RELAY_SERVED_CHAIN_IDS.has(chainId)) return ['network_not_served'];
  const blocks: GraceStandingBlock[] = [];
  if (!getDeployment(chainId)) blocks.push('deployment_missing');
  if (!rpcForChain(env, chainId)) blocks.push('rpc_missing');
  if (!env.ONEINCH_API_KEY) blocks.push('relay_key_missing');
  if (!env[CREDENTIAL_BUDGETS.oneinch]) blocks.push('limiter_missing');
  return blocks;
}

/** The deps as this Worker runs them. */
export function relayDeps(env: Env): RelayDeps {
  return {
    db: env.DB,
    now: () => Math.floor(Date.now() / 1000),
    blocks: (chainId) => graceRelayBlocks(env, chainId),
    read: (chainId, loanId, orderHash, signal) => readGraceOrderFromChain(env, chainId, loanId, orderHash, signal),
    takeSlot: async () => (await takeCredentialSlot(env, 'oneinch')) === 'taken',
    post: (chainId, submission, signal) => postToRelay(env, chainId, submission, signal),
  };
}

/** The keeper's handoff of an order it just posted: one submission, and
 *  whether this service sends it again if it did not land. */
export async function handOffGraceOrder(
  env: Env,
  req: { chainId: number; loanId: bigint; orderHash: Hex },
  deps: RelayDeps = relayDeps(env),
): Promise<Omit<GraceHandoff, 'orderHash'>> {
  const { status, lastError } = await relayGraceOrder(deps, req);
  return {
    status,
    lastError,
    willRetry: graceWillRetry(status, isArmed(env.GRACE_SALE_RELAY_ENABLED), deps.blocks(req.chainId).length > 0),
  };
}

/** What `GET /intent/grace/relay-posture` answers: whether this service
 *  sends grace orders to the order relay on its own (the retry pass is
 *  armed), and for each network the relay serves whether it is set up there,
 *  never which part is missing (`gracePublicBlock`). The
 *  app states it before an order is posted and beside one that is open, so
 *  an order nobody will send never reads as merely "not yet". Spends nothing. */
export function graceRelayPosture(env: Env): GraceRelayPosture {
  return {
    retryPassArmed: isArmed(env.GRACE_SALE_RELAY_ENABLED),
    chains: [...RELAY_SERVED_CHAIN_IDS].map((chainId) => {
      const [block] = graceRelayBlocks(env, chainId);
      return { chainId, block: block ? gracePublicBlock(block) : null };
    }),
  };
}

export function handleGraceRelayPosture(env: Env, corsOrigin: string): Response {
  return new Response(JSON.stringify(graceRelayPosture(env)), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': corsOrigin,
      'Cache-Control': 'no-store',
    },
  });
}
