/**
 * #4811 — one private order for several contacts, against the suite's chain.
 * A lender whose vault holds 0.05 WETH free saves two contacts, ticks both on
 * the desk's ticket and signs once, with no transaction: the review names
 * both wallets, says the first to take it gets it, and states what a link
 * reveals. The app then shows one link per contact, one at a time.
 *
 * The first contact opens the second one's link and is told it is for another
 * wallet, with no review. With their own link the page says it is open to
 * them, never naming the other contact, and they take the order: the
 * protocol checks the proof their link carries. The other contact's link then
 * reads an order the chain holds as used.
 *
 * The staged forms (a first turn, then the others) need the chain's clock to
 * pass a stage; `severalTakers.test.ts` covers their rules.
 *
 * Runs on the desktop and the phone project; the chain is reverted after
 * each test.
 */
import { erc20Abi, getAddress, parseEther, type Hex } from 'viem';
import type { Page } from '@playwright/test';
import { WETH } from '@vaipakam/anvil-harness/lending';
import { TOKEN_ABI } from '@vaipakam/anvil-harness/scenarioChain';
import { parsePrivateLink } from '../../src/shared/desk/privateLink';
import { typedMessage } from '../../src/shared/desk/signedOrder';
import { scenario } from '../lib/chain';
import { accountFor } from '../lib/wallets';
import { connectWallet, expect, test } from '../lib/wallet';

const MINT_ABI = [{ type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] }] as const;

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

/** Save one contact in Settings › Contacts. */
async function save(page: Page, address: string, nickname: string): Promise<void> {
  const form = page.getByTestId('contacts-add');
  await form.getByTestId('contacts-address').fill(address);
  await form.getByTestId('contacts-nickname').fill(nickname);
  await form.getByTestId('contacts-save').click();
}

