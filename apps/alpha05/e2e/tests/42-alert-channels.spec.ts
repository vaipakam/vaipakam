/**
 * Alerts › Telegram, push and warnings (#3180 Alerts slice 2, ACC-50 /
 * ACC-52; RB-ALERT-CHANNELS). The stand-in alert service answers as the
 * agent does and records every request; this spec checks each request's
 * signature against the shared message builders, so the wallet signed
 * exactly the words the service rebuilds. Telegram is linked with a code,
 * proven by a test alert and unlinked; push is offered only when the
 * service says it can send; health warnings are always on, with their lines
 * editable in Advanced; payment reminders switch off and on. A declined
 * signature sends nothing, a request already used is refused, and Terms in
 * force are asked for before a sign-up. Runs on the desktop and the phone.
 */
import { keccak256, toHex, verifyMessage, type Hex } from 'viem';
import type { Page } from '@playwright/test';
import {
  buildAlertSettingsMessage,
  buildTelegramLinkMessage,
  buildTelegramStatusMessage,
  buildTelegramTestMessage,
  buildTelegramUnlinkMessage,
  isRequestKey,
  requestKeyHash,
} from '@vaipakam/lib/alertsMessage';
import { scenario } from '../lib/chain';
import { agentState, controlAgent, type AgentRequest } from '../lib/stub';
import { closeOutOnly, connectWallet, expect, test } from '../lib/wallet';

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

/** The signed request is the wallet's signature over the shared message,
 *  which names the hash of the request key the body carries (#3836). */
async function signedBy(req: AgentRequest, wallet: Hex, message: (w: Hex, chainId: number, issuedAt: number, keyHash: string) => string): Promise<void> {
  const b = req.body as { wallet: Hex; chain_id: number; issuedAt: number; signature: Hex; requestKey: unknown };
  expect(b.wallet.toLowerCase()).toBe(wallet.toLowerCase());
  expect(isRequestKey(b.requestKey)).toBe(true);
  const keyHash = requestKeyHash(b.requestKey as Hex);
  expect(await verifyMessage({ address: wallet, message: message(b.wallet, b.chain_id, b.issuedAt, keyHash), signature: b.signature })).toBe(true);
}

async function lastRequest(path: string): Promise<AgentRequest> {
  const { requests } = await agentState();
  const hit = requests.filter((r) => r.path === path).at(-1);
  if (!hit) throw new Error(`no request to ${path}`);
  return hit;
}

async function openChannels(page: Page): Promise<void> {
  await page.goto('/alerts');
  await connectWallet(page);
  await expect(page.getByTestId('alert-channels')).toBeVisible({ timeout: 30_000 });
}

