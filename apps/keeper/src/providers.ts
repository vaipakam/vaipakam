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
// - An ATTEMPT (`openAttempt`, run by `attempt.ts`) is one judgement and the
//   send it leads to: from its first read to its signature it stays on one
//   provider, its wallet included, and the first fault anywhere in it spends
//   all of it. Its final gate (`attemptGate`) is a decision whose block is
//   never below a head the attempt already saw.
//
// Stage 1 of #4921 serves only the FIRST provider of each list
// (`SERVED_PROVIDER_LIMIT`): the send path and the confirm read land in
// stages 2 and 3, and until then a second entry is parsed, counted and
// ignored, so no second provider can be armed early.

import {
  createPublicClient,
  http,
  type Hex,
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

/**
 * One attempt's state, shared by its read client and its wallet: the provider
 * it stays on, whether a request of it faulted, and how far it got.
 */
class AttemptState {
  readonly span: Span;
  /** The highest head the attempt saw, or null while it has read none. */
  head: bigint | null = null;
  /** Whether a send of the attempt was signed: from there the send rules
   *  apply, and the attempt is never made again. */
  signed = false;

  constructor(
    readonly chainId: number,
    index: number,
  ) {
    this.span = { index, cell: { spent: null }, before: null, released: false };
  }

  /** The bytes are signed: the broadcast and what follows it may move on. */
  sign(): void {
    this.signed = true;
    this.span.released = true;
  }

  /** Back to the one provider for a further send, unless it faulted since. */
  prepare(): void {
    const { spent } = this.span.cell;
    if (spent) throw spentFault(this.chainId, this.span.index, spent.by);
    this.span.released = false;
  }

  saw(head: bigint): void {
    if (this.head === null || head > this.head) this.head = head;
  }
}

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
    /** The attempt this session is part of, or null. */
    readonly attempt: AttemptState | null = null,
  ) {
    if (attempt) this.held = attempt.span.index;
  }

  /** The provider held once nothing binds the session. */
  hold(): number {
    return (this.held ??= pick(this.list, this.now()));
  }

  /** The hold in force: the innermost one not released, the attempt's last. */
  #inForce(): Span | null {
    // Holds may be let go in any order: one already released is never put
    // back in force.
    while (this.#span?.released) this.#span = this.#span.before;
    if (this.#span) return this.#span;
    return this.attempt && !this.attempt.span.released ? this.attempt.span : null;
  }

  /** The provider the next request goes to. */
  position(): number {
    return this.#inForce()?.index ?? this.hold();
  }

  /** Binds every request to the provider held now until released. A hold
   *  inside another is part of it: a fault in either spends both. */
  span(): Span & { release(): void } {
    const outer = this.#inForce();
    const mine: Span = { index: outer?.index ?? this.hold(), cell: outer?.cell ?? { spent: null }, before: this.#span, released: false };
    this.#span = mine;
    return Object.assign(mine, { release: () => void (mine.released = true) });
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
  async ask(index: number, asked: Request): Promise<unknown> {
    const args = ownFigures(asked);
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
        // After the signature nothing holds the attempt, but a further send
        // of it still needs the provider that judged it.
        if (this.attempt?.span.index === index) this.attempt.span.cell.spent ??= { by: err };
      }
      throw err;
    }
  }

  /** A plain session's request, on the provider it holds. */
  readonly request: RequestFn = async (args) => {
    const span = this.#inForce();
    if (span === null) return this.#serve(this.hold(), args);
    if (span.cell.spent) throw spentFault(this.list.chainId, span.index, span.cell.spent.by);
    try {
      return await this.#serve(span.index, args);
    } catch (err) {
      if (err instanceof ProviderFault || classifyProviderError(err).kind !== 'answer') span.cell.spent ??= { by: err };
      throw err;
    }
  };

  async #serve(index: number, args: Request): Promise<unknown> {
    const result = await this.ask(index, args);
    const head = headIn(args, result);
    if (head !== null) {
      const lag = noteHead(this.list.chainId, head, this.now());
      if (lag !== null && this.list.served > 1) throw this.lagging(index, behind(lag));
      this.attempt?.saw(head);
    }
    return result;
  }
}

/** One provider for a run of requests. `cell.spent` is set once it faulted,
 *  and is shared by the holds inside it. */
type Span = { readonly index: number; readonly cell: { spent: { by: unknown } | null }; readonly before: Span | null; released: boolean };

