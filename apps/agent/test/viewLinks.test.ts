/**
 * #4207 — read-only access links, against real SQLite running the shared
 * migrations themselves (the one-time ledger 0076 and view_links 0144), with
 * real wallet signatures.
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { requestKeyHash } from '@vaipakam/lib/alertsMessage';
import {
  buildViewLinkCreateMessage,
  buildViewLinkListMessage,
  buildViewLinkWithdrawMessage,
  viewLinkId,
  VIEW_LINK_MAX_LIVE,
} from '@vaipakam/lib/viewLinkMessage';
import type { Env } from '../src/env';
import type { ChainSigChecker } from '../src/walletSigVerify';
import {
  EXPIRED_KEEP_SECONDS,
  eraseViewLinks,
  handleCreateViewLink,
  handleListViewLinks,
  handleOpenViewLink,
  handleWithdrawViewLinks,
} from '../src/viewLinks';

const migration = (name: string) => readFileSync(new URL(`../../indexer/migrations/${name}`, import.meta.url), 'utf8');

function sqliteD1(withLinks = true) {
  const db = new DatabaseSync(':memory:');
  db.exec(migration('0076_signed_request_use.sql'));
  if (withLinks) db.exec(migration('0144_view_links.sql'));
  const prepare = (sql: string) => {
    let args: unknown[] = [];
    const stmt = {
      bind(...a: unknown[]) {
        args = a;
        return stmt;
      },
      async all() {
        return { results: db.prepare(sql).all(...(args as never[])) };
      },
      async first() {
        return db.prepare(sql).all(...(args as never[]))[0] ?? null;
      },
      syncAll() {
        return { results: db.prepare(sql).all(...(args as never[])) };
      },
    };
    return stmt;
  };
  const d1 = {
    prepare,
    async batch(stmts: Array<ReturnType<typeof prepare>>) {
      db.exec('BEGIN');
      try {
        const out = stmts.map((s) => s.syncAll());
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };
  const rows = () => db.prepare('SELECT * FROM view_links ORDER BY created_at').all() as Array<Record<string, unknown>>;
  return { d1: d1 as unknown as D1Database, rows };
}

// Anvil's well-known dev keys — fine in a test, never real keys.
const OWNER = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
const OTHER = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const CHAIN = 84532;
const NOW = 1_800_000_000;
const DENY: ChainSigChecker = async () => false;
const CORS = 'https://alpha05.test';
// A signature that does not recover to the wallet goes to the chain path,
// which the deny checker answers "no" on a configured network.
const envOf = (d1: D1Database) =>
  ({ DB: d1, RPC_BASE_SEPOLIA: 'http://rpc.test', SIG_VERIFY_RATELIMIT: { limit: async () => ({ success: true }) } }) as unknown as Env;

let keyCounter = 0;
const nextKey = () => `0x${(++keyCounter).toString(16).padStart(64, '0')}` as const;
const secret = (n: number) => `0x${n.toString(16).padStart(64, 'a')}` as const;

function post(path: string, body: unknown): Request {
  return new Request(`https://agent.test${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
}

async function signed(builder: (keyHash: string) => string, extra: Record<string, unknown>, signer = OWNER, wallet: string = OWNER.address) {
  const requestKey = nextKey();
  const signature = await signer.signMessage({ message: builder(requestKeyHash(requestKey)) });
  return { wallet, chain_id: CHAIN, issuedAt: NOW, signature, requestKey, ...extra };
}

async function create(env: Env, n: number, opts: { label?: string; expiresAt?: number; signer?: typeof OWNER } = {}) {
  const id = viewLinkId(secret(n));
  const label = opts.label ?? 'Accountant';
  const expiresAt = opts.expiresAt ?? NOW + 7 * 86400;
  const body = await signed((kh) => buildViewLinkCreateMessage(OWNER.address, CHAIN, { id, label, expiresAt }, NOW, kh), { id, label, expiresAt }, opts.signer);
  return handleCreateViewLink(post('/view-links', body), env, CORS, DENY, NOW);
}

async function open(env: Env, n: number, at = NOW) {
  return (await handleOpenViewLink(post('/view-links/open', { secret: secret(n) }), env, CORS, at)).json();
}

describe('read-only links', () => {
  it('creates a link from a signed request, stores only the hash, and opens it', async () => {
    const { d1, rows } = sqliteD1();
    const env = envOf(d1);
    const res = await create(env, 1);
    expect(res.status).toBe(200);
    const stored = rows();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ link_id: viewLinkId(secret(1)), wallet: OWNER.address.toLowerCase(), chain_id: CHAIN, label: 'Accountant' });
    expect(JSON.stringify(stored)).not.toContain(secret(1).slice(2));
    expect(await open(env, 1, NOW + 10)).toEqual({ active: true, wallet: OWNER.address.toLowerCase(), chainId: CHAIN, expiresAt: NOW + 7 * 86400 });
    expect(rows()[0]!.last_opened_at).toBe(NOW + 10);
  });

  it('refuses a signature by another wallet, and the same signed request twice', async () => {
    const { d1, rows } = sqliteD1();
    const env = envOf(d1);
    expect((await create(env, 2, { signer: OTHER })).status).toBe(401);
    const id = viewLinkId(secret(3));
    const body = await signed((kh) => buildViewLinkCreateMessage(OWNER.address, CHAIN, { id, label: '', expiresAt: NOW + 3600 }, NOW, kh), { id, label: '', expiresAt: NOW + 3600 });
    expect((await handleCreateViewLink(post('/view-links', body), env, CORS, DENY, NOW)).status).toBe(200);
    expect((await handleCreateViewLink(post('/view-links', body), env, CORS, DENY, NOW)).status).toBe(409);
    expect(rows()).toHaveLength(1);
  });

  it('refuses a body whose terms differ from what was signed', async () => {
    const { d1, rows } = sqliteD1();
    const env = envOf(d1);
    const id = viewLinkId(secret(4));
    const body = await signed((kh) => buildViewLinkCreateMessage(OWNER.address, CHAIN, { id, label: 'A', expiresAt: NOW + 3600 }, NOW, kh), { id, label: 'A', expiresAt: NOW + 86400 });
    expect((await handleCreateViewLink(post('/view-links', body), env, CORS, DENY, NOW)).status).toBe(401);
    expect(rows()).toHaveLength(0);
  });

  it('answers the same "no longer active" for an expired, a withdrawn and an unknown link', async () => {
    const { d1 } = sqliteD1();
    const env = envOf(d1);
    await create(env, 5, { expiresAt: NOW + 3600 });
    await create(env, 6);
    expect(await open(env, 5, NOW + 3600)).toEqual({ active: false });
    const id = viewLinkId(secret(6));
    const body = await signed((kh) => buildViewLinkWithdrawMessage(OWNER.address, CHAIN, { id }, NOW, kh), { id });
    const res = await handleWithdrawViewLinks(post('/view-links/withdraw', body), env, CORS, DENY, NOW);
    expect(await res.json()).toEqual({ ok: true, withdrawn: 1, scope: 'wallet' });
    expect(await open(env, 6)).toEqual({ active: false });
    expect(await open(env, 99)).toEqual({ active: false });
  });

  it('lists the owner its links, with labels, and never answers a label to a viewer', async () => {
    const { d1 } = sqliteD1();
    const env = envOf(d1);
    await create(env, 7, { label: 'Partner' });
    const body = await signed((kh) => buildViewLinkListMessage(OWNER.address, CHAIN, NOW, kh), {});
    const listed = (await (await handleListViewLinks(post('/view-links/list', body), env, CORS, DENY, NOW)).json()) as { links: Array<{ label: string; chainId: number }> };
    expect(listed.links).toEqual([expect.objectContaining({ label: 'Partner', chainId: CHAIN, lastOpenedAt: null })]);
    expect(JSON.stringify(await open(env, 7))).not.toContain('Partner');
  });

  it('caps live links per wallet, and clears long-expired ones on the next create', async () => {
    const { d1, rows } = sqliteD1();
    const env = envOf(d1);
    for (let i = 0; i < VIEW_LINK_MAX_LIVE; i++) expect((await create(env, 100 + i)).status).toBe(200);
    expect((await create(env, 200)).status).toBe(409);
    expect(rows()).toHaveLength(VIEW_LINK_MAX_LIVE);
    // An old expired row (written directly) goes on the next create.
    await d1.prepare(`UPDATE view_links SET expires_at = ? WHERE link_id = ?`).bind(NOW - EXPIRED_KEEP_SECONDS - 1, viewLinkId(secret(100))).all();
    expect((await create(env, 201)).status).toBe(200);
    expect(rows().some((r) => r.link_id === viewLinkId(secret(100)))).toBe(false);
  });

  it('withdraws every link at once, and the erasure step deletes them too', async () => {
    const { d1, rows } = sqliteD1();
    const env = envOf(d1);
    await create(env, 8);
    await create(env, 9);
    const body = await signed((kh) => buildViewLinkWithdrawMessage(OWNER.address, CHAIN, 'all', NOW, kh), { all: true });
    expect(await (await handleWithdrawViewLinks(post('/view-links/withdraw', body), env, CORS, DENY, NOW)).json()).toMatchObject({ withdrawn: 2 });
    await create(env, 10);
    await eraseViewLinks(d1, OWNER.address, null);
    expect(rows()).toHaveLength(0);
  });

  it('answers 503 when the schema has no link table yet, never an empty list', async () => {
    const { d1 } = sqliteD1(false);
    const env = envOf(d1);
    expect((await create(env, 11)).status).toBe(503);
    expect((await handleOpenViewLink(post('/view-links/open', { secret: secret(11) }), env, CORS, NOW)).status).toBe(503);
    await expect(eraseViewLinks(d1, OWNER.address, null)).resolves.toBeUndefined();
  });

  it('refuses a malformed secret, label or expiry', async () => {
    const { d1 } = sqliteD1();
    const env = envOf(d1);
    expect((await handleOpenViewLink(post('/view-links/open', { secret: '0x12' }), env, CORS, NOW)).status).toBe(400);
    expect((await create(env, 12, { label: 'a\nb' })).status).toBe(400);
    expect((await create(env, 13, { expiresAt: NOW + 60 })).status).toBe(400);
  });
});
