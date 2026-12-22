/**
 * #3573 — the owner's signed read of the Telegram link on one network,
 * against the real Telegram store (Node's SQLite) and the real one-time
 * request ledger (shared migration 0076), with real wallet signatures.
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { buildTelegramStatusMessage, buildTelegramTestMessage, requestKeyHash } from '@vaipakam/lib/alertsMessage';
import type { Env } from '../src/env';
import type { ChainSigChecker } from '../src/walletSigVerify';
import { handleTelegramLinkStatus } from '../src/index';
import { TelegramStateStore } from '../src/telegramState/store';
import { sqliteDo } from './helpers/sqliteDo';

const migration = (name: string) => readFileSync(new URL(`../../indexer/migrations/${name}`, import.meta.url), 'utf8');

/** The one-time request ledger, over SQLite, with the `batch` it uses. */
function ledgerD1(): D1Database {
  const db = new DatabaseSync(':memory:');
  db.exec(migration('0076_signed_request_use.sql'));
  const prepare = (sql: string) => {
    let args: unknown[] = [];
    const stmt = {
      bind(...a: unknown[]) {
        args = a;
        return stmt;
      },
      syncAll() {
        return { results: db.prepare(sql).all(...(args as never[])) };
      },
    };
    return stmt;
  };
  return {
    prepare,
    async batch(stmts: Array<ReturnType<typeof prepare>>) {
      return stmts.map((s) => s.syncAll());
    },
  } as unknown as D1Database;
}

// Anvil's well-known dev keys — fine in a test, never real keys.
const OWNER = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
const OTHER = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const CHAIN = 84532;
const NOW = 1_800_000_000;
const DENY: ChainSigChecker = async () => false;

let keyCounter = 0;
const nextKey = () => `0x${(++keyCounter).toString(16).padStart(64, '0')}` as const;

function setup(opts: { stateThrows?: boolean } = {}) {
  const h = sqliteDo();
  const store = new TelegramStateStore(h.sql, h.tx);
  const stub = opts.stateThrows
    ? new Proxy({}, { get: () => async () => { throw new Error('object unreachable'); } })
    : store;
  const env = {
    DB: ledgerD1(),
    RPC_BASE_SEPOLIA: 'http://rpc.test',
    SIG_VERIFY_RATELIMIT: { limit: async () => ({ success: true }) },
    TG_STATE: { idFromName: () => 'id', get: () => stub },
  } as unknown as Env;
  return { env, store };
}

async function signedBody(
  signer = OWNER,
  build: (w: string, c: number, t: number, k: string) => string = buildTelegramStatusMessage,
  issuedAt = NOW,
) {
  const requestKey = nextKey();
  const signature = await signer.signMessage({ message: build(OWNER.address, CHAIN, issuedAt, requestKeyHash(requestKey)) });
  return { wallet: OWNER.address, chain_id: CHAIN, issuedAt, signature, requestKey };
}