/**
 * Keeps two figures out of a provider's choice. A gas estimate names the
 * block it is made at, `latest`, which a node otherwise picks itself. And no
 * provider fills a transaction in (`eth_fillTransaction`, which viem tries
 * before its own estimate): it would set the gas and the fees from a block
 * nobody named. The refusal is the standard "method not found", on which
 * viem prepares the transaction itself.
 */
function ownFigures(args: Request): Request {
  if (args.method === 'eth_fillTransaction') {
    throw Object.assign(new Error('eth_fillTransaction is not available: the keeper names its own gas and fees'), { code: -32601 });
  }
  if (args.method === 'eth_estimateGas' && Array.isArray(args.params) && args.params.length === 1) {
    return { ...args, params: [args.params[0], 'latest'] };
  }
  return args;
}

function spentFault(chainId: number, index: number, by: unknown): ProviderFault {
  return new ProviderFault(chainId, index, 'spent', 'faulted earlier in this decision or attempt', by);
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
function transportOf(request: RequestFn, sendSession?: SendSession, session?: Binding): Transport {
  if (session) sessions.set(request, session);
  return () => ({
    config: { key: 'keeperProvider', name: 'Keeper provider session', type: 'keeperProvider', request: request as never, retryCount: 0 },
    request: request as never,
    ...(sendSession ? { value: { keeperSendSession: sendSession } } : {}),
  });
}

/** The session behind a client's transport, by the transport's own request. */
const sessions = new WeakMap<object, Binding>();

function sessionOf(client: { transport?: unknown }): Binding | undefined {
  const request = (client.transport as { request?: unknown } | undefined)?.request;
  return typeof request === 'function' ? sessions.get(request) : undefined;
}

/**
 * Methods whose last positional parameter is a block tag, and its index.
 * `eth_estimateGas` is left out on purpose: a decision's pin answers for a
 * block already past, and an estimate must see the newest one, since it is
 * the last check before a signature and sets the gas limit.
 */
const BLOCK_PARAM: Readonly<Record<string, number>> = {
  eth_call: 1,
  eth_getBalance: 1,
  eth_getCode: 1,
  eth_getTransactionCount: 1,
  eth_getStorageAt: 2,
  eth_simulateV1: 1,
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
    client: createPublicClient({ transport: transportOf(session.request, undefined, session) }) as PublicClient,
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
  /** The provider the session's next request goes to, as an index that means nothing outside comparison. */
  position(): number;
  /**
   * Hold the session to one provider until `release()`: a send's nonce, gas
   * and fees come from one provider or from none. A fault inside the span
   * fails every later request of it.
   */
  hold(): { readonly position: number; release(): void };
  /**
   * {@link SendSession.hold} for a send about to be prepared. In an attempt it
   * is the attempt's own provider, or a refusal once that one faulted.
   */
  prepare(): { readonly position: number; release(): void };
  /** The send's bytes are signed: an attempt's hold ends here. */
  signed(): void;
  /** Whether the session's attempt may send nothing more: a request of it
   *  faulted, or it signed a send. Always false outside an attempt. */
  over(): boolean;
  /** What stands for the session's attempt, or null: the same object under
   *  its read client and its wallet. */
  readonly attempt: object | null;
}

/** A client whose transport is not the builder's (a test's) has one provider and nothing to hold. */
const ONE_PROVIDER: SendSession = {
  served: 1,
  position: () => 0,
  hold: () => ({ position: 0, release: () => {} }),
  prepare: () => ({ position: 0, release: () => {} }),
  signed: () => {},
  over: () => false,
  attempt: null,
};

/** The send session under `client`'s transport. */
export function sendSessionOf(client: { transport?: unknown }): SendSession {
  return (client.transport as { keeperSendSession?: SendSession } | undefined)?.keeperSendSession ?? ONE_PROVIDER;
}

/** The send rules' view of `session`. */
function sendSessionFor(session: Binding): SendSession {
  const hold = () => {
    const span = session.span();
    return { position: span.index, release: () => span.release() };
  };
  return {
    served: session.list.served,
    position: () => session.position(),
    hold,
    prepare: () => {
      session.attempt?.prepare();
      return hold();
    },
    signed: () => session.attempt?.sign(),
    over: () => session.attempt !== null && (session.attempt.signed || session.attempt.span.cell.spent !== null),
    attempt: session.attempt,
  };
}

/**
 * The transport a wallet client sends through: the same session rules as a
 * read, the provider's own errors, which the submission queue reads to tell a
 * refused send from one that may have been relayed, and the session itself
 * ({@link sendSessionOf}) for the send rules in `publicSends.ts`. Given the
 * client an attempt reads through (`of`), the wallet is part of that attempt.
 */
export function sendTransport(list: ProviderList, options?: ProviderTransportOptions, of?: { transport?: unknown }): Transport {
  const attempt = (of && sessionOf(of)?.attempt) ?? null;
  if (attempt && attempt.chainId !== list.chainId) throw new Error(`${list}: the attempt is on network ${attempt.chainId}`);
  const session = new Binding(list, options, Date.now, attempt);
  return transportOf(session.request, sendSessionFor(session), session);
}

// ─── Attempts ───────────────────────────────────────────────────────

/** One attempt on one provider. `attempt.ts` is what passes use. */
export interface OpenAttempt {
  /** Every read of the attempt goes through this client. */
  readonly client: PublicClient;
  /**
   * The attempt to make instead of this one, on another provider: only when a
   * request of this one faulted, whoever caught the error, nothing was signed
   * and another provider would serve now. Null otherwise.
   */
  next(): OpenAttempt | null;
}

/** An attempt over the same providers and settings as `from`'s session, or
 *  null when `from` is already in one, or the builder did not make its
 *  transport (a test's). */
export function openAttempt(from: { transport?: unknown }): OpenAttempt | null {
  const parent = sessionOf(from);
  if (!parent || parent.attempt) return null;
  const { list, options, now } = parent;
  const open = (): OpenAttempt => {
    const state = new AttemptState(list.chainId, pick(list, now()));
    const session = new Binding(list, options, now, state);
    return {
      client: createPublicClient({ transport: transportOf(session.request, sendSessionFor(session), session) }) as PublicClient,
      next: () => (state.span.cell.spent && !state.signed && pick(list, now()) !== state.span.index ? open() : null),
    };
  };
  return open();
}

/**
 * The attempt's final gate: a decision on its provider, pinned to one block
 * that is never below a head the attempt already saw. `client` is the
 * attempt's own; null when the builder did not make its transport.
 */
export function attemptGate(client: { transport?: unknown }): PublicClient | null {
  const session = sessionOf(client);
  if (!session) return null;
  if (!session.attempt || session.attempt.head === null) {
    throw new Error(`network ${session.list.chainId}: a final gate needs an attempt that read its opening head`);
  }
  return decisionOn(client);
}

/** One decision over `client`'s session, for reads judged together; null when
 *  the builder did not make its transport. */
export function decisionOn(client: { transport?: unknown }): PublicClient | null {
  const session = sessionOf(client);
  return session ? (createPublicClient({ transport: transportOf(decisionRequest(session)) }) as PublicClient) : null;
}

/** One decision's requests: one provider, one block, spent by its first
 *  fault. Inside an attempt, a fault spends the attempt, and no tolerance
 *  applies to a head below one it saw: the head is asked for once more, then
 *  the provider counts as lagging. */
function decisionRequest(session: Binding): RequestFn {
  const { list, now, attempt } = session;
  const index = session.position();
  const cell: Span['cell'] = attempt ? attempt.span.cell : { spent: null };
  let pin: Promise<string> | null = null;

  const ask: RequestFn = async (args) => {
    if (cell.spent) throw spentFault(list.chainId, index, cell.spent.by);
    try {
      return await session.ask(index, args);
    } catch (err) {
      if (classifyProviderError(err).kind !== 'answer') cell.spent ??= { by: err };
      throw err;
    }
  };

  const readHead = async (): Promise<{ number: Hex; block: bigint; ageSec: number }> => {
    const head = (await ask({ method: 'eth_getBlockByNumber', params: ['latest', false] })) as { number?: unknown; timestamp?: unknown } | null;
    if (typeof head?.number !== 'string' || typeof head.timestamp !== 'string') {
      throw new Error(`network ${list.chainId} provider ${index + 1} gave no head block`);
    }
    return { number: head.number as Hex, block: BigInt(head.number), ageSec: Math.floor(now() / 1000) - Number(BigInt(head.timestamp)) };
  };

  const readPin = async (): Promise<string> => {
    const floor = attempt?.head ?? null;
    let head = await readHead();
    if (floor !== null && head.block < floor) head = await readHead();
    const lag = noteHead(list.chainId, head.block, now());
    const why =
      lag !== null
        ? behind(lag)
        : floor !== null && head.block < floor
          ? `serves a head ${floor - head.block} blocks behind one it gave earlier in this attempt`
          : head.ageSec > staleHeadSeconds(list.chainId)
            ? `serves a head block ${head.ageSec}s old`
            : null;
    if (why === null) {
      attempt?.saw(head.block);
      return head.number;
    }
    const fault = session.lagging(index, why);
    cell.spent ??= { by: fault };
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
