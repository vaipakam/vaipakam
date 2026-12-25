/**
 * #4204 — a private loan by link. A lender whose vault holds 0.05 WETH free
 * signs, from the desk's ticket, an order for one named wallet (the
 * borrower's): the review names that wallet and says the order is listed
 * nowhere and that the platform vouches for neither party. One signature and
 * no transaction later the app shows the link, a copy button and a scannable
 * code; the offer book holds nothing for the lender, and Your private orders
 * lists the order as open on the chain.
 *
 * A third wallet opens the link: it reads the terms the chain will enforce
 * (the maker, the named taker, the amount, rate and term, the lapse time, the
 * fee limits, what happens if it is not repaid, and who stands behind it) and
 * is told the offer is for another wallet, with no review offered. The
 * protocol's own preview of that wallet's fill refuses it
 * (`SignedOfferTakerNotAllowed`), so the page is not the only guard. The
 * named wallet opens the same link, reviews and takes it: the loan is
 * measured, the order is used on the chain, and the maker's list says so.
 *
 * A second test: on a repaid loan, "Lend again on the same terms" fills the
 * desk ticket for a private order with the other party and signs nothing.
 *
 * Runs on the desktop and the phone project; the chain is reverted after
 * each test.
 */
import { erc20Abi, parseEther, type Hex } from 'viem';
import { openLoan, repayInFull, WETH } from '@vaipakam/anvil-harness/lending';
import { TOKEN_ABI } from '@vaipakam/anvil-harness/scenarioChain';
import type { Page } from '@playwright/test';
import { typedMessage } from '../../src/shared/desk/signedOrder';
import { parsePrivateLink } from '../../src/shared/desk/privateLink';
import { ACCEPT_ERRORS } from '../../src/shared/offers/acceptErrors';
import { scenario } from '../lib/chain';
import { signedBookOrders } from '../lib/stub';
import { accountFor } from '../lib/wallets';
import { connectWallet, expect, test } from '../lib/wallet';

