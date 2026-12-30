/** Flow 3.3 — a posted offer can be cancelled once the contract's short wait
 *  after posting (5 s) has passed. The refusal inside the wait lasts less than
 *  this page needs to load, so it is not driven here: the desk's button holds
 *  until the chain's clock passes it, and the contract's reason has its text
 *  in the error catalogue. */
import { test, expect } from '../lib/wallet-fixture';
import { postLenderOffer, newestOfferIdFor } from '../lib/flows';
import { increaseTime } from '../lib/anvil';
import { pub, DIAMOND, DIAMOND_ABI_VIEM } from '../lib/chain';

test('an offer can be cancelled after the short wait', async ({
  launchWallet,
}) => {
  const lender = await launchWallet('lender');
  const { page, account } = lender;
  await postLenderOffer(page);
  const offerId = await newestOfferIdFor(account.address);

  // Roles are reused across scenarios (and retries), so /positions can
  // hold several open offers — every action below scopes to THIS run's
  // row via its "Offer #<id> ·" sub-line (run 3 hit exactly that: a
  // bare .first() cancel targeted an earlier scenario's row whose
  // cooldown had already lapsed).
  const row = () =>
    page
      .locator('.row-list > div')
      .filter({ has: page.getByText(`Offer #${offerId} ·`) })
      .first();

  const offerCreatorZeroed = async () => {
    const o = (await pub.readContract({
      address: DIAMOND,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getOffer',
      args: [offerId],
    })) as { creator: string };
    return /^0x0{40}$/i.test(o.creator);
  };

  // Past the window: the cancel completes and the offer record clears.
  await increaseTime(6);
  await page.goto('/positions', { waitUntil: 'domcontentloaded' });
  const cancelBtn = row().getByRole('button', { name: /cancel offer/i });
  await expect(cancelBtn).toBeVisible({ timeout: 30_000 });
  await cancelBtn.click();
  const confirm = row().getByRole('button', { name: /confirm.*cancel/i });
  await expect(confirm).toBeVisible({ timeout: 10_000 });
  await confirm.click();
  await expect.poll(offerCreatorZeroed, { timeout: 90_000 }).toBe(true);
});
