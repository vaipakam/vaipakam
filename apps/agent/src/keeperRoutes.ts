/**
 * #1722 — the routes the keeper reaches the agent's Telegram state through.
 *
 * The Telegram links and LOCK requests live in the agent's own Durable Object
 * (`telegramState/`), which no D1 binding or token reaches. The keeper still
 * needs four things from them, and gets each through one route here:
 *
 *   POST /keeper/lock/poll     the open LOCK requests on a chain, oldest first
 *                              (and, by asking, says a keeper is working them)
 *   POST /keeper/lock/pending  the wallets with an open request made since a time
 *   POST /keeper/lock/handled  how a wallet's requests ended; the agent records
 *                              it and tells the chat the wallet is linked to
 *   POST /keeper/alerts        owner alerts, as data (`TelegramAlert`); the agent
 *                              renders each from the shared catalogues and sends
 *                              it to the chat linked to the wallet and, where
 *                              the keeper asks for it, as a Push notification
 *
 * AUTHORITY. Every route needs `Authorization: Bearer <KEEPER_AGENT_TOKEN>`,
 * compared in constant time. With no token configured every route answers 503:
 * the routes fail closed, never open. The token can make the agent send only
 * the protocol's own fixed wording (`@vaipakam/lib/telegramAlerts/message`),
 * to chats the owners linked themselves and by Push to wallets that opted in;
 * it cannot read a chat id, a language or an opt-in, link or unlink anything,
 * or record a LOCK.
 *
 * THE DIAMOND FENCE. Each request names the Diamond the keeper is serving on
 * that chain, and the agent refuses one that is not the Diamond in its own
 * deployment bundle (409). This stands in for the epoch guard the keeper put
 * on its D1 writes (`epochFence.ts`): a keeper still serving a retired
 * Diamond cannot answer a LOCK made under the new one, or alert an owner
 * about a loan id that now belongs to someone else.
 */
import {
  parseAddressedAlert,
  renderTelegramAlert,
  LOCK_OUTCOMES,
  type AddressedAlert,
  type LockOutcomeKind,
} from '@vaipakam/lib/telegramAlerts/message';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { readJsonBody } from '@vaipakam/lib/requestBody';
import type { LocaleReader } from './alertChannelChange';
import { phraseCopy } from './i18n';
import type { GraceHandoff } from '@vaipakam/lib/graceRelay';
import type { AlertChannelResult, OwnerAlertPush } from './ownerAlertPush';
import { PUSH_REQUEST_TIMEOUT_MS } from '@vaipakam/push';
import { TELEGRAM_REQUEST_TIMEOUT_MS, type TelegramOutcome } from './telegram';
import type { KeeperStatePort } from './telegramLinks';
import type { ChainDeployment } from './telegramState/store';

/** Largest request body read, in bytes. */
export const KEEPER_BODY_MAX = 64 * 1024;
/** Most LOCK requests one poll returns. */
export const KEEPER_POLL_MAX = 50;
/** Most alerts one request carries. */
export const KEEPER_ALERTS_MAX = 25;
/**
 * How long after an alert request arrives a channel may still START a send.
 * One send ends within five seconds, so the route answers for both channels
 * inside the ten seconds the keeper waits (`AGENT_REQUEST_TIMEOUT_MS` in the
 * keeper). An alert not started by then answers `retry`: it was not sent, and
 * the keeper keeps the answers of those that were. The same holds while an
 * alert is still being prepared: the window is read again right before each
 * send, and a channel that has not finished when the last send must have
 * ended is answered for ({@link inTime}).
 */
export const KEEPER_SEND_WINDOW_MS = 4_000;
/** The longest one send takes, on either channel. */
const SEND_LIMIT_MS = Math.max(TELEGRAM_REQUEST_TIMEOUT_MS, PUSH_REQUEST_TIMEOUT_MS);

/** What a channel did with one message, in the keeper's own terms
 *  (`alertDelivery.ts`): `sent`, `retry` (refused for now, nothing
 *  answered, or this agent's own settings are missing or malformed), `refused`
 *  (refused for good, or the alert was malformed), `off` (no chat linked or no
 *  Push opt-in, or Push not asked for). For Push, `refused` also says this
 *  deployment sends no Push at all. `off` and `refused` let the keeper pass an
 *  alert over, so a fault of ours never answers either. */
export type KeeperChannelResult = AlertChannelResult;

/** An outcome the keeper records without a message (a request found more
 *  than a day late is dropped silently). */
const SILENT_OUTCOMES = ['dropped-old'] as const;

