// apps/keeper/src/nonceTakeover.ts
//
// #4320 — what a NEW holder of the one-runner lease does before its first
// send on each network: reconcile the keeper's nonce record with the chain.
//
// The standby host and the primary sign with the same key (design ruling
// 2026-12-07, option A). The old holder may have left nonces reserved in the
// private nonce record (`privateNonce.ts`, written before every private
// broadcast) that it never sent, or sent privately where the ordinary RPC
// cannot see them. Left alone, the new holder would skip each such nonce for
// its record window and send above it, and its sends would wait behind a gap
// that only a later refill closes.
//
// So, once per acquisition and per network, before any pass signs there:
//
//  1. Read the account's mined count ("latest") and pending count from at
//     least TWO providers of different companies (security K2): each of the
//     network's own and the entries for it in `NONCE_CHECK_RPCS`. One answer is not enough to act on; the most
//     advanced answer of each count is used, so a lagging RPC never makes the
//     keeper think a nonce is free.
//  2. Every recorded nonce below the mined count is done, and its row goes.
//  3. Every nonce from the pending count up to the highest recorded nonce is
//     filled with a cancel: a zero-value transfer to the keeper itself at that
//     nonce, signed through the same guard as every send. If the old holder's
//     transaction is still waiting somewhere, the node refuses the cancel as a
//     replacement (or the cancel replaces it); either way the nonce is spoken
//     for and the record is consistent again. Replacing a pass's transaction is
//     harmless only because no pass sends a step split across two transactions
//     that a cancel of the first would leave half done (security K2; the audit
//     is recorded in the PR).
//
// Until a network is reconciled under the current acquisition, the fence
// refuses every signature there (`signingGuard.ts`). The state lives in the
// keeper's private database (migration 0018), so a process restart in the
// middle of a takeover still finds it pending.

import { ALREADY_KNOWN } from './sendErrors';
import type { Address, Hex, PublicClient, WalletClient } from 'viem';
import { createPublicClient, http, keccak256 } from 'viem';
import type { KeeperD1 } from './env';
import type { NonceReservations } from './privateNonce';
import { clientPerProvider, providerCompany, type ProviderList, type ProviderTransportOptions } from './providers';
import { countedFetch } from './requestCounts';
import { parseChainId } from './chainIdList';
import { summarizeFailure } from '@vaipakam/lib/errorDescription';
import { gasLimitFromEstimate } from '@vaipakam/lib/gasLimit';

/** The secret naming the extra RPCs the takeover reads counts from. */
export const NONCE_CHECK_RPCS_VAR = 'NONCE_CHECK_RPCS';

/** The most nonces one takeover will fill on a network. More than this is
 *  not a gap an old holder leaves; it is refused and alerted. */
export const MAX_TAKEOVER_FILLS = 16;

/** How many different companies must answer the takeover (security K2). */
export const MIN_COUNT_ANSWERS = 2;

/**
 * `NONCE_CHECK_RPCS`: comma-separated `<chainId>=<https URL>` entries, any
 * number per network. Entries are described by position, never echoed: a URL
 * can carry an access key.
 */
export function readNonceCheckRpcs(text: string | undefined): { rpcs: Map<number, string[]> } | { unread: string } {
  const rpcs = new Map<number, string[]>();
  const body = (text ?? '').trim();
  if (body === '') return { rpcs };
  const parts = body.split(',');
  for (let i = 0; i < parts.length; i += 1) {
    const where = `${NONCE_CHECK_RPCS_VAR} entry ${i + 1} of ${parts.length}`;
    const eq = parts[i].indexOf('=');
    if (eq < 0) return { unread: `${where} is not <chainId>=<URL>` };
    const id = parseChainId(parts[i].slice(0, eq));
    if (id === null) return { unread: `${where} does not start with a chain id` };
    let url: URL;
    try {
      url = new URL(parts[i].slice(eq + 1).trim());
    } catch {
      return { unread: `${where} (chain ${id}) is not a URL` };
    }
    if (url.protocol !== 'https:') return { unread: `${where} (chain ${id}) is not an https URL` };
    const list = rpcs.get(id) ?? [];
    if (list.includes(url.toString())) return { unread: `${NONCE_CHECK_RPCS_VAR} names one RPC twice for chain ${id}` };
    list.push(url.toString());
    rpcs.set(id, list);
  }
  return { rpcs };
}