const MINT_ABI = [{ type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] }] as const;
/** A fill with no co-signer, of an order signed alone (`signedFill.ts`). */
const NO_FILL_AUTH = { validUntil: 0n, coSignature: '0x', takerProof: [] } as const;
const NO_SET = { others: [], index: 0n } as const;

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('a private order by link: signed for one wallet, listed nowhere; another wallet is refused, the named one takes it', async ({ launchWallet }) => {
  test.setTimeout(360_000);
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  const market = `${WETH.toLowerCase()}-${tliq.toLowerCase()}-30`;
  const lender = accountFor('lender').address.toLowerCase();
  const borrower = accountFor('borrower').address;
  const visitor = accountFor('visitor').address;

  // The maker's vault holds the order's 0.05 WETH free; the taker holds the
  // collateral.
  const free = parseEther('0.05');
  await sc.write('lender', WETH, TOKEN_ABI, 'deposit', [], free);
  await sc.write('lender', WETH, TOKEN_ABI, 'approve', [sc.diamond, free]);
  await sc.diamondWrite('lender', 'depositToVault', [0, WETH, 0n, free]);
  await sc.write('borrower', tliq, MINT_ABI, 'mint', [borrower, parseEther('250')]);
  await sc.write('borrower', tliq, erc20Abi, 'approve', [sc.diamond, 0n]);

  // ── The maker ──
  const maker = await launchWallet('lender', { advanced: true });
  await maker.page.goto(`/desk?market=${market}`);
  await connectWallet(maker.page);
  const ticket = maker.page.getByTestId('desk-ticket');
  await ticket.getByTestId('desk-ticket-mode').getByRole('radio', { name: /For wallets you know/ }).check();
  await ticket.getByTestId('desk-ticket-amount').fill('0.05');
  await ticket.getByTestId('desk-ticket-collateral').fill('250');
  await ticket.getByTestId('desk-ticket-rate').fill('6');
  const blocker = ticket.getByTestId('desk-ticket-blocker');
  await expect(blocker).toHaveText('Type the other wallet’s address.', { timeout: 60_000 });
  await ticket.getByTestId('desk-ticket-taker').fill(lender);
  await expect(blocker).toHaveText('That is your own wallet. Type the other person’s address.');
  await ticket.getByTestId('desk-ticket-taker').fill(borrower);
  await expect(blocker).toHaveCount(0);
  await expect(ticket.getByTestId('desk-ticket-review')).toHaveText('Review private order');
  await fitsWidth(maker.page);

  await ticket.getByTestId('desk-ticket-review').click();
  const review = ticket.getByTestId('desk-sign-review');
  const receipt = review.locator('.receipt');
  await expect(receipt).toContainText('Review your private order', { timeout: 60_000 });
  await expect(receipt).toContainText('Only this wallet may take it');
  await expect(receipt).toContainText(borrower.toLowerCase());
  await expect(receipt).toContainText('This order is not listed anywhere');
  await expect(receipt).toContainText('The platform does not know either of you and vouches for neither');
  await review.getByTestId('desk-sign-consent').check();
  const sent = maker.flags.sentTransactions;
  await review.getByTestId('desk-sign-submit').click();
  const made = ticket.getByTestId('desk-private-made');
  await expect(made).toHaveAttribute('data-kept', 'true', { timeout: 60_000 });
  await expect(made).toContainText('Nothing has moved. Send this link to the person you named');
  await expect(made).toContainText('Not on the offer book');
  await expect(made.getByTestId('private-link-qr')).toBeVisible();
  expect(maker.flags.sentTransactions).toBe(sent);
  const link = await made.getByTestId('private-link-url').inputValue();
  const url = new URL(link);
  expect(url.pathname).toBe('/private');
  expect(url.search).toBe('');
  const carried = await parsePrivateLink(url.hash);
  if ('problem' in carried) throw new Error(`the link did not read: ${carried.problem}`);
  expect(carried.order.allowedTaker).toBe(borrower.toLowerCase());
  expect(carried.order.signer).toBe(lender);
  // What the link carries is the order the chain will check.
  expect(await sc.read<Hex>('signedOfferOrderHash', [typedMessage(carried.order)])).toBe(carried.orderHash);
  await fitsWidth(maker.page);

  // Nothing reached the offer book, in any market.
  const book = await signedBookOrders();
  expect(book.filter((o) => o.orderHash === carried.orderHash || o.signer === lender)).toEqual([]);
  // It is kept on this device under Your private orders, open on the chain.
  await made.getByTestId('desk-sign-done').click();
  const mine = maker.page.getByTestId('desk-private').locator(`[data-order-hash="${carried.orderHash}"]`);
  await expect(mine).toHaveAttribute('data-standing', 'open', { timeout: 60_000 });

  // ── Another wallet ──
  const other = await launchWallet('visitor', { advanced: true });
  await other.page.goto(`${url.pathname}${url.hash}`);
  await connectWallet(other.page);
  const page = other.page.getByTestId('private-page');
  await expect(page).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
  // The maker is named as such only once the link's signature reads as theirs.
  await expect(page).toHaveAttribute('data-signature', 'valid', { timeout: 60_000 });
  await expect(other.page.getByTestId('private-lead')).toContainText(lender);
  await expect(other.page.getByTestId('private-maker')).toHaveText(lender);
  await expect(other.page.getByTestId('private-taker')).toHaveText(borrower.toLowerCase());
  await expect(other.page.getByTestId('private-terms')).toContainText('at 6% a year for 30 days');
  await expect(other.page.getByTestId('private-lapses')).not.toBeEmpty();
  await expect(other.page.getByTestId('private-fees')).toContainText('at most');
  await expect(other.page.getByTestId('private-default')).toContainText('grace period');
  await expect(other.page.getByTestId('private-vouch')).toContainText('vouches for neither');
  await expect(other.page.getByTestId('private-other-wallet')).toContainText('This offer is for another wallet');
  await expect(other.page.getByTestId('private-review')).toHaveCount(0);
  await fitsWidth(other.page);
  // The protocol refuses that wallet's fill too: the page is not the only guard.
  const preview = (who: Hex) =>
    sc.read<{ accept: { errorCode: number | bigint } }>('previewSignedOfferAccept', [typedMessage(carried.order), carried.signature, NO_SET, who, NO_FILL_AUTH]);
  expect(ACCEPT_ERRORS[Number((await preview(visitor)).accept.errorCode)]).toBe('SignedOfferTakerNotAllowed');
  expect(ACCEPT_ERRORS[Number((await preview(borrower)).accept.errorCode)]).not.toBe('SignedOfferTakerNotAllowed');

  // ── The named wallet ──
  const taker = await launchWallet('borrower', { advanced: true });
  await taker.page.goto(`${url.pathname}${url.hash}`);
  await connectWallet(taker.page);
  await expect(taker.page.getByTestId('private-other-wallet')).toHaveCount(0);
  await taker.page.getByTestId('private-review').click();
  const fill = taker.page.getByTestId('private-fill');
  const acceptReview = fill.locator(`.accept-offer[data-order-hash="${carried.orderHash}"]`);
  await expect(acceptReview.locator('.receipt')).toContainText(carried.orderHash, { timeout: 60_000 });
  await acceptReview.getByTestId('accept-consent').check();
  await acceptReview.getByRole('button', { name: 'Confirm in wallet' }).click();
  const finish = acceptReview.locator('[data-phase="measured"]');
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  await expect(finish).toContainText('with you as the borrower');
  expect(await sc.read<bigint>('signedOfferFilledAmount', [carried.orderHash])).toBe(free);
  await fitsWidth(taker.page);

  // The maker's list reads it as taken.
  await expect(mine).toHaveAttribute('data-standing', 'used', { timeout: 60_000 });
});

