// apps/keeper/src/providers.ts
//
// #4921 — the ONE place the keeper turns a network's chain providers into a
// viem transport. A network's settings name an ordered list of providers
// (`RPC_BASE_SEPOLIA` and the rest, read only by `env.ts`); the chain entry
// carries that list as an opaque `ProviderList`, which nothing but this module
// can read, so a pass cannot build its own `http(url)` (the keeper's lint,
// `scripts/check-provider-builder.mjs`, backs that up).
//
// The rules (design ruling 2026-12-22, `designs/notes/...4921-ruling.md`):
//
// - A SESSION is bound to one provider. A transport fault (a timeout, a
//   connection error, HTTP 429 or 5xx, or the JSON-RPC "limit exceeded"
//   answer) fails the request with the error the provider gave, rests that
//   provider and moves the session's NEXT request to the next one in order.
//   The read that saw the fault is never repeated on another provider: the
//   pass drops what it was deciding and decides again.
// - HTTP 401 or 403 is a configuration fault: the provider rests longer and
//   one ops alert names its position (never its URL).
// - An ANSWER never moves on: a revert, an empty result, a null receipt or
//   "not found" is the chain's answer, passed through untouched.
// - The head never goes backward: the highest block a network has served
//   recently is kept, and a provider answering a head below it by more than
//   the network's tolerance counts as lagging (a fault). A plain session on a
//   network with one served provider has nothing to move to, so it reads as
//   it always has.
// - A DECISION (`ReadSession.decision()`) is bound to the session's provider
//   and pinned to one block: every `latest` read it makes is read at that
//   block, and a fault spends the whole decision.
//
// Stage 1 of #4921 serves only the FIRST provider of each list
// (`SERVED_PROVIDER_LIMIT`): the send path and the confirm read land in
// stages 2 and 3, and until then a second entry is parsed, counted and
// ignored, so no second provider can be armed early.

import {
  createPublicClient,
  http,
  type HttpTransportConfig,
  type PublicClient,
  type Transport,
} from 'viem';
import { SubrequestBudgetExhausted } from './subrequestBudget';

/** How many entries of a list are served. Stage 3 of #4921 lifts it. */
export const SERVED_PROVIDER_LIMIT = 1;

/** How long a provider rests after a transport fault or a lagging head. */
export const FAULT_REST_MS = 60_000;

/** How long a provider rests after refusing the keeper's credentials. */
export const AUTH_REST_MS = 15 * 60_000;

/** One ops alert per provider in this time (seconds), however many sessions see the refusal. */
export const PROVIDER_ALERT_INTERVAL_SEC = 6 * 3600;

/** How long a network's highest served head is remembered. */
export const HEAD_MEMORY_MS = 10 * 60_000;

/** The head lag a network tolerates, in seconds of its blocks. */
const HEAD_TOLERANCE_SEC = 30;

/** A decision's pinned head may be at most this old (seconds, or ten blocks if longer). */
const STALE_HEAD_SEC = 120;

/** Typical block time per network, in seconds. Unlisted networks use 2. */
const BLOCK_TIME_SEC: Readonly<Record<number, number>> = {
  1: 12,
  11155111: 12,
  8453: 2,
  84532: 2,
  10: 2,
  11155420: 2,
  42161: 0.25,
  421614: 0.25,
  56: 0.75,
  97: 0.75,
  1101: 2,
};

function blockTime(chainId: number): number {
  return BLOCK_TIME_SEC[chainId] ?? 2;
}

/** The block lag a network tolerates before a provider counts as lagging. */
export function headToleranceBlocks(chainId: number): bigint {
  return BigInt(Math.ceil(HEAD_TOLERANCE_SEC / blockTime(chainId)));
}

/** How old a decision's pinned head may be, in seconds. */
export function staleHeadSeconds(chainId: number): number {
  return Math.max(STALE_HEAD_SEC, Math.ceil(10 * blockTime(chainId)));
}

// ─── The list ───────────────────────────────────────────────────────

const urlsOf = new WeakMap<ProviderList, readonly string[]>();

/**
 * A network's ordered providers. Only this module reads the URLs: a URL can
 * carry an API key, and a pass holding one could build its own transport.
 * Positions are 1-based in every line the keeper writes.
 */
export class ProviderList {
  /** The network the list serves. */
  readonly chainId: number;
  /** Entries the settings name. */
  readonly configured: number;
  /** Entries the keeper serves (at most {@link SERVED_PROVIDER_LIMIT}). */
  readonly served: number;

