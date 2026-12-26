/** #3573 — the Alerts card states the Telegram link as the alert service
 *  holds it, from a signed read, and never from this browser's own record.
 *
 *  The agent Worker does not run in the fork tier, so — as in the push-alerts
 *  spec — the card is driven against a spec-local stub that speaks the
 *  Worker's exact HTTP shape for `POST /telegram/status`, and that refuses
 *  any body the wallet did not sign over the status message (with the request
 *  key it names) and any signature presented twice. The Worker side is
 *  pinned by apps/agent's vitest suite (test/telegramLinkStatus.test.ts).
 *
 *  Asserted contract:
 *  1. NOT LINKED: checking signs the status message and the card says the
 *     service holds no chat here; this browser's old "linked" record is
 *     cleared, not shown.
 *  2. LINKED, REMOVAL WAITING: the card says it is linked and that a removal
 *     waits under protected mode until the stated time; Unlink is offered.
 *     So is a test alert: with a chat linked it is sent and the status
 *     read stays; with none held any more, the card says not linked.
 *  3. UNREACHABLE: a read the service cannot answer is stated as unknown,
 *     and the browser's record ("linked from here") is not shown in its
 *     place.
 */
import http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import type { Page } from '@playwright/test';
import { verifyMessage } from 'viem';
import { buildTelegramStatusMessage, buildTelegramTestMessage, isRequestKey, requestKeyHash } from '@vaipakam/lib/alertsMessage';
import { test, expect, connectWallet } from '../lib/wallet-fixture';
import { ANVIL_URL } from '../lib/anvil';
import { accountFor } from '../lib/wallets';

const APP_PORT = 4179;
const APP_BASE = `http://127.0.0.1:${APP_PORT}`;
const AGENT_PORT = 8792;
const STUB_PORT = Number(process.env.APP_E2E_STUB_PORT ?? 8788);
const CHAIN_ID = 84532;
/** When the waiting removal takes effect: far enough ahead to be "until". */
const EFFECTIVE_AT = Math.floor(Date.now() / 1000) + 3 * 86_400;

let appServer: ChildProcess | undefined;
let agentStub: http.Server | undefined;
let mode: 'not-linked' | 'linked-pending' | 'unavailable' = 'not-linked';
/** Every status body the stub accepted, as it arrived. */
const reads: Record<string, unknown>[] = [];
/** How many signed test alerts the stub was asked for. */
let testsAsked = 0;
const usedSignatures = new Set<string>();

async function signedRead(b: Record<string, unknown>, build = buildTelegramStatusMessage): Promise<'ok' | 'unsigned' | 'repeat'> {
  if (typeof b.signature !== 'string' || typeof b.issuedAt !== 'number' || !isRequestKey(b.requestKey)) return 'unsigned';
  const valid = await verifyMessage({
    address: b.wallet as `0x${string}`,
    message: build(b.wallet as string, b.chain_id as number, b.issuedAt, requestKeyHash(b.requestKey)),
    signature: b.signature as `0x${string}`,
  }).catch(() => false);
  if (!valid) return 'unsigned';
  if (usedSignatures.has(b.signature)) return 'repeat';
  usedSignatures.add(b.signature);
  return 'ok';
}

test.beforeAll(async () => {
  agentStub = http.createServer((req, res) => {
    const origin = req.headers.origin ?? '*';
    const cors = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, x-request-ref',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { ...cors, 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/telegram/status' && req.method === 'POST') {
      let body = '';
      req.on('data', (c: Buffer) => {
        body += c.toString();
      });
      req.on('end', async () => {
        const parsed = JSON.parse(body) as Record<string, unknown>;
        const signed = await signedRead(parsed);
        if (signed === 'unsigned') return json(401, { error: 'verification_failed' });
        if (signed === 'repeat') return json(409, { error: 'request-already-used' });
        reads.push(parsed);
        if (mode === 'unavailable') return json(503, { error: 'status-unavailable' });
        if (mode === 'not-linked') {
          return json(200, { ok: true, chain_id: parsed.chain_id, linked: false, linked_at: null, pending: null });
        }
        return json(200, {
          ok: true,
          chain_id: parsed.chain_id,
          linked: true,
          linked_at: 1_700_000_000,
          pending: { kind: 'unlink', delay_seconds: 3 * 86_400, requested_at: 1_700_000_100, effective_at: EFFECTIVE_AT },
          chat: { kind: 'private', label: '@owner_account' },
        });
      });
      return;
    }
    if (req.url === '/telegram/test' && req.method === 'POST') {
      let body = '';
      req.on('data', (c: Buffer) => {
        body += c.toString();
      });
      req.on('end', async () => {
        const signed = await signedRead(JSON.parse(body) as Record<string, unknown>, buildTelegramTestMessage);
        if (signed === 'unsigned') return json(401, { error: 'verification_failed' });
        if (signed === 'repeat') return json(409, { error: 'request-already-used' });
        testsAsked += 1;
        return mode === 'linked-pending' ? json(200, { ok: true }) : json(404, { error: 'not-linked' });
      });
      return;
    }
    res.writeHead(404, cors);
    res.end();
  });
  await new Promise<void>((resolve) => agentStub!.listen(AGENT_PORT, '127.0.0.1', resolve));

  const stale = await fetch(APP_BASE).then(
    () => true,
    () => false,
  );
  if (stale) throw new Error(`something is already listening on ${APP_BASE} — kill it before running the link-status spec`);
  appServer = spawn('node', ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(APP_PORT), '--strictPort'], {
    env: {
      ...process.env,
      APP_E2E: '1',
      VITE_DEFAULT_CHAIN_ID: String(CHAIN_ID),
      VITE_BASE_SEPOLIA_RPC_URL: ANVIL_URL,
      VITE_INDEXER_ORIGIN: `http://127.0.0.1:${STUB_PORT}`,
      VITE_AGENT_ORIGIN: `http://127.0.0.1:${AGENT_PORT}`,
    },
    stdio: 'ignore',
  });
  const deadline = Date.now() + 120_000;
  for (;;) {
    if (appServer.exitCode !== null) throw new Error(`link-status vite exited with ${appServer.exitCode} — port ${APP_PORT} already in use?`);
    try {
      const res = await fetch(APP_BASE);
      if (res.status < 500) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error('link-status vite not ready');
    await new Promise((r) => setTimeout(r, 500));
  }
});

