/**
 * #4811 — contacts on this device and shared lists, against the suite's
 * chain. A lender saves two wallets as contacts in Settings › Contacts: the
 * card says first that the list is kept only in this browser; an address
 * that starts and ends like a saved contact is refused with no way past.
 * The private ticket's picker fills the wallet field from a contact and
 * names it.
 *
 * The lender then signs a shared list of both contacts: a message, never a
 * transaction. The list's link carries it in the fragment. Another wallet
 * opens the link: the review proves the signature, states the list's name,
 * signer, version and every wallet, and importing adds the wallets to that
 * reader's contacts under the owner's suggested nicknames; the reader's
 * Settings shows the list as signed by the lender, not as theirs. Opening
 * the same link again says the version is already held and offers no import.
 *
 * A stored contact list that cannot be read is said so and kept, until the
 * reader starts a new one on a second press.
 *
 * Runs on the desktop and the phone project; the chain is reverted after
 * each test.
 */
import { getAddress, type Hex } from 'viem';
import type { Page } from '@playwright/test';
import { WETH } from '@vaipakam/anvil-harness/lending';
import { scenario } from '../lib/chain';
import { accountFor } from '../lib/wallets';
import { connectWallet, expect, test } from '../lib/wallet';

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

/** Open Settings › Contacts. */
async function openContacts(page: Page): Promise<void> {
  await page.goto('/settings');
  const card = page.getByTestId('settings-contacts');
  if ((await card.getAttribute('open')) === null) await card.locator('summary').first().click();
  await expect(page.getByTestId('contacts-lead')).toContainText('kept only in this browser on this device');
}

/** Save one contact through the card's form. */
async function save(page: Page, address: string, nickname: string): Promise<void> {
  const form = page.getByTestId('contacts-add');
  await form.getByTestId('contacts-address').fill(address);
  await form.getByTestId('contacts-nickname').fill(nickname);
  await form.getByTestId('contacts-save').click();
}

/** A different checksummed address sharing the first and last digits of `a`. */
function lookalikeOf(a: Hex): Hex {
  const hex = a.toLowerCase().slice(2);
  const middle = hex.slice(3, -3).split('').map((c) => (c === 'a' ? 'b' : 'a')).join('');
  return getAddress(`0x${hex.slice(0, 3)}${middle}${hex.slice(-3)}`);
}

