/**
 * #4207 — read-only access links.
 *
 * An owner gives an accountant, a partner or a co-owner a link that shows
 * the owner's address on one network, read-only. The link page (alpha05's
 * `view.html`) loads no wallet code, so it has nothing to sign with.
 *
 *   POST /view-links            — the owner creates a link (signed)
 *   POST /view-links/list       — the owner's links, with labels (signed)
 *   POST /view-links/withdraw   — the owner withdraws one link or all (signed)
 *   POST /view-links/open       — anyone holding a link opens it
 *
 * The link's secret is drawn by the owner's browser; the service receives
 * only its hash at creation and stores that (`view_links.link_id`, shared
 * migration 0144). Opening presents the secret, which is hashed to find the
 * row. A withdrawn link's row is deleted, so it stops opening at once; an
 * expired link stops opening at its expiry. Opening answers the same thing
 * for a withdrawn, an expired and an unknown link, so an answer says
 * nothing about which it was.
 *
 * Each signed request follows the alert family's rules (`linkAuth.ts`):
 * the signature is verified (ECDSA, or ERC-1271/6492 on the signed network
 * for a contract wallet), its age is bounded by how it verified, it names
 * a request key only the requesting browser holds, and it is accepted once.
 * The scope follows the signer's authority: a key's signature speaks for
 * the wallet on every network, so it lists and withdraws every link of the
 * wallet; a contract wallet's approval speaks for the signed network only.
 * A link's own scope is the network it was created on, and never widens.
 *
 * A table this deployment's schema does not have yet (the migration not
 * applied) answers 503, never an empty list or an unrecorded link.
 */

import { keccak256 } from 'viem';
import { readJsonBody } from '@vaipakam/lib/requestBody';
import { requestKeyHash } from '@vaipakam/lib/alertsMessage';
import {
  buildViewLinkCreateMessage,
  buildViewLinkListMessage,
  buildViewLinkWithdrawMessage,
  isViewLinkId,
  isViewLinkSecret,
  viewLinkExpiryProblem,
  viewLinkLabelProblem,
  VIEW_LINK_MAX_LIVE,
  type ViewLinkOpen,
  type ViewLinkRow,
} from '@vaipakam/lib/viewLinkMessage';
import type { Env } from './env';
import { parseSignedLinkRequest, signatureMaxAgeSeconds, type SignedLinkRequest } from './linkAuth';
import { LINK_SIGNATURE_CHAIN_MAX_AGE_SECONDS, LINK_SIGNATURE_MAX_AGE_SECONDS } from '@vaipakam/lib/alertsMessage';
import { claimSignedRequest, SignedRequestLedgerUnavailableError } from './signedRequestUse';
import { chainVerifyGate, limitedRefusal, verifyOnChain, verifyWalletSignature, type ChainSigChecker } from './walletSigVerify';

/** Bodies are a few fields and a signature. */
const MAX_BODY_BYTES = 16 * 1024;

/** An expired row is kept this long so the owner's list can say it
 *  expired, then deleted when the wallet next creates a link. */
export const EXPIRED_KEEP_SECONDS = 30 * 24 * 60 * 60;

/** The view_links table is missing: this deployment's schema predates 0144. */
class ViewLinksUnavailableError extends Error {}

function isMissingTable(err: unknown): boolean {
  return /no such table:?\s*view_links/i.test(String(err));
}

async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (isMissingTable(err)) throw new ViewLinksUnavailableError();
    throw err;
  }
}

function json(data: unknown, status: number, corsOrigin: string): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'access-control-allow-origin': corsOrigin },
  });
}

type Verified = { ok: true; via: 'ecdsa' | 'chain' } | { ok: false; status: number; error: string; reason: string };

/**
 * Verify that the wallet signed `message`, inside the age window for how
 * it verified, then claim it once. The same order as the alert family's
 * `authoriseAlertRequest`: verify first (a forged body never writes), claim
 * before acting (two racing copies cannot both act).
 */
