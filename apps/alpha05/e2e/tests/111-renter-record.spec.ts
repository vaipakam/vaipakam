/**
 * Rent an NFT with several copies (#5062): such a collection never keeps a
 * record of its user, so the review tells the renter that other apps will
 * not see them, and does not stop the rental. The rental's own page repeats
 * the line, and the owner's vault records the renter.
 */
import { parseAbi, parseEther, type Hex } from 'viem';
import { createOfferSigned } from '@vaipakam/anvil-harness/offerPost';
import { ageOffer } from '@vaipakam/anvil-harness/lending';
import { scenario, sendNftToVault, txDeadline } from '../lib/chain';
import { accountFor } from '../lib/wallets';
import { expect, test } from '../lib/wallet';

const MULTI_ABI = parseAbi(['function mint(address to, uint256 id, uint256 amount)']);
const TOKEN_ABI = parseAbi(['function mint(address to, uint256 amount)']);
const ZERO: Hex = '0x0000000000000000000000000000000000000000';
const NOT_SEEN = 'Games and apps that read the collection will not see you';

test('a renter reads that other apps will not see them, and rents all the same', async ({ launchWallet }, testInfo) => {
  test.setTimeout(240_000);
  const sc = scenario();
  const mocks = sc.fixture.artifact.testnetMocks as Record<string, Hex>;
  const multi = mocks.multiToken!;
  const pay = mocks.liquidToken!;
  const owner = accountFor('lender').address;
  const renter = accountFor('borrower').address;
  const tokenId = BigInt(Date.now()) * 10n + BigInt(testInfo.project.name === 'phone' ? 7 : 3);
  await sc.write('lender', multi, MULTI_ABI, 'mint', [owner, tokenId, 2n]);
  await sendNftToVault(sc, 'lender', multi, tokenId, 2n);
  await sc.write('borrower', pay, TOKEN_ABI, 'mint', [renter, parseEther('100')]);
  const fee = parseEther('2');
  const created = await createOfferSigned(sc, 'lender',
    {
      offerType: 0,
      lendingAsset: multi,
      amount: fee,
      interestRateBps: 0n,
      collateralAsset: ZERO,
      collateralAmount: 0n,
      durationDays: 5n,
      assetType: 2,
      tokenId,
      quantity: 2n,
      creatorRiskAndTermsConsent: true,
      prepayAsset: pay,
      collateralAssetType: 0,
      collateralTokenId: 0n,
      collateralQuantity: 0n,
      allowsPartialRepay: false,
      amountMax: fee,
      interestRateBpsMax: 0n,
      collateralAmountMax: 0n,
      periodicInterestCadence: 0,
      expiresAt: 0n,
      fillMode: 0,
      allowsPrepayListing: false,
      allowsParallelSale: false,
      refinanceTargetLoanId: 0n,
      useFullTermInterest: false,
      lifecycleFlex: 0,
      integrator: '0x0000000000000000000000000000000000000000',
      linkKind: 0, // #3635 A — no market link
      linkMarginBps: 0,
      rateFarFromAverageAcknowledged: false, // #3713
      minLiquidationLtvBps: 0, // #4475 — no bound on the opening stamp
      maxLiqDiscountBps: 10_000,
      dueBy: 0n, // #4734 — a term, never a due date
    }, await txDeadline(sc));
  const offerId = BigInt(sc.decodeDiamondLogs(created.logs).find((e) => e.eventName === 'OfferCreated')!.args.offerId as bigint);
  await ageOffer(sc, offerId);

  const { page } = await launchWallet('borrower');
  await page.goto(`/offers/${offerId}`);
  const flow = page.getByTestId('rent-accept');
  // The page is still laying itself out right after it opens, so a press can
  // land beside the button; press again until the review opens.
  await expect(async () => {
    if (!(await flow.isVisible())) await page.getByTestId('offer-page-take').click({ timeout: 5_000 });
    await expect(flow).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await expect(flow.locator('.receipt')).toContainText(NOT_SEEN, { timeout: 60_000 });
  await flow.getByTestId('rent-consent').check();
  await flow.getByRole('button', { name: 'Confirm in wallet' }).click();
  const finish = flow.locator('[data-phase="measured"]');
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });

  await finish.getByRole('link', { name: /Open rental #\d+/ }).click();
  const line = page.getByTestId('rental-renter-record');
  await expect(line).toContainText(NOT_SEEN, { timeout: 60_000 });
  await expect(line).toHaveAttribute('data-record', 'none');
});