test('Telegram is linked with a code, proven by a test alert, and unlinked, each signed', async ({ launchWallet }) => {
  const { page, account } = await launchWallet('lender');
  const me = account.address;
  await openChannels(page);
  const card = page.getByTestId('alert-telegram');
  await expect(card.getByTestId('alert-telegram-state')).toContainText('This browser has no record of linking Telegram for this wallet on Base Sepolia.');
  await expect(page.getByTestId('alert-channels')).toContainText('The alert service stores this wallet, this network, your alert settings');

  await card.getByTestId('alert-telegram-link').click();
  await expect(card.getByTestId('alert-telegram-code-value')).toHaveText('E2E00001', { timeout: 30_000 });
  await expect(card.getByTestId('alert-telegram-bot')).toHaveAttribute('href', 'https://t.me/vaipakam_e2e_bot?start=E2E00001');
  await signedBy(await lastRequest('/link/telegram'), me, buildTelegramLinkMessage);
  await fitsWidth(page);

  // Before the bot has the code, the test says so and proves nothing.
  await card.getByTestId('alert-telegram-test').click();
  await expect(page.getByTestId('alert-run')).toHaveAttribute('data-problem', 'not-linked', { timeout: 30_000 });
  await expect(page.getByTestId('alert-run')).toContainText('The bot has not received the link code yet');

  await controlAgent({ handshake: me });
  await card.getByTestId('alert-telegram-test').click();
  await expect(page.getByTestId('alert-run')).toContainText('A test alert was sent to the linked chat; check Telegram.', { timeout: 30_000 });
  await signedBy(await lastRequest('/telegram/test'), me, buildTelegramTestMessage);
  await expect(card.getByTestId('alert-telegram-state')).toContainText('Linked: the alert service accepted a test alert from here at');

  // What this browser did survives a reload, labelled as only that: the
  // link's status is the service's answer (#3573). A second test within a
  // minute waits.
  await page.reload();
  await expect(page.getByTestId('alert-telegram-state')).toContainText('Linked: the alert service accepted a test alert from here at', { timeout: 30_000 });
  await expect(page.getByTestId('alert-telegram-status')).toHaveAttribute('data-status', 'unread');
  await page.getByTestId('alert-telegram-test').click();
  await expect(page.getByTestId('alert-run')).toHaveAttribute('data-problem', 'cooldown', { timeout: 30_000 });

  // #3573 — the signed status read: the service's answer replaces the
  // browser's line; a removal waiting under protected mode is named with its
  // time; a read the service cannot answer says the status is not known.
  await page.getByTestId('alert-telegram-status-check').click();
  await expect(page.getByTestId('alert-telegram-status')).toHaveAttribute('data-status', 'linked', { timeout: 30_000 });
  await expect(page.getByTestId('alert-telegram-status')).toContainText('The alert service has Telegram linked for this wallet on Base Sepolia');
  await expect(page.getByTestId('alert-telegram-state')).toHaveCount(0);
  await signedBy(await lastRequest('/telegram/status'), me, buildTelegramStatusMessage);
  await controlAgent({
    next: { path: '/telegram/status', status: 200, body: { ok: true, chain_id: 84532, linked: true, linked_at: 1_700_000_000, pending: { kind: 'unlink', delay_seconds: 86_400, requested_at: 1_700_000_100, effective_at: 1_800_000_000 } } },
  });
  await page.getByTestId('alert-telegram-status-check').click();
  await expect(page.getByTestId('alert-telegram-status-pending')).toContainText('A removal is waiting: protected mode keeps every alert going to this chat until Jan 15, 2027', { timeout: 30_000 });
  await controlAgent({ next: { path: '/telegram/status', status: 503, body: { error: 'status-unavailable' } } });
  await page.getByTestId('alert-telegram-status-check').click();
  await expect(page.getByTestId('alert-telegram-status')).toHaveAttribute('data-status', 'failed', { timeout: 30_000 });
  await expect(page.getByTestId('alert-telegram-status')).toContainText('so whether Telegram is linked on Base Sepolia is not known');
  await expect(page.getByTestId('alert-run')).toHaveAttribute('data-problem', 'status-unavailable');
  // The browser's own line is back, and says it is only that.
  await expect(page.getByTestId('alert-telegram-state')).toContainText('Linked: the alert service accepted a test alert from here at');

  await page.getByTestId('alert-telegram-unlink').click();
  await expect(page.getByTestId('alert-run')).toContainText('Telegram alerts are disconnected for this wallet on every network.', { timeout: 30_000 });
  await signedBy(await lastRequest('/unlink/telegram'), me, buildTelegramUnlinkMessage);
  await expect(page.getByTestId('alert-telegram-state')).toContainText('for this wallet on every network');
  expect((await agentState()).linked).not.toContain(me.toLowerCase());

  // Protected mode holds a chat; an unreadable protection check changes nothing.
  // An ordinary wallet's unlink that protected mode holds on another network:
  // that network is named here too, and nothing claims every network is off.
  await controlAgent({ next: { path: '/unlink/telegram', status: 200, body: { ok: true, scope: 'wallet', pending: [{ chain_id: 421614, effective_at: 1_800_000_000 }] } } });
  await page.getByTestId('alert-telegram-unlink').click();
  await expect(page.getByTestId('alert-run')).toContainText('Unlinked on every network except where protected mode keeps the chat receiving alerts', { timeout: 30_000 });
  await expect(page.getByTestId('alert-telegram-pending')).toContainText('Protected mode is on for Arbitrum Sepolia');
  await expect(page.getByTestId('alert-telegram-state')).toContainText('except those protected mode holds, named below');
  // A new link code cancels no hold, so the held network stays named.
  await page.getByTestId('alert-telegram-link').click();
  await expect(page.getByTestId('alert-telegram-code')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('alert-telegram-pending')).toContainText('Protected mode is on for Arbitrum Sepolia');
  await page.reload();
  await expect(page.getByTestId('alert-telegram-pending')).toContainText('Protected mode is on for Arbitrum Sepolia', { timeout: 30_000 });

  // The service names each held network as { chain_id, effective_at }.
  await controlAgent({ next: { path: '/unlink/telegram', status: 200, body: { ok: true, scope: 'chain', pending: [{ chain_id: 84532, effective_at: 1_800_000_000 }] } } });
  await page.getByTestId('alert-telegram-unlink').click();
  // A one-network answer replaces this network's hold and keeps the others.
  const heldHere = page.getByTestId('alert-telegram-pending').filter({ hasText: 'Base Sepolia' });
  await expect(heldHere).toContainText('Protected mode is on for Base Sepolia: that chat keeps every alert until Jan 15, 2027', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('alert-telegram-pending').filter({ hasText: 'Arbitrum Sepolia' })).toHaveCount(1);
  await controlAgent({ next: { path: '/unlink/telegram', status: 200, body: { ok: true, scope: 'chain', pending: [{ chain_id: 84532, effective_at: null }] } } });
  await page.getByTestId('alert-telegram-unlink').click();
  await expect(heldHere).toContainText('The protection delay starts only once the chat has been told', { timeout: 30_000 });
  await expect(page.getByTestId('alert-telegram-state')).toContainText('A smart-account wallet unlinks one network at a time.');
  await controlAgent({ next: { path: '/unlink/telegram', status: 503, body: { error: 'protection-unknown' } } });
  await page.getByTestId('alert-telegram-unlink').click();
  await expect(page.getByTestId('alert-run')).toHaveAttribute('data-problem', 'protection-unknown', { timeout: 30_000 });
  await fitsWidth(page);
});