/** One RPC's answer for the account. */
export interface NonceCounts {
  /** The company that answered. Two answers of one company are one voice. */
  company: string;
  latest: number;
  pending: number;
}

export type FillPlan =
  | { ok: true; mined: number; pending: number; done: number[]; fill: number[] }
  | { ok: false; reason: string };

/**
 * The takeover's rule, pure: from the RPCs' answers and the recorded nonces,
 * which rows are done and which nonces to fill.
 */
export function planNonceFills(answers: readonly NonceCounts[], recorded: readonly number[]): FillPlan {
  const companies = new Set(answers.map((a) => a.company)).size;
  if (companies < MIN_COUNT_ANSWERS) {
    return { ok: false, reason: `only ${companies} provider(s) answered the nonce read; the takeover needs ${MIN_COUNT_ANSWERS} from different companies` };
  }
  const mined = Math.max(...answers.map((a) => a.latest));
  const pending = Math.max(mined, ...answers.map((a) => a.pending));
  const done = recorded.filter((n) => n < mined).sort((a, b) => a - b);
  const top = Math.max(-1, ...recorded.filter((n) => n >= pending));
  const fill: number[] = [];
  for (let n = pending; n <= top; n += 1) fill.push(n);
  if (fill.length > MAX_TAKEOVER_FILLS) {
    return { ok: false, reason: `${fill.length} nonces from ${pending} would need filling, more than the ${MAX_TAKEOVER_FILLS} a takeover fills` };
  }
  return { ok: true, mined, pending, done, fill };
}

// ---------------------------------------------------------------------------
// The record of takeovers (migration 0018).
// ---------------------------------------------------------------------------

/** Where the takeover state lives. */
export interface TakeoverRecord {
  /** Mark every network in `networkIds` pending for this acquisition. */
  open(lease: string, acquiredAt: number, networkIds: readonly number[]): Promise<void>;
  /** The networks still pending for this acquisition. */
  pending(lease: string, acquiredAt: number): Promise<Set<number>>;
  /** Record one network reconciled. */
  close(lease: string, acquiredAt: number, networkId: number, atMs: number): Promise<void>;
}

export function d1TakeoverRecord(db: KeeperD1): TakeoverRecord {
  return {
    async open(lease, acquiredAt, networkIds) {
      for (const id of networkIds) {
        await db
          .prepare(
            `INSERT INTO keeper_nonce_takeover (lease, acquired_at, network_id, reconciled_at)
             VALUES (?1, ?2, ?3, NULL) ON CONFLICT DO NOTHING`,
          )
          .bind(lease, acquiredAt, id)
          .run();
      }
    },
    async pending(lease, acquiredAt) {
      const { results } = await db
        .prepare('SELECT network_id FROM keeper_nonce_takeover WHERE lease = ?1 AND acquired_at = ?2 AND reconciled_at IS NULL')
        .bind(lease, acquiredAt)
        .all<{ network_id: number }>();
      return new Set((results ?? []).map((r) => Number(r.network_id)));
    },
    async close(lease, acquiredAt, networkId, atMs) {
      await db
        .prepare('UPDATE keeper_nonce_takeover SET reconciled_at = ?4 WHERE lease = ?1 AND acquired_at = ?2 AND network_id = ?3')
        .bind(lease, acquiredAt, networkId, atMs)
        .run();
    },
  };
}

// ---------------------------------------------------------------------------
// Reconciling one network.
// ---------------------------------------------------------------------------

/** What filling one nonce came to. */
export type FillOutcome = 'sent' | 'taken' | 'mined';