test('contacts on this device, a signed shared list by link, and its import by another wallet', async ({ launchWallet }) => {
  test.setTimeout(240_000);
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  const market = `${WETH.toLowerCase()}-${tliq.toLowerCase()}-30`;
  const lender = accountFor('lender').address;
  const borrower = accountFor('borrower').address;
  const second = accountFor('freshBorrower').address;

  // ── The owner's contacts ──
  const owner = await launchWallet('lender', { advanced: true });
  await openContacts(owner.page);
  await expect(owner.page.getByTestId('contacts-none')).toBeVisible();
  await save(owner.page, getAddress(borrower), 'Asha');
  await expect(owner.page.getByTestId('contacts-added')).toBeVisible();
  await save(owner.page, getAddress(second), 'Ravi');
  await expect(owner.page.getByTestId('contact')).toHaveCount(2);
  // A look-alike of a saved contact is refused outright.
  await save(owner.page, lookalikeOf(borrower), 'Not Asha');
  await expect(owner.page.getByTestId('contacts-add')).toContainText('starts and ends like your contact Asha');
  await expect(owner.page.getByTestId('contact')).toHaveCount(2);
  await owner.page.getByTestId('contacts-add').getByTestId('contacts-address').fill('');
  await owner.page.getByTestId('contacts-add').getByTestId('contacts-nickname').fill('');
  await fitsWidth(owner.page);

  // ── The private ticket's picker fills the wallet field and names it ──
  await owner.page.goto(`/desk?market=${market}`);
  await connectWallet(owner.page);
  const ticket = owner.page.getByTestId('desk-ticket');
  await ticket.getByTestId('desk-ticket-mode').getByRole('radio', { name: /For wallets you know/ }).check();
  await ticket.getByTestId('contact-picker-select').selectOption(getAddress(borrower));
  await expect(ticket.getByTestId('desk-ticket-taker')).toHaveValue(new RegExp(borrower.slice(2), 'i'));
  await expect(ticket.getByTestId('contact-picker-is')).toHaveText('Your contact Asha.');

  // ── The owner signs a shared list: a message, not a transaction ──
  await openContacts(owner.page);
  const lists = owner.page.getByTestId('shared-lists');
  await expect(lists.getByTestId('shared-lists-none')).toBeVisible();
  await lists.getByTestId('shared-list-new').click();
  const form = lists.getByTestId('shared-list-form');
  await form.getByTestId('shared-list-name').fill('Desk partners');
  await form.getByTestId('shared-list-wallets').getByRole('checkbox').nth(0).check();
  await form.getByTestId('shared-list-wallets').getByRole('checkbox').nth(1).check();
  const sent = owner.flags.sentTransactions;
  await form.getByTestId('shared-list-sign').click();
  const mine = lists.getByTestId('shared-list');
  await expect(mine).toHaveAttribute('data-mine', 'true', { timeout: 60_000 });
  await expect(mine).toContainText('Desk partners, version 1, 2 wallets');
  expect(owner.flags.sentTransactions).toBe(sent);
  const linkBox = mine.getByTestId('shared-list-link-url');
  await expect(linkBox).toBeVisible();
  const url = new URL(await linkBox.inputValue());
  expect(url.pathname).toBe('/list');
  expect(url.search).toBe('');
  expect(url.hash.length).toBeGreaterThan(1);
  await fitsWidth(owner.page);

  // ── Another wallet opens the link and imports it ──
  const reader = await launchWallet('visitor', { advanced: true });
  await reader.page.goto(`${url.pathname}${url.hash}`);
  const page = reader.page.getByTestId('list-page');
  await expect(page).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
  const review = reader.page.getByTestId('list-review');
  await expect(review).toHaveAttribute('data-signature', 'valid', { timeout: 60_000 });
  await expect(review).toHaveAttribute('data-standing', 'new');
  await expect(review).toContainText('The list owner has no say over your funds, offers or loans.');
  await expect(review.getByTestId('list-name')).toHaveText('Desk partners');
  await expect(review.getByTestId('list-owner')).toContainText(lender, { ignoreCase: true });
  await expect(review.getByTestId('list-version')).toHaveText('1');
  await expect(review.getByTestId('list-issued')).toContainText('UTC');
  const wallets = review.getByTestId('list-wallet');
  await expect(wallets).toHaveCount(2);
  for (const w of await wallets.all()) await expect(w).toHaveAttribute('data-plan', 'add');
  await fitsWidth(reader.page);
  await review.getByTestId('list-import').click();
  await expect(review.getByTestId('list-imported')).toBeVisible();

  // The reader's contacts now hold both wallets under the owner's names, and
  // the list is kept as the lender's, not theirs.
  await openContacts(reader.page);
  const saved = reader.page.getByTestId('contact');
  await expect(saved).toHaveCount(2);
  await expect(reader.page.getByTestId('contacts-list')).toContainText('Asha');
  await expect(reader.page.getByTestId('contacts-list')).toContainText('Ravi');
  const kept = reader.page.getByTestId('shared-lists').getByTestId('shared-list');
  await expect(kept).toHaveAttribute('data-mine', 'false');
  await expect(kept).toContainText('Desk partners, version 1, 2 wallets');
  await expect(kept.getByTestId('shared-list-share')).toHaveCount(0);

  // The same link again: this version is already held, and nothing is offered.
  await reader.page.goto(`${url.pathname}${url.hash}`);
  const again = reader.page.getByTestId('list-review');
  await expect(again).toHaveAttribute('data-signature', 'valid', { timeout: 60_000 });
  await expect(again).toHaveAttribute('data-standing', 'same');
  await expect(again.getByTestId('list-standing')).toHaveText('You already have this version of the list.');
  await expect(again.getByTestId('list-import')).toHaveCount(0);
  for (const w of await again.getByTestId('list-wallet').all()) await expect(w).toHaveAttribute('data-plan', 'kept');
});

test('a contact list that cannot be read is kept until a new one is started', async ({ launchWallet }) => {
  const { page } = await launchWallet('lender', { advanced: true });
  await page.goto('/settings');
  const stored = () => page.evaluate(() => localStorage.getItem('alpha05.contacts.v1'));
  await page.evaluate(() => localStorage.setItem('alpha05.contacts.v1', '{damaged'));
  await page.reload();
  await openContacts(page);
  await expect(page.getByTestId('device-contacts-unread')).toContainText('can’t be read');
  await expect(page.getByTestId('contacts-none')).toHaveCount(0);
  await expect(page.getByTestId('contacts-save')).toBeDisabled();
  expect(await stored()).toBe('{damaged');
  await page.getByTestId('device-contacts-start').click();
  expect(await stored()).toBe('{damaged');
  await page.getByTestId('device-contacts-start-confirm').click();
  await expect(page.getByTestId('contacts-none')).toBeVisible();
  await save(page, getAddress(accountFor('borrower').address), 'Asha');
  await expect(page.getByTestId('contact')).toHaveCount(1);
});
