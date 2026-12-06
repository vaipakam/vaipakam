/**
 * #4207 — read-only access links: what the app asks the agent, what the
 * owner signs, and how each answer is read. Pure, so every outcome is
 * tested.
 *
 * The owner's browser draws the link's secret; the signed text and the
 * request carry only its hash (the link id), so the service never receives
 * the secret when the link is made. The link the owner shares carries the
 * secret after `#`, which a browser never sends to any server, and the
 * link page sends it to the agent's open route once to learn which address
 * and network to show. The page itself (`view.html`) loads no wallet code.
 *
 * A link's scope is the network it was made on, and never widens: to cover
 * another network the owner makes another link.
 */
import {
  buildViewLinkCreateMessage,
  buildViewLinkListMessage,
  buildViewLinkWithdrawMessage,
  isViewLinkId,
  isViewLinkSecret,
  viewLinkId,
  type ViewLinkOpen,
  type ViewLinkRow,
} from '@vaipakam/lib/viewLinkMessage';
import { requestKeyHash } from '@vaipakam/lib/alertsMessage';
import type { AgentClient } from '../alerts/agentClient';

type Hex = `0x${string}`;

/** One signed request. Each carries its request key (#3836), so the text
 *  signed and the body sent name the same key. */
export type ViewLinkAction =
  | { kind: 'create'; secret: Hex; label: string; expiresAt: number; requestKey: Hex }
  | { kind: 'list'; requestKey: Hex }
  | { kind: 'withdraw'; id: Hex; requestKey: Hex }
  | { kind: 'withdraw-all'; requestKey: Hex };

export function viewLinkMessage(action: ViewLinkAction, wallet: Hex, chainId: number, issuedAt: number): string {
  const kh = requestKeyHash(action.requestKey);
  switch (action.kind) {
    case 'create':
      return buildViewLinkCreateMessage(wallet, chainId, { id: viewLinkId(action.secret), label: action.label, expiresAt: action.expiresAt }, issuedAt, kh);
    case 'list':
      return buildViewLinkListMessage(wallet, chainId, issuedAt, kh);
    case 'withdraw':
      return buildViewLinkWithdrawMessage(wallet, chainId, { id: action.id }, issuedAt, kh);
    case 'withdraw-all':
      return buildViewLinkWithdrawMessage(wallet, chainId, 'all', issuedAt, kh);
  }
}

export function viewLinkPath(action: ViewLinkAction): string {
  return action.kind === 'create' ? '/view-links' : action.kind === 'list' ? '/view-links/list' : '/view-links/withdraw';
}

export function viewLinkBody(action: ViewLinkAction, wallet: Hex, chainId: number, issuedAt: number, signature: Hex): Record<string, unknown> {
  const base = { wallet, chain_id: chainId, issuedAt, signature, requestKey: action.requestKey };
  switch (action.kind) {
    case 'create':
      // The secret itself is never sent: only its hash.
      return { ...base, id: viewLinkId(action.secret), label: action.label, expiresAt: action.expiresAt };
    case 'list':
      return base;
    case 'withdraw':
      return { ...base, id: action.id };
    case 'withdraw-all':
      return { ...base, all: true };
  }
}

export type ViewLinkProblem = 'used' | 'verify-down' | 'refused' | 'limit' | 'storage-down' | 'rate-limited' | 'other';

/** `scope`: `wallet` when the wallet's own key signed (every network),
 *  `chain` when a contract wallet approved it (the signed network only). */
export type ViewLinkAnswer =
  | { ok: true; kind: 'create'; id: Hex; chainId: number; expiresAt: number }
  | { ok: true; kind: 'list'; scope: 'wallet' | 'chain'; links: ViewLinkRow[] }
  | { ok: true; kind: 'withdraw'; scope: 'wallet' | 'chain'; withdrawn: number }
  | { ok: false; problem: ViewLinkProblem; status: number };

function posInt(x: unknown): x is number {
  return Number.isSafeInteger(x) && (x as number) > 0;
}