export interface ReconcileDeps {
  chainId: number;
  address: Address;
  /** Every provider to read counts from: the network's own and its check RPCs. */
  countReaders: readonly ((address: Address) => Promise<NonceCounts>)[];
  reservations: NonceReservations;
  /** Fill `nonce` with a cancel. Resolves to what happened; throws when the
   *  outcome is unknown or the send was refused for any other reason. */
  fillNonce: (nonce: number) => Promise<FillOutcome>;
}

export type ReconcileResult =
  | {
      ok: true;
      mined: number;
      pending: number;
      filled: { nonce: number; outcome: FillOutcome }[];
      /** #4783 — the sender pool's accounts, reconciled after the primary
       *  key's on the same network (the numbers above are the primary's). */
      senders?: readonly SenderReconciled[];
    }
  | { ok: false; reason: string };

/** One sender-pool account's takeover result (#4783). */
export interface SenderReconciled {
  address: Address;
  mined: number;
  pending: number;
  filled: { nonce: number; outcome: FillOutcome }[];
}

/**
 * #4783 — reconcile every account the keeper may sign with on one network:
 * the primary key first, then each sender-pool account in order. The network
 * is done only when every account is, so the takeover record stays keyed by
 * network and needs no new column. The first account that is not done stops
 * the walk and its reason names the account (an address, never a key).
 */
export async function reconcileAccounts(
  accounts: readonly Address[],
  reconcileOne: (address: Address) => Promise<ReconcileResult>,
): Promise<ReconcileResult> {
  if (accounts.length === 0) return { ok: false, reason: 'no signing account to reconcile' };
  const [primary, ...rest] = accounts;
  const first = await reconcileOne(primary);
  if (!first.ok || rest.length === 0) return first;
  const senders: SenderReconciled[] = [];
  for (const address of rest) {
    const r = await reconcileOne(address);
    if (!r.ok) return { ok: false, reason: `sender ${address}: ${r.reason}` };
    senders.push({ address, mined: r.mined, pending: r.pending, filled: r.filled });
  }
  return { ...first, senders };
}

/** Reconcile one network, following {@link planNonceFills}. Never throws. */
export async function reconcileNetwork(deps: ReconcileDeps): Promise<ReconcileResult> {
  const answers: NonceCounts[] = [];
  const settled = await Promise.allSettled(deps.countReaders.map((read) => read(deps.address)));
  for (const s of settled) {
    if (s.status === 'fulfilled' && Number.isSafeInteger(s.value.latest) && Number.isSafeInteger(s.value.pending)) {
      answers.push(s.value);
    }
  }
  let recorded: number[];
  try {
    recorded = (await deps.reservations.read(deps.chainId, deps.address)).map((r) => r.nonce);
  } catch (err) {
    return { ok: false, reason: `the private nonce record could not be read (${err instanceof Error ? err.name : 'error'})` };
  }
  const plan = planNonceFills(answers, recorded);
  if (!plan.ok) return plan;
  try {
    for (const n of plan.done) await deps.reservations.write(deps.chainId, deps.address, n, null);
  } catch (err) {
    return { ok: false, reason: `a finished nonce row could not be cleared (${err instanceof Error ? err.name : 'error'})` };
  }
  const filled: { nonce: number; outcome: FillOutcome }[] = [];
  for (const nonce of plan.fill) {
    try {
      filled.push({ nonce, outcome: await deps.fillNonce(nonce) });
    } catch (err) {
      return { ok: false, reason: `nonce ${nonce} could not be filled (${summarizeFailure(err, 160)})` };
    }
  }
  return { ok: true, mined: plan.mined, pending: plan.pending, filled };
}

/** A node's answer that the nonce already holds a transaction. A plain
 *  "transaction underpriced" (the fee is below the node's floor) says nothing
 *  about the nonce, so it is not one of these: the fill stays unknown and the
 *  takeover pending. */
const TAKEN = new RegExp(`${ALREADY_KNOWN.source}|replacement transaction underpriced`, 'i');
/** A node's answer that the nonce is already mined. */
const MINED = /nonce too low/i;