  private constructor(chainId: number, urls: readonly string[], limit: number) {
    this.chainId = chainId;
    this.configured = urls.length;
    this.served = Math.min(urls.length, limit);
    urlsOf.set(this, urls.slice(0, this.served));
  }

  /** @internal Built by {@link parseProviderList} only. */
  static build(chainId: number, urls: readonly string[], limit: number): ProviderList {
    return new ProviderList(chainId, urls, limit);
  }

  /** No URL ever reaches a log line through the list itself. */
  toJSON(): { chainId: number; configured: number; served: number } {
    return { chainId: this.chainId, configured: this.configured, served: this.served };
  }

  toString(): string {
    return `providers(${this.chainId}: ${this.served} of ${this.configured} served)`;
  }
}

/**
 * The list a setting names: URLs separated by whitespace or commas, in order.
 * An unset or empty setting is no list. `limit` is a test seam: the keeper
 * always serves {@link SERVED_PROVIDER_LIMIT}.
 */
export function parseProviderList(chainId: number, raw: string | undefined, limit = SERVED_PROVIDER_LIMIT): ProviderList | null {
  if (typeof raw !== 'string') return null;
  const urls = raw
    .split(/[\s,]+/)
    .map((u) => u.trim())
    .filter((u) => u !== '');
  if (urls.length === 0) return null;
  return ProviderList.build(chainId, urls, limit);
}

function urls(list: ProviderList): readonly string[] {
  const u = urlsOf.get(list);
  if (!u || u.length === 0) throw new Error(`${list}: no provider`);
  return u;
}

// ─── Health, shared by every session in the process ─────────────────

type Rest = { untilMs: number; kind: 'fault' | 'auth'; why: string };

const rests = new Map<string, Rest>();
/** When each provider's credentials alert was last handed to the sink. Kept
 *  apart from the rest, which every further refusal extends: the sink is asked
 *  again while refusals go on, so an alert that failed to deliver is retried
 *  (the sink itself holds back a repeat of a delivered one). */
const authAlertedAt = new Map<string, number>();
const heads = new Map<number, { block: bigint; atMs: number }>();

let alertSink: (chainId: number, position: number, line: string) => void | Promise<void> = (chainId, _position, line) => {
  // eslint-disable-next-line no-console
  console.error(`[providers] ${chainId}: ${line}`);
};

/** Where a provider's configuration fault is reported (the tick wires the ops channel). */
export function setProviderAlertSink(sink: (chainId: number, position: number, line: string) => void | Promise<void>): void {
  alertSink = sink;
}

/** Test seam: forget every rest and head. */
export function resetProviderHealth(): void {
  rests.clear();
  authAlertedAt.clear();
  heads.clear();
}

function restKey(chainId: number, position: number): string {
  return `${chainId}:${position}`;
}

function rest(chainId: number, position: number, kind: Rest['kind'], why: string, now: number): void {
  const ms = kind === 'auth' ? AUTH_REST_MS : FAULT_REST_MS;
  const key = restKey(chainId, position);
  rests.set(key, { untilMs: now + ms, kind, why });
  const alertedAt = authAlertedAt.get(key);
  if (kind === 'auth' && (alertedAt === undefined || now - alertedAt >= AUTH_REST_MS)) {
    authAlertedAt.set(key, now);
    void Promise.resolve(
      alertSink(chainId, position + 1, `provider ${position + 1} refused the keeper's credentials (${why}); it is tried last for ${AUTH_REST_MS / 60_000} minutes. Check that provider's key on the machine.`),
    ).catch(() => {});
  }
}

/**
 * The provider a new session binds to: the first in order that is not
 * resting. With every provider resting, the one whose rest ends first (a
 * credentials rest last): trying it beats refusing every read, and a pass
 * skips by its own reason when it fails again.
 */