export async function authoriseViewLinkRequest(
  httpReq: Request,
  env: Env,
  req: SignedLinkRequest,
  message: string,
  nowSeconds: number,
  checker: ChainSigChecker = verifyOnChain,
): Promise<Verified> {
  const age = nowSeconds - req.issuedAt;
  if (age < -LINK_SIGNATURE_MAX_AGE_SECONDS || age > LINK_SIGNATURE_CHAIN_MAX_AGE_SECONDS) {
    return { ok: false, status: 400, error: 'verification_failed', reason: 'request timestamp is stale' };
  }
  const verdict = await verifyWalletSignature(env, req.wallet, message, req.signature, req.chain_id, checker, chainVerifyGate(env, httpReq));
  if (!verdict.ok) {
    if (verdict.reason === 'limited') {
      const r = limitedRefusal(verdict.slot);
      return { ok: false, status: r.status, error: r.status === 429 ? 'verification_failed' : 'verification-unavailable', reason: r.reason };
    }
    return verdict.reason === 'unavailable'
      ? { ok: false, status: 503, error: 'verification-unavailable', reason: 'signature verification temporarily unavailable' }
      : { ok: false, status: 401, error: 'verification_failed', reason: 'signature does not match wallet' };
  }
  if (age > signatureMaxAgeSeconds(verdict.via)) {
    return { ok: false, status: 400, error: 'verification_failed', reason: 'request timestamp is stale' };
  }
  let claimed: boolean;
  try {
    claimed = await claimSignedRequest(env.DB, message, req.issuedAt + signatureMaxAgeSeconds(verdict.via), nowSeconds);
  } catch (err) {
    if (err instanceof SignedRequestLedgerUnavailableError) {
      return { ok: false, status: 503, error: 'verification-unavailable', reason: 'signed-request storage migration pending — try again shortly' };
    }
    throw err;
  }
  if (!claimed) return { ok: false, status: 409, error: 'request-already-used', reason: 'this signed request was already used — sign again' };
  return { ok: true, via: verdict.via };
}

async function signedBody(req: Request, corsOrigin: string): Promise<{ ok: true; req: SignedLinkRequest; body: Record<string, unknown> } | { ok: false; res: Response }> {
  const read = await readJsonBody(req, MAX_BODY_BYTES);
  if (!read.ok) return { ok: false, res: json({ error: read.error }, read.status, corsOrigin) };
  const parsed = parseSignedLinkRequest(read.value);
  if (!parsed.ok) return { ok: false, res: json({ error: 'invalid-payload', reason: parsed.reason }, 400, corsOrigin) };
  if (!Number.isSafeInteger(parsed.req.chain_id) || parsed.req.chain_id <= 0) {
    return { ok: false, res: json({ error: 'invalid-payload', reason: 'chain_id must be a positive whole number' }, 400, corsOrigin) };
  }
  return { ok: true, req: parsed.req, body: read.value as Record<string, unknown> };
}

function unavailable(corsOrigin: string): Response {
  return json({ error: 'view-links-unavailable', reason: 'link storage is not ready on this service yet — try again later' }, 503, corsOrigin);
}

// ─── POST /view-links ──────────────────────────────────────────────

/** Create a link. The body names the link's id (the hash of the secret
 *  the browser drew), its label and its expiry; the signed text names
 *  the same three and the network, so the row stored is the one signed. */