/** Read a fill's refusal: a nonce already spoken for is a finished fill. */
export function classifyFillRefusal(err: unknown): FillOutcome | null {
  for (let e: unknown = err, i = 0; e && i < 8; e = (e as { cause?: unknown }).cause, i += 1) {
    // Only tested against the patterns, never kept or logged (#2759).
    if (MINED.test(String((e as { message?: unknown }).message ?? ''))) return 'mined';
    if (TAKEN.test(String((e as { message?: unknown }).message ?? ''))) return 'taken';
  }
  return null;
}

/** The count readers for one network: one per provider of its own and one per
 *  check RPC, each fixed to its provider, so no two answers are one provider's
 *  in disguise. Each gives no answer unless it names this network's chain id. */
export function countReadersFor(own: ProviderList, checkRpcs: readonly string[], options?: ProviderTransportOptions): ((address: Address) => Promise<NonceCounts>)[] {
  const checks = checkRpcs.flatMap((url) => {
    const company = providerCompany(url);
    if (company === null) return [];
    return [{ company, client: createPublicClient({ transport: http(url, { timeout: 10_000, retryCount: 0, fetchFn: countedFetch(own.chainId, 'nonce-check', options?.fetchFn) }) }) as PublicClient }];
  });
  return [...clientPerProvider(own, options), ...checks].map(({ client, company }) => async (address: Address) => {
    const [network, latest, pending] = await Promise.all([
      client.getChainId(),
      client.getTransactionCount({ address, blockTag: 'latest' }),
      client.getTransactionCount({ address, blockTag: 'pending' }),
    ]);
    if (network !== own.chainId) throw new Error(`answers for network ${network}`);
    return { company, latest, pending };
  });
}

/**
 * Fill `nonce` with a zero-value transfer to the keeper itself, its fees
 * raised by a quarter over the network's current figures so it can replace a
 * waiting transaction. Its gas is the node's estimate with the keeper's usual
 * margin, never a fixed 21,000: on a network whose gas figure carries the L1
 * data cost (Arbitrum) a plain transfer needs more. Signed and broadcast
 * through the keeper's one signing guard (which applies its fee ceilings)
 * and broadcast path.
 */
export async function fillWithCancel(
  wallet: WalletClient,
  chainId: number,
  nonce: number,
  sign: (request: object) => Promise<Hex>,
  broadcast: (serialized: Hex) => Promise<Hex>,
): Promise<FillOutcome> {
  const account = wallet.account;
  if (!account) throw new Error('no keeper account');
  const prepared = (await wallet.prepareTransactionRequest({
    account,
    to: account.address,
    value: 0n,
    nonce,
    chain: undefined,
  } as never)) as Record<string, unknown>;
  if (typeof prepared.gas !== 'bigint') throw new Error('the cancel has no gas estimate');
  const bump = (v: unknown) => (typeof v === 'bigint' ? (v * 5n) / 4n + 1n : v);
  const request = {
    ...prepared,
    gas: gasLimitFromEstimate(prepared.gas),
    maxFeePerGas: bump(prepared.maxFeePerGas),
    maxPriorityFeePerGas: bump(prepared.maxPriorityFeePerGas),
    gasPrice: bump(prepared.gasPrice),
  };
  for (const k of ['maxFeePerGas', 'maxPriorityFeePerGas', 'gasPrice'] as const) {
    if (request[k] === undefined) delete request[k];
  }
  const serialized = await sign(request);
  try {
    await broadcast(serialized);
    return 'sent';
  } catch (err) {
    const outcome = classifyFillRefusal(err);
    if (outcome !== null) return outcome;
    throw new Error(`cancel ${keccak256(serialized).slice(0, 10)}… was not confirmed sent`, { cause: err });
  }
}

// ---------------------------------------------------------------------------
// The tick's step.
// ---------------------------------------------------------------------------

/** One network the takeover runs on. */
export interface TakeoverNetwork {
  id: number;
  name: string;
  providers: ProviderList;
}