function pick(list: ProviderList, now: number): number {
  const n = urls(list).length;
  let best = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let i = 0; i < n; i++) {
    const r = rests.get(restKey(list.chainId, i));
    if (!r || r.untilMs <= now) return i;
    const score = r.untilMs + (r.kind === 'auth' ? AUTH_REST_MS : 0);
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/** The highest head a network served recently, or null. */
export function recordedHead(chainId: number, now = Date.now()): bigint | null {
  const h = heads.get(chainId);
  if (!h || now - h.atMs > HEAD_MEMORY_MS) return null;
  return h.block;
}

/** Records a served head; returns the lag below the recorded one when it is beyond tolerance. */
function noteHead(chainId: number, block: bigint, now: number): bigint | null {
  const prior = recordedHead(chainId, now);
  if (prior !== null && block + headToleranceBlocks(chainId) < prior) return prior - block;
  if (prior === null || block >= prior) heads.set(chainId, { block, atMs: now });
  return null;
}

// ─── Faults ─────────────────────────────────────────────────────────

/**
 * A provider that answered from behind, or a read asked of a decision whose
 * provider already faulted. (A request the provider did not answer fails with
 * viem's own error, so every caller that tells a timeout from a refusal still
 * can.) The message names the provider's position, never its URL.
 */
export class ProviderFault extends Error {
  readonly chainId: number;
  /** 1-based. */
  readonly position: number;
  readonly kind: 'lagging' | 'spent';
  constructor(chainId: number, index: number, kind: ProviderFault['kind'], why: string, cause?: unknown) {
    super(`network ${chainId} provider ${index + 1} ${why}`, cause === undefined ? undefined : { cause });
    this.name = 'ProviderFault';
    this.chainId = chainId;
    this.position = index + 1;
    this.kind = kind;
  }
  /** What `summarizeFailure` prints. */
  get shortMessage(): string {
    return this.message;
  }
}

type Classified = { kind: 'answer' } | { kind: 'fault' | 'auth'; why: string };

/** Transport fault, credentials fault, or not the provider's fault: the
 *  chain's answer, or a request the keeper's own subrequest budget refused
 *  before it left (viem reports that as a failed connection). */
export function classifyProviderError(err: unknown): Classified {
  if (!(err instanceof Error)) return { kind: 'answer' };
  for (let e: unknown = err, i = 0; e && i < 8; e = (e as { cause?: unknown }).cause, i += 1) {
    if (e instanceof SubrequestBudgetExhausted) return { kind: 'answer' };
  }
  if (err.name === 'TimeoutError') return { kind: 'fault', why: 'timed out' };
  if (err.name === 'LimitExceededRpcError') return { kind: 'fault', why: 'answered "limit exceeded"' };
  // Some providers answer HTTP 200 with a JSON-RPC error whose code is 429.
  if ((err as { code?: unknown }).code === 429) return { kind: 'fault', why: 'answered code 429' };
  if (err.name === 'HttpRequestError') {
    const status = (err as { status?: number }).status;
    if (status === 401 || status === 403) return { kind: 'auth', why: `HTTP ${status}` };
    if (status === undefined) return { kind: 'fault', why: 'connection failed' };
    if (status === 429 || status >= 500) return { kind: 'fault', why: `HTTP ${status}` };
  }
  return { kind: 'answer' };
}

// ─── Sessions ───────────────────────────────────────────────────────

/** Transport settings a session passes to its provider's HTTP transport. */
export type ProviderTransportOptions = Pick<HttpTransportConfig, 'fetchFn' | 'timeout' | 'retryCount' | 'retryDelay'>;

type Request = { method: string; params?: unknown };
type RequestFn = (args: Request) => Promise<unknown>;

/** Whether `method` hands the network a transaction. */
const isSend = (method: string): boolean => method.startsWith('eth_send');

/** One session: its list, and the provider it holds until a fault. */
class Binding {
  /** The provider held, or null before the first request and after a fault. */
  held: number | null = null;
  /** The span in force ({@link SendSession.hold}), or null. */
  #span: Span | null = null;
  readonly #requests = new Map<number, RequestFn>();

  constructor(
    readonly list: ProviderList,
    readonly options: ProviderTransportOptions | undefined,
    readonly now: () => number,
  ) {}

  hold(): number {
    return (this.held ??= pick(this.list, this.now()));
  }

  /** Binds every request to the provider held now until released. */
  span(): { readonly position: number; release(): void } {
    const before = this.#span;
    const mine: Span = { index: before?.index ?? this.hold(), spent: null, before, released: false };
    this.#span = mine;
    return {
      position: mine.index,
      release: () => {
        mine.released = true;
        // Holds may be let go in any order: one already released is never put
        // back in force.
        while (this.#span?.released) this.#span = this.#span.before;
      },
    };
  }

  /** Lets go of `index`, unless the session has already moved on from it. */
  release(index: number): void {
    if (this.held === index) this.held = null;
  }

  /** Rests a provider that serves an old head, and returns the refusal. */
  lagging(index: number, why: string): ProviderFault {
    rest(this.list.chainId, index, 'fault', why, this.now());
    this.release(index);
    return new ProviderFault(this.list.chainId, index, 'lagging', why);
  }

  /** One request on one named provider. A fault rests it; the error is the provider's own. */
  async ask(index: number, args: Request): Promise<unknown> {
    let request = this.#requests.get(index);
    if (!request) {
      const transport = http(urls(this.list)[index], this.options)({});
      // viem asks for no retry on a send per request, an option that ends at
      // the session's own transport; it is given again here, to the transport
      // that would retry. A repeated send could be refused after the first
      // one was relayed, and its refusal read as the send's outcome.
      const send = transport.request as (a: Request, o?: { retryCount: number }) => Promise<unknown>;
      request = (a) => (isSend(a.method) ? send(a, { retryCount: 0 }) : send(a));
      this.#requests.set(index, request);
    }
    try {
      return await request(args);
    } catch (err) {
      const c = classifyProviderError(err);
      if (c.kind !== 'answer') {
        rest(this.list.chainId, index, c.kind, c.why, this.now());
        this.release(index);
      }
      throw err;
    }
  }

  /** A plain session's request, on the provider it holds. */
  readonly request: RequestFn = async (args) => {
    const span = this.#span;
    if (span === null) return this.#serve(this.hold(), args);
    if (span.spent) throw spentFault(this.list.chainId, span.index, span.spent.by);
    try {
      return await this.#serve(span.index, args);
    } catch (err) {
      if (err instanceof ProviderFault || classifyProviderError(err).kind !== 'answer') span.spent ??= { by: err };
      throw err;
    }
  };

  async #serve(index: number, args: Request): Promise<unknown> {
    const result = await this.ask(index, args);
    const head = headIn(args, result);
    if (head !== null) {
      const lag = noteHead(this.list.chainId, head, this.now());
      if (lag !== null && this.list.served > 1) throw this.lagging(index, behind(lag));
    }
    return result;
  }
}

/** One provider for a run of requests; `spent` once it faulted. */
type Span = { readonly index: number; spent: { by: unknown } | null; readonly before: Span | null; released: boolean };

function spentFault(chainId: number, index: number, by: unknown): ProviderFault {
  return new ProviderFault(chainId, index, 'spent', 'faulted earlier in this decision', by);
}

/** The head a request asked for and got, or null when it asked for none. */
function headIn(args: Request, result: unknown): bigint | null {
  if (args.method === 'eth_blockNumber') return typeof result === 'string' ? BigInt(result) : null;
  if (args.method !== 'eth_getBlockByNumber' || !Array.isArray(args.params) || args.params[0] !== 'latest') return null;
  const n = (result as { number?: unknown } | null)?.number;
  return typeof n === 'string' ? BigInt(n) : null;
}

function behind(lag: bigint): string {
  return `serves a head ${lag} blocks behind the network's recent head`;
}

/**
 * The transport object is given to viem as it is, not through viem's
 * `createTransport`: that would retry the request again on top of the
 * provider transport's own retries, and wrap its errors a second time. It
 * carries no URL.
 */
function transportOf(request: RequestFn, sendSession?: SendSession): Transport {
  return () => ({
    config: { key: 'keeperProvider', name: 'Keeper provider session', type: 'keeperProvider', request: request as never, retryCount: 0 },
    request: request as never,
    ...(sendSession ? { value: { keeperSendSession: sendSession } } : {}),
  });
}

/** Methods whose last positional parameter is a block tag, and its index. */
const BLOCK_PARAM: Readonly<Record<string, number>> = {
  eth_call: 1,
  eth_getBalance: 1,
  eth_getCode: 1,
  eth_getTransactionCount: 1,
  eth_getStorageAt: 2,
};

function pinParams(method: string, params: unknown, hex: string): unknown {
  if (!Array.isArray(params)) return params;
  const at = BLOCK_PARAM[method];
  if (at !== undefined) {
    const tag = params[at];
    if (tag === undefined || tag === 'latest') {
      const out = params.slice();
      out[at] = hex;
      return out;
    }
    return params;
  }
  if (method === 'eth_getBlockByNumber' && params[0] === 'latest') return [hex, ...params.slice(1)];
  if (method === 'eth_getLogs' && params[0] && typeof params[0] === 'object') {
    const f = params[0] as Record<string, unknown>;
    if (f.toBlock === 'latest' || (f.toBlock === undefined && f.blockHash === undefined)) return [{ ...f, toBlock: hex }, ...params.slice(1)];
  }
  return params;
}

/** A read session: one provider for every request, until a fault moves it on. */
export interface ReadSession {
  readonly client: PublicClient;
  /** A client bound to the provider this session holds now, and pinned to one block. */
  decision(): PublicClient;
}

/** A session over `list`. `now` is a test seam. */
export function readSession(list: ProviderList, options?: ProviderTransportOptions, now: () => number = Date.now): ReadSession {
  const session = new Binding(list, options, now);
  return {
    client: createPublicClient({ transport: transportOf(session.request) }) as PublicClient,
    decision: () => createPublicClient({ transport: transportOf(decisionRequest(session)) }) as PublicClient,
  };
}

/** A plain client over `list`: {@link readSession}'s client. */
export function readClient(list: ProviderList, options?: ProviderTransportOptions): PublicClient {
  return readSession(list, options).client;
}

/**
 * What a send needs to know of the provider session under its wallet
 * (`publicSends.ts` holds the send rules themselves).
 */
export interface SendSession {
  /** How many providers the network serves. */
  readonly served: number;
  /** The provider the session holds now, as an index that means nothing outside comparison. */
  position(): number;
  /**
   * Hold the session to one provider until `release()`: a send's nonce, gas
   * and fees come from one provider or from none. A fault inside the span
   * fails every later request of it.
   */
  hold(): { readonly position: number; release(): void };
}

/** A client whose transport is not the builder's (a test's) has one provider and nothing to hold. */
const ONE_PROVIDER: SendSession = { served: 1, position: () => 0, hold: () => ({ position: 0, release: () => {} }) };

/** The send session under `client`'s transport. */
export function sendSessionOf(client: { transport?: unknown }): SendSession {
  return (client.transport as { keeperSendSession?: SendSession } | undefined)?.keeperSendSession ?? ONE_PROVIDER;
}

/**
 * The transport a wallet client sends through: the same session rules as a
 * read, the provider's own errors, which the submission queue reads to tell a
 * refused send from one that may have been relayed, and the session itself
 * ({@link sendSessionOf}) for the send rules in `publicSends.ts`.
 */
export function sendTransport(list: ProviderList, options?: ProviderTransportOptions): Transport {
  const session = new Binding(list, options, Date.now);
  return transportOf(session.request, { served: list.served, position: () => session.hold(), hold: () => session.span() });
}

/** One decision's requests: one provider, one block, spent by its first fault. */
function decisionRequest(session: Binding): RequestFn {
  const { list, now } = session;
  const index = session.hold();
  let spent: { by: unknown } | null = null;
  let pin: Promise<string> | null = null;

  const ask: RequestFn = async (args) => {
    if (spent) throw spentFault(list.chainId, index, spent.by);
    try {
      return await session.ask(index, args);
    } catch (err) {
      if (classifyProviderError(err).kind !== 'answer') spent ??= { by: err };
      throw err;
    }
  };

  const readPin = async (): Promise<string> => {
    const head = (await ask({ method: 'eth_getBlockByNumber', params: ['latest', false] })) as { number?: unknown; timestamp?: unknown } | null;
    if (typeof head?.number !== 'string' || typeof head.timestamp !== 'string') {
      throw new Error(`network ${list.chainId} provider ${index + 1} gave no head block`);
    }
    const lag = noteHead(list.chainId, BigInt(head.number), now());
    const ageSec = Math.floor(now() / 1000) - Number(BigInt(head.timestamp));
    const why = lag !== null ? behind(lag) : ageSec > staleHeadSeconds(list.chainId) ? `serves a head block ${ageSec}s old` : null;
    if (why === null) return head.number;
    const fault = session.lagging(index, why);
    spent ??= { by: fault };
    throw fault;
  };

  return async (args) => {
    const block = await (pin ??= readPin());
    if (args.method === 'eth_blockNumber') return block;
    return ask({ ...args, params: pinParams(args.method, args.params, block) });
  };
}

/** How long a readiness check waits for an endpoint's chain id. */
const RPC_TIMEOUT_MS = 10_000;

/** Whether the endpoint at `url` answers as network `expected`: null when it
 *  does, else what is wrong. Never names the URL. */
export async function rpcChainProblem(url: string, expected: number, fetchFn: typeof fetch = fetch): Promise<string | null> {
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!res.ok) return `answered HTTP ${res.status}`;
    const body = (await res.json()) as { result?: unknown };
    if (typeof body.result !== 'string') return 'gave no chain id';
    const got = Number.parseInt(body.result, 16);
    return got === expected ? null : `names chain ${got}`;
  } catch (err) {
    return `did not answer (${err instanceof Error && err.name === 'TimeoutError' ? 'timed out' : 'request failed'})`;
  }
}

/** {@link rpcChainProblem} for each served provider, in order. */
export function providerChainProblems(list: ProviderList, expected: number, fetchFn?: typeof fetch): Promise<(string | null)[]> {
  return Promise.all(urls(list).map((url) => rpcChainProblem(url, expected, fetchFn)));
}
