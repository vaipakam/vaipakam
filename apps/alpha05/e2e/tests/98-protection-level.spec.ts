/**
 * #3345 — the protection level and the security checkup, against the suite's
 * chain. The level is read from the settings in force: a wallet without
 * protected mode reads "off", and once protected mode is on with no Ready
 * idle period it meets Basic. Picking a stronger level lists its missing
 * steps in order, the recovery address first, and Maximum asks for two
 * signers and co-sign. The checkup page rates the account the same way and
 * states what it cannot know (the alert link seen only from this browser,
 * the anti-phishing phrase not built yet). Nothing is signed. Runs on the
 * desktop and the phone.
 */
import type { Page } from '@playwright/test';
import { scenario } from '../lib/chain';
import { connectNotCurrent, expect, test } from '../lib/wallet';
import { publishTermsNoneAccepted } from '../lib/terms';
import { enableProtection } from '../lib/protection';

const DAY = 24 * 60 * 60;

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test.beforeEach(async () => {
  await publishTermsNoneAccepted();
});

test('the level reads off, then Basic once protected mode is on, and lists the steps toward a stronger one', async ({ launchWallet }) => {
  test.setTimeout(240_000);
  const sc = scenario({ lender: 'freshLender' });
  const { page, flags } = await launchWallet('freshLender');
  const sent = flags.sentTransactions;
  await page.goto('/protection');
  await connectNotCurrent(page);
  const level = page.getByTestId('preset');
  await expect(level.getByTestId('preset-met')).toHaveAttribute('data-kind', 'off', { timeout: 60_000 });
  // A recovery address comes before protected mode can be switched on.
  const first = level.getByTestId('preset-steps').getByTestId('preset-step');
  await expect(first.nth(0)).toHaveAttribute('data-kind', 'recovery');
  await expect(first.nth(1)).toHaveAttribute('data-kind', 'enable');
  await expect(level).toContainText('No level stops a payment a loan owes another party');

  await enableProtection(sc, 'lender', 2 * DAY);
  await page.reload();
  await connectNotCurrent(page);
  await expect(level.getByTestId('preset-met')).toHaveAttribute('data-preset', 'basic', { timeout: 60_000 });

  // Strong (picked by default above Basic): the recovery address first, then one signer, then the idle period.
  // The recovery address asked for on the way in is still waiting, so its step says when it applies.
  const kinds = () => level.getByTestId('preset-step').evaluateAll((els) => els.map((e) => e.getAttribute('data-kind')));
  await expect.poll(kinds).toEqual(['recovery', 'inviteSigner', 'readyIdle']);
  await expect(level.getByTestId('preset-steps')).toContainText('Your recovery address applies from');
  // The waiting list names it too, and every source of a waiting change was read.
  await expect(level.getByTestId('preset-waiting')).toContainText('A new recovery address: applies from', { timeout: 60_000 });
  await expect(level.getByTestId('preset-waiting-unread')).toHaveCount(0);

  // Maximum: two signers and co-sign; no Ready balance is held, so no Ready step.
  await level.getByTestId('preset-target-maximum').check();
  await expect.poll(kinds).toEqual(['recovery', 'inviteSigner', 'cosignOn']);
  await expect(level.getByTestId('preset-steps')).toContainText('Add 2 more signers');

  // Basic is met: nothing left.
  await level.getByTestId('preset-target-basic').check();
  await expect(level.getByTestId('preset-steps-none')).toBeVisible();
  await fitsWidth(page);
  expect(flags.sentTransactions).toBe(sent);
});

test('the checkup rates the account and states what it cannot know', async ({ launchWallet }) => {
  test.setTimeout(180_000);
  const sc = scenario({ lender: 'freshLender' });
  await enableProtection(sc, 'lender', 2 * DAY);
  const { page, flags } = await launchWallet('freshLender');
  const sent = flags.sentTransactions;
  await page.goto('/checkup');
  await connectNotCurrent(page);
  await expect(page.getByTestId('checkup-level')).toHaveAttribute('data-preset', 'basic', { timeout: 60_000 });
  await expect(page.getByTestId('checkup-next')).toHaveAttribute('data-kind', 'recovery');
  await expect(page.getByTestId('checkup-recovery')).toHaveAttribute('data-state', 'todo');
  await expect(page.getByTestId('checkup-signers')).toHaveAttribute('data-state', 'todo');
  await expect(page.getByTestId('checkup-alerts')).toContainText('One linked on another device may exist');
  await expect(page.getByTestId('checkup-phrase')).toContainText('Not available yet');
  // The recovery address asked for on the way in is still waiting out its delay.
  await expect(page.getByTestId('checkup-waiting')).toHaveAttribute('data-state', 'info');
  await expect(page.getByTestId('checkup-waiting')).toContainText('waiting; the first applies from');
  const checkupLinks = [
    ['Manage recovery', 'vault-safety'],
    ['Manage signers', 'signer-title'],
    ['Review approvals', 'settings-approvals'],
  ];
  for (const [label, id] of checkupLinks) {
    await page.getByRole('link', { name: label }).click();
    const heading = page.locator(`#${id}`);
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Security checkup' })).toBeVisible();
  }
  await fitsWidth(page);
  expect(flags.sentTransactions).toBe(sent);
});