test('one private order for two contacts: one signature, a link each, and only the wallet a link is for can take it with that link', async ({ launchWallet }) => {
  test.setTimeout(360_000);
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  const market = `${WETH.toLowerCase()}-${tliq.toLowerCase()}-30`;
  const borrower = accountFor('borrower').address;
  const second = accountFor('freshBorrower').address;
  const free = parseEther('0.05');
  await sc.write('lender', WETH, TOKEN_ABI, 'deposit', [], free);
  await sc.write('lender', WETH, TOKEN_ABI, 'approve', [sc.diamond, free]);
  await sc.diamondWrite('lender', 'depositToVault', [0, WETH, 0n, free]);
  await sc.write('borrower', tliq, MINT_ABI, 'mint', [borrower, parseEther('250')]);
  await sc.write('borrower', tliq, erc20Abi, 'approve', [sc.diamond, 0n]);

  // ── The maker ticks two contacts and signs once ──
  const maker = await launchWallet('lender', { advanced: true });
  await maker.page.goto('/settings');
  const card = maker.page.getByTestId('settings-contacts');
  if ((await card.getAttribute('open')) === null) await card.locator('summary').first().click();
  await save(maker.page, getAddress(borrower), 'Asha');
  await expect(maker.page.getByTestId('contact')).toHaveCount(1);
  await save(maker.page, getAddress(second), 'Ravi');
  await expect(maker.page.getByTestId('contact')).toHaveCount(2);

  await maker.page.goto(`/desk?market=${market}`);
  await connectWallet(maker.page);
  const ticket = maker.page.getByTestId('desk-ticket');
  await ticket.getByTestId('desk-ticket-mode').getByRole('radio', { name: /For wallets you know/ }).check();
  await ticket.getByTestId('desk-ticket-amount').fill('0.05');
  await ticket.getByTestId('desk-ticket-collateral').fill('250');
  await ticket.getByTestId('desk-ticket-rate').fill('6');
  await ticket.getByTestId('desk-ticket-takers').getByRole('radio', { name: 'Several contacts' }).check();
  const blocker = ticket.getByTestId('desk-ticket-blocker');
  const ticks = ticket.getByTestId('desk-ticket-several');
  await ticks.getByRole('checkbox', { name: /Asha/ }).check();
  await expect(blocker).toHaveText('Tick at least two contacts, or choose one wallet.', { timeout: 60_000 });
  await ticks.getByRole('checkbox', { name: /Ravi/ }).check();
  await expect(blocker).toHaveCount(0);
  await fitsWidth(maker.page);
  await ticket.getByTestId('desk-ticket-review').click();
  const review = ticket.getByTestId('desk-sign-review');
  const receipt = review.locator('.receipt');
  await expect(receipt).toContainText('Asha', { timeout: 60_000 });
  await expect(receipt).toContainText('Ravi');
  await expect(receipt).toContainText('The first to take it gets the whole order');
  await expect(receipt).toContainText('may be able to check whether an address they already know is one of them');
  await review.getByTestId('desk-sign-consent').check();
  const sent = maker.flags.sentTransactions;
  await review.getByTestId('desk-sign-submit').click();
  const made = ticket.getByTestId('desk-private-made');
  await expect(made).toHaveAttribute('data-kept', 'true', { timeout: 60_000 });
  expect(maker.flags.sentTransactions).toBe(sent);

  // ── One link each, one shown at a time ──
  const linkOf = async (wallet: string): Promise<URL> => {
    const row = made.locator(`[data-testid="private-links-row"][data-wallet="${wallet.toLowerCase()}"]`);
    await row.getByTestId('private-links-show').click();
    const box = row.getByTestId('private-link-url');
    await expect(box).toBeVisible();
    await expect(made.getByTestId('private-link-url')).toHaveCount(1);
    return new URL(await box.inputValue());
  };
  const forAsha = await linkOf(borrower);
  const forRavi = await linkOf(second);
  expect(forAsha.hash.toLowerCase()).not.toContain(second.slice(2).toLowerCase());
  const carried = await parsePrivateLink(forAsha.hash);
  if ('problem' in carried) throw new Error(`the link did not read: ${carried.problem}`);
  expect(await sc.read<Hex>('signedOfferOrderHash', [typedMessage(carried.order)])).toBe(carried.orderHash);
  await fitsWidth(maker.page);

  // ── The first contact, with the other's link and then their own ──
  const taker = await launchWallet('borrower', { advanced: true });
  await taker.page.goto(`${forRavi.pathname}${forRavi.hash}`);
  await connectWallet(taker.page);
  await expect(taker.page.getByTestId('private-other-wallet')).toContainText('This link is for another wallet', { timeout: 60_000 });
  await expect(taker.page.getByTestId('private-review')).toHaveCount(0);

  // A new fragment on the same path does not reload the page by itself.
  await taker.page.goto('/');
  await taker.page.goto(`${forAsha.pathname}${forAsha.hash}`);
  await connectWallet(taker.page);
  const page = taker.page.getByTestId('private-page');
  await expect(page).toHaveAttribute('data-signature', 'valid', { timeout: 60_000 });
  await expect(taker.page.getByTestId('private-stage')).toHaveAttribute('data-kind', 'open', { timeout: 60_000 });
  await expect(taker.page.getByTestId('private-when')).toContainText('the first one gets it');
  expect((await page.innerText()).toLowerCase()).not.toContain(second.toLowerCase());
  await fitsWidth(taker.page);
  await taker.page.getByTestId('private-review').click();
  const accept = taker.page.getByTestId('private-fill').locator(`.accept-offer[data-order-hash="${carried.orderHash}"]`);
  await expect(accept.locator('.receipt')).toContainText(carried.orderHash, { timeout: 60_000 });
  await accept.getByTestId('accept-consent').check();
  await accept.getByRole('button', { name: 'Confirm in wallet' }).click();
  await expect(accept.locator('[data-phase="measured"]')).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  expect(await sc.read<bigint>('signedOfferFilledAmount', [carried.orderHash])).toBe(free);

  // The other contact's link now says the order is gone, and offers nothing.
  await taker.page.goto('/');
  await taker.page.goto(`${forRavi.pathname}${forRavi.hash}`);
  await expect(taker.page.getByTestId('private-standing')).toContainText('already taken or cancelled', { timeout: 60_000 });
  await expect(taker.page.getByTestId('private-stage')).toHaveCount(0);
  await expect(taker.page.getByTestId('private-review')).toHaveCount(0);

  // The maker's list keeps who it was for, and reads it as taken.
  await made.getByTestId('desk-sign-done').click();
  const mine = maker.page.getByTestId('desk-private').locator(`[data-order-hash="${carried.orderHash}"]`);
  await expect(mine).toHaveAttribute('data-standing', 'used', { timeout: 60_000 });
  await expect(mine.getByTestId('desk-private-stages')).toContainText('Ravi');
});