test('a repaid loan: “Lend again on the same terms” fills the ticket for a private order with the other party, and signs nothing', async ({ launchWallet }) => {
  test.setTimeout(300_000);
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  // The app's own lifecycle settings (full-term interest, no part repayment,
  // no periods), which the ticket can repeat.
  const { loanId } = await openLoan(sc, {
    lender: 'lender',
    borrower: 'borrower',
    principalWeth: '0.2',
    collateralTliq: '1000',
    rateBps: 450,
    days: 30,
    fullTermInterest: true,
    allowsPartialRepay: false,
  });
  await repayInFull(sc, 'borrower', loanId);
  const borrower = accountFor('borrower').address.toLowerCase();

  const { page, flags } = await launchWallet('lender', { advanced: true });
  await page.goto(`/positions/${loanId}`);
  await connectWallet(page);
  const card = page.getByTestId('position-again');
  await expect(card).toContainText('Nothing is signed until you review it', { timeout: 60_000 });
  const signed = Object.values(flags.typedDataRequests).reduce((a, b) => a + b, 0);
  const sent = flags.sentTransactions;
  await card.getByTestId('position-again-open').click();

  await expect(page).toHaveURL(new RegExp(`/desk\\?market=${WETH.toLowerCase()}-${tliq.toLowerCase()}-30`));
  const ticket = page.getByTestId('desk-ticket');
  await expect(ticket.getByTestId('desk-ticket-mode').getByRole('radio', { name: /For wallets you know/ })).toBeChecked();
  await expect(ticket.getByTestId('desk-ticket-amount')).toHaveValue('0.2');
  await expect(ticket.getByTestId('desk-ticket-collateral')).toHaveValue('1000');
  await expect(ticket.getByTestId('desk-ticket-rate')).toHaveValue('4.5');
  await expect(ticket.getByTestId('desk-ticket-taker')).toHaveValue(borrower);
  await expect(ticket.getByTestId('desk-sign-review')).toHaveCount(0);
  expect(Object.values(flags.typedDataRequests).reduce((a, b) => a + b, 0)).toBe(signed);
  expect(flags.sentTransactions).toBe(sent);
  await fitsWidth(page);
});