export interface TakeoverStepDeps {
  record: TakeoverRecord;
  reservations: NonceReservations;
  lease: string;
  acquiredAt: number;
  networks: readonly TakeoverNetwork[];
  /** `NONCE_CHECK_RPCS`, as set. */
  checkRpcsText: string | undefined;
  /** Why the keeper cannot sign now, or null. A takeover never runs while
   *  the keeper is disarmed: nothing signs then, and the networks stay
   *  pending until it is armed. */
  keeperBlocked: () => string | null;
  /** Reconcile one network (the real one builds clients and signs). */
  reconcile: (network: TakeoverNetwork, checkRpcs: readonly string[]) => Promise<ReconcileResult>;
  /** Report a network that could not be reconciled. */
  alert: (network: TakeoverNetwork, reason: string) => Promise<void>;
  now?: () => number;
}

/**
 * The takeover step of a tick: open the acquisition's networks when this
 * claim started it, reconcile each one still pending, and return the networks
 * still pending with the reason, for the fence to refuse signatures there.
 * Never throws: a failure leaves the network pending (refused), which is the
 * safe direction.
 */
export async function runNonceTakeoverStep(deps: TakeoverStepDeps): Promise<Map<number, string>> {
  const now = deps.now ?? Date.now;
  const blocked = new Map<number, string>();
  let pending: Set<number>;
  try {
    // Every tick, not only the claim's: a failed open, or a restart between
    // the claim and the open, must not leave the acquisition with no pending
    // rows (and so signing unreconciled). The insert keeps a row already
    // there, so a reconciled network stays reconciled.
    await deps.record.open(deps.lease, deps.acquiredAt, deps.networks.map((n) => n.id));
    pending = await deps.record.pending(deps.lease, deps.acquiredAt);
  } catch (err) {
    // Unknown whether a takeover is pending: refuse every network this tick.
    const reason = `the nonce takeover record could not be read (${err instanceof Error ? err.name : 'error'})`;
    for (const n of deps.networks) blocked.set(n.id, reason);
    return blocked;
  }
  if (pending.size === 0) return blocked;
  const keeperBlocked = deps.keeperBlocked();
  const checks = readNonceCheckRpcs(deps.checkRpcsText);
  for (const network of deps.networks) {
    if (!pending.has(network.id)) continue;
    if (keeperBlocked !== null) {
      blocked.set(network.id, `the nonce takeover waits: ${keeperBlocked}`);
      continue;
    }
    if ('unread' in checks) {
      blocked.set(network.id, `the nonce takeover cannot read ${NONCE_CHECK_RPCS_VAR}: ${checks.unread}`);
      await deps.alert(network, blocked.get(network.id)!).catch(() => {});
      continue;
    }
    const result = await deps.reconcile(network, checks.rpcs.get(network.id) ?? []).catch(
      (err: unknown): ReconcileResult => ({ ok: false, reason: summarizeFailure(err, 160) }),
    );
    if (!result.ok) {
      blocked.set(network.id, `the nonce takeover is not done: ${result.reason}`);
      await deps.alert(network, result.reason).catch(() => {});
      continue;
    }
    console.log(
      `[keeper] nonce takeover on ${network.name} (${network.id}): mined ${result.mined}, pending ${result.pending}, filled ${
        result.filled.map((f) => `${f.nonce}:${f.outcome}`).join(' ') || 'none'
      }${(result.senders ?? [])
        .map(
          (s) =>
            `; sender ${s.address}: mined ${s.mined}, pending ${s.pending}, filled ${
              s.filled.map((f) => `${f.nonce}:${f.outcome}`).join(' ') || 'none'
            }`,
        )
        .join('')}`,
    );
    try {
      await deps.record.close(deps.lease, deps.acquiredAt, network.id, now());
    } catch (err) {
      blocked.set(network.id, `the nonce takeover could not be recorded done (${err instanceof Error ? err.name : 'error'})`);
    }
  }
  return blocked;
}