export async function handleCreateViewLink(
  req: Request,
  env: Env,
  corsOrigin: string,
  checker: ChainSigChecker = verifyOnChain,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<Response> {
  const got = await signedBody(req, corsOrigin);
  if (!got.ok) return got.res;
  const { id, label, expiresAt } = got.body;
  if (!isViewLinkId(id)) return json({ error: 'invalid-payload', reason: 'id must be 32 bytes of lower-case 0x-prefixed hex' }, 400, corsOrigin);
  if (typeof label !== 'string') return json({ error: 'invalid-payload', reason: 'label must be a string' }, 400, corsOrigin);
  const labelProblem = viewLinkLabelProblem(label);
  if (labelProblem) return json({ error: 'invalid-payload', reason: labelProblem }, 400, corsOrigin);
  if (typeof expiresAt !== 'number') return json({ error: 'invalid-payload', reason: 'expiresAt must be a number' }, 400, corsOrigin);
  const expiryProblem = viewLinkExpiryProblem(expiresAt, nowSeconds);
  if (expiryProblem) return json({ error: 'invalid-payload', reason: expiryProblem }, 400, corsOrigin);

  const r = got.req;
  const message = buildViewLinkCreateMessage(r.wallet, r.chain_id, { id, label, expiresAt }, r.issuedAt, requestKeyHash(r.requestKey));
  const verified = await authoriseViewLinkRequest(req, env, r, message, nowSeconds, checker);
  if (!verified.ok) return json({ error: verified.error, reason: verified.reason }, verified.status, corsOrigin);

  const wallet = r.wallet.toLowerCase();
  try {
    const created = await guarded(async () => {
      const [, insert] = await env.DB.batch<{ link_id: string }>([
        env.DB.prepare(`DELETE FROM view_links WHERE wallet = ? AND expires_at < ?`).bind(wallet, nowSeconds - EXPIRED_KEEP_SECONDS),
        // One statement counts and inserts, so two creates racing each
        // other cannot both pass the cap.
        env.DB
          .prepare(
            `INSERT INTO view_links (link_id, wallet, chain_id, label, created_at, expires_at)
             SELECT ?, ?, ?, ?, ?, ?
              WHERE (SELECT COUNT(*) FROM view_links WHERE wallet = ? AND expires_at > ?) < ?
             ON CONFLICT (link_id) DO NOTHING
             RETURNING link_id`,
          )
          .bind(id, wallet, r.chain_id, label, nowSeconds, expiresAt, wallet, nowSeconds, VIEW_LINK_MAX_LIVE),
      ]);
      return (insert?.results?.length ?? 0) > 0;
    });
    if (!created) {
      return json(
        { error: 'not-created', reason: `nothing was created: this wallet already has ${VIEW_LINK_MAX_LIVE} live links, or this link id is taken` },
        409,
        corsOrigin,
      );
    }
  } catch (err) {
    if (err instanceof ViewLinksUnavailableError) return unavailable(corsOrigin);
    throw err;
  }
  return json({ ok: true, id, chainId: r.chain_id, expiresAt }, 200, corsOrigin);
}

// ─── POST /view-links/list ─────────────────────────────────────────

interface Row {
  link_id: string;
  chain_id: number;
  label: string;
  created_at: number;
  expires_at: number;
  last_opened_at: number | null;
}

/** The owner's links, newest first: every network for a key's signature,
 *  the signed network only for a contract wallet's approval. */
export async function handleListViewLinks(
  req: Request,
  env: Env,
  corsOrigin: string,
  checker: ChainSigChecker = verifyOnChain,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<Response> {
  const got = await signedBody(req, corsOrigin);
  if (!got.ok) return got.res;
  const r = got.req;
  const message = buildViewLinkListMessage(r.wallet, r.chain_id, r.issuedAt, requestKeyHash(r.requestKey));
  const verified = await authoriseViewLinkRequest(req, env, r, message, nowSeconds, checker);
  if (!verified.ok) return json({ error: verified.error, reason: verified.reason }, verified.status, corsOrigin);
  const wallet = r.wallet.toLowerCase();
  try {
    const rows = await guarded(async () => {
      const stmt =
        verified.via === 'chain'
          ? env.DB.prepare(`SELECT * FROM view_links WHERE wallet = ? AND chain_id = ? ORDER BY created_at DESC`).bind(wallet, r.chain_id)
          : env.DB.prepare(`SELECT * FROM view_links WHERE wallet = ? ORDER BY created_at DESC`).bind(wallet);
      return (await stmt.all<Row>()).results ?? [];
    });
    const links: ViewLinkRow[] = rows.map((x) => ({
      id: x.link_id as `0x${string}`,
      chainId: Number(x.chain_id),
      label: x.label,
      createdAt: Number(x.created_at),
      expiresAt: Number(x.expires_at),
      lastOpenedAt: x.last_opened_at === null ? null : Number(x.last_opened_at),
    }));
    return json({ ok: true, scope: verified.via === 'chain' ? 'chain' : 'wallet', links }, 200, corsOrigin);
  } catch (err) {
    if (err instanceof ViewLinksUnavailableError) return unavailable(corsOrigin);
    throw err;
  }
}

// ─── POST /view-links/withdraw ─────────────────────────────────────

/** Withdraw one link (`id`) or every link (`all: true`) the signer's
 *  authority covers. The rows are deleted. */
export async function handleWithdrawViewLinks(
  req: Request,
  env: Env,
  corsOrigin: string,
  checker: ChainSigChecker = verifyOnChain,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<Response> {
  const got = await signedBody(req, corsOrigin);
  if (!got.ok) return got.res;
  const { id, all } = got.body;
  const which: { id: string } | 'all' | null = all === true && id === undefined ? 'all' : isViewLinkId(id) && all === undefined ? { id } : null;
  if (which === null) return json({ error: 'invalid-payload', reason: 'name one link id, or all: true' }, 400, corsOrigin);
  const r = got.req;
  const message = buildViewLinkWithdrawMessage(r.wallet, r.chain_id, which, r.issuedAt, requestKeyHash(r.requestKey));
  const verified = await authoriseViewLinkRequest(req, env, r, message, nowSeconds, checker);
  if (!verified.ok) return json({ error: verified.error, reason: verified.reason }, verified.status, corsOrigin);
  try {
    const withdrawn = await guarded(() => deleteViewLinks(env.DB, r.wallet, verified.via === 'chain' ? r.chain_id : null, which === 'all' ? null : which.id));
    return json({ ok: true, withdrawn, scope: verified.via === 'chain' ? 'chain' : 'wallet' }, 200, corsOrigin);
  } catch (err) {
    if (err instanceof ViewLinksUnavailableError) return unavailable(corsOrigin);
    throw err;
  }
}

/** Delete a wallet's links: on one network or every one, one link or all.
 *  Also the erasure request's step (`diagErasure.ts`). Returns how many. */
export async function deleteViewLinks(db: D1Database, wallet: string, chainId: number | null, id: string | null): Promise<number> {
  const where = ['wallet = ?'];
  const args: unknown[] = [wallet.toLowerCase()];
  if (chainId !== null) {
    where.push('chain_id = ?');
    args.push(chainId);
  }
  if (id !== null) {
    where.push('link_id = ?');
    args.push(id);
  }
  const out = await db.prepare(`DELETE FROM view_links WHERE ${where.join(' AND ')} RETURNING link_id`).bind(...args).all();
  return out.results?.length ?? 0;
}

/** The erasure request's step: the wallet's links in the signer's scope.
 *  A schema without the table has nothing to delete. */
export async function eraseViewLinks(db: D1Database, wallet: string, chainId: number | null): Promise<void> {
  try {
    await deleteViewLinks(db, wallet, chainId, null);
  } catch (err) {
    if (!isMissingTable(err)) throw err;
  }
}

// ─── POST /view-links/open ─────────────────────────────────────────

/** Open a link: the address and network it shows, or that it is no
 *  longer active. The label is never answered here: it is the owner's. */
export async function handleOpenViewLink(req: Request, env: Env, corsOrigin: string, nowSeconds: number = Math.floor(Date.now() / 1000)): Promise<Response> {
  const read = await readJsonBody(req, 1024);
  if (!read.ok) return json({ error: read.error }, read.status, corsOrigin);
  const secret = (read.value as Record<string, unknown> | null)?.secret;
  if (!isViewLinkSecret(secret)) return json({ error: 'invalid-payload', reason: 'secret must be 32 bytes of lower-case 0x-prefixed hex' }, 400, corsOrigin);
  try {
    const answer = await guarded(() => openViewLink(env.DB, secret, nowSeconds));
    return json(answer, 200, corsOrigin);
  } catch (err) {
    if (err instanceof ViewLinksUnavailableError) return unavailable(corsOrigin);
    throw err;
  }
}

/** Look a link up by its secret and mark it opened, in one statement. */
export async function openViewLink(db: D1Database, secret: `0x${string}`, nowSeconds: number): Promise<ViewLinkOpen> {
  const row = await db
    .prepare(
      `UPDATE view_links SET last_opened_at = ?
        WHERE link_id = ? AND expires_at > ?
       RETURNING wallet, chain_id, expires_at`,
    )
    .bind(nowSeconds, keccak256(secret), nowSeconds)
    .first<{ wallet: string; chain_id: number; expires_at: number }>();
  if (!row) return { active: false };
  return { active: true, wallet: row.wallet as `0x${string}`, chainId: Number(row.chain_id), expiresAt: Number(row.expires_at) };
}