test('push is offered only when the service can send; reminders and health lines save signed', async ({ launchWallet }) => {
  const { page, account } = await launchWallet('borrower');
  const me = account.address;
  await openChannels(page);
  const push = page.getByTestId('alert-push');
  await expect(push.getByTestId('alert-push-available')).toContainText('Push alerts can be sent now, from the Vaipakam channel', { timeout: 30_000 });
  await expect(push.getByTestId('alert-push-channel')).toHaveAttribute('href', /\/channels\/0x00000000000000000000000000000000000e2e01$/);
  await push.getByTestId('alert-push-enable').click();
  await expect(push.getByTestId('alert-push-on')).toContainText('On, as last seen from this browser at', { timeout: 30_000 });
  const pushReq = await lastRequest('/thresholds');
  expect(pushReq.body).toMatchObject({ push_channel: 'subscribed' });
  expect(pushReq.body).not.toHaveProperty('warn_hf');
  expect(pushReq.body).not.toHaveProperty('notify_maturity_approaching');
  await signedBy(pushReq, me, (w, c, t, k) => buildAlertSettingsMessage(w, c, { pushAlerts: true }, t, k));

  // Payment reminders: off, then on, each save carrying only that switch.
  await expect(page.getByTestId('alert-due-state')).toContainText('on unless they were switched off elsewhere');
  await page.getByTestId('alert-due-toggle').click();
  await expect(page.getByTestId('alert-due-state')).toContainText('Off, as last seen from this browser at', { timeout: 30_000 });
  const off = await lastRequest('/thresholds');
  expect(off.body).toMatchObject({ notify_maturity_approaching: false });
  expect(off.body).not.toHaveProperty('push_channel');
  await signedBy(off, me, (w, c, t, k) => buildAlertSettingsMessage(w, c, { dueDateReminders: false }, t, k));
  // A save still out when the page is left keeps going: back on Alerts the
  // card shows it out and offers no second action, then shows its outcome.
  await controlAgent({ slow: { path: '/thresholds' } });
  await page.getByTestId('alert-due-toggle').click();
  await expect(page.getByTestId('alert-due-toggle')).toBeDisabled({ timeout: 10_000 });
  await page.getByRole('link', { name: 'Vaipakam home' }).click();
  await page.getByTestId('inbox-bell').click();
  await expect(page.getByTestId('alert-due-toggle')).toBeDisabled();
  await expect(page.getByTestId('alert-telegram-unlink')).toBeDisabled();
  await expect(page.getByTestId('alert-due-state')).toContainText('On, as last seen from this browser at', { timeout: 30_000 });
  await expect(page.getByTestId('alert-due-toggle')).toBeEnabled();

  // Health warnings: fixed lines in Basic, editable in Advanced.
  await expect(page.getByTestId('alert-health-bands')).toContainText('below 1.5, 1.2 and 1.05; liquidation is at 1.0.');
  await expect(page.getByTestId('alert-bands-form')).toHaveCount(0);
  await page.evaluate(() => localStorage.setItem('app.mode', 'advanced'));
  await page.reload();
  const form = page.getByTestId('alert-bands-form');
  await expect(form).toBeVisible({ timeout: 30_000 });
  await form.getByTestId('alert-band-alert').fill('1.6');
  await expect(form.getByTestId('alert-bands-problem')).toContainText('The warning must be above the alert');
  await expect(form.getByTestId('alert-bands-save')).toBeDisabled();
  await form.getByTestId('alert-band-warn').fill('1.8');
  await form.getByTestId('alert-band-critical').fill('1.1');
  await form.getByTestId('alert-bands-save').click();
  await expect(page.getByTestId('alert-health-bands')).toContainText('below 1.8, 1.6 and 1.1', { timeout: 30_000 });
  const bands = await lastRequest('/thresholds');
  expect(bands.body).toMatchObject({ warn_hf: 1.8, alert_hf: 1.6, critical_hf: 1.1 });
  await signedBy(bands, me, (w, c, t, k) => buildAlertSettingsMessage(w, c, { bands: { warnHf: 1.8, alertHf: 1.6, criticalHf: 1.1 } }, t, k));
  expect((await agentState()).thresholds[me.toLowerCase()]).toMatchObject({ warn_hf: 1.8, notify_maturity_approaching: true, push_channel: 'subscribed' });
  await fitsWidth(page);
  await page.evaluate(() => localStorage.setItem('app.mode', 'basic'));
});

