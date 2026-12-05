/**
 * #4245 — an offer whose route is dead says so, from the chain's own read
 * (`OfferCancelFacet.isOfferRouteDead`). The lender lists a running loan for
 * sale, then moves its lender position to another wallet: the listing can
 * never complete. Its creator sees the verdict on the offer's page and in
 * Your offers, with its cancel; another wallet sees the verdict for anyone,
 * and cancels it through the reviewed flow, which the protocol accepts from
 * anyone once the route is dead. Runs on the desktop and the phone; the
 * suite reverts the chain after every test.
 */
import type { Page } from '@playwright/test';
import { maxUint256 } from 'viem';
import { openLoan } from '@vaipakam/anvil-harness/lending';
import { scenario, txDeadline } from '../lib/chain';
import { connectWallet, expect, test } from '../lib/wallet';
import { accountFor } from '../lib/wallets';

const terms = { principalWeth: '0.5', collateralTliq: '15000', rateBps: 800, days: 30 };
// `LibPositionNFT.RouteReason.EarlyWithdrawalSale`.
const SALE_ROUTE = 2;

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('a sale listing whose position moved can no longer complete, and anyone may cancel it', async ({ launchWallet }) => {
  test.setTimeout(300_000);
  const sc = scenario();
  const { loanId } = await openLoan(sc, { lender: 'lender', borrower: 'borrower', ...terms });
  // The listing is set up at the protocol, not through the app's form (spec
  // 91 covers the form): no seller bound is held to a figure here.
  const listed = await sc.diamondWrite('lender', 'createLoanSaleOffer', [loanId, 800n, true, 3600n, 0n, maxUint256, await txDeadline(sc)]);
  const offerId = BigInt(sc.decodeDiamondLogs(listed.logs).find((e) => e.eventName === 'OfferCreated')!.args.offerId as bigint);
  const id = offerId.toString();
  const { lenderTokenId } = await sc.read<{ lenderTokenId: bigint }>('getLoanDetails', [loanId]);

  // Confirm the setup from chain state: live before the move, dead after.
  expect(await sc.read<boolean>('isOfferRouteDead', [offerId])).toBe(false);
  await sc.positionTransfer('lender', accountFor('visitor').address, lenderTokenId);
  expect(await sc.read<boolean>('isOfferRouteDead', [offerId])).toBe(true);
  expect(await sc.read<boolean>('isPositionRouteDead', [lenderTokenId, SALE_ROUTE])).toBe(true);

  // The creator: the verdict and its own cancel, on the page and in the list.
  {
    const { page, ctx } = await launchWallet('lender');
    await page.goto(`/offers/${id}`);
    await connectWallet(page);
    await expect(page.getByTestId('offer-route-dead')).toHaveText(
      'This offer can no longer complete: the loan position it is tied to changed after it was posted. Cancel it to close it out.',
      { timeout: 60_000 },
    );
    await expect(page.getByTestId('offer-page-cancel')).toHaveText('Cancel offer');
    await expect(page.getByTestId('offer-elsewhere')).toHaveCount(0);
    await fitsWidth(page);
    await page.goto('/offers');
    await expect(page.getByTestId(`offer-dead-${id}`)).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId(`offer-cancel-${id}`)).toHaveText('Cancel offer');
    await fitsWidth(page);
    await ctx.close();
  }

  // Another wallet: the verdict for anyone, and the cancel it may send.
  const { page } = await launchWallet('borrower');
  await page.goto(`/offers/${id}`);
  await connectWallet(page);
  await expect(page.getByTestId('offer-route-dead')).toContainText('Anyone may cancel it now; what it holds goes back to its holder, never to whoever cancels.', {
    timeout: 60_000,
  });
  await expect(page.getByTestId('offer-elsewhere')).toHaveCount(0);
  await page.getByTestId('offer-page-cancel').click();
  const flow = page.getByTestId(`offer-cancel-panel-${id}`);
  await expect(flow.locator('.receipt')).toBeVisible({ timeout: 60_000 });
  await fitsWidth(page);
  await flow.getByRole('button', { name: 'Confirm in wallet' }).click();
  const finish = flow.locator('[data-phase="measured"]');
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 120_000 });
  await finish.getByRole('button', { name: 'Close' }).click();
  // An unfilled offer's record is cleared at the cancel, so the page then
  // says the id holds no terms (cancelled, or never posted).
  expect(await sc.read<{ creator: string }>('getOffer', [offerId]).then((o) => /^0x0+$/.test(o.creator))).toBe(true);
  await page.reload();
  await expect(page.getByTestId('offer-no-terms')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('offer-route-dead')).toHaveCount(0);
});