test.afterAll(async () => {
  appServer?.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    if (!agentStub) return resolve();
    agentStub.close(() => resolve());
  });
});

/** Open Settings with this browser remembering an earlier link here. */
async function openAlertsRememberingLink(page: Page, wallet: `0x${string}`): Promise<void> {
  await page.goto(`${APP_BASE}/settings`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(
    ([key]) => localStorage.setItem(key!, JSON.stringify({ telegramLinked: true })),
    [`app.alerts.${CHAIN_ID}.${wallet.toLowerCase()}`],
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  await connectWallet(page);
  // Before any read, the browser's record is only that: unconfirmed.
  await expect(page.getByTestId('telegram-link-status-unread')).toContainText(/this browser linked telegram/i, { timeout: 30_000 });
}

test('a wallet the service holds no chat for reads not linked, and the old record is cleared', async ({ launchWallet }) => {
  mode = 'not-linked';
  const { page } = await launchWallet('borrower');
  const wallet = accountFor('borrower').address;
  await openAlertsRememberingLink(page, wallet);
  const before = reads.length;
  await page.getByTestId('telegram-link-status-check').click();
  await expect(page.getByTestId('telegram-link-status-not-linked')).toContainText(/telegram is not linked/i, { timeout: 15_000 });
  // One signed read reached the service, for this wallet and network.
  expect(reads.slice(before)).toHaveLength(1);
  expect(reads[before]).toMatchObject({ chain_id: CHAIN_ID });
  expect(String(reads[before]!.wallet).toLowerCase()).toBe(wallet.toLowerCase());
  // The browser's record now follows the answer.
  const stored = await page.evaluate((k) => localStorage.getItem(k), `app.alerts.${CHAIN_ID}.${wallet.toLowerCase()}`);
  expect(JSON.parse(stored ?? '{}').telegramLinked).toBe(false);
  await expect(page.getByRole('button', { name: /link telegram/i })).toBeVisible();
  // What signing leads to is said beside the button, before anything is signed.
  await expect(page.getByTestId('telegram-link-effect')).toContainText(/will receive this wallet.s alerts/i);
});

test('a link with a removal waiting under protected mode is stated with its end time', async ({ launchWallet }) => {
  mode = 'linked-pending';
  const { page } = await launchWallet('lender');
  await openAlertsRememberingLink(page, accountFor('lender').address);
  await page.getByTestId('telegram-link-status-check').click();
  await expect(page.getByTestId('telegram-link-status-linked')).toContainText(/telegram is linked/i, { timeout: 15_000 });
  // Since when, from the service's own date.
  const since = await page.evaluate(() => new Date(1_700_000_000 * 1000).toLocaleString());
  await expect(page.getByTestId('telegram-link-status-since')).toContainText(since);
  const pending = page.getByTestId('telegram-link-status-pending');
  await expect(pending).toHaveAttribute('data-kind', 'unlink');
  await expect(pending).toContainText(/a removal is waiting/i);
  // Which Telegram account the alerts go to, from the signed read.
  const chat = page.getByTestId('telegram-link-status-chat');
  await expect(chat).toHaveAttribute('data-kind', 'private');
  await expect(chat).toContainText('@owner_account');
  await expect(page.getByRole('button', { name: /^unlink$/i })).toBeVisible();
});

test('a linked wallet can send a test alert, and a link gone meanwhile reads not linked', async ({ launchWallet }) => {
  mode = 'linked-pending';
  const { page } = await launchWallet('lender');
  await openAlertsRememberingLink(page, accountFor('lender').address);
  // Offered only once the service has said that a chat is linked.
  await expect(page.getByTestId('telegram-test-alert')).toHaveCount(0);
  await page.getByTestId('telegram-link-status-check').click();
  const send = page.getByTestId('telegram-test-alert');
  await expect(send).toBeEnabled({ timeout: 15_000 });
  const before = testsAsked;
  await send.click();
  await expect(page.getByTestId('alerts-notice')).toContainText(/test alert/i, { timeout: 15_000 });
  expect(testsAsked).toBe(before + 1);
  // The account the status read named is still shown.
  await expect(page.getByTestId('telegram-link-status-chat')).toContainText('@owner_account');

  mode = 'not-linked';
  await expect(send).toBeEnabled();
  await send.click();
  await expect(page.getByTestId('telegram-link-status-not-linked')).toBeVisible({ timeout: 15_000 });
  await expect(send).toHaveCount(0);
});

test("a read the service cannot answer is stated as unknown, never as this browser's record", async ({ launchWallet }) => {
  mode = 'unavailable';
  const { page } = await launchWallet('borrower');
  await openAlertsRememberingLink(page, accountFor('borrower').address);
  await page.getByTestId('telegram-link-status-check').click();
  const unknown = page.getByTestId('telegram-link-status-unknown');
  await expect(unknown).toContainText(/could not be reached/i, { timeout: 15_000 });
  await expect(unknown).toContainText(/not known right now/i);
  await expect(page.getByTestId('telegram-link-status-unread')).toHaveCount(0);
  await expect(page.getByTestId('telegram-link-status-linked')).toHaveCount(0);
});