export interface KeeperRouteDeps {
  /** `KEEPER_AGENT_TOKEN`; undefined when not configured. */
  token: string | undefined;
  state: KeeperStatePort;
  locales: LocaleReader;
  /** Send one Telegram message; undefined when this agent has no bot token. */
  send: ((chatId: string, text: string) => Promise<TelegramOutcome>) | undefined;
  /** Send one alert by Push, to a recipient that opted in; never throws. */
  push: OwnerAlertPush;
  /** The Diamond this agent's bundle names for a chain, or null. */
  diamondOf: (chainId: number) => string | null;
  /** A chain's display name. */
  chainName: (chainId: number) => string;
  /** The app's origin, from this agent's configuration. */
  appOrigin: string;
  /** Unix seconds now. */
  now: () => number;
  /** #3334 — submit a grace-period sale order to the order relay by order
   *  hash (`graceSaleRelay.ts`); undefined when this agent cannot. */
  graceRelay?: (req: { chainId: number; loanId: bigint; orderHash: `0x${string}` }) => Promise<Omit<GraceHandoff, 'orderHash'>>;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const NAME = /^[A-Za-z0-9_]{1,64}$/;
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const UINT_DEC = /^[0-9]{1,78}$/;

const isInt = (v: unknown, min: number, max: number): v is number =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

/** The keeper routes' paths. */
export function isKeeperPath(path: string): boolean {
  return path.startsWith('/keeper/');
}

/** Answer a keeper route, or null when `path` is not one. */
export async function handleKeeperRoute(req: Request, path: string, d: KeeperRouteDeps): Promise<Response | null> {
  if (!isKeeperPath(path)) return null;
  if (req.method !== 'POST') return reply({ error: 'method-not-allowed' }, 405);
  if (!d.token) return reply({ error: 'keeper-route-not-configured' }, 503);
  if (!(await bearerMatches(req.headers.get('Authorization'), d.token))) return reply({ error: 'unauthorized' }, 401);

  const body = await readBody(req);
  if (body instanceof Response) return body;
  const chainId = body.chainId;
  if (!isInt(chainId, 1, 2 ** 40)) return reply({ error: 'bad-chain' }, 400);
  const fence = fenceRefusal(chainId, body.diamond, d);
  if (fence) return fence;
  // The fence passed, so the body's Diamond IS the agent's own for the chain.
  // LOCK state is read and written for that deployment only.
  const dep: ChainDeployment = { chainId, diamond: (body.diamond as string).toLowerCase() };

  switch (path) {
    case '/keeper/lock/poll':
      return lockPoll(dep, body, d);
    case '/keeper/lock/pending':
      return lockPending(dep, body, d);
    case '/keeper/lock/handled':
      return lockHandled(dep, body, d);
    case '/keeper/alerts':
      return alerts(chainId, body, d);
    case '/keeper/intent/posted':
      return intentPosted(chainId, body, d);
    default:
      return reply({ error: 'not-found' }, 404);
  }
}

// ─── Routes ────────────────────────────────────────────────────────────────

async function lockPoll(dep: ChainDeployment, body: Record<string, unknown>, d: KeeperRouteDeps): Promise<Response> {
  const limit = body.limit === undefined ? 20 : body.limit;
  if (!isInt(limit, 1, KEEPER_POLL_MAX)) return reply({ error: 'bad-limit' }, 400);
  const requests = await d.state.keeperPoll(dep, d.now(), limit);
  return reply({ requests }, 200);
}

async function lockPending(dep: ChainDeployment, body: Record<string, unknown>, d: KeeperRouteDeps): Promise<Response> {
  if (!isInt(body.since, 0, 2 ** 40)) return reply({ error: 'bad-since' }, 400);
  const wallets = await d.state.pendingLockWallets(dep, body.since);
  return reply({ wallets }, 200);
}

async function lockHandled(dep: ChainDeployment, body: Record<string, unknown>, d: KeeperRouteDeps): Promise<Response> {
  const chainId = dep.chainId;
  const { wallet, upToId, outcome, reason } = body;
  if (typeof wallet !== 'string' || !ADDRESS.test(wallet)) return reply({ error: 'bad-wallet' }, 400);
  if (!isInt(upToId, 1, Number.MAX_SAFE_INTEGER)) return reply({ error: 'bad-id' }, 400);
  const silent = (SILENT_OUTCOMES as readonly unknown[]).includes(outcome);
  if (!silent && !(LOCK_OUTCOMES as readonly unknown[]).includes(outcome)) return reply({ error: 'bad-outcome' }, 400);
  if (outcome === 'refused' && (typeof reason !== 'string' || !NAME.test(reason))) return reply({ error: 'bad-reason' }, 400);

  const recordAs = outcome === 'refused' ? `refused: ${reason as string}` : (outcome as string);
  const lower = wallet.toLowerCase();
  const marked = await d.state.markLockHandled(dep, lower, upToId, recordAs, d.now());
  // Already handled: a repeated report records nothing and sends nothing, so
  // a keeper retrying after a lost answer never messages the chat twice.
  if (!marked) return reply({ recorded: false, telegram: 'off' }, 200);
  if (silent || marked.chatId === null) return reply({ recorded: true, telegram: 'off' }, 200);

  const m: AddressedAlert = {
    chainId,
    wallet: lower,
    alert:
      outcome === 'refused'
        ? { kind: 'lock', outcome: 'refused', reason: reason as string }
        : { kind: 'lock', outcome: outcome as LockOutcomeKind },
  };
  const telegram = await deliver(m, marked.chatId, d);
  return reply({ recorded: true, telegram }, 200);
}

/**
 * Owner alerts, each to the chat linked to its recipient (`to`, else the
 * wallet) and, where `push` says so, to the same recipient by Push.
 *
 * `push` is optional: one boolean per alert, in order. Without it the request
 * is Telegram only and the answer has no `push` list. The recipient's opt-in
 * and language are this agent's own reads; the keeper only asks.
 *
 * The two channels run side by side and each answers for every alert, so a
 * failure on one never costs the keeper the other's answer. Neither does a
 * slow one: a send has a time limit, and none starts after
 * {@link KEEPER_SEND_WINDOW_MS}.
 */
async function alerts(chainId: number, body: Record<string, unknown>, d: KeeperRouteDeps): Promise<Response> {
  const list = body.alerts;
  if (!Array.isArray(list) || list.length === 0 || list.length > KEEPER_ALERTS_MAX) return reply({ error: 'bad-alerts' }, 400);
  const asked = body.push;
  if (asked !== undefined && !(Array.isArray(asked) && asked.length === list.length && asked.every((v) => typeof v === 'boolean'))) {
    return reply({ error: 'bad-push' }, 400);
  }
  const parsed = list.map((raw) => {
    const m = parseAddressedAlert(raw);
    return m && m.chainId === chainId ? m : null;
  });
  const until = Date.now() + KEEPER_SEND_WINDOW_MS;
  const [results, push] = await Promise.all([
    inTime(until, parsed.map((m) => (m ? 'retry' : 'refused')), (results) => byTelegram(chainId, parsed, d, until, results)),
    asked === undefined
      ? undefined
      : inTime(until, parsed.map((m, i) => (!m ? 'refused' : asked[i] ? 'retry' : 'off')), (results) =>
          byPush(parsed, asked as boolean[], d, until, results),
        ),
  ]);
  return reply(push === undefined ? { results } : { results, push }, 200);
}

/**
 * One channel's answers, in the keeper's time. `run` adds them in order. What
 * is not answered once the last send must have ended takes `unanswered`: no
 * send can be under way for it, only a read that has not returned, and the
 * window stops it from sending later.
 */
async function inTime(
  until: number,
  unanswered: readonly KeeperChannelResult[],
  run: (results: KeeperChannelResult[]) => Promise<void>,
): Promise<KeeperChannelResult[]> {
  const results: KeeperChannelResult[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    run(results),
    new Promise<void>((done) => {
      timer = setTimeout(done, until + SEND_LIMIT_MS - Date.now());
    }),
  ]);
  clearTimeout(timer);
  return [...results, ...unanswered.slice(results.length)];
}