test('push that cannot send is not offered, and a service that cannot be asked is stated', async ({ launchWallet }) => {
  const { page } = await launchWallet('visitor');
  await controlAgent({ push: 'agent-only' });
  await openChannels(page);
  await expect(page.getByTestId('alert-push-scope')).toContainText('Push covers payment reminders only right now', { timeout: 30_000 });

  await controlAgent({ push: 'unavailable' });
  await page.reload();
  await expect(page.getByTestId('alert-push-unavailable')).toContainText('Push alerts can’t be switched on right now.', { timeout: 30_000 });
  // The service's reason is a setting of this deployment, and said as one.
  await expect(page.getByTestId('alert-push-unavailable')).toContainText('This deployment has not been given the key that signs push alerts. This is the sender of payment reminders.');
  await expect(page.getByTestId('alert-push')).toContainText('This is how this deployment is set up, not a passing outage.');
  await expect(page.getByTestId('alert-push-enable')).toHaveCount(0);

  // Not offered at all: said plainly, with nothing to switch on or join.
  await controlAgent({ push: 'not-offered' });
  await page.reload();
  await expect(page.getByTestId('alert-push-not-offered')).toContainText('Push alerts aren’t offered yet.', { timeout: 30_000 });
  await expect(page.getByTestId('alert-push-enable')).toHaveCount(0);
  await expect(page.getByTestId('alert-push-channel')).toHaveCount(0);

  await controlAgent({ push: 'down' });
  await page.reload();
  await expect(page.getByTestId('alert-push-unknown')).toContainText('Could not ask whether push alerts can be sent', { timeout: 30_000 });
  await expect(page.getByTestId('alert-push-enable')).toHaveCount(0);
  await fitsWidth(page);
});

test('a declined signature sends nothing, and a request already used is refused', async ({ launchWallet }) => {
  const { page, flags } = await launchWallet('visitor');
  await openChannels(page);
  flags.rejectMessages = true;
  await page.getByTestId('alert-due-toggle').click();
  await expect(page.getByTestId('alert-run')).toContainText('The signature was declined, so nothing was sent.', { timeout: 30_000 });
  expect(flags.messageRequests).toBe(1);
  expect((await agentState()).requests).toHaveLength(0);
  await expect(page.getByTestId('alert-due-state')).toContainText('on unless they were switched off elsewhere');

  flags.rejectMessages = false;
  await controlAgent({ next: { path: '/thresholds', status: 409, body: { error: 'request-already-used' } } });
  await page.getByTestId('alert-due-toggle').click();
  await expect(page.getByTestId('alert-run')).toContainText('That signed request was already used; sign again to repeat it.', { timeout: 30_000 });
  // #3922 — a refused write names its request reference, to quote to support.
  await expect(page.getByTestId('alert-run').getByTestId('service-reference')).toHaveText(/Reference [0-9A-HJKMNP-TV-Z]{10}: quote it/);
  await expect(page.getByTestId('alert-due-state')).toContainText('on unless they were switched off elsewhere');
});