function post(body: unknown): Request {
  return new Request('https://agent.test/telegram/status', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

async function ask(env: Env, body: unknown) {
  const res = await handleTelegramLinkStatus(post(body), env, NOW, DENY);
  return { status: res.status, data: (await res.json()) as Record<string, unknown> };
}

describe('POST /telegram/status (#3573)', () => {
  it('answers not linked for a wallet with no chat on the network', async () => {
    const { env } = setup();
    expect(await ask(env, await signedBody())).toEqual({
      status: 200,
      data: { ok: true, chain_id: CHAIN, linked: false, linked_at: null, pending: null, chat: null },
    });
  });

  it('answers linked with the time, and never names the chat', async () => {
    const { env, store } = setup();
    store.commit(OWNER.address, CHAIN, [], [{ op: 'link', chainId: CHAIN, chatId: '777' }], 1_700_000_000);
    const { status, data } = await ask(env, await signedBody());
    expect(status).toBe(200);
    expect(data).toMatchObject({ linked: true, pending: null });
    expect(typeof data.linked_at).toBe('number');
    expect(JSON.stringify(data)).not.toContain('777');
    // A chat linked before its handshake's type and label were kept.
    expect(data.chat).toEqual({ kind: 'unknown', label: null });
  });

  it('names the linked account by its handshake label, never by chat id', async () => {
    const { env, store } = setup();
    store.recordChatType('777', true, 1_700_000_000, '@owner_account');
    store.commit(OWNER.address, CHAIN, [], [{ op: 'link', chainId: CHAIN, chatId: '777' }], 1_700_000_000);
    const { data } = await ask(env, await signedBody());
    expect(data.chat).toEqual({ kind: 'private', label: '@owner_account' });
    expect(JSON.stringify(data)).not.toContain('777');
  });

  it('reports a linked group as a group, with its title', async () => {
    const { env, store } = setup();
    store.recordChatType('-100555', false, 1_700_000_000, 'Family');
    store.commit(OWNER.address, CHAIN, [], [{ op: 'link', chainId: CHAIN, chatId: '-100555' }], 1_700_000_000);
    const { data } = await ask(env, await signedBody());
    expect(data.chat).toEqual({ kind: 'group', label: 'Family' });
  });

  it('reports a removal waiting under protected mode: untold, then with its end time', async () => {
    const { env, store } = setup();
    store.commit(OWNER.address, CHAIN, [], [{ op: 'link', chainId: CHAIN, chatId: '7' }], 1);
    const r = store.commit(
      OWNER.address,
      CHAIN,
      [{ chainId: CHAIN, chatId: '7' }],
      [{ op: 'pend', chainId: CHAIN, kind: 'unlink', oldChatId: '7', newChatId: null, delaySeconds: 3600 }],
      2,
    );
    expect(r.ok).toBe(true);
    let got = await ask(env, await signedBody());
    expect(got.data).toMatchObject({
      linked: true,
      pending: { kind: 'unlink', delay_seconds: 3600, requested_at: 2, effective_at: null },
    });
    const [change] = store.unnotifiedChanges(10, 10);
    store.markNotified([change!.id], 100);
    got = await ask(env, await signedBody());
    expect(got.data).toMatchObject({ linked: true, pending: { kind: 'unlink', effective_at: 3700 } });
  });

  it('reports a chat move waiting', async () => {
    const { env, store } = setup();
    store.commit(OWNER.address, CHAIN, [], [{ op: 'link', chainId: CHAIN, chatId: '7' }], 1);
    store.commit(
      OWNER.address,
      CHAIN,
      [{ chainId: CHAIN, chatId: '7' }],
      [{ op: 'pend', chainId: CHAIN, kind: 'replace', oldChatId: '7', newChatId: '9', delaySeconds: 60 }],
      2,
    );
    const got = await ask(env, await signedBody());
    expect(got.data).toMatchObject({ linked: true, pending: { kind: 'replace', delay_seconds: 60 } });
    expect(JSON.stringify(got.data)).not.toMatch(/"9"|"7"/);
  });

  it('refuses a signature from another wallet, and changes nothing', async () => {
    const { env } = setup();
    const got = await ask(env, await signedBody(OTHER));
    expect(got.status).toBe(401);
    expect(got.data.error).toBe('verification_failed');
  });

  it("refuses another action's signature: a test alert's approval cannot read the status", async () => {
    const { env } = setup();
    const got = await ask(env, await signedBody(OWNER, buildTelegramTestMessage));
    expect(got.status).toBe(401);
  });

  it('accepts a signed read once', async () => {
    const { env } = setup();
    const body = await signedBody();
    expect((await ask(env, body)).status).toBe(200);
    const again = await ask(env, body);
    expect(again.status).toBe(409);
    expect(again.data.error).toBe('request-already-used');
  });

  it('refuses a read older than the window', async () => {
    const { env } = setup();
    const got = await ask(env, await signedBody(OWNER, buildTelegramStatusMessage, NOW - 8 * 24 * 3600));
    expect(got.status).toBe(400);
  });

  it('says the status is unavailable when the state object cannot be read, never "not linked"', async () => {
    const { env } = setup({ stateThrows: true });
    const got = await ask(env, await signedBody());
    expect(got).toEqual({ status: 503, data: { error: 'status-unavailable' } });
  });

  it('refuses a malformed body before any signature check', async () => {
    const { env } = setup();
    const got = await ask(env, { wallet: 'nope' });
    expect(got.status).toBe(400);
    expect(got.data.error).toBe('invalid-payload');
  });
});