/** Each alert to the chat linked to its recipient, in order; none is started
 *  after `until`. */
async function byTelegram(
  chainId: number,
  parsed: readonly (AddressedAlert | null)[],
  d: KeeperRouteDeps,
  until: number,
  results: KeeperChannelResult[],
): Promise<void> {
  const recipients = parsed.flatMap((m) => (m ? [{ wallet: recipientOf(m), chainId }] : []));
  let chats: (string | null)[] | null;
  try {
    chats = recipients.length > 0 ? await d.state.chatsOf(recipients) : [];
  } catch (err) {
    warn('linked chats not read', err);
    chats = null;
  }
  let next = 0;
  for (const m of parsed) {
    if (!m) {
      results.push('refused');
      continue;
    }
    if (chats === null) {
      results.push('retry');
      continue;
    }
    const chatId = chats[next++] ?? null;
    try {
      results.push(chatId === null ? 'off' : Date.now() > until ? 'retry' : await deliver(m, chatId, d, until));
    } catch (err) {
      warn('Telegram alert not sent', err);
      results.push('retry');
    }
  }
}

/** Each alert the keeper asked for by Push, in order; none is started after
 *  `until`. */
async function byPush(
  parsed: readonly (AddressedAlert | null)[],
  asked: readonly boolean[],
  d: KeeperRouteDeps,
  until: number,
  results: KeeperChannelResult[],
): Promise<void> {
  for (const [i, m] of parsed.entries()) {
    results.push(!m ? 'refused' : !asked[i] ? 'off' : Date.now() > until ? 'retry' : await d.push(recipientOf(m), m, until));
  }
}