test('a request the service could not check yet is kept, survives a reload, and is finished or discarded (#3836)', async ({ launchWallet }) => {
  const { page, account } = await launchWallet('visitor');
  await openChannels(page);
  await controlAgent({ next: { path: '/thresholds', status: 503, body: { error: 'verification-unavailable' } } });
  await page.getByTestId('alert-due-toggle').click();
  await expect(page.getByTestId('alert-run')).toHaveAttribute('data-problem', 'verify-down', { timeout: 30_000 });
  const pending = page.getByTestId('alert-pending');
  await expect(pending).toContainText('Save alert settings: started in this browser at');
  await expect(pending).toContainText('A multi-signature wallet has up to 7 days to approve.');
  await fitsWidth(page);
  const first = (await lastRequest('/thresholds')).body as { issuedAt: number; requestKey: string };

  // Kept in this browser: a reload still offers it.
  await page.reload();
  await expect(pending).toBeVisible({ timeout: 30_000 });

  // Finishing signs the same text again and sends the same request.
  await pending.getByTestId('alert-pending-finish').click();
  await expect(page.getByTestId('alert-run')).toHaveAttribute('data-phase', 'answered', { timeout: 30_000 });
  await expect(page.getByTestId('alert-run')).toHaveAttribute('data-problem', '');
  const again = await lastRequest('/thresholds');
  expect(again.body).toMatchObject({ issuedAt: first.issuedAt, requestKey: first.requestKey });
  await signedBy(again, account.address, (w, c, t, k) => buildAlertSettingsMessage(w, c, { dueDateReminders: false }, t, k));
  await expect(pending).toHaveCount(0);

  // Discarding forgets it without asking the wallet.
  await controlAgent({ next: { path: '/thresholds', status: 503, body: { error: 'verification-unavailable' } } });
  await page.getByTestId('alert-due-toggle').click();
  await expect(pending).toBeVisible({ timeout: 30_000 });
  const sent = (await agentState()).requests.length;
  await pending.getByTestId('alert-pending-discard').click();
  await expect(pending).toHaveCount(0);
  expect((await agentState()).requests).toHaveLength(sent);
});

test('with Terms in force, linking Telegram asks for them first; switching off never does', async ({ launchWallet }) => {
  test.setTimeout(180_000);
  const sc = scenario({ lender: 'freshLender' });
  await sc.diamondWrite('admin', 'publishTos', [1, keccak256(toHex('alpha05 e2e Terms v1'))]);
  const { page, flags } = await launchWallet('freshLender');
  await page.goto('/alerts');
  await connectWallet(page);
  await closeOutOnly(page);
  await expect(page.getByTestId('alert-channels')).toBeVisible({ timeout: 30_000 });

  // Switching reminders off is not a sign-up: no Terms asked.
  await page.getByTestId('alert-due-toggle').click();
  await expect(page.getByTestId('alert-due-state')).toContainText('Off, as last seen from this browser at', { timeout: 30_000 });
  expect(flags.sentTransactions).toBe(0);

  // Leaving the page mid-acceptance keeps the action the prompt was for:
  // back on Alerts it still asks for push, not for a Telegram link.
  await page.getByRole('link', { name: 'Vaipakam home' }).click();
  await page.getByTestId('inbox-bell').click();
  await page.getByTestId('alert-push-enable').click();
  const dialog = page.getByRole('dialog', { name: 'Terms of Service' });
  await expect(dialog).toContainText('Switching on push alerts needs the Terms of Service', { timeout: 30_000 });
  await page.goBack();
  await expect(page.getByTestId('alert-channels')).toHaveCount(0);
  await page.goForward();
  await expect(dialog).toContainText('Switching on push alerts needs the Terms of Service', { timeout: 30_000 });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await page.getByTestId('alert-telegram-link').click();
  await expect(dialog).toContainText('Linking Telegram alerts needs the Terms of Service', { timeout: 30_000 });
  expect((await agentState()).requests.filter((r) => r.path === '/link/telegram')).toHaveLength(0);
  await dialog.getByRole('button', { name: 'Confirm in wallet' }).click();
  await expect(dialog.locator('[data-phase="measured"]')).toHaveAttribute('data-verdict', 'done', { timeout: 60_000 });
  await dialog.getByRole('button', { name: 'Continue: Linking Telegram alerts' }).click();
  await expect(page.getByTestId('alert-telegram-code-value')).toHaveText('E2E00001', { timeout: 30_000 });
  await fitsWidth(page);
});