function parseRow(v: unknown): ViewLinkRow | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (!isViewLinkId(r.id) || !posInt(r.chainId) || typeof r.label !== 'string' || !posInt(r.createdAt) || !posInt(r.expiresAt)) return null;
  if (!(r.lastOpenedAt === null || posInt(r.lastOpenedAt))) return null;
  return { id: r.id, chainId: r.chainId, label: r.label, createdAt: r.createdAt, expiresAt: r.expiresAt, lastOpenedAt: r.lastOpenedAt as number | null };
}

/** Read the service's answer. A 2xx whose body is not the action's shape
 *  is `other`: the page never reports a link it cannot substantiate. */
export function readViewLinkAnswer(action: ViewLinkAction, status: number, data: Record<string, unknown> | null): ViewLinkAnswer {
  const error = typeof data?.error === 'string' ? data.error : null;
  const fail = (problem: ViewLinkProblem): ViewLinkAnswer => ({ ok: false, problem, status });
  if (status >= 200 && status < 300 && data && data.ok === true) {
    const scope = data.scope === 'wallet' || data.scope === 'chain' ? data.scope : null;
    if (action.kind === 'create' && data.id === viewLinkId(action.secret) && posInt(data.chainId) && data.expiresAt === action.expiresAt) {
      return { ok: true, kind: 'create', id: data.id as Hex, chainId: data.chainId, expiresAt: action.expiresAt };
    }
    if (action.kind === 'list' && scope && Array.isArray(data.links)) {
      const links = data.links.map(parseRow);
      if (links.some((l) => l === null)) return fail('other');
      return { ok: true, kind: 'list', scope, links: links as ViewLinkRow[] };
    }
    if ((action.kind === 'withdraw' || action.kind === 'withdraw-all') && scope && Number.isSafeInteger(data.withdrawn) && (data.withdrawn as number) >= 0) {
      return { ok: true, kind: 'withdraw', scope, withdrawn: data.withdrawn as number };
    }
    return fail('other');
  }
  if (status === 409 && error === 'request-already-used') return fail('used');
  if (status === 409 && error === 'not-created') return fail('limit');
  if (status === 503 && error === 'verification-unavailable') return fail('verify-down');
  if (status === 503 && error === 'view-links-unavailable') return fail('storage-down');
  if (status === 429) return fail('rate-limited');
  if (status === 401 || (status === 400 && (error === 'invalid-payload' || error === 'verification_failed'))) return fail('refused');
  return fail('other');
}

// ─── The link itself ───────────────────────────────────────────────

/** The address the owner shares. The secret rides after `#`, which a
 *  browser never sends to a server, so it is in no request log. */
export function viewLinkUrl(origin: string, secret: Hex): string {
  return `${origin}/view#${secret}`;
}

/** The secret in a link page's address, or null when there is none. */
export function secretFromHash(hash: string): Hex | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  return isViewLinkSecret(raw) ? raw : null;
}

/** What opening a link answered. `unreachable` and `unknown` say nothing
 *  about the link: the page says it could not be checked, never that it
 *  is withdrawn. */
export type OpenResult = ViewLinkOpen | { active: 'unreachable'; message: string } | { active: 'unknown'; status: number };

export async function openViewLink(client: AgentClient, secret: Hex): Promise<OpenResult> {
  let res;
  try {
    res = await client.request('POST', '/view-links/open', { secret });
  } catch (e) {
    return { active: 'unreachable', message: (e as Error).message };
  }
  return readOpenAnswer(res.status, res.data);
}

export function readOpenAnswer(status: number, data: Record<string, unknown> | null): OpenResult {
  if (status === 200 && data) {
    if (data.active === false) return { active: false };
    if (data.active === true && typeof data.wallet === 'string' && /^0x[0-9a-f]{40}$/.test(data.wallet) && posInt(data.chainId) && posInt(data.expiresAt)) {
      return { active: true, wallet: data.wallet as Hex, chainId: data.chainId, expiresAt: data.expiresAt };
    }
  }
  return { active: 'unknown', status };
}

/** The expiry a choice of days gives, from `nowS`. */
export function expiryFor(days: number, nowS: number): number {
  return nowS + days * 86_400;
}
