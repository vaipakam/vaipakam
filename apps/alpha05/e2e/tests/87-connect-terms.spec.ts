/** The wallet picker opens first. Only a connected wallet that needs
 * Terms on its network gets an automatic review and the key risks.
 * Declining leaves the close-out actions available.
 */
import type { Page } from '@playwright/test';
import { keccak256, toHex } from 'viem';
import { scenario } from '../lib/chain';
import { KNOWN_DELEGATORS } from '../../src/chain/knownDelegators';
import { anvilRpc, increaseTime } from '../lib/anvil';
import { acceptTermsAtConnect, closeOutOnly, connectWallet, expect, test } from '../lib/wallet';
import { accountFor } from '../lib/wallets';

const DAY = 24 * 60 * 60;

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('with no Terms in force, Connect opens the wallet list at once', async ({ launchWallet }) => {
  const { page } = await launchWallet('visitor', { preAuthorized: false });
  await page.goto('/');
  await page.getByRole('button', { name: 'Connect wallet' }).click();
  await expect(page.getByTestId('terms-key-risks')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /vaipakam test wallet/i }).first()).toBeVisible({ timeout: 10_000 });
});

test('the wallet picker opens before the Terms and risks, even with Terms in force', async ({ launchWallet }) => {
  const sc = scenario({ lender: 'freshLender' });
  const hash = keccak256(toHex('alpha05 e2e Terms v1'));
  await sc.diamondWrite('admin', 'publishTos', [1, hash]);
  const { page, flags } = await launchWallet('freshLender', { preAuthorized: false });
  await page.goto('/settings');
  const sent = flags.sentTransactions;
  const dialog = page.getByRole('dialog', { name: 'Terms of Service' });
  await page.getByRole('button', { name: 'Connect wallet' }).click();
  const picker = page.getByRole('button', { name: /vaipakam test wallet/i }).first();
  await expect(picker).toBeVisible({ timeout: 10_000 });
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('terms-key-risks')).toHaveCount(0);
  await picker.click();
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByRole('link', { name: 'Read the Terms (version 1)' })).toHaveAttribute('href', 'https://vaipakam.com/terms/v1');
  await expect(dialog.getByRole('link', { name: 'Privacy notice' })).toHaveAttribute('href', 'https://vaipakam.com/privacy');
  await expect(dialog).toContainText(hash.slice(2, 10));
  await expect(dialog).toContainText(hash.slice(-8));
  await expect(dialog.getByTestId('terms-key-risks').locator('li')).not.toHaveCount(0);
  expect(flags.sentTransactions).toBe(sent);
  await fitsWidth(page);
});

test('a delegated wallet confirms inside the review before the Terms, without sending anything', async ({ launchWallet }) => {
  const sc = scenario({ lender: 'freshLender' });
  await sc.diamondWrite('admin', 'publishTos', [1, keccak256(toHex('alpha05 e2e Terms v1'))]);
  const { page, account, flags } = await launchWallet('freshLender');
  const delegate = KNOWN_DELEGATORS[0]!.delegate;
  await anvilRpc('anvil_setCode', [account.address, `0xef0100${delegate.slice(2)}`]);
  const sent = flags.sentTransactions;
  await page.goto('/settings');
  const check = page.getByRole('dialog', { name: 'Check your wallet' });
  await expect(check).toBeVisible({ timeout: 30_000 });
  await expect(check.getByTestId('delegation-confirm')).toBeVisible();
  await expect(page.getByTestId('terms-key-risks')).toHaveCount(0);
  await check.getByRole('button', { name: 'Cancel' }).click();
  await page.getByTestId('terms-hold').getByRole('button', { name: 'Review Terms' }).click();
  await check.getByTestId('delegation-confirm').click();
  const terms = page.getByRole('dialog', { name: 'Terms of Service' });
  await expect(terms.getByTestId('terms-key-risks')).toBeVisible();
  await expect(terms.getByRole('heading', { name: 'Terms of Service', exact: true })).toBeFocused();
  await terms.getByRole('button', { name: 'Cancel' }).click();
  await page.getByTestId('terms-hold').getByRole('button', { name: 'Review Terms' }).click();
  await expect(terms).toBeVisible();
  expect(flags.sentTransactions).toBe(sent);
});

test('a current wallet opens its settings without a Terms review', async ({ launchWallet }) => {
  const sc = scenario({ lender: 'freshLender' });
  const hash = keccak256(toHex('alpha05 e2e Terms v1'));
  await sc.diamondWrite('admin', 'publishTos', [1, hash]);
  await sc.diamondWrite('lender', 'acceptTerms', [1, hash]);
  const { page, flags } = await launchWallet('freshLender');
  await page.goto('/settings');
  const sent = flags.sentTransactions;
  await connectWallet(page);
  await expect(page.getByTestId('settings-risk')).toBeAttached({ timeout: 30_000 });
  await expect(page.getByTestId('terms-key-risks')).toHaveCount(0);
  await expect(page.getByTestId('terms-hold')).toHaveCount(0);
  expect(flags.sentTransactions).toBe(sent);
});