/**
 * #3334 — the keeper's fast path for an order it just posted: the same
 * submission the agent's retry pass makes, idempotent by order hash. The
 * body names the order only (`kind`, `loanId`, `orderHash`, `txHash`); the
 * order itself is rebuilt from the chain. 200 with the recorded relay status
 * and whether this agent sends the order again by itself.
 */
async function intentPosted(chainId: number, body: Record<string, unknown>, d: KeeperRouteDeps): Promise<Response> {
  if (body.kind !== 'grace_sale') return reply({ error: 'bad-kind' }, 400);
  if (typeof body.loanId !== 'string' || !UINT_DEC.test(body.loanId)) return reply({ error: 'bad-loan' }, 400);
  if (typeof body.orderHash !== 'string' || !BYTES32.test(body.orderHash)) return reply({ error: 'bad-order-hash' }, 400);
  if (typeof body.txHash !== 'string' || !BYTES32.test(body.txHash)) return reply({ error: 'bad-tx-hash' }, 400);
  if (!d.graceRelay) return reply({ error: 'grace-relay-not-configured' }, 503);
  const r = await d.graceRelay({ chainId, loanId: BigInt(body.loanId), orderHash: body.orderHash as `0x${string}` });
  const answer: GraceHandoff = { orderHash: body.orderHash.toLowerCase(), ...r };
  return reply(answer, 200);
}

// ─── Helpers ───────────────────────────────────────────────────────────────

/** Who an alert goes to: the wallet it names, or the one it is addressed to
 *  (a manager's copy). */
function recipientOf(m: AddressedAlert): string {
  return m.to ?? m.wallet;
}

function warn(what: string, err: unknown): void {
  console.warn(`[keeper-routes] ${what}: ${redactedError(err, { stack: false }).slice(0, 200)}`);
}

/** Render `m` in its recipient's language and send it to `chatId`, unless
 *  `until` has passed by the time it is ready: then it is `retry`. */
export async function deliver(
  m: AddressedAlert,
  chatId: string,
  d: KeeperRouteDeps,
  until = Infinity,
): Promise<KeeperChannelResult> {
  if (!d.send) {
    // The owner linked a chat, so this is our missing token, not their choice.
    console.error('[keeper-routes] no Telegram bot token: an alert to a linked chat was not sent');
    return 'retry';
  }
  const recipient = recipientOf(m);
  const [locale] = await d.locales([{ wallet: recipient, chainId: m.chainId }]);
  const { text } = renderTelegramAlert(m, { locale, chainName: d.chainName(m.chainId), appOrigin: d.appOrigin });
  // #3346 — the phrase is the RECIPIENT's (a manager's chat shows the
  // manager's), added here at send time; the shared renderer never sees it.
  const [phrase] = await d.state.phraseMarksOf([{ wallet: recipient, chatId, chainId: m.chainId }]);
  if (Date.now() > until) return 'retry';
  return channelResult(await d.send(chatId, phraseCopy.mark(locale, [phrase ?? null], text)));
}

/** The agent's send outcome in the keeper's terms. `unknown` (nothing
 *  answered) is `retry`, as the keeper treats a Push send that may not have
 *  gone: a duplicate alert is better than a lost one. */
export function channelResult(o: TelegramOutcome): KeeperChannelResult {
  return o === 'accepted' ? 'sent' : o === 'refused' ? 'refused' : 'retry';
}

function fenceRefusal(chainId: number, diamond: unknown, d: KeeperRouteDeps): Response | null {
  if (typeof diamond !== 'string' || !ADDRESS.test(diamond)) return reply({ error: 'bad-diamond' }, 400);
  const ours = d.diamondOf(chainId);
  if (!ours) return reply({ error: 'chain-not-deployed' }, 404);
  if (ours.toLowerCase() !== diamond.toLowerCase()) return reply({ error: 'diamond-mismatch', diamond: ours }, 409);
  return null;
}

/** The body as a JSON object, or the refusal to answer. Read through the one
 *  bounded reader every Worker route uses (`requestBody.ts`). */
async function readBody(req: Request): Promise<Record<string, unknown> | Response> {
  const read = await readJsonBody(req, KEEPER_BODY_MAX);
  if (!read.ok) return reply({ error: read.error }, read.status);
  const v = read.value;
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : reply({ error: 'bad-body' }, 400);
}

/** Compare the presented bearer token with the configured one in constant
 *  time: both are hashed first, so neither the length nor a matching prefix
 *  of the secret shows in the time taken. */
export async function bearerMatches(header: string | null, token: string): Promise<boolean> {
  const presented = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(presented)),
    crypto.subtle.digest('SHA-256', enc.encode(token)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = presented.length === 0 ? 1 : 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

function reply(data: unknown, status: number): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