test('once connected, the wallet records its own acceptance before the page body is shown', async ({ launchWallet }) => {
  test.setTimeout(180_000);
  const sc = scenario({ lender: 'freshLender' });
  await sc.diamondWrite('admin', 'publishTos', [1, keccak256(toHex('alpha05 e2e Terms v1'))]);
  const { page, flags } = await launchWallet('freshLender');
  await page.goto('/vault');
  await connectWallet(page);
  await expect(page.getByTestId('terms-hold')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('vault-deposit-open')).toHaveCount(0);
  const dialog = page.getByRole('dialog', { name: 'Terms of Service' });
  await expect(dialog).toContainText('and the risks below. Confirm in your wallet', { timeout: 30_000 });
  await fitsWidth(page);
  const sent = flags.sentTransactions;
  await acceptTermsAtConnect(page);
  expect(flags.sentTransactions).toBe(sent + 1);
  expect(await sc.read('isTermsCurrent', [accountFor('freshLender').address])).toBe(true);
  await expect(page.getByTestId('vault-deposit-open')).toBeVisible({ timeout: 30_000 });
});

test('declining at Connect keeps only the close-out actions, with a standing notice', async ({ launchWallet }) => {
  const sc = scenario({ lender: 'freshLender' });
  await sc.diamondWrite('admin', 'publishTos', [1, keccak256(toHex('alpha05 e2e Terms v1'))]);
  const { page, flags } = await launchWallet('freshLender');
  await page.goto('/vault');
  await connectWallet(page);
  const sent = flags.sentTransactions;
  await closeOutOnly(page);
  await expect(page.getByTestId('connect-terms-exits')).toContainText('can deposit, repay, close, add collateral, claim, withdraw, cancel and change its account safety settings here');
  expect(flags.sentTransactions).toBe(sent);
  expect(await sc.read('isTermsCurrent', [accountFor('freshLender').address])).toBe(false);
  await fitsWidth(page);
});

test('a material change: shown at Connect with its date, put off until then, and accepted with the latest in one transaction', async ({ launchWallet }) => {
  test.setTimeout(240_000);
  const sc = scenario({ lender: 'freshLender' });
  await sc.diamondWrite('admin', 'publishTos', [1, keccak256(toHex('alpha05 e2e Terms v1'))]);
  const block = await sc.pub.getBlock({ blockTag: 'latest' });
  const effectiveAt = block.timestamp + BigInt(8 * DAY);
  await sc.diamondWrite('admin', 'announceTos', [2, keccak256(toHex('alpha05 e2e Terms v2')), effectiveAt]);

  const { page, flags } = await launchWallet('freshLender', { preAuthorized: false });
  await page.goto('/');
  await connectWallet(page);
  await expect(page.getByTestId('connect-terms-announced')).toContainText('Version 2 of the Terms comes into force on');
  await expect(page.getByRole('link', { name: 'Read the Terms (version 2)' })).toHaveAttribute('href', 'https://vaipakam.com/terms/v2');

  // A first acceptance during the notice records both versions at once.
  const sent = flags.sentTransactions;
  await acceptTermsAtConnect(page);
  expect(flags.sentTransactions).toBe(sent + 1);
  const me = accountFor('freshLender').address;
  expect((await sc.read<readonly number[]>('getUserAcceptedTosVersions', [me])).map(Number)).toEqual([1, 2]);
  await expect(page.getByTestId('terms-update')).toHaveCount(0);
  await fitsWidth(page);
});

test('a current wallet that puts off a material change stays current until its date, then is asked again', async ({ launchWallet }) => {
  test.setTimeout(240_000);
  const sc = scenario({ lender: 'freshLender' });
  await sc.diamondWrite('admin', 'publishTos', [1, keccak256(toHex('alpha05 e2e Terms v1'))]);
  await sc.diamondWrite('lender', 'acceptTerms', [1, keccak256(toHex('alpha05 e2e Terms v1'))]);
  const block = await sc.pub.getBlock({ blockTag: 'latest' });
  await sc.diamondWrite('admin', 'announceTos', [2, keccak256(toHex('alpha05 e2e Terms v2')), block.timestamp + BigInt(8 * DAY)]);

  const { page, flags } = await launchWallet('freshLender');
  await page.goto('/');
  await connectWallet(page);
  const notice = page.getByTestId('terms-update');
  await expect(notice).toHaveAttribute('data-due', 'yes', { timeout: 60_000 });
  await expect(notice).toContainText('Version 2 of the Terms comes into force on Base Sepolia on');
  await expect(page.getByTestId('terms-hold')).toHaveCount(0);
  const sent = flags.sentTransactions;
  await page.getByTestId('terms-update-later').click();
  await expect(notice).toHaveCount(0);
  expect(flags.sentTransactions).toBe(sent);
  expect(await sc.read('isTermsCurrent', [accountFor('freshLender').address])).toBe(true);

  // Past the date the wallet is no longer current, and the page waits again.
  await increaseTime(8 * DAY + 60);
  await page.reload();
  await expect(page.getByTestId('terms-hold')).toBeVisible({ timeout: 60_000 });
  expect(await sc.read('isTermsCurrent', [accountFor('freshLender').address])).toBe(false);
});
